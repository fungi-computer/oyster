import { hangLimits } from "../../../../tooling/repository/scripts/test-limits.mjs";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { ModelFailure } from "@fungi.computer/mule/effect";

import {
  discordPlaceAllowed,
  type DiscordSelector,
} from "../../src/channels/discord-binding.js";
import { agentDurableObjectState } from "./agent-do-state.fixture.js";
import {
  admitDiscordInteraction,
  verifyDiscordApplication,
  approvalButtons,
  approvalCustomId,
  postChannelMessage,
  closeForumPost,
  checkDiscordWriteThread,
  REPLY_ID,
  updateMessageResponse,
  discordFailureText,
  splitDiscordMessage,
} from "../../src/channels/discord-interactions.js";
import { standaloneDiscordControl } from "../../src/standalone/discord-channels.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";
import {
  applicationKey,
  applicationId,
  botToken,
  channelId,
  discordWorld,
  failedRun,
  heldLongRun,
  heldRun,
  DiscordOptionsAgent,
  guildId,
  interaction,
  owner,
  stranger,
} from "./discord-channel.fixture.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function world(replies?: readonly string[]) {
  const w = await discordWorld({ replies });
  cleanups.push(w.close);
  return w;
}
const ask = (id: string, question: string, userId?: string) =>
  interaction({
    id,
    type: 2,
    userId,
    data: { name: "ask", options: [{ name: "question", value: question }] },
  });

