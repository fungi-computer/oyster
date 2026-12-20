import { deliverCloudflareAlarms } from "@fungi.computer/shiitake/testing";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { memoryHost, fauxModelSource } from "@fungi.computer/shiitake/testing";
import { ShiitakeError } from "@fungi.computer/session-wire";
import type { CloudflareShiitakeOptions } from "@fungi.computer/shiitake/cloudflare";
import { FungiMessageMetaSchema } from "@fungi.computer/agar/agents";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vitest";

import { channelIds } from "../../src/channels/ids.js";
import { channelSessionDoor } from "../../src/standalone/channel-session-door.js";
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

it("the standalone Agent uses its own store and refuses an unmapped binding", async () => {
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
    await settleTasks();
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
});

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
    expect(conversations.precheck(bindingId, "party")).toBeNull();
    expect(
      statements.every((statement) =>
        statement.trimStart().startsWith("SELECT"),
      ),
    ).toBe(true);
    conversations.ban(bindingId, "party");
    statements.length = 0;
    expect(conversations.precheck(bindingId, "party")).toBe("banned");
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
