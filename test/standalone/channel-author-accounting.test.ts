import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { describe, expect, it } from "vitest";
import { channelIds } from "../../src/channels/ids.js";
import {
  createChannelConversations,
  channelPartyKey,
  type InboundEvent,
  type SessionDoor,
} from "../../src/channels/conversations.js";
import type { ConversationBinding } from "../../src/channels/binding.js";

function fixture(
  newPartiesPerHour = 200,
  outsideAccess?: () => "everything" | "chat",
) {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const binding: ConversationBinding = {
    bindingId: "binding",
    lifecycle: "active",
    selector: { provider: "discord" },
    limits: {
      messagesPerPartyPerDay: 2,
      charsPerMessage: 4_000,
      newPartiesPerHour,
    },
  };
  let now = 1_000_000_000;
  const sessions = new Map<string, string>();
  const prompts = new Map<string, Parameters<SessionDoor["prompt"]>[1]>();
  const door: Parameters<typeof createChannelConversations>[0]["door"] = {
    createSession: async (requestId) => {
      await Promise.resolve();
      const sessionId =
        sessions.get(requestId) ?? `session-${String(sessions.size)}`;
      sessions.set(requestId, sessionId);
      return sessionId;
    },
    deliverGrants: () => undefined,
    prompt: (_sessionId, input) => {
      prompts.set(input.requestId, input);
      return Promise.resolve({ commandId: `command-${input.requestId}` });
    },
    line: () => Promise.resolve(undefined),
    errorKind: () => null,
  };
  const create = () =>
    createChannelConversations({
      ...owner,
      binding: () => ({
        ...binding,
        ...(outsideAccess && { outsideAccess: outsideAccess() }),
      }),
      door,
      now: () => now,
    });
  return {
    create,
    conversations: create(),
    database,
    sessions,
    prompts,
    advanceDay: () => (now += 86_400_001),
    close: () => {
      database.close();
    },
  };
}

const event = (
  eventId: string,
  userId: string,
  conversation = "thread-1",
): InboundEvent => ({
  bindingId: "binding",
  eventId,
  conversation,
  party: { kind: "discord-user", guildId: "111111111111111111", userId },
  text: "Synthetic report",
});
const alice = "222222222222222222";
const bob = "333333333333333333";

describe("author quotas are independent of thread Session identity", () => {
  it("two authors share one Session without sharing a person's allowance", async () => {
    const f = fixture();
    try {
      const first = await f.conversations.receive(event("a1", alice));
      await f.conversations.receive(event("a2", alice));
      expect(await f.conversations.receive(event("b1", bob))).toMatchObject({
        kind: "accepted",
        sessionId: first.kind === "accepted" ? first.sessionId : "missing",
      });
      expect(await f.conversations.receive(event("a3", alice))).toEqual({
        kind: "denied",
        reason: "party_daily_limit",
      });
      expect(f.sessions.size).toBe(1);
      expect([...f.prompts.values()].map((p) => p.meta.author.id)).toEqual([
        alice,
        alice,
        bob,
      ]);
      expect(
        [...f.prompts.values()].every(
          (p) => p.meta.workOrigin.kind === "outside",
        ),
      ).toBe(true);
    } finally {
      f.close();
    }
  });

  it("one author's allowance spans threads and survives an owner restart", async () => {
    const f = fixture();
    try {
      await f.conversations.receive(event("a1", alice, "thread-1"));
      await f.conversations.receive(event("a2", alice, "thread-2"));
      expect(await f.create().receive(event("a3", alice, "thread-3"))).toEqual({
        kind: "denied",
        reason: "party_daily_limit",
      });
      expect(f.sessions.size).toBe(2);
      f.advanceDay();
      expect(
        await f.create().receive(event("a3", alice, "thread-3")),
      ).toMatchObject({
        kind: "accepted",
      });
    } finally {
      f.close();
    }
  });

  it("replays before charging and rejects a changed author on an admitted event", async () => {
    const f = fixture();
    try {
      const original = event("a1", alice);
      await f.conversations.receive(original);
      await f.conversations.receive(event("a2", alice));
      expect(await f.create().receive(original)).toMatchObject({
        kind: "accepted",
        delivery: "replay",
      });
      expect(await f.conversations.receive(event("a1", bob))).toEqual({
        kind: "denied",
        reason: "event_conflict",
      });
      expect(f.prompts.size).toBe(2);
    } finally {
      f.close();
    }
  });

  it("counts new authors, not threads, including an author joining an existing thread", async () => {
    const f = fixture(1);
    try {
      await f.conversations.receive(event("a1", alice));
      expect(
        await f.conversations.receive(event("a2", alice, "thread-2")),
      ).toMatchObject({
        kind: "accepted",
      });
      expect(await f.conversations.receive(event("b1", bob))).toEqual({
        kind: "denied",
        reason: "new_party_limit",
      });
    } finally {
      f.close();
    }
  });

  it("atomically reserves the last author allowance across concurrent threads", async () => {
    const f = fixture();
    try {
      await f.conversations.receive(event("a1", alice));
      const results = await Promise.all([
        f.conversations.receive(event("a2", alice, "thread-2")),
        f.conversations.receive(event("a3", alice, "thread-3")),
      ]);
      expect(results.filter((r) => r.kind === "accepted")).toHaveLength(1);
      expect(results.filter((r) => r.kind === "denied")).toEqual([
        { kind: "denied", reason: "party_daily_limit" },
      ]);
    } finally {
      f.close();
    }
  });

  it("prechecks pending delivery by author across threads and counts an admitted event once", async () => {
    const f = fixture();
    try {
      const first = event("a1", alice);
      await f.conversations.receive(first);
      const pending = [
        {
          eventId: "a1",
          conversation: "thread-1",
          partyKey: channelPartyKey(first.party, first.conversation),
          receivedAt: 1_000_000_000,
        },
        {
          eventId: "a2",
          conversation: "thread-2",
          partyKey: channelPartyKey(first.party, first.conversation),
          receivedAt: 1_000_000_000,
        },
      ];
      const [firstPending] = pending;
      if (firstPending === undefined) throw new Error("Missing pending row");
      expect(
        f.conversations.precheck(
          "binding",
          "thread-3",
          firstPending.partyKey,
          pending,
        ),
      ).toBe("party_daily_limit");
      expect(
        f.conversations.precheck(
          "binding",
          "thread-3",
          channelPartyKey(event("b1", bob).party, "thread-3"),
          pending,
        ),
      ).toBeNull();
      expect(
        f.conversations.precheck(
          "binding",
          "thread-1",
          firstPending.partyKey,
          pending,
          "a1",
        ),
      ).toBeNull();
    } finally {
      f.close();
    }
  });

  it("persists a root-to-thread alias without merging another root report", async () => {
    const f = fixture();
    try {
      const first = await f.conversations.receive(
        event("root-1", alice, "root-1"),
      );
      const other = await f.conversations.receive(
        event("root-2", alice, "root-2"),
      );
      expect(
        f.conversations.aliasConversation("binding", "root-1", "thread-1"),
      ).toBe(true);
      expect(
        f.conversations.aliasConversation("binding", "root-2", "thread-1"),
      ).toBe(false);
      const reply = await f.create().receive(event("reply", bob, "thread-1"));
      expect(reply).toMatchObject({
        kind: "accepted",
        sessionId: first.kind === "accepted" ? first.sessionId : "missing",
      });
      expect(
        other.kind === "accepted" &&
          first.kind === "accepted" &&
          other.sessionId !== first.sessionId,
      ).toBe(true);
    } finally {
      f.close();
    }
  });
});

