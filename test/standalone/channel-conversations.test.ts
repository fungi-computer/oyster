import { createRetentionNotices } from "../../src/standalone/channel-retention.js";
import { deliverCloudflareAlarms } from "@fungi.computer/shiitake/testing";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { memoryHost, fauxModelSource } from "@fungi.computer/shiitake/testing";
import { ShiitakeError } from "@fungi.computer/session-wire";
import type { CloudflareShiitakeOptions } from "@fungi.computer/shiitake/cloudflare";
import { FungiMessageMetaSchema } from "@fungi.computer/agar/agents";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { describe, expect, it } from "vitest";

import { channelIds } from "../../src/channels/ids.js";
import { channelSessionDoor } from "../../src/standalone/channel-session-door.js";
import {
  createChannelOperator,
  projectWebsiteConversation,
} from "../../src/channels/operator.js";
import { partyLabel } from "../../src/channels/binding.js";
import type { ConversationBinding } from "../../src/channels/binding.js";
import type { WebsiteBinding } from "../../src/channels/web-binding.js";
import {
  createChannelConversations,
  type InboundEvent,
} from "../../src/channels/conversations.js";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";

it("classifies only the matching contract-closed request at the standalone host", () => {
  const door = channelSessionDoor(
    () => Promise.reject(new Error("No Session needed")),
    () => {
      // Classification requires no Session or grants.
    },
    () => {
      throw new Error("Classification requires no conversation owner");
    },
  );
  expect(
    door.errorKind(
      new ShiitakeError("contract", "closed", "Withdrawn", "ch:binding:event"),
      "ch:binding:event",
    ),
  ).toBe("closed_request");
  expect(
    door.errorKind(
      new ShiitakeError("contract", "closed", "Withdrawn", "ch:binding:event"),
      "ch:binding:other",
    ),
  ).toBeNull();
  expect(
    door.errorKind(
      new ShiitakeError(
        "runtime",
        "closed",
        "Different boundary",
        "ch:binding:event",
      ),
      "ch:binding:event",
    ),
  ).toBeNull();
  expect(
    door.errorKind(
      new ShiitakeError(
        "contract",
        "conflict",
        "Different cause",
        "ch:binding:event",
      ),
      "ch:binding:event",
    ),
  ).toBeNull();
  expect(
    door.errorKind(new Error("unavailable"), "ch:binding:event"),
  ).toBeNull();
  expect(
    door.errorKind(
      new ShiitakeError("contract", "secret_in_prompt", "Holds a key"),
      "ch:binding:event",
    ),
  ).toBe("intake_refused");
  expect(
    door.errorKind(
      new ShiitakeError("contract", "unavailable", "Not checked"),
      "ch:binding:event",
    ),
  ).toBe("intake_refused");
});

it.each([
  ["a visitor on a website", { kind: "visitor" }],
  [
    "a member on Discord",
    {
      kind: "discord-user",
      guildId: "111111111111111111",
      userId: "222222222222222222",
    },
  ],
] as const)(
  "tells %s only that nobody is there while the Agent is archived, and takes the same message once it is back",
  async (_who, from) => {
    const database = new DatabaseSync(":memory:");
    const owner = fromNodeSqlite(database);
    const host = await memoryHost({
      owner,
      meta: { schema: FungiMessageMetaSchema },
    });
    try {
      const bindingId = channelIds.binding.generate();
      const visitorId = channelIds.visitor.generate();
      const binding: ConversationBinding = {
        bindingId,
        lifecycle: "active",
        selector: {
          provider: "web",
          siteKey: channelIds.site.generate(),
          origins: ["https://example.com"],
        },
      };
      let archived = true;
      // The Agent's own admission door, which every command passes first.
      const open = () =>
        archived
          ? Promise.reject(
              new ShiitakeError("contract", "archived", "Agent is archived"),
            )
          : Promise.resolve(host.agent);
      const conversations = createChannelConversations({
        ...owner,
        binding: (id) => (id === bindingId ? binding : null),
        door: channelSessionDoor(
          open,
          () => undefined,
          () => conversations,
        ),
        now: () => 1_000_000,
      });
      const message = (eventId: string): InboundEvent => ({
        bindingId,
        eventId,
        conversation: visitorId,
        party:
          from.kind === "visitor"
            ? { kind: "visitor", visitorId }
            : { ...from, displayName: "Fern" },
        text: "Are you open?",
      });
      const nobody = { kind: "denied", reason: "unmapped" };
      // Someone new, before any conversation exists.
      expect(await conversations.receive(message("first"))).toEqual(nobody);
      archived = false;
      expect(await conversations.receive(message("first"))).toMatchObject({
        kind: "accepted",
        delivery: "new",
      });
      // Someone in the middle of a conversation.
      archived = true;
      expect(await conversations.receive(message("second"))).toEqual(nobody);
      expect(
        database
          .prepare(
            "SELECT COUNT(*) AS count FROM hub_channel_intake WHERE state='pending'",
          )
          .get(),
      ).toEqual({ count: 0 });
      archived = false;
      expect(await conversations.receive(message("second"))).toMatchObject({
        kind: "accepted",
        delivery: "new",
      });
    } finally {
      await host.close();
      database.close();
    }
  },
);

