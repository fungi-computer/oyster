import type { ModelFailure } from "@fungi.computer/mule/effect";
import { fungiConnectionSentence } from "@fungi.computer/mule/model-failure";
import type { SessionMessage } from "@fungi.computer/session-wire";
import { Base64Url, Hex } from "effect/encoding";
import * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { z } from "zod";
import { reportCatchFailure } from "@fungi.computer/agar/host-contract";

import { discordSnowflakeSchema } from "./binding.js";
import { createDiscordInputSchema } from "./discord-binding.js";

/**
 * Discord's HTTP interactions, as one Agent channel needs them: verify the
 * Ed25519 signature of a request, decode only the fields we use, and build
 * the few responses and follow-ups we send. No Gateway and no Message Content
 * intent: members reach the Agent through the `/ask` command and a Reply
 * button that opens a modal.
 */

/** The one command; an owner registers it in each bound guild. */
export const ASK_COMMAND = "ask";
/** The one option of `/ask`. */
export const ASK_OPTION = "question";
/** The Reply button and its modal share one custom id. */
export const REPLY_ID = "reply";
/** The modal's single text input. */
export const REPLY_TEXT_ID = "text";
/** Discord rejects a message over 2,000 characters. */
export const DISCORD_MESSAGE_LIMIT = 2_000;
/** The longest question or reply Discord lets a member type here. */
export const DISCORD_ASK_LIMIT = 1_000;
/** Discord API version the follow-up and registration calls pin. */
const DISCORD_API = "https://discord.com/api/v10";

/** One settlement read waits at most this long (Shiitake allows 30 s). */
export const DISCORD_SETTLEMENT_WAIT_MS = 8_000;

/** One verified question, as the public edge hands it to the Agent. */
export type DiscordAsk = Readonly<{
  interactionId: string;
  applicationId: string;
  /** Credential for the follow-up webhook; never stored. */
  interactionToken: string;
  guildId: string;
  channelId: string;
  userId: string;
  text: string;
  /** What the member goes by, if Discord said; never their id. */
  displayName?: string | undefined;
  /** The member's own words, quoted above the answer of a modal reply. */
  echo?: string | undefined;
}>;

/**
 * What a member goes by: their nickname in the server, else their display
 * name, else `@username`. Absent when Discord sent none of them.
 */
export function discordDisplayName(
  who: Readonly<{
    member?: z.infer<typeof memberSchema> | undefined;
    user?: z.infer<typeof userSchema> | undefined;
  }>,
): string | undefined {
  const user = who.member?.user ?? who.user;
  const name =
    [who.member?.nick, user?.global_name]
      .map((candidate) => candidate?.trim())
      .find((candidate) => candidate !== undefined && candidate !== "") ??
    (user?.username?.trim() ? `@${user.username.trim()}` : undefined);
  return name?.slice(0, 80);
}

/** What a member is told when intake says no. */
export const discordDenial = {
  unmapped: "This Agent is not available right now.",
  suspended: "This Agent is switched off here. Ask its owner.",
  banned: "You cannot ask this Agent anything.",
  too_long: "That message is too long. Keep it under 1,000 characters.",
  party_daily_limit:
    "You've asked this Agent as much as one person can in 24 hours. You can ask again as your earlier questions pass 24 hours old.",
  new_party_limit:
    "Too many new people are asking this Agent at once. Try again later.",
  rate_limited:
    "Too many new people are asking this Agent at once. Try again later.",
  event_conflict: "That message could not be accepted.",
} as const;

/** How far a request's signed timestamp may sit from now, in seconds. */
const SIGNATURE_MAX_SKEW_SECONDS = 300;

const optionSchema = z.object({
  name: z.string(),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
const userSchema = z.object({
  id: discordSnowflakeSchema,
  username: z.string().nullish(),
  global_name: z.string().nullish(),
});
const memberSchema = z.object({
  user: userSchema,
  /** The member's nickname in this server. */
  nick: z.string().nullish(),
});
const placeFields = {
  id: discordSnowflakeSchema,
  application_id: discordSnowflakeSchema,
  token: z.string().min(1).max(512),
  guild_id: discordSnowflakeSchema.optional(),
  channel_id: discordSnowflakeSchema.optional(),
  member: memberSchema.optional(),
  user: userSchema.optional(),
};

/** The interaction types we answer; any other type fails to decode. */
export const interactionSchema = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal(1),
      id: discordSnowflakeSchema,
      application_id: discordSnowflakeSchema,
    }),
    z.object({
      ...placeFields,
      type: z.literal(2),
      data: z.object({
        name: z.string(),
        options: z.array(optionSchema).optional(),
      }),
    }),
    z.object({
      ...placeFields,
      type: z.literal(3),
      data: z.object({ custom_id: z.string() }),
      /** The message the pressed button is on. */
      message: z.object({ flags: z.number().int().nullish() }).optional(),
    }),
    z.object({
      ...placeFields,
      type: z.literal(5),
      data: z.object({
        custom_id: z.string(),
        components: z.array(
          z.object({
            components: z.array(
              z.object({ custom_id: z.string(), value: z.string() }),
            ),
          }),
        ),
      }),
    }),
  ]),
);

/** Why a request's signature was refused. */
export type SignatureRefusal = "missing" | "malformed" | "stale" | "invalid";

function bytesOf(hex: string): Uint8Array<ArrayBuffer> | null {
  const decoded = Hex.decode(hex);
  return Result.isSuccess(decoded) ? new Uint8Array(decoded.success) : null;
}

/**
 * Verify Discord's Ed25519 signature over `timestamp + body` with WebCrypto.
 * The timestamp is also bounded, so a captured request cannot be replayed
 * later.
 */