/** The two tables as the release before author accounting wrote them. */
const storeBeforeAuthorAccounting = `
  CREATE TABLE hub_channel_conversations (
    binding_id TEXT NOT NULL,
    conversation TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    party_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_event_at INTEGER NOT NULL,
    handoff_json TEXT NOT NULL DEFAULT '{"state":"agent","version":0}' CHECK (json_valid(handoff_json)),
    notify_due_at INTEGER,
    PRIMARY KEY (binding_id, conversation)
  ) STRICT;
  CREATE TABLE hub_channel_intake (
    binding_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    conversation TEXT NOT NULL,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','accepted','held')),
    command_id TEXT,
    received_at INTEGER NOT NULL,
    body_digest TEXT,
    PRIMARY KEY (binding_id, event_id)
  ) STRICT;
`;

it("upgrades an older store and still counts what each person already sent", async () => {
  const f = fixture();
  try {
    const first = event("old-1", alice);
    f.database.exec(storeBeforeAuthorAccounting);
    f.database
      .prepare(
        "INSERT INTO hub_channel_conversations (binding_id,conversation,session_id,party_json,created_at,last_event_at) VALUES ('binding','thread-1','old-session',?,?,?)",
      )
      .run(JSON.stringify(first.party), 1_000_000_000, 1_000_000_000);
    for (const id of ["old-1", "old-2"])
      f.database
        .prepare(
          "INSERT INTO hub_channel_intake (binding_id,event_id,conversation,session_id,text,state,received_at) VALUES ('binding',?,'thread-1','old-session','Synthetic report','accepted',?)",
        )
        .run(id, 1_000_000_000);
    // One message whose conversation is gone must not stop the upgrade.
    f.database
      .prepare(
        "INSERT INTO hub_channel_intake (binding_id,event_id,conversation,session_id,text,state,received_at) VALUES ('binding','orphan','thread-gone','gone-session','Synthetic report','accepted',?)",
      )
      .run(1_000_000_000);

    expect(
      await f.conversations.receive(event("new-1", alice, "thread-2")),
    ).toEqual({ kind: "denied", reason: "party_daily_limit" });
    expect(await f.conversations.receive(event("new-2", bob))).toMatchObject({
      kind: "accepted",
      sessionId: "old-session",
    });
    expect(await f.create().receive(event("new-3", alice, "thread-2"))).toEqual(
      { kind: "denied", reason: "party_daily_limit" },
    );
  } finally {
    f.close();
  }
});

it("counts no extra person for a closed Session, also after a restart", async () => {
  let access: "everything" | "chat" = "everything";
  const f = fixture(2, () => access);
  const visitor = (eventId: string, visitorId: string): InboundEvent => ({
    bindingId: "binding",
    eventId,
    conversation: visitorId,
    party: { kind: "visitor", visitorId },
    text: `Synthetic report ${eventId}`,
  });
  const [a = "", b = "", c = ""] = [1, 2, 3].map(() =>
    channelIds.visitor.generate(),
  );
  try {
    await f.conversations.receive(visitor("a1", a));
    access = "chat";
    await f.conversations.receive(visitor("a2", a));
    expect(f.sessions.size).toBe(2);
    expect(await f.create().receive(visitor("b1", b))).toMatchObject({
      kind: "accepted",
    });
    expect(await f.create().receive(visitor("c1", c))).toEqual({
      kind: "denied",
      reason: "new_party_limit",
    });
  } finally {
    f.close();
  }
});