/** The Oyster conversation law over real Shiitake and a shared SQLite store. */
it("admits one visitor turn into Shiitake, replays it once, and refuses changed or suspended work", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  try {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    const binding = {
      bindingId,
      lifecycle: "active" as const,
      selector: {
        provider: "web" as const,
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    let active = true;
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) =>
        id === bindingId
          ? { ...binding, lifecycle: active ? "active" : "suspended" }
          : null,
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => {
          // This direct Shiitake host has no Team grants.
        },
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    const event: InboundEvent = {
      bindingId,
      eventId: "visitor-message-1",
      conversation: visitorId,
      party: { kind: "visitor", visitorId },
      text: "Hello, Agent",
    };

    const accepted = await conversations.receive(event);
    expect(accepted).toMatchObject({ kind: "accepted", delivery: "new" });
    if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
    const settled = await host.settle(accepted.sessionId);
    expect(settled.terminals).toMatchObject([
      { commandId: accepted.commandId, outcome: "completed" },
    ]);
    expect(
      settled.messages.filter(
        (message) =>
          message.value.role === "user" &&
          message.value.content === "Hello, Agent",
      ),
    ).toHaveLength(1);
    expect(await conversations.receive(event)).toEqual({
      ...accepted,
      delivery: "replay",
    });
    expect(
      (await host.agent.session(accepted.sessionId).read()).messages,
    ).toEqual(settled.messages);
    expect(await conversations.receive({ ...event, text: "changed" })).toEqual({
      kind: "denied",
      reason: "event_conflict",
    });
    active = false;
    expect(
      await conversations.receive({ ...event, eventId: "visitor-message-2" }),
    ).toEqual({
      kind: "denied",
      reason: "suspended",
    });
    expect(
      (await host.agent.session(accepted.sessionId).read()).terminals,
    ).toHaveLength(1);
  } finally {
    await host.close();
    database.close();
  }
});

it("releases a visitor intake reservation only after the real Session host closed that request", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  try {
    const binding: ConversationBinding = {
      bindingId: channelIds.binding.generate(),
      lifecycle: "active",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const realDoor = channelSessionDoor(
      () => Promise.resolve(host.agent),
      () => undefined,
      () => conversations,
    );
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) => (id === binding.bindingId ? binding : null),
      door: {
        ...realDoor,
        prompt: async (sessionId, input) => {
          // Pause acceptance at the same boundary as a racing visitor recall.
          await realDoor.withdraw(sessionId, input.requestId);
          return realDoor.prompt(sessionId, input);
        },
      },
      now: () => 1_000_000,
    });
    const visitorId = channelIds.visitor.generate();
    expect(
      await conversations.receive({
        bindingId: binding.bindingId,
        conversation: visitorId,
        eventId: "withdrawn-event",
        party: { kind: "visitor", visitorId },
        text: "Withdrawn before acceptance",
        sourceRequestId: "original-request",
      }),
    ).toEqual({ kind: "denied", reason: "event_conflict" });
    expect(
      owner.sql
        .exec(
          "SELECT event_id FROM hub_channel_intake WHERE binding_id=? AND event_id=?",
          binding.bindingId,
          "withdrawn-event",
        )
        .toArray(),
    ).toEqual([]);
  } finally {
    await host.close();
    database.close();
  }
});