export async function verifyDiscordRequest(
  input: Readonly<{
    publicKey: string;
    signature: string | undefined;
    timestamp: string | undefined;
    body: string;
    nowSeconds: number;
  }>,
): Promise<"verified" | SignatureRefusal> {
  if (input.signature === undefined || input.timestamp === undefined)
    return "missing";
  const signature = bytesOf(input.signature);
  const publicKey = bytesOf(input.publicKey);
  const signedAt = Number(input.timestamp);
  if (signature === null || publicKey === null || !Number.isFinite(signedAt))
    return "malformed";
  if (Math.abs(input.nowSeconds - signedAt) > SIGNATURE_MAX_SKEW_SECONDS)
    return "stale";
  const key = await crypto.subtle.importKey(
    "raw",
    publicKey,
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "Ed25519",
    key,
    signature,
    new TextEncoder().encode(input.timestamp + input.body),
  );
  return valid ? "verified" : "invalid";
}

/** The decoded, signed interaction types supported by this edge. */
export type DiscordInteraction = z.infer<typeof interactionSchema>;

/** Admission completes before any command or component can run. */
export type DiscordAdmission =
  | Readonly<{ kind: "ignored" }>
  | Readonly<{ kind: "pong" }>
  | Readonly<{
      kind: "refused";
      status: 400 | 401 | 413;
      reason:
        | "too_large"
        | "invalid_interaction"
        | "wrong_application"
        | SignatureRefusal;
    }>
  | Readonly<{ kind: "ephemeral"; text: string }>
  | Readonly<{
      kind: "admitted";
      interaction: Exclude<DiscordInteraction, { type: 1 }>;
      userId: string;
      guildId: string;
      channelId: string;
    }>;

const decodeInteractionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
);

/** Verify the raw body before decoding, then admit only the configured place. */
export async function admitDiscordInteraction(
  input: Readonly<{
    publicKey: string;
    applicationId: string;
    headers: Headers;
    body: string;
    nowSeconds: number;
    /** Signature-verified identity; a refusal is silent, before place or command handling. */
    personAllowed: (
      interaction: Exclude<DiscordInteraction, { type: 1 }>,
      userId: string,
    ) => boolean | Promise<boolean>;
    place: (guildId: string, channelId: string) => boolean | Promise<boolean>;
  }>,
): Promise<DiscordAdmission> {
  if (input.body.length > 100_000)
    return { kind: "refused", status: 413, reason: "too_large" };
  const signature = await verifyDiscordRequest({
    publicKey: input.publicKey,
    signature: input.headers.get("x-signature-ed25519") ?? undefined,
    timestamp: input.headers.get("x-signature-timestamp") ?? undefined,
    body: input.body,
    nowSeconds: input.nowSeconds,
  });
  if (signature !== "verified")
    return { kind: "refused", status: 401, reason: signature };
  const decoded = interactionSchema.safeParse(
    Option.getOrUndefined(decodeInteractionJson(input.body)),
  );
  if (!decoded.success)
    return { kind: "refused", status: 400, reason: "invalid_interaction" };
  const interaction = decoded.data;
  if (interaction.type === 1) return { kind: "pong" };
  if (interaction.application_id !== input.applicationId)
    return { kind: "refused", status: 400, reason: "wrong_application" };
  const userId = interaction.member?.user.id ?? interaction.user?.id;
  if (userId !== undefined && !(await input.personAllowed(interaction, userId)))
    return { kind: "ignored" };
  const { guild_id: guildId, channel_id: channelId } = interaction;
  if (guildId === undefined || channelId === undefined || userId === undefined)
    return {
      kind: "ephemeral",
      text: "Ask in a server channel, not in a direct message.",
    };
  if (!(await input.place(guildId, channelId)))
    return {
      kind: "ephemeral",
      text: "This channel is not set up for this Agent.",
    };
  return { kind: "admitted", interaction, userId, guildId, channelId };
}

/**
 * What one approval button asks for; identity always comes from the signature.
 * Only a button on the private review can decide, and it carries the
 * fingerprint of exactly what that review showed.
 */
export type DiscordApprovalAction =
  | Readonly<{ kind: "review"; recordId: string }>
  | Readonly<{
      kind: "approve" | "deny";
      recordId: string;
      fingerprint: string;
    }>;

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
/** A 32-byte digest as 43 characters: two of them fit Discord's 100. */
const packedDigest = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/u)
  .transform((value, context) => {
    const bytes = Base64Url.decode(value);
    if (Result.isSuccess(bytes)) {
      const hex = Hex.encode(bytes.success);
      // Only the one canonical spelling names a digest.
      if (packDigest(hex) === value) return hex;
    }
    context.addIssue({ code: "custom", message: "Not a digest" });
    return z.NEVER;
  });
function packDigest(hex: string): string {
  return Base64Url.encode(Result.getOrThrow(Hex.decode(digest.parse(hex))));
}
const approvalIdSchema = z
  .string()
  .max(100)
  .regex(/^apprv2:(?:r:[^:]+|[ad]:[^:]+:[^:]+)$/u)
  .transform((value) => value.split(":").slice(1))
  .pipe(
    z.union([
      z
        .tuple([z.literal("r"), packedDigest])
        .transform(([, recordId]) => ({ kind: "review" as const, recordId })),
      z
        .tuple([z.enum(["a", "d"]), packedDigest, packedDigest])
        .transform(([kind, recordId, fingerprint]) => ({
          kind: kind === "a" ? ("approve" as const) : ("deny" as const),
          recordId,
          fingerprint,
        })),
    ]),
  );

/** Discord custom ids contain routing data, never authority or user identity. */
export const approvalCustomId = {
  format(action: DiscordApprovalAction): string {
    return action.kind === "review"
      ? `apprv2:r:${packDigest(action.recordId)}`
      : `apprv2:${action.kind === "approve" ? "a" : "d"}:${packDigest(action.recordId)}:${packDigest(action.fingerprint)}`;
  },
  parse(value: string): DiscordApprovalAction | null {
    const parsed = approvalIdSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  },
  /** A button from before fingerprints: it does not say which request it was for. */
  retired(value: string): boolean {
    return /^appr:[ad]:/u.test(value);
  },
};

