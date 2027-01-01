import { describe, expect, it } from "vitest";
import {
  followEventId,
  asksTheBot,
  mentionsTheBot,
  followMessageSchema,
  followReceiptSchema,
} from "../../src/channels/discord-follow.js";

const message = {
  applicationId: "123456789012345678",
  guildId: "223456789012345678",
  parentChannelId: "323456789012345678",
  threadId: null,
  messageId: "423456789012345678",
  authorId: "523456789012345678",
  receivedAt: 1000,
  text: "synthetic report",
};
describe("Discord follow wire", () => {
  it("keeps the canonical envelope and stable application/message identity", () => {
    expect(followMessageSchema.parse(message)).toEqual(message);
    expect(followEventId(message)).toBe(
      "123456789012345678:423456789012345678",
    );
    expect(
      followMessageSchema.safeParse({
        ...message,
        botToken: "fixture-not-a-credential",
      }).success,
    ).toBe(false);
    expect(
      followMessageSchema.safeParse({ ...message, threadId: "not-a-snowflake" })
        .success,
    ).toBe(false);
  });
  it("accepts only durable decisions in the shared receipt union", () => {
    for (const receipt of [
      { kind: "accepted" },
      { kind: "duplicate" },
      { kind: "refused", reason: "paused" },
    ])
      expect(followReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(followReceiptSchema.safeParse({ kind: "queued" }).success).toBe(
      false,
    );
  });
});

const botId = "623456789012345678";
const other = "523456789012345679";
it.each([
  ["how do I retry?", [], false, undefined, false],
  ["どうすれば？", [], false, undefined, false],
  ["thanks, that worked", [], false, undefined, false],
  ["https://example.test/a?b=1", [], false, undefined, false],
  ["look at this", [botId], false, undefined, true],
  ["still broken", [], true, botId, true],
  ["did it work?", [], true, other, false],
  ["did it work?", [], true, undefined, false],
  ["your view", [botId], true, other, true],
] as const)(
  "tells without a model whether %j asks the bot",
  (text, mentioned, isReply, repliesTo, expected) => {
    expect(
      asksTheBot({
        text,
        botId,
        mentioned,
        mentionedRoles: [],
        botRoleId: null,
        isReply,
        repliesTo,
      }),
    ).toBe(expected);
  },
);

it.each([
  [[], ["713456789012345678"], "713456789012345678", true],
  [[], ["723456789012345678"], "713456789012345678", false],
  [[], ["223456789012345678"], "713456789012345678", false],
  [[], ["713456789012345678"], null, false],
  [[botId], [], null, true],
] as const)(
  "standalone host uses only the own user or verified bot role (%j, %j)",
  (mentioned, mentionedRoles, botRoleId, expected) => {
    const mention = { botId, mentioned, mentionedRoles, botRoleId };
    expect(mentionsTheBot(mention)).toBe(expected);
    expect(asksTheBot({ ...mention, text: "synthetic", isReply: false })).toBe(
      expected,
    );
  },
);