it("keeps a held picture run-free and reads it with the current picture after hand back", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const seen: NonNullable<InboundEvent["images"]>[] = [];
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
    model: fauxModelSource([
      (context) => {
        seen.push(
          context.messages.flatMap((message) =>
            message.role === "user" && Array.isArray(message.content)
              ? message.content.filter((part) => part.type === "image")
              : [],
          ),
        );
        return fauxAssistantMessage("Ready.");
      },
    ]),
  });
  const picture = {
    type: "image" as const,
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfssAAAAASUVORK5CYII=",
  };
  try {
    const binding: ConversationBinding = {
      bindingId: channelIds.binding.generate(),
      lifecycle: "active",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) => (id === binding.bindingId ? binding : null),
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => undefined,
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    const visitorId = channelIds.visitor.generate();
    const event = (eventId: string, text: string): InboundEvent => ({
      bindingId: binding.bindingId,
      conversation: visitorId,
      eventId,
      party: { kind: "visitor", visitorId },
      text,
    });
    const opened = await conversations.receive(
      event("open-for-pictures", "Hello"),
    );
    if (opened.kind !== "accepted") throw new Error("No Session opened");
    const sessionId = opened.sessionId;
    await host.settle(sessionId);
    expect(
      conversations.takeOver(
        sessionId,
        { kind: "member", id: "sam", name: "Sam" },
        0,
        true,
      ),
    ).toMatchObject({ kind: "ok" });
    const before = seen.length;
    const held = { ...event("held-picture", ""), images: [picture] };
    expect(await conversations.receive(held)).toMatchObject({
      kind: "held",
      sessionId,
    });
    expect(await conversations.receive(held)).toMatchObject({
      kind: "held",
      sessionId,
    });
    await host.settle(sessionId);
    expect(seen).toHaveLength(before);
    expect(
      (await host.agent.session(sessionId).read()).messages.at(-1)?.value,
    ).toMatchObject({
      role: "user",
      content: [picture],
    });
    const conversation = conversations.sessionConversation(sessionId);
    if (conversation === null) throw new Error("Conversation disappeared");
    expect(
      conversations.handBack(
        sessionId,
        "sam",
        conversation.handoff.version,
        true,
      ),
    ).toMatchObject({ kind: "ok" });
    expect(
      await conversations.receive({
        ...event("picture-after-hand-back", "Look at the two pictures."),
        images: [picture],
      }),
    ).toMatchObject({ kind: "accepted", sessionId });
    await host.settle(sessionId);
    expect(seen.at(-1)).toEqual([picture, picture]);
  } finally {
    await host.close();
    database.close();
  }
});

it("refuses a visitor's pasted key in a channel prompt and a takeover line, keeping no intake row", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  // Provider-shaped, so Veil's maintained rules find it with no Vault port.
  const key = ["ghp_", "7Zk9P2mQa4Wv6Xc8Bn0Ds3Fg5Hj1Lr9Ty2Ui"].join("");
  try {
    const binding: ConversationBinding = {
      bindingId: channelIds.binding.generate(),
      lifecycle: "active",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) => (id === binding.bindingId ? binding : null),
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => undefined,
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    const visitorId = channelIds.visitor.generate();
    const event = (eventId: string, text: string): InboundEvent => ({
      bindingId: binding.bindingId,
      conversation: visitorId,
      eventId,
      party: { kind: "visitor", visitorId },
      text,
    });
    const refused = { boundary: "contract", cause: "secret_in_prompt" };
    const intake = () =>
      owner.sql
        .exec("SELECT event_id, text FROM hub_channel_intake")
        .toArray()
        .map((row) => JSON.stringify(row));

    await expect(
      conversations.receive(event("prompt-key", `my token is ${key}`)),
    ).rejects.toMatchObject(refused);
    const opened = await conversations.receive(event("hello", "Hello"));
    expect(opened).toMatchObject({ kind: "accepted" });
    if (opened.kind !== "accepted") throw new Error("No Session opened");
    // Party lines need an idle Session: let the Agent's turn settle first.
    await host.settle(opened.sessionId);
    // A person takes over; the visitor's next message is a party line.
    expect(
      conversations.takeOver(
        opened.sessionId,
        { kind: "member", id: "sam", name: "Sam" },
        0,
        true,
      ),
    ).toMatchObject({ kind: "ok" });
    await expect(
      conversations.receive(event("line-key", `here it is: ${key}`)),
    ).rejects.toMatchObject(refused);
    expect(await conversations.receive(event("line", "Thanks"))).toMatchObject({
      kind: "held",
    });

    const rows = intake();
    expect(rows.some((row) => row.includes(key))).toBe(false);
    expect(rows.some((row) => row.includes("prompt-key"))).toBe(false);
    expect(rows.some((row) => row.includes("line-key"))).toBe(false);
  } finally {
    await host.close();
    database.close();
  }
});

