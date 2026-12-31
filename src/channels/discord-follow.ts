import { z } from "zod";

import { discordSnowflakeSchema } from "./binding.js";

const maxMessageChars = 4_000;

/** Host-derived routing facts, never authority from Discord message content. */
export const followMessageSchema = z.strictObject({
  applicationId: discordSnowflakeSchema,
  guildId: discordSnowflakeSchema,
  parentChannelId: discordSnowflakeSchema,
  threadId: discordSnowflakeSchema.nullable(),
  messageId: discordSnowflakeSchema,
  /** A verified post under a forum/media parent, not an optional text-channel thread. */
  forumPost: z.literal(true).optional(),
  authorId: discordSnowflakeSchema,
  displayName: z.string().max(256).optional(),
  receivedAt: z.number().int().nonnegative(),
  text: z.string().max(maxMessageChars),
  /** A question, a mention of the bot or a reply to it; decided without a model. */
  addressed: z.boolean().optional(),
});
export type FollowMessage = z.infer<typeof followMessageSchema>;

/** Receipt means a durable intake decision, not exactly-once external effects. */
export const followReceiptSchema = z.union([
  z.strictObject({ kind: z.enum(["accepted", "duplicate"]) }),
  z.strictObject({
    kind: z.literal("refused"),
    reason: z.string().min(1).max(256),
  }),
]);
export type FollowReceipt = z.infer<typeof followReceiptSchema>;

/** One source-event identity across transport, admission and output. */
export function followEventId(
  message: Pick<FollowMessage, "applicationId" | "messageId">,
): string {
  return message.applicationId + ":" + message.messageId;
}

/**
 * Whether a message asks the bot, decided from its own facts and never by a
 * model: it mentions the bot, replies to the bot, or has a question mark. A
 * reply to somebody else is theirs unless it mentions the bot.
 */
export function asksTheBot(
  input: Readonly<{
    text: string;
    botId: string;
    mentioned: readonly string[];
    isReply: boolean;
    /** Who wrote the replied-to message, when Discord said. */
    repliesTo?: string | undefined;
  }>,
): boolean {
  if (input.mentioned.includes(input.botId) || input.repliesTo === input.botId)
    return true;
  if (input.isReply) return false;
  // A question mark inside a web address asks nothing.
  return /[?？]/u.test(input.text.replace(/https?:\/\/\S+/gu, ""));
}

/** Title and tag names are outside text, subject to the same intake/secret checks. */
export function forumPostText(
  content: string,
  title: string,
  tags: readonly string[],
): string {
  return [
    "Post title: " + title,
    ...(tags.length ? ["Post tags: " + tags.join(", ")] : []),
    content,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, maxMessageChars)
    .toWellFormed();
}