/** One row of Discord buttons; no button is ever drawn as the recommended one. */
export type DiscordButtonRow = Readonly<{
  type: 1;
  components: readonly (
    | Readonly<{ type: 2; style: 2; label: string; custom_id: string }>
    | Readonly<{ type: 2; style: 5; label: string; url: string }>
  )[];
}>;

/**
 * Deny and Approve once, carrying the fingerprint of the request on this
 * message, then the way to the rest: `Show all` on the public card, a link to
 * Fungi on a private message that had to cut the request.
 */
export function approvalButtons(
  recordId: string,
  fingerprint: string,
  rest: "show-all" | Readonly<{ url: string }> | null,
): readonly DiscordButtonRow[] {
  const button = (label: string, action: DiscordApprovalAction) =>
    ({
      type: 2,
      style: 2,
      label,
      custom_id: approvalCustomId.format(action),
    }) as const;
  const decisions = [
    button("Deny", { kind: "deny", recordId, fingerprint }),
    button("Approve once", { kind: "approve", recordId, fingerprint }),
  ];
  if (rest === null) return [{ type: 1, components: decisions }];
  return [
    {
      type: 1,
      components: [
        ...decisions,
        rest === "show-all"
          ? button("Show all", { kind: "review", recordId })
          : {
              type: 2,
              style: 5,
              label: "See everything in Fungi",
              url: rest.url,
            },
      ],
    },
  ];
}

/** Replace a clicked card and remove its now-spent buttons. */
export function updateMessageResponse(content: string) {
  return {
    type: 7,
    data: {
      content: content.slice(0, DISCORD_MESSAGE_LIMIT),
      components: [],
      allowed_mentions: { parse: [] },
    },
  } as const;
}

/** Interaction callback types we send. */
const CALLBACK = { pong: 1, message: 4, deferred: 5, modal: 9 } as const;
/** Message flag: only the member who triggered the interaction sees it. */
const EPHEMERAL = 64;

/** The answer to Discord's endpoint check. */
export const pongResponse = { type: CALLBACK.pong } as const;
/** Tell the member the Agent is working; the answer follows by webhook. */
export const deferredResponse = { type: CALLBACK.deferred } as const;

/** Whether a pressed button sits on a message only that member sees. */
export function isPrivateMessage(
  interaction: Extract<DiscordInteraction, { type: 3 }>,
): boolean {
  return ((interaction.message?.flags ?? 0) & EPHEMERAL) !== 0;
}

/** A one-off notice only the member sees, such as a refusal. */
export function ephemeralResponse(content: string) {
  return {
    type: CALLBACK.message,
    data: {
      content: content.slice(0, DISCORD_MESSAGE_LIMIT),
      flags: EPHEMERAL,
      allowed_mentions: { parse: [] },
    },
  } as const;
}

/** The modal a Reply button opens: one paragraph input. */
export const replyModalResponse = {
  type: CALLBACK.modal,
  data: {
    custom_id: REPLY_ID,
    title: "Reply",
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: REPLY_TEXT_ID,
            label: "Your reply",
            style: 2,
            min_length: 1,
            max_length: DISCORD_ASK_LIMIT,
            required: true,
          },
        ],
      },
    ],
  },
} as const;

/** The Reply button attached to every Agent answer. */
const replyRow = [
  {
    type: 1,
    components: [{ type: 2, style: 2, label: "Reply", custom_id: REPLY_ID }],
  },
] as const;

/** Most messages one answer may fill; past it the last one says the rest is cut. */
const DISCORD_MAX_PARTS = 10;
const CONTINUES = "\n\n… (the rest of this answer is too long for Discord)";

/**
 * Split an answer into messages Discord accepts, in order, losing nothing but
 * the whitespace at each cut. A cut prefers a blank line, then a line, then a
 * space, and only then falls inside a word. An answer past ten messages ends
 * with a notice that the rest is cut.
 */
export function splitDiscordMessage(
  text: string,
  limit: number = DISCORD_MESSAGE_LIMIT,
): readonly string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const room =
      parts.length === DISCORD_MAX_PARTS - 1 ? limit - CONTINUES.length : limit;
    const window = rest.slice(0, room);
    const floor = Math.floor(room * 0.5);
    const cut = [
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n"),
      window.lastIndexOf(" "),
    ].find((at) => at >= floor);
    if (parts.length === DISCORD_MAX_PARTS - 1) {
      parts.push(`${window.trimEnd()}${CONTINUES}`);
      return parts;
    }
    const end = cut ?? room;
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  parts.push(rest);
  return parts;
}

/** The body of a follow-up message; its content is already within Discord's bound. */
function followUpBody(content: string, withReply: boolean) {
  return {
    content,
    // Model text never pings anyone.
    allowed_mentions: { parse: [] },
    components: withReply ? replyRow : [],
  } as const;
}

/** Quote a member's modal reply so the thread reads in order. */
export function quoted(text: string): string {
  return text
    .slice(0, 300)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Fill the deferred message with the Agent's answer. The interaction token is
 * the credential: no bot token is involved.
 */
export async function patchOriginal(
  send: typeof fetch,
  input: Readonly<{
    applicationId: string;
    interactionToken: string;
    content: string;
    withReply: boolean;
  }>,
): Promise<"delivered" | "gone" | "retry"> {
  const response = await send(
    `${DISCORD_API}/webhooks/${input.applicationId}/${input.interactionToken}/messages/@original`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(followUpBody(input.content, input.withReply)),
      signal: AbortSignal.timeout(15_000),
    },
  );
  await response.body?.cancel();
  // Discord answers 401, 403 or 404 for a token that lapsed or never was.
  if (response.ok) return "delivered";
  return [401, 403, 404].includes(response.status) ? "gone" : "retry";
}

/**
 * Send one more message under the same interaction, after the original. The
 * interaction token is the credential here too.
 */