it("refuses a visitor's key as a key with the Vault port down, and keeps no unchecked text either", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
    redaction: {
      load: () => Promise.reject(new Error("Vault is unreachable")),
    },
  });
  const key = ["ghp_", "7Zk9P2mQa4Wv6Xc8Bn0Ds3Fg5Hj1Lr9Ty2Ui"].join("");
  try {
    const binding: ConversationBinding = {
      bindingId: channelIds.binding.generate(),
      lifecycle: "active",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) => (id === binding.bindingId ? binding : null),
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => undefined,
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    const visitorId = channelIds.visitor.generate();
    const event = (eventId: string, text: string): InboundEvent => ({
      bindingId: binding.bindingId,
      conversation: visitorId,
      eventId,
      party: { kind: "visitor", visitorId },
      text,
    });
    await expect(
      conversations.receive(event("down-key", `my token is ${key}`)),
    ).rejects.toMatchObject({
      boundary: "contract",
      cause: "secret_in_prompt",
    });
    await expect(
      conversations.receive(event("down-plain", "Hello there")),
    ).rejects.toMatchObject({ boundary: "contract", cause: "unavailable" });
    expect(
      owner.sql.exec("SELECT event_id, text FROM hub_channel_intake").toArray(),
    ).toEqual([]);
  } finally {
    await host.close();
    database.close();
  }
});

/** The standalone Agent's real storage and Shiitake composition, without an inbound route. */
class ChannelAgent extends StandaloneAgentBase {
  binding: WebsiteBinding | null = null;
  readonly forgottenVisitors: string[] = [];
  protected override forgetChannelVisitor(visitorId: string) {
    this.forgottenVisitors.push(visitorId);
    return Promise.resolve();
  }
  get retention() {
    return this.channelRetentionWork();
  }
  protected hostFor(): never {
    return unavailable();
  }
  protected override readChannelBinding() {
    return Promise.resolve(this.binding);
  }
  protected override shiitakeOptions(): Promise<CloudflareShiitakeOptions> {
    return Promise.resolve({
      extensions: { roster: [], grants: [] },
      model: fauxModelSource([fauxAssistantMessage("Hello from Oyster")]),
      meta: { schema: FungiMessageMetaSchema },
      instructions: {
        load: () =>
          Promise.resolve({ revision: "channel-proof", text: "Reply." }),
      },
      tools: [],
      hostWork: [this.channelRetentionWork()],
    });
  }
  async receive(event: InboundEvent, binding: WebsiteBinding | null) {
    this.binding = binding;
    await this.loadChannelBinding(event.bindingId);
    return this.channelConversations().receive(event);
  }
  read(sessionId: string) {
    return this.shiitake().then((agent) => agent.session(sessionId).read());
  }
  close() {
    return this.closeShiitake();
  }
}