describe("the Discord interactions door", () => {
  it("refuses a member's burst privately at intake on the standalone edge", async () => {
    const w = await world();
    try {
      const responses = await Promise.all(
        Array.from({ length: 31 }, (_, index) =>
          w.interact(
            ask(
              String(1234567890123456800n + BigInt(index)),
              "A burst question",
            ),
          ),
        ),
      );
      const messages = z
        .array(z.looseObject({ type: z.number() }))
        .parse(await Promise.all(responses.map((response) => response.json())));
      expect(messages.filter((message) => message.type === 5)).toHaveLength(30);
      expect(messages.filter((message) => message.type !== 5)).toEqual([
        {
          type: 4,
          data: {
            flags: 64,
            content:
              "You've asked this Agent as much as one person can in 24 hours. You can ask again as your earlier questions pass 24 hours old.",
            allowed_mentions: { parse: [] },
          },
        },
      ]);
    } finally {
      await w.settle();
    }
  });
  it("answers Discord's endpoint check with a PONG", async () => {
    const w = await world();
    const response = await w.interact({
      id: "1234567890123456780",
      application_id: applicationId,
      type: 1,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 1 });
  });

  it("refuses an unsigned, wrongly signed, stale or malformed request with 401 and runs nothing", async () => {
    const w = await world();
    const question = ask("1234567890123456781", "hello?");
    const stranger = await w.otherKey();
    const old = String(Math.floor(Date.now() / 1_000) - 3_600);
    const refusals = await Promise.all([
      w.interact(question, { signWith: stranger }),
      w.interact(question, { headers: {} }),
      w.interact(question, { timestamp: old }),
      w.interact(question, {
        headers: {
          "x-signature-ed25519": "not-hex",
          "x-signature-timestamp": "1",
        },
      }),
    ]);
    expect(refusals.map((response) => response.status)).toEqual([
      401, 401, 401, 401,
    ]);
    await w.settle();
    expect(w.discordCalls).toEqual([]);
    expect(
      await w.agentFor().bindingConversations(w.binding.bindingId),
    ).toEqual([]);
  });

  it("refuses an unknown binding, a wrong application and an undecodable body", async () => {
    const w = await world();
    expect(
      (
        await w.interact(ask("1234567890123456782", "hi"), {
          bindingPath: "/api/discord/interactions/chb_nothing",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await w.interact(
          interaction({
            id: "1234567890123456783",
            type: 2,
            application: "9999999999999999999",
            data: { name: "ask" },
          }),
        )
      ).status,
    ).toBe(400);
    expect((await w.interact({ type: 4 })).status).toBe(400);
  });

  it("does not attach a member browser to a Discord conversation Session", async () => {
    const w = await world();
    const response = await w.interact(
      ask("1234567890123456799", "Is my fern fine?"),
    );
    expect(response.status).toBe(200);
    await w.settle();
    const agent = w.agentFor();
    const [conversation] = await agent.bindingConversations(
      w.binding.bindingId,
    );
    if (conversation === undefined) throw new Error("Discord Session missing");
    const browser = await agent.fetch(
      new Request(
        `https://agent/browser/sessions/${encodeURIComponent(conversation.sessionId)}/browser/events`,
      ),
    );
    try {
      expect(browser.status).toBe(404);
    } finally {
      await browser.body?.cancel();
    }
  });

  it("defers /ask, runs the bound Agent and fills the original message", async () => {
    const w = await world();
    const response = await w.interact(
      ask("1234567890123456784", "Is my fern fine?"),
    );
    expect(await response.json()).toEqual({ type: 5 });
    await w.settle();
    expect(w.discordCalls).toHaveLength(1);
    const [call] = w.discordCalls;
    expect(call?.method).toBe("PATCH");
    expect(call?.url).toBe(
      `https://discord.com/api/v10/webhooks/${applicationId}/token-1234567890123456784/messages/@original`,
    );
    expect(call?.body).toMatchObject({
      content: "The fern is fine",
      allowed_mentions: { parse: [] },
      components: [
        { components: [{ label: "Reply", custom_id: "reply", type: 2 }] },
      ],
    });
    const agent = w.agentFor();
    const [conversation] = await agent.bindingConversations(
      w.binding.bindingId,
    );
    expect(conversation?.party).toEqual({
      kind: "discord-user",
      guildId,
      userId: "4567890123456789012",
      displayName: "Ava",
    });
    const transcript = await agent.bindingTranscript(
      w.binding.bindingId,
      conversation?.sessionId ?? "",
    );
    expect(transcript?.lines.map(({ text }) => text)).toEqual([
      "Is my fern fine?",
      "The fern is fine",
    ]);
    // No Discord credential reached Discord on the follow-up: the interaction
    // token is the credential.
    expect(JSON.stringify(w.discordCalls)).not.toContain("Bot ");
  });

  it("opens a modal from the Reply button and continues the same conversation", async () => {
    const w = await world();
    await w.interact(ask("1234567890123456785", "Is my fern fine?"));
    await w.settle();
    const button = await w.interact(
      interaction({
        id: "1234567890123456786",
        type: 3,
        data: { custom_id: "reply" },
      }),
    );
    expect(await button.json()).toMatchObject({
      type: 9,
      data: { custom_id: "reply" },
    });
    const submitted = await w.interact(
      interaction({
        id: "1234567890123456787",
        type: 5,
        data: {
          custom_id: "reply",
          components: [
            {
              type: 1,
              components: [{ type: 4, custom_id: "text", value: "How often?" }],
            },
          ],
        },
      }),
    );
    expect(await submitted.json()).toEqual({ type: 5 });
    await w.settle();
    expect(w.discordCalls).toHaveLength(2);
    expect(w.discordCalls[1]?.body).toMatchObject({
      content: "> How often?\n\nWater it weekly",
    });
    const agent = w.agentFor();
    const conversations = await agent.bindingConversations(w.binding.bindingId);
    expect(conversations).toHaveLength(1);
    const transcript = await agent.bindingTranscript(
      w.binding.bindingId,
      conversations[0]?.sessionId ?? "",
    );
    expect(transcript?.lines.map(({ text }) => text)).toEqual([
      "Is my fern fine?",
      "The fern is fine",
      "How often?",
      "Water it weekly",
    ]);
  });

  it("keeps two members' conversations apart", async () => {
    const w = await world();
    await w.interact(
      ask("1234567890123456788", "first?", "4567890123456789012"),
    );
    await w.interact(
      ask("1234567890123456789", "second?", "5678901234567890123"),
    );
    await w.settle();
    expect(
      await w.agentFor().bindingConversations(w.binding.bindingId),
    ).toHaveLength(2);
  });

  it("answers outside the owner's guild or channel, in a direct message and while paused with a private notice", async () => {
    const w = await world();
    const notices = [
      await w.interact({
        ...ask("2234567890123456781", "hi"),
        guild_id: "9999999999999999999",
      }),
      await w.interact({
        ...ask("2234567890123456782", "hi"),
        channel_id: "9999999999999999999",
      }),
      await w.interact(
        interaction({
          id: "2234567890123456783",
          type: 2,
          guild: null,
          data: { name: "ask", options: [{ name: "question", value: "hi" }] },
        }),
      ),
    ];
    for (const notice of notices)
      expect(await notice.json()).toMatchObject({
        type: 4,
        data: { flags: 64, allowed_mentions: { parse: [] } },
      });
    const paused = await w.directory.discordUpdate(owner, w.binding.bindingId, {
      expectedVersion: w.binding.authorityVersion,
      lifecycle: "suspended",
    });
    if ("error" in paused) throw new Error(paused.error);
    const refused = await w.interact(ask("2234567890123456784", "hi"));
    expect(await refused.json()).toMatchObject({
      type: 4,
      data: {
        content: "This Agent is switched off here. Ask its owner.",
        flags: 64,
      },
    });
    await w.settle();
    expect(w.discordCalls).toEqual([]);
    expect(
      await w.agentFor().bindingConversations(w.binding.bindingId),
    ).toEqual([]);
  });

  it("refuses a question that is empty or too long without bothering the Agent", async () => {
    const w = await world();
    for (const text of ["   ", "x".repeat(1_001)])
      expect(
        await (await w.interact(ask("3234567890123456781", text))).json(),
      ).toMatchObject({ type: 4, data: { flags: 64 } });
    await w.settle();
    expect(w.discordCalls).toEqual([]);
  });

  it("tells the member when intake refuses and when the run cannot answer", async () => {
    const w = await world();
    await w.interact(ask("4234567890123456781", "one"));
    await w.settle();
    // A replayed interaction with different text is a conflict, not a new run.
    await w.interact(ask("4234567890123456781", "other words"));
    await w.settle();
    expect(w.discordCalls.at(-1)?.body).toMatchObject({
      content: "That message could not be accepted.",
      components: [],
    });
  });
});

describe("a reply an Agent still owes", () => {
  const later = (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  };
  afterEach(() => {
    vi.useRealTimers();
  });
  const afterOutage = async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const w = await world();
    w.answerNext(503);
    await w.interact(ask("5234567890123456781", "Is my fern fine?"));
    await w.settle();
    return w;
  };

  it("is paid off and forgotten, token and all, once Discord has the answer", async () => {
    const w = await world();
    await w.interact(ask("5234567890123456780", "Is my fern fine?"));
    await w.settle();
    expect(w.discordCalls).toHaveLength(1);
    expect(w.owed()).toEqual([]);
  });

  it("is kept through an outage and delivered by a restarted Agent", async () => {
    const w = await afterOutage();
    expect(w.discordCalls).toHaveLength(1);
    expect(w.owed()).toMatchObject([
      { state: "waiting", attempts: 1, text: "Is my fern fine?" },
    ]);
    // The owed reply's interaction token rests sealed, never in the clear.
    expect(JSON.stringify(w.owed())).not.toContain("token-");
    // The Agent is evicted; nothing it knew in memory survives.
    const reopened = await w.restartAgent();
    later(10_000);
    await reopened.alarm();
    await w.settle();
    expect(w.discordCalls).toHaveLength(2);
    expect(w.discordCalls[1]?.body).toMatchObject({
      content: "The fern is fine",
    });
    expect(w.discordCalls[1]?.url).toBe(w.discordCalls[0]?.url);
    expect(w.owed()).toEqual([]);
    // One question was one run: the conversation holds it once.
    const [conversation] = await reopened.bindingConversations(
      w.binding.bindingId,
    );
    const transcript = await reopened.bindingTranscript(
      w.binding.bindingId,
      conversation?.sessionId ?? "",
    );
    expect(transcript?.lines.map(({ text }) => text)).toEqual([
      "Is my fern fine?",
      "The fern is fine",
    ]);
    // The recovered reply still knows what the member goes by.
    expect(conversation?.label).toBe("Discord: Ava (9012)");
  });

  it("is closed as expired, with its token and question wiped, when no answer reaches anyone within two hours", async () => {
    const w = await afterOutage();
    const reopened = await w.restartAgent();
    later(3 * 3_600_000);
    await reopened.alarm();
    await w.settle();
    expect(w.discordCalls).toHaveLength(1);
    expect(w.owed()).toEqual([
      expect.objectContaining({
        state: "expired",
        sealed_token: null,
        text: "",
      }),
    ]);
    expect(w.owed()).toMatchObject([
      { interaction_id: "5234567890123456781", state: "expired" },
    ]);
  });

  it("falls back to the channel when Discord no longer knows the interaction token", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const w = await world();
    w.answerNext(404);
    await w.interact(ask("5234567890123456782", "hi"));
    await w.settle();
    later(5_000);
    await w.agentFor().alarm();
    await w.settle();
    expect(w.discordCalls.map((call) => call.method)).toEqual([
      "PATCH",
      "POST",
    ]);
    expect(w.discordCalls[1]?.url).toBe(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
    );
    expect(w.owed()).toEqual([]);
  });

  it("is closed as expired when neither the token nor the channel will take it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const w = await world();
    w.answerNext(404, 403);
    await w.interact(ask("5234567890123456784", "hi"));
    await w.settle();
    later(5_000);
    await w.agentFor().alarm();
    await w.settle();
    expect(w.discordCalls).toHaveLength(2);
    expect(w.owed()).toEqual([
      expect.objectContaining({ state: "expired", sealed_token: null }),
    ]);
  });

  it("is given up as failed after repeated delivery failures", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const w = await world();
    w.answerNext(500, 500, 500, 500, 500);
    await w.interact(ask("5234567890123456783", "hi"));
    await w.settle();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      later(60_000);
      await w.agentFor().alarm();
      await w.settle();
    }
    expect(w.discordCalls).toHaveLength(5);
    expect(w.owed()).toEqual([
      expect.objectContaining({
        state: "failed",
        sealed_token: null,
        text: "",
      }),
    ]);
  });
});

