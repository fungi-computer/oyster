import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { memoryHost, fauxModelSource } from "@fungi.computer/shiitake/testing";
import { FungiMessageMetaSchema } from "@fungi.computer/agar/agents";
import { channelSessionDoor } from "../../src/standalone/channel-session-door.js";
import {
  createChannelConversations,
  createChannelRetention,
} from "../../src/channels/conversations.js";
import { channelIds } from "../../src/channels/ids.js";
import {
  boundedFollowContext,
  followContextText,
  followMessageSchema,
  type FollowMessage,
  type FollowContextMessage,
} from "../../src/channels/discord-follow.js";

const call: FollowMessage = {
  applicationId: "123456789012345678",
  guildId: "223456789012345678",
  parentChannelId: "323456789012345678",
  threadId: null,
  messageId: "900000000000000001",
  authorId: "523456789012345678",
  displayName: "Caller",
  text: "Help?",
  receivedAt: 1_000,
};
const history = (size = 99, chars = 4_000): FollowContextMessage[] =>
  Array.from({ length: size }, (_, index) => ({
    messageId: String(800000000000000000n + BigInt(index)),
    authorId: "623456789012345678",
    displayName: "Person " + String(index),
    receivedAt: 900,
    text: ("message-" + String(index) + " ").padEnd(chars, "x"),
  }));

it("budgets all authors, markers and the call within 100 messages and 16000 characters", () => {
  const context = boundedFollowContext(call, {
    messages: history(),
    omitted: false,
  });
  const message = followMessageSchema.parse({ ...call, context });
  const prefix = followContextText(message) ?? "";
  expect(prefix.length + call.text.length).toBeLessThanOrEqual(16_000);
  expect(context.omitted).toBe(true);
  expect(context.messages.at(-1)?.text).toContain("message-98");
  expect(context.messages.length).toBeLessThan(99);
  const short = boundedFollowContext(call, {
    messages: history(100, 30),
    omitted: false,
  });
  expect(short.messages).toHaveLength(99);
  expect(short.omitted).toBe(true);
  expect(
    followMessageSchema.safeParse({
      ...call,
      context: { messages: history(100, 30), omitted: false },
    }).success,
  ).toBe(false);
});

it("does not repeat context before the preceding admitted call", () => {
  const message = {
    ...call,
    context: { messages: history(3, 30), omitted: false },
  };
  const prefix = followContextText(message, "800000000000000001") ?? "";
  expect(prefix).not.toContain("message-0");
  expect(prefix).not.toContain("message-1");
  expect(prefix).toContain("message-2");
});

it("two calls use the real Session queue; a long context does not spend the raw message-size allowance", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
  });
  const bindingId = channelIds.binding.generate();
  const binding = {
    bindingId,
    lifecycle: "active" as const,
    selector: { provider: "discord" as const },
  };
  const conversations = createChannelConversations({
    ...owner,
    binding: () => binding,
    now: () => 1_000,
    door: channelSessionDoor(
      () => Promise.resolve(host.agent),
      () => undefined,
      () => conversations,
    ),
  });
  try {
    const context = followContextText({
      ...call,
      context: boundedFollowContext(call, {
        messages: history(),
        omitted: false,
      }),
    });
    expect(context?.length).toBeGreaterThan(4_000);
    const event = {
      bindingId,
      conversation: "one-channel",
      eventId: "call-1",
      party: {
        kind: "discord-user" as const,
        guildId: call.guildId,
        userId: call.authorId,
        displayName: "Caller",
      },
      text: call.text,
      context,
    };
    const first = await conversations.receive(event);
    const second = await conversations.receive({
      ...event,
      eventId: "call-2",
      text: "Next?",
      party: {
        ...event.party,
        userId: "723456789012345678",
        displayName: "Next caller",
      },
    });
    if (first.kind !== "accepted" || second.kind !== "accepted")
      throw new Error("Both calls must enter the existing queue");
    expect(second.sessionId).toBe(first.sessionId);
    expect(
      (await host.agent.session(first.sessionId).read()).terminals,
    ).toHaveLength(0);
    const settled = await host.settle(first.sessionId);
    expect(settled.terminals).toHaveLength(2);
    expect(
      settled.messages
        .filter((message) => message.value.role === "user")
        .map((message) => message.value.content),
    ).toEqual([(context ?? "") + call.text, (context ?? "") + "Next?"]);
    expect(await conversations.receive(event)).toMatchObject({
      kind: "accepted",
      delivery: "replay",
      commandId: first.commandId,
    });
    const retention = createChannelRetention({
      conversations: () => conversations,
      retentionDays: () => 7,
      deleteSession: async (sessionId) => {
        expect(await host.agent.deleteSession(sessionId)).toBe(true);
      },
      forgetVisitor: () => undefined,
      now: () => 1_000 + 7 * 86_400_000 + 1,
    });
    await retention.sweep();
    expect(
      database.prepare("SELECT count(*) AS n FROM hub_channel_intake").get(),
    ).toEqual({ n: 0 });
    expect(conversations.find(bindingId, "one-channel")).toBeNull();
  } finally {
    await host.close();
    database.close();
  }
});

it("a contributor's secret in call-time history is refused by the real Session before admission", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const canary = "vault-context-" + crypto.randomUUID();
  let modelStarts = 0;
  const model = fauxModelSource([]);
  const host = await memoryHost({
    owner,
    meta: { schema: FungiMessageMetaSchema },
    model: {
      ...model,
      acquire: (input) => {
        modelStarts += 1;
        return model.acquire(input);
      },
    },
    redaction: {
      load: () =>
        Promise.resolve({
          contains: (text: string) => Promise.resolve(text.includes(canary)),
          redact: (text: string) =>
            Promise.resolve({ text, status: "clean" as const }),
          stream: () => {
            throw new Error("A refused prompt never opens a redaction stream");
          },
        }),
    },
  });
  const binding = {
    bindingId: channelIds.binding.generate(),
    lifecycle: "active" as const,
    selector: { provider: "discord" as const },
  };
  const conversations = createChannelConversations({
    ...owner,
    binding: () => binding,
    now: () => 1_000,
    door: channelSessionDoor(
      () => Promise.resolve(host.agent),
      () => undefined,
      () => conversations,
    ),
  });
  try {
    const context = followContextText({
      ...call,
      context: {
        messages: [
          {
            messageId: "800000000000000001",
            authorId: "623456789012345678",
            receivedAt: 900,
            text: "The contributor pasted " + canary,
          },
        ],
        omitted: false,
      },
    });
    await expect(
      conversations.receive({
        bindingId: binding.bindingId,
        conversation: "channel",
        eventId: "call",
        text: call.text,
        context,
        party: {
          kind: "discord-user",
          guildId: call.guildId,
          userId: call.authorId,
        },
      }),
    ).rejects.toMatchObject({
      boundary: "contract",
      cause: "secret_in_prompt",
    });
    expect(modelStarts).toBe(0);
    expect(
      database
        .prepare("SELECT count(*) AS n FROM session_command_admissions")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      database.prepare("SELECT count(*) AS n FROM session_entries").get(),
    ).toEqual({ n: 0 });
    expect(
      database.prepare("SELECT count(*) AS n FROM hub_channel_intake").get(),
    ).toEqual({ n: 0 });
  } finally {
    await host.close();
    database.close();
  }
});