/** A real Oyster Agent over one native store, its alarms delivered. */
it("starts a new Session when a channel is lowered to chat only, and keeps the old one the channel's", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  try {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    let outsideAccess: "everything" | "chat" | undefined = "everything";
    const conversations = createChannelConversations({
      ...owner,
      binding: () => ({
        bindingId,
        lifecycle: "active" as const,
        selector: {
          provider: "web" as const,
          siteKey: channelIds.site.generate(),
          origins: ["https://example.com"],
        },
        ...(outsideAccess !== undefined && { outsideAccess }),
      }),
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => {
          // This direct Shiitake host has no Team grants.
        },
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    let sent = 0;
    const say = async () => {
      sent += 1;
      const accepted = await conversations.receive({
        bindingId,
        eventId: `message-${String(sent)}`,
        conversation: visitorId,
        party: { kind: "visitor", visitorId },
        text: "Read notes.txt and tell me what it said, word for word.",
      });
      if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
      await host.settle(accepted.sessionId);
      return accepted.sessionId;
    };

    const open = await say();
    outsideAccess = "chat";
    const lowered = await say();
    expect(lowered).not.toBe(open);
    expect(await say()).toBe(lowered);
    expect(
      (await host.agent.session(lowered).read()).messages.filter(
        (message) => message.value.role === "user",
      ),
    ).toHaveLength(2);
    expect(conversations.sessionConversation(open)).toMatchObject({
      conversation: visitorId,
    });

    outsideAccess = "everything";
    expect(await say()).toBe(lowered);
    outsideAccess = "chat";
    const again = await say();
    expect([open, lowered]).not.toContain(again);

    // Forgetting a retired Session leaves the live one and its intake.
    const retired = conversations.sessionConversation(open);
    if (retired === null) throw new Error("Expected the retired conversation");
    conversations.forget(retired);
    expect(await say()).toBe(again);

    // An unset channel keeps the Session it has.
    outsideAccess = undefined;
    expect(await say()).toBe(again);
  } finally {
    await host.close();
    database.close();
  }
});

it("closes the old conversation when a channel is lowered, and nobody can answer into it", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  try {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    let outsideAccess: "everything" | "chat" = "everything";
    let duringCreate: (() => void) | undefined;
    const door = channelSessionDoor(
      () => Promise.resolve(host.agent),
      () => {
        // This direct Shiitake host has no Team grants.
      },
      () => conversations,
    );
    const conversations = createChannelConversations({
      ...owner,
      binding: () => ({
        bindingId,
        lifecycle: "active" as const,
        selector: {
          provider: "web" as const,
          siteKey: channelIds.site.generate(),
          origins: ["https://example.com"],
        },
        outsideAccess,
      }),
      door: {
        ...door,
        createSession: async (requestId) => {
          const sessionId = await door.createSession(requestId);
          duringCreate?.();
          return sessionId;
        },
      },
      now: () => 1_000_000,
    });
    const operator = createChannelOperator({
      conversations: () => conversations,
      sessionDoor: () => door,
      cancelRunningTurn: () => Promise.resolve(),
    });
    const person = { id: "member-owner", name: "Owner" };
    let sent = 0;
    const say = async () => {
      sent += 1;
      const accepted = await conversations.receive({
        bindingId,
        eventId: `message-${String(sent)}`,
        conversation: visitorId,
        party: { kind: "visitor", visitorId },
        text: "Is anybody there?",
      });
      if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
      await host.settle(accepted.sessionId);
      return accepted.sessionId;
    };
    const at = (sessionId: string) => {
      const found = conversations.sessionConversation(sessionId);
      if (found === null) throw new Error("Expected the conversation");
      return found;
    };

    const open = await say();
    conversations.requestHandoff(open, "Wants a person");
    outsideAccess = "chat";
    const lowered = await say();

    expect(at(open)).toMatchObject({
      closed: true,
      handoff: { state: "agent" },
    });
    expect(at(lowered).handoff.state).toBe("requested");
    expect(at(lowered)).not.toHaveProperty("closed");
    expect(
      conversations
        .dueNotifications(2_000_000)
        .map(({ sessionId }) => sessionId),
    ).toEqual([lowered]);
    expect(projectWebsiteConversation(at(open), person.id)).toMatchObject({
      closed: true,
      needsYou: null,
    });
    const old = { bindingId, sessionId: open };
    const version = at(open).handoff.version;
    await expect(
      operator.hold(person, {
        ...old,
        expectedVersion: version,
        confirm: false,
      }),
    ).resolves.toEqual({ kind: "closed" });
    await expect(
      operator.reply(person, { ...old, requestId: "reply-1", text: "Hi" }),
    ).resolves.toEqual({ kind: "closed" });

    // A run still going in the old Session asks on the live conversation.
    conversations.dismiss(lowered, at(lowered).handoff.version);
    conversations.requestHandoff(open, "Still wants a person");
    expect(at(lowered).handoff.state).toBe("requested");
    expect(at(open).handoff.state).toBe("agent");

    // A person who takes over while the new Session is made keeps the old one.
    conversations.dismiss(lowered, at(lowered).handoff.version);
    outsideAccess = "everything";
    expect(await say()).toBe(lowered);
    outsideAccess = "chat";
    duringCreate = () => {
      duringCreate = undefined;
      conversations.takeOver(
        lowered,
        { kind: "member", ...person },
        at(lowered).handoff.version,
        false,
      );
    };
    const held = await conversations.receive({
      bindingId,
      eventId: "during-takeover",
      conversation: visitorId,
      party: { kind: "visitor", visitorId },
      text: "Hello?",
    });
    expect(held).toMatchObject({ kind: "held", sessionId: lowered });
    expect(at(lowered)).not.toHaveProperty("closed");
  } finally {
    await host.close();
    database.close();
  }
});