describe("the owner's Discord conversations", () => {
  it("lists what members asked and reads the transcript back, for the owner only", async () => {
    const w = await world();
    await w.interact(ask("6234567890123456781", "Is my fern fine?"));
    await w.settle();
    const control = standaloneDiscordControl(w.env, w.door);
    const [conversation] = await control.conversations(
      owner,
      w.binding.bindingId,
    );
    expect(conversation).toMatchObject({
      label: "Discord: Ava (9012)",
    });
    const transcript = await control.transcript(
      owner,
      w.binding.bindingId,
      conversation?.sessionId ?? "",
    );
    expect(transcript?.lines).toEqual([
      { role: "visitor", text: "Is my fern fine?" },
      { role: "agent", text: "The fern is fine" },
    ]);
    // Anyone else, an unknown binding and another binding's Session read nothing.
    expect(await control.conversations(stranger, w.binding.bindingId)).toEqual(
      [],
    );
    expect(await control.conversations(owner, "chb_none")).toEqual([]);
    expect(
      await control.transcript(
        stranger,
        w.binding.bindingId,
        conversation?.sessionId ?? "",
      ),
    ).toBeNull();
    expect(
      await control.transcript(owner, w.binding.bindingId, "unrelated"),
    ).toBeNull();
  });
});

describe("what a member is called", () => {
  const nameOf = async (
    names: Parameters<typeof interaction>[0]["names"],
    id: string,
  ) => {
    const w = await world();
    await w.interact(
      interaction({
        id,
        type: 2,
        names,
        data: { name: "ask", options: [{ name: "question", value: "hi" }] },
      }),
    );
    await w.settle();
    const [conversation] = await w
      .agentFor()
      .bindingConversations(w.binding.bindingId);
    return conversation?.label;
  };

  it("prefers the server nickname, then the display name, then @username, with Discord provenance and the signed ID suffix", async () => {
    expect(
      await nameOf(
        { nick: "Ava B", global: "Ava", username: "ava" },
        "7234567890123456781",
      ),
    ).toBe("Discord: Ava B (9012)");
    expect(
      await nameOf({ global: "Ava", username: "ava" }, "7234567890123456782"),
    ).toBe("Discord: Ava (9012)");
    expect(
      await nameOf({ global: null, username: "ava" }, "7234567890123456783"),
    ).toBe("Discord: @ava (9012)");
    expect(
      await nameOf({ global: null, username: "" }, "7234567890123456784"),
    ).toBe("Discord: member (9012)");
  });

  it("follows a member who renames themselves, in the same conversation", async () => {
    const w = await world();
    const send = (id: string, global: string) =>
      w.interact(
        interaction({
          id,
          type: 2,
          names: { global },
          data: { name: "ask", options: [{ name: "question", value: "hi" }] },
        }),
      );
    await send("7234567890123456791", "Ava");
    await w.settle();
    await send("7234567890123456792", "Ava the Gardener");
    await w.settle();
    const conversations = await w
      .agentFor()
      .bindingConversations(w.binding.bindingId);
    expect(conversations.map(({ label }) => label)).toEqual([
      "Discord: Ava the Gardener (9012)",
    ]);
  });
});

const longAnswer = Array.from({ length: 60 }, (_, line) =>
  `Line ${String(line + 1)} of a long answer about ferns. `.repeat(2),
).join("\n\n");
const flat = (text: string) => text.replace(/\s+/gu, " ").trim();
const sentBody = z.object({
  content: z.string(),
  components: z.array(z.unknown()).optional(),
});
const bodyText = (call: { body: unknown } | undefined) =>
  sentBody.parse(call?.body).content;
const buttonCount = (call: { body: unknown } | undefined) =>
  sentBody.parse(call?.body).components?.length ?? 0;

describe("splitting a long answer", () => {
  it("keeps every message within Discord's bound and loses nothing", () => {
    const parts = splitDiscordMessage(longAnswer);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(2_000);
    expect(flat(parts.join(" "))).toBe(flat(longAnswer));
    // Cuts fall between paragraphs here, never inside a line of the answer.
    for (const part of parts.slice(0, -1))
      expect(part.endsWith("ferns.")).toBe(true);
  });

  it("returns a short answer whole and cuts a wall of text inside a word only as a last resort", () => {
    expect(splitDiscordMessage("Short.")).toEqual(["Short."]);
    const wall = "x".repeat(4_500);
    const parts = splitDiscordMessage(wall);
    expect(parts.map((part) => part.length)).toEqual([2_000, 2_000, 500]);
  });

  it("stops at ten messages and says the rest is cut", () => {
    const parts = splitDiscordMessage("word ".repeat(10_000));
    expect(parts).toHaveLength(10);
    expect(parts.at(-1)).toContain("too long for Discord");
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(2_000);
  });
});