export async function postFollowUp(
  send: typeof fetch,
  input: Readonly<{
    applicationId: string;
    interactionToken: string;
    content: string;
    withReply: boolean;
  }>,
): Promise<"delivered" | "gone" | "retry"> {
  const response = await send(
    `${DISCORD_API}/webhooks/${input.applicationId}/${input.interactionToken}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(followUpBody(input.content, input.withReply)),
      signal: AbortSignal.timeout(15_000),
    },
  );
  await response.body?.cancel();
  if (response.ok) return "delivered";
  return [401, 403, 404].includes(response.status) ? "gone" : "retry";
}

/** What a member is told on the original message when an answer will take longer. */
export const STILL_WORKING_TEXT =
  "Still working on this. I will post the answer in this channel when it is ready.";

/**
 * Post a normal channel message as the owner's bot, for an answer that
 * outlived its interaction token. The bot token is the credential and never
 * leaves the host call; the member is mentioned so they are told it arrived.
 */
export async function postChannelMessage(
  send: typeof fetch,
  input: Readonly<{
    channelId: string;
    botToken: string;
    content: string;
    withReply: boolean;
    /** Explicit card components replace the ordinary Reply button. */
    components?: readonly DiscordButtonRow[];
    /** The provider message this answer replies to, without pinging its author. */
    replyTo?: string;
    /** Discord deduplicates messages carrying this nonce. */
    nonce?: string;
    /** Mention this member, and only them. */
    mentionUserId: string | null;
  }>,
): Promise<"delivered" | "gone" | "retry"> {
  const response = await send(
    `${DISCORD_API}/channels/${input.channelId}/messages`,
    {
      method: "POST",
      headers: {
        authorization: `Bot ${input.botToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...followUpBody(input.content, input.withReply),
        components: input.components ?? (input.withReply ? replyRow : []),
        nonce: input.nonce,
        enforce_nonce: input.nonce === undefined ? undefined : true,
        ...(input.replyTo !== undefined && {
          message_reference: {
            message_id: input.replyTo,
            fail_if_not_exists: true,
          },
        }),
        allowed_mentions: {
          parse: [],
          users: input.mentionUserId === null ? [] : [input.mentionUserId],
          ...(input.replyTo !== undefined && { replied_user: false }),
        },
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  await response.body?.cancel();
  // 401, 403 and 404: the bot is not allowed in that channel, or it is gone.
  if (response.ok) return "delivered";
  return [401, 403, 404].includes(response.status) ? "gone" : "retry";
}

/**
 * Verify an existing reply thread under the followed channel. Never create one.
 */
async function checkReplyThread(
  send: typeof fetch,
  input: Readonly<{
    parentChannelId: string;
    sourceMessageId: string;
    threadId: string;
    forumPost?: boolean;
    botToken: string;
  }>,
): Promise<"ready" | "gone" | "retry" | "closed"> {
  const headers = {
    authorization: `Bot ${input.botToken}`,
    "content-type": "application/json",
  };
  const found = await send(`${DISCORD_API}/channels/${input.threadId}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (found.ok) {
    const channel = z
      .object({
        parent_id: z.string().nullish(),
        thread_metadata: z
          .object({ archived: z.boolean(), locked: z.boolean().optional() })
          .optional(),
      })
      .safeParse(await found.json());
    if (
      input.forumPost &&
      channel.success &&
      (channel.data.thread_metadata?.archived === true ||
        channel.data.thread_metadata?.locked === true)
    )
      return "closed";
    return channel.success && channel.data.parent_id === input.parentChannelId
      ? "ready"
      : "gone";
  }
  await found.body?.cancel();
  return [401, 403, 404].includes(found.status) ? "gone" : "retry";
}

/** The reply's Discord id, once the post answered with one. */
type CreatedReply = { messageId: string | null };

/**
 * One followed reply into its thread, and what is certain afterwards. Only a
 * post Discord may still have taken is "unclear".
 */
export async function postFollowedReply(
  send: typeof fetch,
  input: Readonly<{
    parentChannelId: string;
    sourceMessageId: string;
    threadId: string;
    forumPost?: boolean;
    content: string;
    nonce: string;
    botToken: string;
    /** Fresh host authority, checked after provider reads and before posting. */
    maySend: () => boolean;
  }>,
): Promise<
  | Readonly<{ messageId: string | null }>
  | "unclear"
  | "gone"
  | "not_permitted"
  | "post_closed"
  | "rate_limited"
  | "unreachable"
  | "rejected"
> {
  let status = 0;
  const created: CreatedReply = { messageId: null };
  const watched: typeof fetch = async (url, init) => {
    if (init?.method === "POST" && !input.maySend())
      return new Response(null, { status: 404 });
    const response = await send(url, init);
    status = response.status;
    if (init?.method !== "POST" || !response.ok) return response;
    // Read whole: the caller cancels the body without looking for the id.
    const body = await response.text();
    created.messageId = createdMessageId(body);
    return new Response(body === "" ? null : body, response);
  };
  const refusal = () => {
    if (status === 401 || status === 403) return "not_permitted";
    return status === 429 ? "rate_limited" : null;
  };
  try {
    if (!input.maySend()) return "gone";
    const thread =
      input.threadId === input.parentChannelId
        ? "ready"
        : await checkReplyThread(watched, input);
    if (thread === "closed") return "post_closed";
    if (thread !== "ready")
      return refusal() ?? (thread === "gone" ? "gone" : "unreachable");
  } catch (cause) {
    reportCatchFailure("discord-follow.open-thread", cause);
    return "unreachable";
  }
  // A post that throws may have arrived: the caller treats it as unclear.
  status = 0;
  created.messageId = null;
  if (!input.maySend()) return "gone";
  try {
    const sent = await postChannelMessage(watched, {
      channelId: input.threadId,
      botToken: input.botToken,
      content: input.content,
      nonce: input.nonce,
      withReply: false,
      ...(!input.forumPost && { replyTo: input.sourceMessageId }),
      mentionUserId: null,
    });
    if (sent === "delivered") return { messageId: created.messageId };
  } catch (cause) {
    reportCatchFailure("discord-follow.post", cause);
    return "unclear";
  }
  if (status === 404) return "gone";
  return refusal() ?? (status >= 400 && status < 500 ? "rejected" : "unclear");
}

const createdSchema = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String }),
);

/** The id Discord gave a new message; its absence never undoes the delivery. */
function createdMessageId(body: string): string | null {
  const created = Schema.decodeUnknownOption(createdSchema)(body);
  return created._tag === "None" ? null : created.value.id;
}

const threadPageSchema = z.array(
  z.object({
    id: z.string(),
    content: z.string(),
    author: z.object({ id: z.string() }),
    message_reference: z.object({ message_id: z.string() }).optional(),
  }),
);
const threadPageSize = 100;

/**
 * Whether the thread already holds this bot's reply. It only reads. "absent"
 * is said only when the bot is shown to read history there: without that
 * permission Discord answers with an empty list, not a refusal.
 */
export async function findPostedReply(
  send: typeof fetch,
  input: Readonly<{
    parentChannelId: string;
    sourceMessageId: string;
    threadId: string;
    botUserId: string;
    content: string;
    botToken: string;
    /** Replies already counted for other cases. */
    ignore: readonly string[];
  }>,
): Promise<
  | Readonly<{ messageId: string }>
  | "absent"
  | "gone"
  | "read_not_permitted"
  | "unreadable"
> {
  const read = (path: string) =>
    send(`${DISCORD_API}/channels/${path}`, {
      headers: { authorization: `Bot ${input.botToken}` },
      signal: AbortSignal.timeout(15_000),
    });
  const failed = (status: number) =>
    status === 403 ? "read_not_permitted" : "unreadable";
  try {
    // Reading one message is refused outright without history permission.
    const home =
      input.threadId === input.sourceMessageId
        ? input.parentChannelId
        : input.threadId;
    const source = await read(`${home}/messages/${input.sourceMessageId}`);
    await source.body?.cancel();
    if (source.status === 404) return "gone";
    if (!source.ok) return failed(source.status);
    // A reply can only follow the message it answers.
    const after = (limit: number, id: string) =>
      read(`${input.threadId}/messages?limit=${String(limit)}&after=${id}`);
    const page = await after(threadPageSize, input.sourceMessageId);
    if (!page.ok) {
      await page.body?.cancel();
      // No thread means nothing was ever posted in it.
      return page.status === 404 ? "absent" : failed(page.status);
    }
    const messages = threadPageSchema.parse(await page.json());
    const { content } = followUpBody(input.content, false);
    const own = messages.find(
      (message) =>
        message.author.id === input.botUserId &&
        // Discord normalizes outer whitespace, also on each split part.
        message.content.trim() === content.trim() &&
        (input.threadId !== input.parentChannelId ||
          message.message_reference?.message_id === input.sourceMessageId) &&
        !input.ignore.includes(message.id),
    );
    if (own !== undefined) return { messageId: own.id };
    if (messages.length < threadPageSize) return "absent";
    // A full page: only a message beyond it leaves the answer unknown.
    const newest = messages
      .map((message) => BigInt(message.id))
      .reduce((high, id) => (id > high ? id : high));
    const further = await after(1, String(newest));
    if (!further.ok) {
      await further.body?.cancel();
      return failed(further.status);
    }
    return threadPageSchema.parse(await further.json()).length === 0
      ? "absent"
      : "unreadable";
  } catch (cause) {
    reportCatchFailure("discord-follow.find-reply", cause);
    return "unreadable";
  }
}

const namedSchema = z.object({ name: z.string() });
const writtenSchema = z.object({
  content: z.string(),
  author: z.object({
    username: z.string(),
    global_name: z.string().nullable().optional(),
  }),
});

/**
 * The names of the server and channel a followed message is in, and the
 * message itself when asked. It only reads; what cannot be read is left out.
 */
export async function readFollowedPlace(
  send: typeof fetch,
  input: Readonly<{
    guildId: string;
    parentChannelId: string;
    sourceMessageId: string;
    threadId: string;
    forumPost?: boolean;
    botToken: string;
    withMessage: boolean;
  }>,
): Promise<
  Readonly<{
    guild?: string;
    channel?: string;
    message?: Readonly<{ name: string; words: string }>;
  }>
> {
  const read = async <T>(path: string, schema: z.ZodType<T>) => {
    try {
      const response = await send(`${DISCORD_API}/${path}`, {
        headers: { authorization: `Bot ${input.botToken}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return schema.parse(await response.json());
      await response.body?.cancel();
    } catch (cause) {
      reportCatchFailure("discord-follow.read-place", cause);
    }
    return undefined;
  };
  const home =
    input.threadId === input.sourceMessageId
      ? input.parentChannelId
      : input.threadId;
  const [guild, channel, written] = await Promise.all([
    read(`guilds/${input.guildId}`, namedSchema),
    read(`channels/${input.parentChannelId}`, namedSchema),
    input.withMessage
      ? read(
          `channels/${home}/messages/${input.sourceMessageId}`,
          writtenSchema,
        )
      : undefined,
  ]);
  return {
    ...(guild !== undefined && { guild: guild.name }),
    ...(channel !== undefined && { channel: channel.name }),
    ...(written !== undefined && {
      message: {
        name: written.author.global_name ?? written.author.username,
        words: written.content,
      },
    }),
  };
}

/**
 * Why an answer did not come, as a class a public channel may hear. No amount,
 * model, provider or Team detail travels with it.
 */
const failureSentences = {
  no_model:
    "No model is connected to this Agent yet. Ask its owner to connect one, then ask again.",
  out_of_credit:
    "This Agent's Team is out of credit, so it can't answer. Its owner can add credit, then ask again.",
  credit_held:
    "This Agent's Team has its credit held for other work right now. Ask again in a few minutes.",
  channel_limit:
    "A daily limit the Team set on a channel is used up. Ask the Team's owner to raise it, or try again later: it counts the last 24 hours.",
  channel_busy:
    "Other work is using a channel budget this answer needs. Ask again in a few minutes.",
  too_long:
    "This conversation is too long for the Agent's model to read. Ask a shorter question; if it repeats, tell its owner.",
  daily_limit:
    "Today's spending limit for this Agent is used up. Ask again after 00:00 UTC.",
  provider_limit:
    "The usage limit of this Agent's model is used up. Ask its owner to pick another model or check the provider account.",
  provider_down:
    "The model provider is busy or unavailable right now. Try again in a minute.",
  provider_refused:
    "The model provider refused the request. Ask the Agent's owner to check the model connection.",
  model_retired:
    "This Agent's model was retired by its provider. Ask its owner to pick another one.",
  no_tools:
    "This Agent's model cannot use tools. Ask its owner to pick another model.",
  tools_unavailable:
    "The Agent's tools couldn't load, so nothing ran. Ask again; if it repeats, tell its owner.",
  permission:
    "This Agent doesn't have permission to answer here. Ask its owner to check its access.",
  paused: "This Agent is paused, so it can't answer. Ask its owner why.",
  cut_off: "The answer was cut off before it finished. Ask again.",
  our_side:
    "Something failed on our side, so the Agent couldn't answer. Try again in a minute.",
  unrecorded:
    "The Agent stopped before it could answer. Ask again; if it repeats, tell its owner.",
} as const;

export type DiscordFailureCause = keyof typeof failureSentences;

const modelFailureCauses = {
  setup_required: "no_model",
  insufficient_credit: "out_of_credit",
  "usage-limit-reached": "provider_limit",
  "rate-limit": "provider_down",
  overloaded: "provider_down",
  provider_unavailable: "provider_down",
  request_failed: "provider_down",
  provider_rejected: "provider_refused",
  model_retired: "model_retired",
  tools_unsupported: "no_tools",
  supplier_timeout: "cut_off",
} as const satisfies Record<ModelFailure["cause"]["code"], DiscordFailureCause>;

/**
 * Tell the member why an answer did not come, in plain words and with what to
 * do next. Both hosts give it the run's own facts; provider prose never reaches
 * a member.
 */
export function discordFailureText(
  run: Readonly<{
    outcome: "completed" | "cancelled" | "failed" | "interrupted";
    commandId: string;
    /** The terminal's `area:reason` code, when the runtime named one. */
    diagnostic: string | null;
    messages: readonly Pick<SessionMessage, "commandId" | "value">[];
    /** A host's own refusal, read from the message it wrote itself. */
    hostCause: (errorMessage: string) => DiscordFailureCause | undefined;
  }>,
): string {
  if (run.outcome === "cancelled")
    return "The answer was stopped before it finished.";
  if (run.outcome === "interrupted") return failureSentences.cut_off;
  if (run.outcome === "completed")
    return "The Agent finished without a reply. Try asking again.";
  const failed = [...run.messages]
    .reverse()
    .find(
      ({ commandId, value }) =>
        commandId === run.commandId &&
        value.role === "assistant" &&
        value.errorMessage !== undefined,
    )?.value;
  if (failed?.role === "assistant") {
    // Only this exact host-authored sentence overrides presentation. The
    // existing closed cause still owns retry, compaction and stored decoding.
    if (failed.errorMessage === fungiConnectionSentence)
      return fungiConnectionSentence;
    if (failed.modelFailure !== undefined)
      return failureSentences[
        modelFailureCauses[failed.modelFailure.cause.code]
      ];
    const own = run.hostCause(failed.errorMessage ?? "");
    if (own !== undefined) return failureSentences[own];
  }
  return failureSentences[
    run.diagnostic?.startsWith("tools:") === true
      ? "tools_unavailable"
      : "unrecorded"
  ];
}

/** The `/ask` application command, as Discord registers it. */
const askCommand = {
  name: ASK_COMMAND,
  type: 1,
  description: "Ask this Agent a question",
  dm_permission: false,
  options: [
    {
      type: 3,
      name: ASK_OPTION,
      description: "What do you want to ask?",
      required: true,
      min_length: 1,
      max_length: DISCORD_ASK_LIMIT,
    },
  ],
} as const;

/**
 * Register `/ask` in one guild with the owner's bot token. Creating by name
 * updates an existing `/ask` and leaves the owner's other commands alone.
 */
export async function registerAskCommand(
  send: typeof fetch,
  input: Readonly<{
    applicationId: string;
    guildId: string;
    botToken: string;
  }>,
): Promise<boolean> {
  const response = await send(
    `${DISCORD_API}/applications/${input.applicationId}/guilds/${input.guildId}/commands`,
    {
      method: "POST",
      headers: {
        authorization: `Bot ${input.botToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(askCommand),
      signal: AbortSignal.timeout(15_000),
    },
  );
  await response.body?.cancel();
  return response.ok;
}

/** Prove that a bot credential and signing key belong to the named Discord app. */
export async function verifyDiscordApplication(
  send: typeof fetch,
  input: Readonly<{
    applicationId: string;
    publicKey: string;
    botToken: string;
  }>,
): Promise<"verified" | "invalid_input" | "provider_unavailable"> {
  try {
    const response = await send(`${DISCORD_API}/applications/@me`, {
      method: "GET",
      headers: { authorization: `Bot ${input.botToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return response.status === 429 || response.status >= 500
        ? "provider_unavailable"
        : "invalid_input";
    }
    const app = z
      .object({
        id: discordSnowflakeSchema,
        verify_key: createDiscordInputSchema.shape.publicKey,
      })
      .safeParse(await response.json());
    if (!app.success) return "provider_unavailable";
    return app.data.id === input.applicationId &&
      app.data.verify_key.toLowerCase() === input.publicKey.toLowerCase()
      ? "verified"
      : "invalid_input";
  } catch {
    return "provider_unavailable";
  }
}

/** The stored Discord conversation key is produced by the channel intake owner. */
export function discordConversationPlace(conversation: string) {
  const parsed = z
    .tuple([
      discordSnowflakeSchema,
      discordSnowflakeSchema,
      discordSnowflakeSchema,
    ])
    .safeParse(conversation.split(":"));
  return parsed.success
    ? { guildId: parsed.data[0], channelId: parsed.data[1] }
    : null;
}

/** Both HTTP hosts bound the same signed interaction representation before verification. */
export const DISCORD_INTERACTION_BODY_LIMIT = 100_000;

/** Both hosts interpret the same signed command/modal contract, after approval components are handled. */
export function discordChannelAction(
  interaction: Exclude<DiscordInteraction, { type: 1 }>,
) {
  let text: string;
  let echo: string | undefined;
  if (interaction.type === 2) {
    if (interaction.data.name !== ASK_COMMAND)
      return {
        kind: "response",
        response: ephemeralResponse("Unknown command."),
      } as const;
    text = z
      .string()
      .catch("")
      .parse(
        interaction.data.options?.find((option) => option.name === ASK_OPTION)
          ?.value,
      )
      .trim();
  } else {
    if (interaction.data.custom_id !== REPLY_ID)
      return {
        kind: "response",
        response: ephemeralResponse("Unknown action."),
      } as const;
    if (interaction.type === 3)
      return { kind: "response", response: replyModalResponse } as const;
    text =
      interaction.data.components
        .flatMap((row) => row.components)
        .find((field) => field.custom_id === REPLY_TEXT_ID)
        ?.value.trim() ?? "";
    echo = text;
  }
  if (text.length === 0 || text.length > DISCORD_ASK_LIMIT)
    return {
      kind: "response",
      response: ephemeralResponse("Write a question of 1 to 1,000 characters."),
    } as const;
  return { kind: "question", text, echo } as const;
}

type DiscordForumPatch = {
  archived: boolean;
  locked: boolean;
  applied_tags?: string[];
};

/**
 * Archive a forum post; locking is explicit. The caller owns live authority
 * before every request. The original host order time and native attempt count
 * prevent queued/repeated closes from taking a reopened post away from people.
 */
export async function closeForumPost(
  send: typeof fetch,
  input: Readonly<{
    threadId: string;
    botToken: string;
    guildId: string;
    parentChannelId: string;
    requestedAt: number;
    attempt: number;
    botUserId?: string | undefined;
    lock?: boolean | undefined;
    tag?: string | undefined;
  }>,
): Promise<
  | { status: "closed" | "gone" | "forbidden" | "retry" }
  | { status: "refused"; error: string }
> {
  const found = await readDiscordWriteThread(send, { ...input, forum: true });
  if (found.status !== "found") return found;
  const thread = found.thread;
  const locked = input.lock === true;
  let appliedTags: string[] | undefined;
  if (input.tag !== undefined) {
    const response = await send(
      DISCORD_API + "/channels/" + input.parentChannelId,
      {
        headers: { authorization: "Bot " + input.botToken },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return {
        status: [401, 403, 404].includes(response.status) ? "gone" : "retry",
      };
    }
    const forum = z
      .object({
        id: discordSnowflakeSchema,
        guild_id: discordSnowflakeSchema,
        type: z.union([z.literal(15), z.literal(16)]),
        available_tags: z
          .array(
            z.object({
              id: discordSnowflakeSchema,
              name: z.string().min(1).max(20),
            }),
          )
          .max(20),
      })
      .safeParse(await response.json());
    if (
      !forum.success ||
      forum.data.id !== input.parentChannelId ||
      forum.data.guild_id !== input.guildId
    )
      return { status: "gone" };
    const matches = forum.data.available_tags.filter(
      (tag) => tag.name === input.tag,
    );
    const tag = matches[0];
    if (tag === undefined || matches.length !== 1)
      return {
        status: "refused",
        error:
          matches.length === 0
            ? "Unknown forum tag. Choose one of: " +
              (forum.data.available_tags.map((tag) => tag.name).join(", ") ||
                "(none)") +
              "."
            : "More than one forum tag has that name. Rename the duplicate tags in Discord first.",
      };
    if (!thread.applied_tags.includes(tag.id)) {
      if (thread.applied_tags.length === 5)
        return {
          status: "refused",
          error:
            "That post already has five tags. Remove a tag in Discord before adding another.",
        };
      appliedTags = [...thread.applied_tags, tag.id];
    }
  }
  if (
    thread.thread_metadata.archived &&
    thread.thread_metadata.locked === locked &&
    (appliedTags === undefined ||
      appliedTags.every((tag) => thread.applied_tags.includes(tag)))
  )
    return { status: "closed" };
  if (!thread.thread_metadata.archived) {
    const order = await checkDiscordCloseOrder(send, input);
    if (order.status !== "ready") return order;
    if (input.attempt > 1)
      return {
        status: "refused",
        error:
          "The earlier close could not be confirmed, so I left the post open.",
      };
  }
  const patch = async (
    archived: boolean,
    tags?: string[],
  ): Promise<"updated" | "gone" | "forbidden" | "retry"> => {
    const body: DiscordForumPatch = {
      archived,
      locked,
    };
    if (tags !== undefined) body.applied_tags = tags;
    const response = await send(DISCORD_API + "/channels/" + input.threadId, {
      method: "PATCH",
      headers: {
        authorization: "Bot " + input.botToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403) return "forbidden";
      if (response.status === 404) return "gone";
      return "retry";
    }
    const updated = z
      .object({
        id: discordSnowflakeSchema,
        thread_metadata: z.object({
          archived: z.boolean(),
          locked: z.boolean(),
        }),
        applied_tags: z.array(discordSnowflakeSchema).max(5).optional(),
      })
      .safeParse(await response.json());
    return updated.success &&
      updated.data.id === input.threadId &&
      updated.data.thread_metadata.archived === archived &&
      updated.data.thread_metadata.locked === locked &&
      (tags === undefined ||
        (updated.data.applied_tags?.length === tags.length &&
          tags.every((tag) => updated.data.applied_tags?.includes(tag))))
      ? "updated"
      : "retry";
  };
  // Discord requires an open thread (or archived:false in the request) when
  // changing tags/lock. Never repeat the tag replacement in the final archive:
  // another person may have added a tag after this first PATCH.
  if (thread.thread_metadata.archived || appliedTags !== undefined) {
    const reopened = await patch(false, appliedTags);
    if (reopened !== "updated") return { status: reopened };
    const current = await readDiscordWriteThread(send, {
      ...input,
      forum: true,
    });
    if (current.status !== "found") return current;
    const order = await checkDiscordCloseOrder(send, input);
    if (order.status !== "ready") return order;
  }
  const closed = await patch(true);
  return { status: closed === "updated" ? "closed" : closed };
}

/** Check a bounded page after the original order, not just its newest message. */
async function checkDiscordCloseOrder(
  send: typeof fetch,
  input: Pick<
    Parameters<typeof closeForumPost>[1],
    "threadId" | "botToken" | "botUserId" | "requestedAt"
  >,
): Promise<
  | { status: "ready" }
  | { status: "gone" | "retry" }
  | { status: "refused"; error: string }
> {
  const headers = { authorization: "Bot " + input.botToken };
  const readMessages = async (limit: 1 | 100, after?: string) => {
    const url = new URL(
      DISCORD_API + "/channels/" + input.threadId + "/messages",
    );
    url.searchParams.set("limit", String(limit));
    if (after !== undefined) url.searchParams.set("after", after);
    const response = await send(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403)
        return {
          status: "refused",
          error:
            "The Discord bot needs Read Message History permission before it can safely close this post.",
        } as const;
      return {
        status: [401, 404].includes(response.status) ? "gone" : "retry",
      } as const;
    }
    const messages = z
      .array(
        z.object({
          id: discordSnowflakeSchema,
          channel_id: discordSnowflakeSchema,
          author: z.object({ id: discordSnowflakeSchema }),
        }),
      )
      .max(limit)
      .safeParse(await response.json());
    if (!messages.success) return { status: "retry" } as const;
    if (messages.data.some((message) => message.channel_id !== input.threadId))
      return { status: "gone" } as const;
    return {
      status: "read",
      messages: messages.data,
    } as const;
  };
  // An empty after-page is ordinary. First prove history is readable: without
  // Read Message History, Discord also returns an empty unfiltered list.
  const readable = await readMessages(1);
  if (readable.status !== "read") return readable;
  if (readable.messages.length === 0)
    return {
      status: "refused",
      error:
        "I couldn't read the post's latest message, so I left it open. Check the bot's Read Message History permission.",
    };
  const after = (
    (BigInt(input.requestedAt) - 1420070400000n) <<
    22n
  ).toString();
  const page = await readMessages(100, after);
  if (page.status !== "read") return page;
  const somebodyWrote = {
    status: "refused",
    error: "Somebody wrote in the post after you asked, so I left it open.",
  } as const;
  // Do not infer safety beyond Discord's one bounded page, even if all are ours.
  if (page.messages.length === 100) return somebodyWrote;
  const newer = page.messages.filter(
    (message) =>
      Number(BigInt(message.id) >> 22n) + 1420070400000 > input.requestedAt,
  );
  if (newer.length === 0) return { status: "ready" };
  let botUserId = input.botUserId;
  if (botUserId === undefined) {
    const identity = await send(DISCORD_API + "/users/@me", {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!identity.ok) {
      await identity.body?.cancel();
      return { status: "retry" };
    }
    const bot = z
      .object({ id: discordSnowflakeSchema, bot: z.literal(true) })
      .safeParse(await identity.json());
    if (!bot.success) return { status: "retry" };
    botUserId = bot.data.id;
  }
  return newer.some((message) => message.author.id !== botUserId)
    ? somebodyWrote
    : { status: "ready" };
}

/** Metadata-only check for an owner write; it never reads messages or accepts private threads. */
export async function checkDiscordWriteThread(
  send: typeof fetch,
  input: Readonly<{
    botToken: string;
    guildId: string;
    parentChannelId: string;
    threadId: string;
    forum: boolean;
  }>,
): Promise<"open" | "closed" | "archived" | "gone" | "retry"> {
  const found = await readDiscordWriteThread(send, input);
  if (found.status !== "found") return found.status;
  const thread = found.thread;
  if (thread.thread_metadata.archived && thread.thread_metadata.locked)
    return "closed";
  return thread.thread_metadata.archived || thread.thread_metadata.locked
    ? "archived"
    : "open";
}

async function readDiscordWriteThread(
  send: typeof fetch,
  input: Readonly<{
    botToken: string;
    guildId: string;
    parentChannelId: string;
    threadId: string;
    forum: boolean;
  }>,
): Promise<
  | { status: "gone" | "retry" }
  | {
      status: "found";
      thread: {
        applied_tags: string[];
        thread_metadata: { archived: boolean; locked: boolean };
      };
    }
> {
  const response = await send(DISCORD_API + "/channels/" + input.threadId, {
    method: "GET",
    headers: { authorization: "Bot " + input.botToken },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return {
      status: [401, 403, 404].includes(response.status) ? "gone" : "retry",
    };
  }
  try {
    const parsed = z
      .object({
        id: discordSnowflakeSchema,
        guild_id: discordSnowflakeSchema,
        parent_id: discordSnowflakeSchema,
        type: z.union([z.literal(10), z.literal(11)]),
        applied_tags: z.array(discordSnowflakeSchema).max(5).default([]),
        thread_metadata: z.object({
          archived: z.boolean(),
          locked: z.boolean().default(false),
        }),
      })
      .safeParse(await response.json());
    if (!parsed.success) return { status: "gone" };
    const thread = parsed.data;
    if (
      thread.id !== input.threadId ||
      thread.guild_id !== input.guildId ||
      thread.parent_id !== input.parentChannelId ||
      (input.forum && thread.type !== 11)
    )
      return { status: "gone" };
    return { status: "found", thread };
  } catch {
    // A provider body is never an exception diagnostic; the caller owns bounded retry.
    return { status: "retry" };
  }
}