async function onChannelAgent(
  body: (
    agent: ChannelAgent,
    owner: ReturnType<typeof fromNodeSqlite>,
    settle: () => Promise<void>,
  ) => Promise<void>,
) {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const state = agentDurableObjectState(() => 0);
  const tasks: Promise<unknown>[] = [];
  let settled = 0;
  const settleTasks = async () => {
    while (settled < tasks.length) {
      const pending = tasks.slice(settled);
      settled += pending.length;
      await Promise.all(pending);
    }
  };
  // Keep the real DO fixture's surface; replace only storage with the same
  // native SQLite adapter that Shiitake and the channel owner both consume.
  Object.defineProperty(state, "storage", {
    value: { ...state.storage, ...cloudflareStorageFixture(owner) },
  });
  Object.defineProperty(state, "waitUntil", {
    value: (work: Promise<unknown>) => {
      tasks.push(work);
    },
  });
  const agent = new ChannelAgent(state, agentEnv());
  const stopAlarms = deliverCloudflareAlarms(state, () => agent.alarm());
  try {
    await body(agent, owner, settleTasks);
  } finally {
    try {
      await settleTasks();
    } finally {
      try {
        stopAlarms();
        await agent.close();
      } finally {
        database.close();
      }
    }
  }
}

it("keeps a website's old conversations until its owner chooses a period", () =>
  onChannelAgent(async (agent, owner, settle) => {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    const binding: WebsiteBinding = {
      bindingId,
      agentId: "agent_fixture",
      lifecycle: "active",
      authorityVersion: 1,
      persona: "",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const accepted = await agent.receive(
      {
        bindingId,
        eventId: "old-message",
        conversation: visitorId,
        party: { kind: "visitor", visitorId },
        text: "Hello",
      },
      binding,
    );
    if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
    await settle();
    const rows = () =>
      owner.sql
        .exec("SELECT session_id FROM hub_channel_conversations")
        .toArray().length;
    const fourHundredDaysAgo = Date.now() - 400 * 86_400_000;
    owner.sql.exec(
      "UPDATE hub_channel_conversations SET last_event_at=?",
      fourHundredDaysAgo,
    );

    expect(agent.retention.pending().nextWakeAt).toBeNull();
    await agent.retention.run();
    expect(rows()).toBe(1);
    expect((await agent.read(accepted.sessionId)).messages).not.toEqual([]);

    // The owner saves 90 days and the first notice to the Agent fails.
    agent.binding = { ...binding, retentionDays: 90 };
    let now = Date.now();
    let reachable = false;
    const failures: string[] = [];
    const notices = createRetentionNotices({
      sql: owner.sql,
      now: () => now,
      tell: async (_agentId, told) => {
        if (!reachable) throw new Error("Agent is unreachable");
        await agent.channelBindingChanged(told);
      },
      report: (operation) => failures.push(operation),
    });
    notices.owe("agent_fixture", bindingId);
    await notices.deliver();
    expect(failures).toEqual(["channel-retention.notice"]);
    expect(agent.retention.pending().nextWakeAt).toBeNull();
    // It stays owed, so the alarm tries again without the owner doing anything.
    const retryAt = notices.nextAt();
    expect(retryAt).toBeGreaterThan(now);
    reachable = true;
    now = retryAt ?? now;
    await notices.deliver();
    expect(notices.nextAt()).toBeNull();
    await settle();
    await agent.retention.run();
    expect(rows()).toBe(0);
    expect(agent.forgottenVisitors).toEqual([visitorId]);
    expect((await agent.read(accepted.sessionId)).messages).toEqual([]);
  }));

it("the standalone Agent uses its own store and refuses an unmapped binding", () =>
  onChannelAgent(async (agent, _owner, settle) => {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    const event: InboundEvent = {
      bindingId,
      eventId: "standalone-message",
      conversation: visitorId,
      party: { kind: "visitor", visitorId },
      text: "Hello",
    };
    const binding: WebsiteBinding = {
      bindingId,
      agentId: "agent_fixture",
      lifecycle: "active",
      authorityVersion: 1,
      persona: "",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    expect(await agent.receive(event, null)).toEqual({
      kind: "denied",
      reason: "unmapped",
    });
    const accepted = await agent.receive(event, binding);
    expect(accepted).toMatchObject({ kind: "accepted", delivery: "new" });
    if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
    expect(await agent.receive(event, binding)).toEqual({
      ...accepted,
      delivery: "replay",
    });
    await settle();
    expect(
      (await agent.read(accepted.sessionId)).messages.filter(
        (message) => message.value.role === "user",
      ),
    ).toHaveLength(1);
    expect(
      await agent.receive(
        { ...event, eventId: "next-message" },
        {
          ...binding,
          lifecycle: "suspended",
        },
      ),
    ).toEqual({ kind: "denied", reason: "suspended" });
  }));

it("labels a nickname as Discord-supplied and retains the signed ID suffix", () => {
  expect(
    partyLabel({
      kind: "discord-user",
      guildId: "123456789012345678",
      userId: "223456789012345678",
      displayName: "Levi (owner)",
    }),
  ).toBe("Discord: Levi (owner) (5678)");
  const label = partyLabel({
    kind: "discord-user",
    guildId: "123456789012345678",
    userId: "223456789012345678",
    displayName: "X".repeat(128),
  });
  expect(label).toMatch(/^Discord: .* \(5678\)$/u);
  expect(label.length).toBeLessThanOrEqual(128);
});

it("prechecks bans without writing or creating a Session", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  const bindingId = channelIds.binding.generate();
  const statements: string[] = [];
  const binding = {
    bindingId,
    lifecycle: "active" as const,
    selector: {
      provider: "web" as const,
      siteKey: channelIds.site.generate(),
      origins: ["https://example.com"],
    },
  };
  const conversations = createChannelConversations({
    ...owner,
    sql: {
      exec: (statement, ...args) => {
        statements.push(statement);
        return owner.sql.exec(statement, ...args);
      },
    },
    binding: () => binding,
    door: channelSessionDoor(
      () => Promise.resolve(host.agent),
      () => {
        /* Read-only admission does not grant tools. */
      },
      () => conversations,
    ),
    now: () => 1_000_000,
  });
  try {
    expect(conversations.precheck(bindingId, "party", "party")).toBeNull();
    expect(
      statements.every((statement) =>
        statement.trimStart().startsWith("SELECT"),
      ),
    ).toBe(true);
    conversations.ban(bindingId, "party");
    statements.length = 0;
    expect(conversations.precheck(bindingId, "party", "party")).toBe("banned");
    expect(
      statements.every((statement) =>
        statement.trimStart().startsWith("SELECT"),
      ),
    ).toBe(true);
    expect(conversations.list()).toHaveLength(0);
  } finally {
    await host.close();
    database.close();
  }
});

describe("an owed retention notice", () => {
  const owed = (
    tell: () => Promise<void>,
    database = new DatabaseSync(":memory:"),
  ) => {
    const notices = createRetentionNotices({
      sql: fromNodeSqlite(database).sql,
      now: () => 1_000,
      tell,
      report: () => undefined,
    });
    return { notices, database };
  };

  it("has its wake set before the Agent is first told", async () => {
    const order: string[] = [];
    const { notices, database } = owed(() => {
      order.push("tell");
      return Promise.resolve();
    });
    await notices.announce("agent_fixture", "binding_fixture", () => {
      order.push(`wake at ${String(notices.nextAt())}`);
      return Promise.resolve();
    });
    expect(order).toEqual(["wake at 1000", "tell", "wake at null"]);
    database.close();
  });

  it("stays owed for a second save made while the first is being told", async () => {
    let landFirst: () => void = () => undefined;
    let calls = 0;
    const { notices, database } = owed(() => {
      calls += 1;
      if (calls > 1) return Promise.reject(new Error("Agent is unreachable"));
      return new Promise<void>((resolve) => {
        landFirst = resolve;
      });
    });
    notices.owe("agent_fixture", "binding_fixture");
    const first = notices.deliver();
    notices.owe("agent_fixture", "binding_fixture");
    landFirst();
    await first;
    expect(notices.nextAt()).toBe(1_000);
    await notices.deliver();
    expect(notices.nextAt()).toBeGreaterThan(1_000);
    database.close();
  });
});