describe("a long answer in Discord", () => {
  it("arrives in full: the first message fills the original, the rest follow, and only the last offers Reply", async () => {
    const w = await world([longAnswer]);
    await w.interact(ask("8234567890123456781", "Tell me everything"));
    await w.settle();
    const [first, ...rest] = w.discordCalls;
    expect(first?.method).toBe("PATCH");
    expect(first?.url).toContain("/messages/@original");
    expect(rest.length).toBeGreaterThan(0);
    for (const call of rest) {
      expect(call.method).toBe("POST");
      expect(call.url).toBe(
        `https://discord.com/api/v10/webhooks/${applicationId}/token-8234567890123456781`,
      );
    }
    const messages = [first, ...rest].map(bodyText);
    for (const text of messages) expect(text.length).toBeLessThanOrEqual(2_000);
    expect(flat(messages.join(" "))).toBe(flat(longAnswer));
    const buttons = [first, ...rest].map(buttonCount);
    expect(buttons.slice(0, -1).every((count) => count === 0)).toBe(true);
    expect(buttons.at(-1)).toBe(1);
    expect(w.owed()).toEqual([]);
  });

  it("opens with the member's quoted reply in the first message", async () => {
    const w = await world(["Short first.", longAnswer]);
    await w.interact(ask("8234567890123456782", "Is my fern fine?"));
    await w.settle();
    w.discordCalls.length = 0;
    await w.interact(
      interaction({
        id: "8234567890123456783",
        type: 5,
        data: {
          custom_id: "reply",
          components: [
            {
              type: 1,
              components: [
                { type: 4, custom_id: "text", value: "Tell me more" },
              ],
            },
          ],
        },
      }),
    );
    await w.settle();
    expect(bodyText(w.discordCalls[0]).startsWith("> Tell me more\n\n")).toBe(
      true,
    );
    expect(w.discordCalls.length).toBeGreaterThan(1);
  });

  it("resumes after the messages Discord already has, never repeating one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const w = await world([longAnswer]);
      // The original is accepted; the first follow-up is refused, then all succeed.
      w.answerNext(200, 503);
      await w.interact(ask("8234567890123456784", "Tell me everything"));
      await w.settle();
      expect(w.discordCalls).toHaveLength(2);
      expect(w.owed()).toMatchObject([{ state: "waiting", attempts: 1 }]);
      vi.setSystemTime(Date.now() + 10_000);
      await w.agentFor().alarm();
      await w.settle();
      const messages = w.discordCalls.map(bodyText);
      // The first message went out once; the retry picked up at the second.
      expect(messages.filter((text) => text === messages[0])).toHaveLength(1);
      expect(w.discordCalls[0]?.method).toBe("PATCH");
      expect(
        w.discordCalls.slice(1).every((call) => call.method === "POST"),
      ).toBe(true);
      expect(flat([messages[0], ...messages.slice(2)].join(" "))).toBe(
        flat(longAnswer),
      );
      expect(w.owed()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a failed answer in Discord", () => {
  const text = (
    outcome: "failed" | "cancelled" | "interrupted" | "completed",
    failed: Partial<{
      errorMessage: string;
      code: ModelFailure["cause"]["code"];
      diagnostic: string;
    }> = {},
  ) =>
    discordFailureText({
      outcome,
      commandId: "command",
      diagnostic: failed.diagnostic ?? null,
      messages: [
        {
          commandId: "command",
          value: {
            ...fauxAssistantMessage(""),
            errorMessage: failed.errorMessage ?? "boom sk-secret",
            ...(failed.code !== undefined && {
              modelFailure: {
                provider: "fungi",
                // SAFETY: the words are chosen by the code alone.
                cause: { code: failed.code as "request_failed" },
              },
            }),
          },
        },
      ],
      hostCause: (message) =>
        message === "host_refusal" ? "daily_limit" : undefined,
    });

  it("says why and what to do, in words a member can act on", () => {
    const said = (code: ModelFailure["cause"]["code"]) =>
      text("failed", { code });
    expect(said("insufficient_credit")).toContain("out of credit");
    expect(said("setup_required")).toContain("No model is connected");
    expect(said("usage-limit-reached")).toContain("usage limit");
    for (const code of [
      "rate-limit",
      "overloaded",
      "provider_unavailable",
    ] as const)
      expect(said(code)).toContain("Try again in a minute");
    expect(said("provider_rejected")).toContain("refused");
    expect(said("model_retired")).toContain("retired");
    expect(said("tools_unsupported")).toContain("another model");
    expect(said("supplier_timeout")).toContain("cut off");
    expect(text("failed", { errorMessage: "host_refusal" })).toContain(
      "spending limit",
    );
    expect(
      text("failed", { diagnostic: "tools:unavailable: lease-failed" }),
    ).toContain("tools couldn't load");
    expect(text("failed")).toContain("stopped before it could answer");
    expect(text("failed")).not.toContain("sk-secret");
    expect(text("cancelled")).toContain("stopped");
    expect(text("interrupted")).toContain("cut off");
    expect(text("completed")).toContain("without a reply");
  });

  it("is what the member reads when the run fails, with no Reply button", async () => {
    const w = await world([failedRun("insufficient_credit")]);
    await w.interact(ask("9234567890123456781", "Is my fern fine?"));
    await w.settle();
    expect(w.discordCalls).toHaveLength(1);
    // A public channel reads this, so nothing may travel with the sentence.
    expect(bodyText(w.discordCalls[0])).toBe(
      "This Agent's Team is out of credit, so it can't answer. Its owner can add credit, then ask again.",
    );
    expect(w.discordCalls[0]?.body).toMatchObject({ components: [] });
  });

  it("lists replies that never reached Discord for the owner, by name", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const w = await world();
      w.answerNext(500, 500, 500, 500, 500);
      await w.interact(ask("9234567890123456782", "hi"));
      await w.settle();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        vi.setSystemTime(Date.now() + 60_000);
        await w.agentFor().alarm();
        await w.settle();
      }
      const control = standaloneDiscordControl(w.env, w.door);
      expect(
        await control.undelivered(owner, w.binding.bindingId),
      ).toMatchObject([{ label: "Discord: Ava (9012)", state: "failed" }]);
      expect(w.everything()).not.toContain("4567890123456789012");
      expect(await control.undelivered(stranger, w.binding.bindingId)).toEqual(
        [],
      );
      expect(await control.undelivered(owner, "chb_none")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a run that outlives the interaction token", () => {
  const channelCalls = (w: Awaited<ReturnType<typeof world>>) =>
    w.discordCalls.filter((call) => call.url.includes("/channels/"));
  /** Wake the Agent until the held run's answer has been delivered. */
  const untilDelivered = async (w: Awaited<ReturnType<typeof world>>) => {
    await vi.waitFor(async () => {
      await w.agentFor().alarm();
      await w.settle();
      expect(w.owed()).toEqual([]);
    });
  };

  it("says it is still working before the token lapses, then posts the answer in the channel", async () => {
    const w = await world([heldRun]);
    await w.interact(ask("7234567890123456781", "Think hard"));
    await w.settle();
    expect(w.discordCalls).toEqual([]);
    w.ageReplies(12 * 60_000 + 1_000);
    await vi.waitFor(
      async () => {
        await w.agentFor().alarm();
        await w.settle();
        expect(w.discordCalls).toHaveLength(1);
      },
      { timeout: hangLimits.expect.poll.timeout },
    );
    expect(w.discordCalls[0]?.method).toBe("PATCH");
    expect(bodyText(w.discordCalls[0])).toContain("Still working");
    // It says so once, not at every look.
    w.ageReplies(30_000);
    await w.agentFor().alarm();
    await w.settle();
    expect(w.discordCalls).toHaveLength(1);
    // The token lapses; the run finishes later.
    w.ageReplies(10 * 60_000);
    await w.finishRun();
    await untilDelivered(w);
    const [posted] = channelCalls(w);
    expect(posted?.method).toBe("POST");
    expect(posted?.url).toBe(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
    );
    expect(bodyText(posted)).toBe("<@4567890123456789012> Done at last");
    expect(posted?.body).toMatchObject({
      allowed_mentions: { parse: [], users: ["4567890123456789012"] },
      components: [{ components: [{ custom_id: "reply" }] }],
    });
    expect(w.bots).toEqual([`Bot ${botToken}`]);
    // The original was never touched again after the notice.
    expect(
      w.discordCalls.filter((call) => call.method === "PATCH"),
    ).toHaveLength(1);
  });

  it("splits a long late answer across channel messages, mentioning the member once", async () => {
    const w = await world([heldLongRun]);
    await w.interact(ask("7234567890123456782", "Think hard"));
    await w.settle();
    w.ageReplies(20 * 60_000);
    await w.finishRun();
    await untilDelivered(w);
    const posted = channelCalls(w);
    expect(posted.length).toBeGreaterThan(1);
    for (const call of posted)
      expect(bodyText(call).length).toBeLessThanOrEqual(2_000);
    expect(bodyText(posted[0]).startsWith("<@4567890123456789012> ")).toBe(
      true,
    );
    expect(
      posted.slice(1).every((call) => !bodyText(call).includes("<@")),
    ).toBe(true);
    expect(buttonCount(posted.at(-1))).toBe(1);
    expect(posted.slice(0, -1).every((call) => buttonCount(call) === 0)).toBe(
      true,
    );
  });

  it("gives up as expired after two hours without an answer and posts nothing", async () => {
    const w = await world([heldRun]);
    await w.interact(ask("7234567890123456783", "Think hard"));
    await w.settle();
    w.ageReplies(3 * 3_600_000);
    await vi.waitFor(
      async () => {
        await w.agentFor().alarm();
        await w.settle();
        expect(w.owed()).toEqual([
          expect.objectContaining({
            state: "expired",
            sealed_token: null,
            text: "",
          }),
        ]);
      },
      { timeout: hangLimits.expect.poll.timeout },
    );
    expect(channelCalls(w)).toEqual([]);
    const control = standaloneDiscordControl(w.env, w.door);
    expect(await control.undelivered(owner, w.binding.bindingId)).toMatchObject(
      [{ label: "Discord: Ava (9012)", state: "expired" }],
    );
    await w.finishRun();
  });
});

describe("registering /ask", () => {
  it("creates /ask in each bound guild with the sealed bot token and reports who took it", async () => {
    const w = await world();
    const done = await w.directory.discordRegisterCommands(
      owner,
      w.binding.bindingId,
    );
    expect(done).toEqual({ registered: [guildId], failed: [] });
    const [call] = w.discordCalls;
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe(
      `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`,
    );
    expect(call?.body).toMatchObject({
      name: "ask",
      dm_permission: false,
      options: [{ name: "question", required: true }],
    });
    expect(w.bots).toEqual([`Bot ${botToken}`]);
    expect(JSON.stringify(done)).not.toContain(botToken);
    expect(
      await w.directory.discordRegisterCommands(stranger, w.binding.bindingId),
    ).toEqual({ error: "not_granted" });
    expect(
      await w.directory.discordRegisterCommands(owner, "chb_none"),
    ).toEqual({
      error: "not_found",
    });
  });

  it("names a guild Discord refused", async () => {
    const w = await world();
    w.refuseDiscord();
    expect(
      await w.directory.discordRegisterCommands(owner, w.binding.bindingId),
    ).toEqual({ registered: [], failed: [guildId] });
  });
});

describe("the owner's allowlist", () => {
  it("admits a guild and, when channels are listed, only those channels", () => {
    const selector: DiscordSelector = {
      provider: "discord",
      applicationId,
      publicKey: "ab".repeat(32),
      guildIds: [guildId],
      channelIds: [channelId],
    };
    expect(discordPlaceAllowed(selector, { guildId, channelId })).toBe(true);
    expect(
      discordPlaceAllowed(selector, {
        guildId,
        channelId: "9999999999999999999",
      }),
    ).toBe(false);
    expect(
      discordPlaceAllowed(
        { ...selector, channelIds: [] },
        { guildId, channelId: "9999999999999999999" },
      ),
    ).toBe(true);
    expect(
      discordPlaceAllowed(selector, {
        guildId: "9999999999999999999",
        channelId,
      }),
    ).toBe(false);
  });
});

describe("the Agent a Discord channel runs on", () => {
  it("runs a Discord Session on the bound Agent's own tools while active and blanks them once paused", async () => {
    const w = await world();
    const db = new DatabaseSync(":memory:");
    const sql = fromNodeSqlite(db);
    const state = agentDurableObjectState(() => 0);
    Object.defineProperty(state, "storage", {
      value: { ...state.storage, ...cloudflareStorageFixture(sql) },
    });
    Object.defineProperty(state, "id", {
      value: { ...state.id, name: w.binding.agentId },
    });
    const agent = new DiscordOptionsAgent(state, w.env);
    cleanups.push(async () => {
      await agent.close();
      db.close();
    });
    const options = await agent.options();
    if (options.tools === undefined || !("sources" in options.tools))
      throw new Error("The Agent has no capability sources");
    // Every built-in tool needs a grant delivered to the Session.
    expect(options.tools.access?.required).toContain("botanical-session-goal");
    agent.ensureConversations();
    sql.sql.exec(
      "INSERT INTO hub_channel_conversations (binding_id,conversation,session_id,party_json,created_at,last_event_at) VALUES (?,?,?,?,?,?)",
      w.binding.bindingId,
      "key",
      "discord-session",
      JSON.stringify({
        kind: "discord-user",
        guildId,
        userId: "4567890123456789012",
      }),
      Date.now(),
      Date.now(),
    );
    const sources = options.tools.sources ?? [];
    expect(sources.map(({ id }) => id)).toContain("agent-computers");
    const blanked = async (sessionId: string) => {
      const verdicts: boolean[] = [];
      for (const source of sources) {
        const lease = await source.acquire({
          session: { sessionId },
          signal: new AbortController().signal,
          invalidate: () => undefined,
        });
        verdicts.push(lease.snapshot.version === "channel-denied");
        await lease.release();
      }
      return verdicts;
    };
    // A new channel is chat only until the owner opens the Agent's tools.
    expect(await blanked("discord-session")).not.toContain(false);
    const opened = await w.directory.discordUpdate(owner, w.binding.bindingId, {
      expectedVersion: w.binding.authorityVersion,
      outsideAccess: "everything",
    });
    if ("error" in opened) throw new Error(opened.error);
    expect(await blanked("discord-session")).not.toContain(true);
    const paused = await w.directory.discordUpdate(owner, w.binding.bindingId, {
      expectedVersion: opened.authorityVersion,
      lifecycle: "suspended",
    });
    if ("error" in paused) throw new Error(paused.error);
    expect(await blanked("discord-session")).not.toContain(false);
    expect(await blanked("owner-session")).not.toContain(true);
  });
});

describe("the shared Discord protocol", () => {
  const nowSeconds = 1_800_000_000;
  const recordId = "a".repeat(64);

  async function signed(body: string, signedAt = nowSeconds) {
    const key = await applicationKey();
    const timestamp = String(signedAt);
    return {
      publicKey: key.publicKey,
      applicationId,
      headers: new Headers({
        "x-signature-ed25519": await key.sign(timestamp, body),
        "x-signature-timestamp": timestamp,
      }),
      body,
      nowSeconds,
      personAllowed: vi.fn(() => true),
      place: vi.fn(() => true),
    };
  }

  it("bounds the body, verifies its signature, then decodes JSON", async () => {
    const oversized = await signed("x".repeat(100_001));
    oversized.headers.delete("x-signature-ed25519");
    expect(await admitDiscordInteraction(oversized)).toEqual({
      kind: "refused",
      status: 413,
      reason: "too_large",
    });
    const malformed = await signed("not JSON");
    const unsigned = { ...malformed, headers: new Headers() };
    expect(await admitDiscordInteraction(unsigned)).toEqual({
      kind: "refused",
      status: 401,
      reason: "missing",
    });
    malformed.headers.set("x-signature-ed25519", "00".repeat(64));
    expect(await admitDiscordInteraction(malformed)).toEqual({
      kind: "refused",
      status: 401,
      reason: "invalid",
    });
    expect(await admitDiscordInteraction(await signed("not JSON"))).toEqual({
      kind: "refused",
      status: 400,
      reason: "invalid_interaction",
    });
    expect(malformed.place).not.toHaveBeenCalled();
  });

  it("admits the signed 300 second boundary and refuses 301 seconds in either direction", async () => {
    const body = JSON.stringify(ask("1234567890123456780", "hi"));
    for (const skew of [-300, 300]) {
      const input = await signed(body, nowSeconds + skew);
      expect(await admitDiscordInteraction(input)).toMatchObject({
        kind: "admitted",
        guildId,
        channelId,
        userId: "4567890123456789012",
      });
    }
    for (const skew of [-301, 301]) {
      const input = await signed(body, nowSeconds + skew);
      expect(await admitDiscordInteraction(input)).toEqual({
        kind: "refused",
        status: 401,
        reason: "stale",
      });
      expect(input.place).not.toHaveBeenCalled();
    }
  });

  it("answers PING before checking the application and checks application before place", async () => {
    const ping = await signed(
      JSON.stringify({
        type: 1,
        id: applicationId,
        application_id: applicationId,
      }),
    );
    expect(
      await admitDiscordInteraction({
        ...ping,
        applicationId: "9999999999999999999",
      }),
    ).toEqual({ kind: "pong" });
    expect(ping.place).not.toHaveBeenCalled();
    const input = await signed(
      JSON.stringify(ask("1234567890123456780", "hi")),
    );
    expect(
      await admitDiscordInteraction({
        ...input,
        applicationId: "9999999999999999999",
      }),
    ).toEqual({
      kind: "refused",
      status: 400,
      reason: "wrong_application",
    });
    expect(input.place).not.toHaveBeenCalled();
    const place = vi.fn(() => Promise.resolve(false));
    expect(await admitDiscordInteraction({ ...input, place })).toEqual({
      kind: "ephemeral",
      text: "This channel is not set up for this Agent.",
    });
    expect(place).toHaveBeenCalledExactlyOnceWith(guildId, channelId);
  });

  it("requires a signed server place and user before consulting its allowlist", async () => {
    const payload = ask("1234567890123456780", "hi");
    for (const body of [
      { ...payload, guild_id: undefined },
      { ...payload, channel_id: undefined },
      { ...payload, member: undefined },
    ]) {
      const input = await signed(JSON.stringify(body));
      expect(await admitDiscordInteraction(input)).toEqual({
        kind: "ephemeral",
        text: "Ask in a server channel, not in a direct message.",
      });
      expect(input.place).not.toHaveBeenCalled();
    }
  });

  it("uses the resolved application's key and signed identity for either app model", async () => {
    for (const app of [applicationId, "9999999999999999999"]) {
      const payload = interaction({
        id: "1234567890123456780",
        application: app,
        type: 3,
        data: { custom_id: REPLY_ID },
      });
      const input = await signed(
        JSON.stringify({ ...payload, user: { id: "8888888888888888888" } }),
      );
      const result = await admitDiscordInteraction({
        ...input,
        applicationId: app,
      });
      expect(result).toMatchObject({
        kind: "admitted",
        userId: "4567890123456789012",
        interaction: { data: { custom_id: REPLY_ID } },
      });
      const other = await applicationKey();
      expect(
        await admitDiscordInteraction({
          ...input,
          publicKey: other.publicKey,
          applicationId: app,
        }),
      ).toEqual({ kind: "refused", status: 401, reason: "invalid" });
    }
  });

  it("round-trips only a review, or a decision that carries what was shown", () => {
    const fingerprint = "f0".repeat(32);
    for (const action of [
      { kind: "review", recordId },
      { kind: "approve", recordId, fingerprint },
      { kind: "deny", recordId, fingerprint },
    ] as const) {
      const id = approvalCustomId.format(action);
      expect(id.length).toBeLessThanOrEqual(100);
      expect(approvalCustomId.parse(id)).toEqual(action);
      expect(approvalCustomId.retired(id)).toBe(false);
    }
    const [, , packed = ""] = approvalCustomId
      .format({ kind: "review", recordId })
      .split(":");
    for (const id of [
      // The old buttons, which approved without showing anything.
      `appr:a:${recordId}:1`,
      `appr:d:${recordId}:1`,
      // A decision without a fingerprint, or a review with one.
      `apprv2:a:${packed}`,
      `apprv2:r:${packed}:${packed}`,
      `apprv2:x:${packed}`,
      `apprv2:r:${packed.slice(1)}`,
      `apprv2:r:${"!".repeat(43)}`,
      // The same bytes spelled another way: the last character has spare bits.
      `apprv2:r:${packed.slice(0, -1)}${packed.endsWith("B") ? "C" : "B"}`,
      `apprv2:a:${packed}:${packed}:${packed}`,
      REPLY_ID,
    ])
      expect(approvalCustomId.parse(id), id).toBeNull();
    expect(approvalCustomId.retired(`appr:a:${recordId}:1`)).toBe(true);
    expect(() =>
      approvalCustomId.format({ kind: "review", recordId: "short" }),
    ).toThrow();
  });

  it("puts neutral Deny, Approve once and Show all on the public card", () => {
    const fingerprint = "f0".repeat(32);
    const labels = (rest: Parameters<typeof approvalButtons>[2]) =>
      approvalButtons(recordId, fingerprint, rest).flatMap(({ components }) =>
        components.map(({ label, style }) => [label, style]),
      );
    const decisions = [
      ["Deny", 2],
      ["Approve once", 2],
    ];
    expect(labels("show-all")).toEqual([...decisions, ["Show all", 2]]);
    expect(labels(null)).toEqual(decisions);
    expect(labels({ url: "https://fungi.test" })).toEqual([
      ...decisions,
      ["See everything in Fungi", 5],
    ]);
  });

  it("updates a card without buttons or mention expansion", () => {
    expect(
      updateMessageResponse("Approved by <@123>. Publishing now."),
    ).toEqual({
      type: 7,
      data: {
        content: "Approved by <@123>. Publishing now.",
        components: [],
        allowed_mentions: { parse: [] },
      },
    });
    expect(updateMessageResponse("a".repeat(2_001)).data.content).toHaveLength(
      2_000,
    );
  });

  it("posts approval components and a deduplication nonce with bot authorization", async () => {
    const sent: Request[] = [];
    const send: typeof fetch = (url, init) => {
      sent.push(new Request(url, init));
      return Promise.resolve(new Response(null, { status: 200 }));
    };
    const components = approvalButtons(recordId, "f0".repeat(32), "show-all");
    expect(
      await postChannelMessage(send, {
        channelId,
        botToken,
        content: "Approval requested",
        withReply: false,
        mentionUserId: null,
        components,
        nonce: recordId.slice(0, 25),
      }),
    ).toBe("delivered");
    const request = sent[0];
    expect(request?.url).toBe(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
    );
    expect(request?.headers.get("authorization") === `Bot ${botToken}`).toBe(
      true,
    );
    expect(await request?.json()).toEqual({
      content: "Approval requested",
      components,
      allowed_mentions: { parse: [], users: [] },
      nonce: recordId.slice(0, 25),
      enforce_nonce: true,
    });
  });
});

it.each([429, 503, "timeout"] as const)(
  "classifies Discord verification outage %s as retryable",
  async (failure) => {
    const send = vi.fn<typeof fetch>(() =>
      failure === "timeout"
        ? Promise.reject(
            new DOMException("The request timed out", "TimeoutError"),
          )
        : Promise.resolve(new Response(null, { status: failure })),
    );
    expect(
      await verifyDiscordApplication(send, {
        applicationId,
        publicKey: "ab".repeat(32),
        botToken: "fixture-token",
      }),
    ).toBe("provider_unavailable");
  },
);

it("proves a BYO token's app ID and signing key against Discord", async () => {
  const key = "ab".repeat(32);
  const send = vi.fn<typeof fetch>((_url, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bot fixture-token",
    );
    return Promise.resolve(
      Response.json({ id: applicationId, verify_key: key.toUpperCase() }),
    );
  });
  const input = { applicationId, publicKey: key, botToken: "fixture-token" };
  expect(await verifyDiscordApplication(send, input)).toBe("verified");
  expect(send.mock.calls[0]?.[0]).toBe(
    "https://discord.com/api/v10/applications/@me",
  );
  send.mockResolvedValueOnce(
    Response.json({ id: applicationId, verify_key: "cd".repeat(32) }),
  );
  expect(await verifyDiscordApplication(send, input)).toBe("invalid_input");
  send.mockResolvedValueOnce(
    Response.json({ id: "923456789012345678", verify_key: key }),
  );
  expect(await verifyDiscordApplication(send, input)).toBe("invalid_input");
  send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await verifyDiscordApplication(send, input)).toBe("invalid_input");
});

it("retains supplied text exactly through the existing nonce-backed message sender", async () => {
  const requests: Request[] = [];
  const send: typeof fetch = (resource, init) => {
    requests.push(new Request(resource, init));
    return Promise.resolve(new Response(null, { status: 200 }));
  };
  const supplied =
    "  Keep my spacing.\r\n\t**verbatim** <@123456789012345678> 🌱\n\n";
  expect(
    await postChannelMessage(send, {
      channelId,
      botToken,
      content: supplied,
      withReply: false,
      mentionUserId: null,
      nonce: "owner-given-text-1",
    }),
  ).toBe("delivered");
  expect(requests).toHaveLength(1);
  const request = requests[0];
  if (request === undefined) throw new Error("Message was not sent");
  const body = z
    .strictObject({
      content: z.string(),
      components: z.array(z.json()),
      allowed_mentions: z.strictObject({
        parse: z.array(z.string()),
        users: z.array(z.string()),
      }),
      nonce: z.string(),
      enforce_nonce: z.boolean(),
    })
    .parse(await request.json());
  expect(body).toEqual({
    content: supplied,
    components: [],
    allowed_mentions: { parse: [], users: [] },
    nonce: "owner-given-text-1",
    enforce_nonce: true,
  });
});

const earlierForumMessage = {
  id: "1234567890123456789",
  channel_id: "9234567890123456789",
  author: { id: "8234567890123456789" },
};

it.each([false, true])(
  "archives a forum post with explicit lock=%s and confirms the returned state",
  async (lock) => {
    const requests: Request[] = [];
    const threadId = "9234567890123456789";
    const send: typeof fetch = (resource, init) => {
      const request = new Request(resource, init);
      requests.push(request);
      if (new URL(request.url).pathname.endsWith("/messages"))
        return Promise.resolve(
          Response.json(
            new URL(request.url).searchParams.has("after")
              ? []
              : [earlierForumMessage],
          ),
        );
      return Promise.resolve(
        Response.json(
          request.method === "GET"
            ? {
                id: threadId,
                guild_id: guildId,
                parent_id: channelId,
                type: 11,
                thread_metadata: { archived: false, locked: false },
              }
            : {
                id: threadId,
                thread_metadata: { archived: true, locked: lock },
              },
        ),
      );
    };
    expect(
      await closeForumPost(send, {
        threadId,
        botToken,
        guildId,
        parentChannelId: channelId,
        requestedAt: Date.now(),
        attempt: 1,
        lock,
      }),
    ).toEqual({ status: "closed" });
    expect(requests).toHaveLength(4);
    const request = requests[3];
    if (request === undefined) throw new Error("Close was not sent");
    expect(request.url).toBe(
      "https://discord.com/api/v10/channels/9234567890123456789",
    );
    expect(request.method).toBe("PATCH");
    expect(await request.json()).toEqual({ archived: true, locked: lock });
  },
);

it("leaves a forum post open when Discord returns no readable latest message", async () => {
  const threadId = "9234567890123456789";
  const requests: Request[] = [];
  const send: typeof fetch = (resource, init) => {
    const request = new Request(resource, init);
    requests.push(request);
    // Discord returns an empty list without Read Message History permission.
    return Promise.resolve(
      new URL(request.url).pathname.endsWith("/messages")
        ? Response.json([])
        : Response.json({
            id: threadId,
            guild_id: guildId,
            parent_id: channelId,
            type: 11,
            thread_metadata: {
              archived: request.method === "PATCH",
              locked: false,
            },
          }),
    );
  };
  expect(
    await closeForumPost(send, {
      threadId,
      botToken,
      guildId,
      parentChannelId: channelId,
      requestedAt: Date.now(),
      attempt: 1,
    }),
  ).toEqual({
    status: "refused",
    error:
      "I couldn't read the post's latest message, so I left it open. Check the bot's Read Message History permission.",
  });
  expect(requests.filter((request) => request.method === "PATCH")).toEqual([]);
});

it("refuses a late close when this bot's newest message masks a person's reply after the order", async () => {
  const threadId = "9234567890123456789";
  const botUserId = "8234567890123456789";
  const requestedAt = 1700000000000;
  const message = (offset: number, authorId: string) => ({
    id: ((BigInt(requestedAt + offset) - 1420070400000n) << 22n).toString(),
    channel_id: threadId,
    author: { id: authorId },
  });
  // Retained from REVIEW-4040b: human after the order, then this bot.
  const history = [
    message(2_000, botUserId),
    message(1_000, "7234567890123456789"),
    message(-1_000, "7234567890123456789"),
  ];
  const requests: Request[] = [];
  const send: typeof fetch = (resource, init) => {
    const request = new Request(resource, init);
    requests.push(request);
    const url = new URL(request.url);
    if (url.pathname.endsWith("/messages")) {
      const after = url.searchParams.get("after");
      return Promise.resolve(
        Response.json(
          history
            .filter(
              (entry) => after === null || BigInt(entry.id) > BigInt(after),
            )
            .slice(0, Number(url.searchParams.get("limit"))),
        ),
      );
    }
    return Promise.resolve(
      Response.json({
        id: threadId,
        guild_id: guildId,
        parent_id: channelId,
        type: 11,
        thread_metadata: {
          archived: request.method === "PATCH",
          locked: false,
        },
      }),
    );
  };
  expect(
    await closeForumPost(send, {
      threadId,
      botToken,
      guildId,
      parentChannelId: channelId,
      requestedAt,
      attempt: 1,
      botUserId,
    }),
  ).toEqual({
    status: "refused",
    error: "Somebody wrote in the post after you asked, so I left it open.",
  });
  expect(requests.filter((request) => request.method === "PATCH")).toEqual([]);
  const afterPage = requests
    .map((request) => new URL(request.url))
    .find((url) => url.searchParams.has("after"));
  expect(afterPage?.searchParams.get("after")).toBe("1174109840998400000");
  expect(afterPage?.searchParams.get("limit")).toBe("100");
});

it.each([
  { known: true, count: 1 },
  { known: false, count: 1 },
  { known: true, count: 99 },
  { known: true, count: 100 },
])(
  "checks own-bot-only history with stored identity=$known and page size=$count",
  async ({ known, count }) => {
    const threadId = "9234567890123456789";
    const botUserId = "8234567890123456789";
    const requestedAt = Date.now();
    const requests: Request[] = [];
    const send: typeof fetch = (resource, init) => {
      const request = new Request(resource, init);
      requests.push(request);
      const url = new URL(request.url);
      const path = url.pathname;
      if (path.endsWith("/messages")) {
        const after = url.searchParams.get("after");
        const history = Array.from({ length: count }, (_, index) => ({
          id: (
            (BigInt(requestedAt + 1_000 + count - index) - 1420070400000n) <<
            22n
          ).toString(),
          channel_id: threadId,
          author: { id: botUserId, bot: true },
        }));
        return Promise.resolve(
          Response.json(
            history
              .filter(
                (entry) => after === null || BigInt(entry.id) > BigInt(after),
              )
              .slice(0, Number(url.searchParams.get("limit"))),
          ),
        );
      }
      if (path === "/api/v10/users/@me")
        return Promise.resolve(Response.json({ id: botUserId, bot: true }));
      return Promise.resolve(
        Response.json({
          id: threadId,
          guild_id: guildId,
          parent_id: channelId,
          type: 11,
          thread_metadata: {
            archived: request.method === "PATCH",
            locked: false,
          },
        }),
      );
    };
    expect(
      await closeForumPost(send, {
        threadId,
        botToken,
        guildId,
        parentChannelId: channelId,
        requestedAt,
        attempt: 1,
        botUserId: known ? botUserId : undefined,
      }),
    ).toEqual(
      count === 100
        ? {
            status: "refused",
            error:
              "Somebody wrote in the post after you asked, so I left it open.",
          }
        : { status: "closed" },
    );
    expect(
      requests.filter(
        (request) => new URL(request.url).pathname === "/api/v10/users/@me",
      ),
    ).toHaveLength(known ? 0 : 1);
    if (count === 100)
      expect(requests.filter((request) => request.method === "PATCH")).toEqual(
        [],
      );
    else
      expect(await requests.at(-1)?.json()).toEqual({
        archived: true,
        locked: false,
      });
  },
);

it("distinguishes a forbidden forum close from a retryable provider outage", async () => {
  const send = vi.fn<typeof fetch>((resource, init) => {
    const request = new Request(resource, init);
    if (new URL(request.url).pathname.endsWith("/messages"))
      return Promise.resolve(
        Response.json(
          new URL(request.url).searchParams.has("after")
            ? []
            : [earlierForumMessage],
        ),
      );
    return Promise.resolve(
      request.method === "GET"
        ? Response.json({
            id: "9234567890123456789",
            guild_id: guildId,
            parent_id: channelId,
            type: 11,
            thread_metadata: { archived: false, locked: false },
          })
        : new Response("omitted-provider-body", { status: 403 }),
    );
  });
  expect(
    await closeForumPost(send, {
      threadId: "9234567890123456789",
      botToken,
      guildId,
      parentChannelId: channelId,
      requestedAt: Date.now(),
      attempt: 1,
    }),
  ).toEqual({ status: "forbidden" });
  expect(send).toHaveBeenCalledTimes(4);
});

it("does not confirm an unlocked archive when Discord returns a locked post", async () => {
  const threadId = "9234567890123456789";
  const send: typeof fetch = (resource, init) => {
    const request = new Request(resource, init);
    if (new URL(request.url).pathname.endsWith("/messages"))
      return Promise.resolve(
        Response.json(
          new URL(request.url).searchParams.has("after")
            ? []
            : [earlierForumMessage],
        ),
      );
    return Promise.resolve(
      Response.json({
        id: threadId,
        guild_id: guildId,
        parent_id: channelId,
        type: 11,
        thread_metadata:
          request.method === "GET"
            ? { archived: false, locked: false }
            : { archived: true, locked: true },
      }),
    );
  };
  expect(
    await closeForumPost(send, {
      threadId,
      botToken,
      guildId,
      parentChannelId: channelId,
      requestedAt: Date.now(),
      attempt: 1,
    }),
  ).toEqual({ status: "retry" });
});

describe("Discord write target metadata", () => {
  const threadId = "9234567890123456789";
  const target = {
    botToken,
    guildId,
    parentChannelId: channelId,
    threadId,
    forum: true,
  };
  const thread = {
    id: threadId,
    guild_id: guildId,
    parent_id: channelId,
    type: 11,
    thread_metadata: { archived: false, locked: false },
  };

  it("uses one metadata-only GET, not a second message reader", async () => {
    const requests: Request[] = [];
    const send: typeof fetch = (resource, init) => {
      requests.push(new Request(resource, init));
      return Promise.resolve(
        Response.json({
          ...thread,
          name: "display only",
          extra_provider_field: true,
        }),
      );
    };
    expect(await checkDiscordWriteThread(send, target)).toBe("open");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(
      "https://discord.com/api/v10/channels/" + threadId,
    );
    expect(requests[0]?.headers.get("authorization")).toBe("Bot " + botToken);
  });

  it.each([
    [{ archived: false, locked: false }, "open"],
    [{ archived: true, locked: false }, "archived"],
    [{ archived: false, locked: true }, "archived"],
    [{ archived: true, locked: true }, "closed"],
  ] as const)(
    "keeps archive/lock state explicit: %j -> %s",
    async (state, expected) => {
      const send: typeof fetch = () =>
        Promise.resolve(Response.json({ ...thread, thread_metadata: state }));
      expect(await checkDiscordWriteThread(send, target)).toBe(expected);
    },
  );

  it.each([
    { id: "8234567890123456789" },
    { guild_id: "8234567890123456789" },
    { parent_id: "8234567890123456789" },
    { type: 12 },
    { type: 10 },
  ])(
    "refuses an unmatched, private or non-forum thread: %j",
    async (change) => {
      const send: typeof fetch = () =>
        Promise.resolve(Response.json({ ...thread, ...change }));
      expect(await checkDiscordWriteThread(send, target)).toBe("gone");
    },
  );

  it("accepts a public announcement thread only under a non-forum parent", async () => {
    const send: typeof fetch = () =>
      Promise.resolve(Response.json({ ...thread, type: 10 }));
    expect(
      await checkDiscordWriteThread(send, { ...target, forum: false }),
    ).toBe("open");
  });

  it.each([
    [401, "gone"],
    [403, "gone"],
    [404, "gone"],
    [429, "retry"],
    [503, "retry"],
  ] as const)(
    "keeps unavailable and inaccessible metadata distinct: %s -> %s",
    async (status, expected) => {
      const send: typeof fetch = () =>
        Promise.resolve(new Response("omitted-provider-body", { status }));
      expect(await checkDiscordWriteThread(send, target)).toBe(expected);
    },
  );

  it("leaves an undecodable provider response retryable without exposing its body", async () => {
    const send: typeof fetch = () => Promise.resolve(new Response("not-json"));
    expect(await checkDiscordWriteThread(send, target)).toBe("retry");
  });

  it("does not infer an open thread from missing provider state", async () => {
    const send: typeof fetch = () =>
      Promise.resolve(Response.json({ id: threadId }));
    expect(await checkDiscordWriteThread(send, target)).toBe("gone");
  });
});
