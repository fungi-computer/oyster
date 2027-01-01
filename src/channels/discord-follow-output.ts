import { z } from "zod";
import { discordFailureText } from "./discord-interactions.js";
import {
  ApprovalLedger,
  type ApprovalApplyHost,
  type ApprovalRecord,
} from "@fungi.computer/approvals";
import type { DiscordFollowCase } from "@fungi.computer/agar/settings/channels";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { discordSnowflakeSchema } from "./binding.js";
import { followEventId } from "./discord-follow.js";
import { channelRetentionDaysSchema } from "./retention-days.js";
import {
  followDraftTextSchema,
  followAnswerDataSchema,
  storedFollowAnswerDataSchema,
  followTokenLimitReason,
  followTokenLimitNotice,
} from "./discord-follow-cases.js";
import { discordFollowOutputSchema } from "./discord-follow-output-schema.js";

const eventSchema = z.strictObject({
  bindingId: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  sourceMessageId: discordSnowflakeSchema,
  authorId: discordSnowflakeSchema,
  applicationId: discordSnowflakeSchema,
  guildId: discordSnowflakeSchema,
  parentChannelId: discordSnowflakeSchema,
  threadId: discordSnowflakeSchema,
  authorityVersion: z.number().int().positive(),
  receivedAt: z.number().int().nonnegative(),
});
/** C supplies this immutable admitted identity; model output never chooses it. */
export type FollowOutputEvent = z.infer<typeof eventSchema>;
const sendRefusalSchema = z.enum([
  "ask_first",
  "daily_limit",
  "recovery_limit",
  "gone",
  "not_permitted",
  "post_closed",
  "rate_limited",
  "unreachable",
  "rejected",
]);
/** Why Discord certainly does not have the reply. */
export type FollowSendRefusal = z.infer<typeof sendRefusalSchema>;
const sendFailureSchema = z.enum([
  ...sendRefusalSchema.options,
  "unclear",
  "source_gone",
  "read_not_permitted",
  "unreadable",
]);
type FollowSendFailure = z.infer<typeof sendFailureSchema>;
/** The only words a failed reply is explained with. */
export const followSendWords = {
  recovery_limit:
    "Only five old questions are answered after the Team's credit returns. Nothing was posted for this question. New questions can still be answered.",
  daily_limit:
    "The channel's daily answer limit has been reached. Nothing was posted. Try again when a place opens in the next 24 hours.",
  gone: "The channel, thread or message is gone, or following was turned off. Nothing was posted.",
  post_closed:
    "The post is archived or locked. Nothing was posted. Reopen it before trying again.",
  not_permitted:
    "Discord refused: the bot may not post there. Nothing was posted. Check View Channel and Read Message History, plus Send Messages for text channels or Send Messages in Threads for posts and threads. Then approve again.",
  rate_limited:
    "Discord asked the bot to slow down. Nothing was posted. Wait a minute, then approve again.",
  unreachable:
    "Discord could not be reached. Nothing was posted. Approve again to retry.",
  rejected: "Discord rejected the message. Nothing was posted.",
  unclear:
    "Discord did not confirm the last send. Approving first checks Discord and posts only if the reply is not there.",
  source_gone:
    "The message being answered is gone, so nothing more is sent for it.",
  read_not_permitted:
    "Could not check whether the last send arrived: the bot lacks the Read Message History permission. Nothing was sent. Add it, then approve again.",
  unreadable:
    "Could not check whether the last send arrived: Discord did not show the channel or thread. Nothing was sent. Approve again to retry.",
  ask_first:
    "This channel was changed to ask you first. Nothing was posted. Approve to post it.",
} as const satisfies Record<FollowSendFailure, string>;
/** Why a waiting reply can no longer be posted at all. */
export const followBlockedWords = {
  removed: "This channel is no longer followed. Nothing was posted.",
  off: "Following was turned off for this channel. Nothing was posted.",
  paused: "This channel was paused after the draft. Nothing was posted.",
  changed: "This channel was changed after the draft. Nothing was posted.",
} as const;
/** Why the whole Team's bots are silent, independent of a channel's safety ceiling. */
export const followHaltWords = {
  team_suspended: "The Team is suspended. Nothing was posted.",
  no_credit: "The Team has no credit. Nothing was posted.",
  credit_held:
    "The Team's credit is held by work already running. Nothing was posted.",
} as const;
export type FollowHalt = keyof typeof followHaltWords;
/** Waiting questions are retried; discarded recovery backlog questions are not. */
export type FollowRoom = "ready" | "waiting" | "discard";
const recoverySourcesSchema = z.array(z.string().min(1).max(64)).max(5);
const recoveryRowSchema = z.object({
  resumed_at: z.number().int().nonnegative().nullable(),
  sources_json: z.string(),
});
/** Discord's id of the posted reply; null when it answered without one. */
export type SentReply = Readonly<{ messageId: string | null }>;
const bindingSchema = z.strictObject({
  agentId: z.string().min(1).max(256),
  applicationId: discordSnowflakeSchema,
  guildId: discordSnowflakeSchema,
  parentChannelId: discordSnowflakeSchema,
  authorityVersion: z.number().int().positive(),
  lifecycle: z.enum(["active", "suspended"]),
  enabled: z.boolean(),
  approval: z.enum(["required", "automatic"]),
  retentionDays: channelRetentionDaysSchema,
  /** Fixed host disclosure for the first answer in a forum post. */
  readingNotice: z.string().min(1).max(180).optional(),
});
/** Fresh host view of the followed channel. */
export type FollowOutputBinding = z.infer<typeof bindingSchema>;
/** Bounded host output; no destination, file path, Computer, connection or execution arguments. */
export const recordFollowOutputSchema = eventSchema
  .pick({
    bindingId: true,
    sessionId: true,
    sourceMessageId: true,
    threadId: true,
  })
  .extend(followAnswerDataSchema.shape);
/** The narrow output operation handed to an outside-origin Session. */
export type RecordFollowOutput = z.infer<typeof recordFollowOutputSchema>;
/** IDs are private receipts, not capabilities or approval decisions. */
export type FollowOutputReceipt = {
  caseId: string;
  approvalId?: string;
};
/** Event-bound callable handed to C, not a general host capability. */
export type FollowEventOutputPort = Readonly<{
  recordFollowOutput: (
    input: RecordFollowOutput,
  ) => Promise<FollowOutputReceipt>;
}>;
/** The one reply an approval posts: no mentions, buttons or credential. */
export type FollowReply = Readonly<{
  /** The ledger's decision, not a model or caller-supplied permission. */
  approvedBy: "person" | "setting";
  applicationId: string;
  parentChannelId: string;
  /** The called message; threadId is its existing channel, text thread or forum post. */
  sourceMessageId: string;
  threadId: string;
  content: string;
  nonce: string;
}>;
/** All ports are host-only; none are model tools. */
export type FollowOutputPorts = Readonly<{
  storage: WatchdogSqliteOwner;
  ledger: ApprovalLedger;
  now: () => number;
  /** Null unless the followed channel may still be answered now. */
  current: (event: FollowOutputEvent) => Promise<FollowOutputBinding | null>;
  /** Owner-side Veil masking; unavailable masking must never release raw text. */
  redact: (text: string) => Promise<string>;
  /** One post. Throw, or answer "unclear", when Discord may or may not have it. */
  sendReply: (
    bindingId: string,
    reply: FollowReply,
  ) => Promise<SentReply | "unclear" | FollowSendRefusal>;
  /**
   * The thread's copy of this bot's reply, passing over the ids in `ignore`.
   * Posts nothing.
   */
  findReply: (
    bindingId: string,
    reply: FollowReply,
    ignore: readonly string[],
  ) => Promise<
    SentReply | "absent" | "gone" | "read_not_permitted" | "unreadable"
  >;
  /** Read before every send: a stopped Team posts nothing by itself. */
  halted: () => Promise<FollowHalt | null>;
  /** A card was filed for this channel; the host counts it as waiting. */
  filed?: (recordId: string, bindingId: string) => void;
}>;
const payloadSchema = z.strictObject({
  event: eventSchema,
  binding: bindingSchema,
  output: recordFollowOutputSchema
    .omit({ draftText: true, question: true, refusal: true })
    .extend(storedFollowAnswerDataSchema.in.shape)
    .transform(({ caseReport, ...value }) => ({
      ...value,
      ...storedFollowAnswerDataSchema.parse({
        draftText: value.draftText,
        question: value.question,
        refusal: value.refusal,
        caseReport,
      }),
    })),
  /** A host-fenced writing attempt, never an approvable draft. */
  discarded: z.literal("channel_changed").optional(),
  filedAt: z.number().int().nonnegative(),
  /** Persisted before dispatch so uncertain-send recovery uses identical wire text. */
  disclose: z.boolean().optional(),
  /** Which card for this message stands; each one can send at most once. */
  attempt: z.number().int().positive().default(1),
  /** Some earlier send may have arrived: read the thread before any other. */
  unclear: z.boolean().default(false),
  /** How the attempt before this one failed. */
  previous: sendFailureSchema.optional(),
  /** How this attempt's send failed or stands; absent until sent and once delivered. */
  send: sendFailureSchema.optional(),
  /** When the reply was confirmed in Discord. */
  sentAt: z.number().int().nonnegative().optional(),
  /** The reply's own Discord id, so no other case counts it as its own. */
  posted: discordSnowflakeSchema.optional(),
});
type Payload = z.infer<typeof payloadSchema>;
const rowSchema = z.object({
  event_id: z.string(),
  payload_json: z.string(),
  approval_id: z.string().nullable(),
});
type Row = z.infer<typeof rowSchema>;
const moduleId = "discord-follow";
const answerWindowMs = 24 * 60 * 60_000;
/** Native approval dispatch identifies this operation without interpreting Agent text. */
export const discordFollowReplyOperation = "discord-follow.reply";
/** The ledger module of every followed reply. */
export const discordFollowModule = moduleId;

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
const payload = (row: Row) => payloadSchema.parse(JSON.parse(row.payload_json));
const refused = () => ({ kind: "refused", reason: "not-granted" }) as const;
const ended = (words: string) =>
  ({
    kind: "refused",
    reason: "not-executed",
    refusalDetail: words,
  }) as const;
function outcome(
  record: ApprovalRecord | null,
  send: FollowSendFailure | undefined,
): Pick<DiscordFollowCase, "state" | "problem"> {
  switch (record?.state) {
    case undefined:
      return { state: "no_draft" };
    case "requested":
    case "pending":
      return { state: "waiting" };
    case "approved":
    case "claimed":
    case "waiting":
      return { state: "sending" };
    case "applied":
      return { state: "posted" };
    case "outcome_unknown":
      return {
        state: "unconfirmed",
        problem: followSendWords[send ?? "unclear"],
      };
    case "expired":
      return { state: "expired" };
    case "withdrawn":
    case "denied":
      return record.refusalDetail === undefined
        ? { state: "denied" }
        : { state: "not_posted", problem: record.refusalDetail };
  }
}
const nonce = (row: Row) => `f${row.event_id.slice(0, 24)}`;
/** Outside-channel safety: reserve paid starts and uncertain sends, not Team credit. */
export const DEFAULT_FOLLOW_ANSWERS_PER_DAY = 200;
const dayMs = 86_400_000;
/** Presentation only; this report never grants permission or authorizes spend. */
const tokenLimited = (saved: Pick<Payload, "output">) =>
  saved.output.refusal === "token_limit";
/**
 * Whether the channel's setting is this attempt's approval. It approves the
 * first send, and after an unclear one a single more that reads the thread
 * first. Every other attempt is a card a person answers.
 */
const bySetting = (saved: Payload) =>
  saved.binding.approval === "automatic" &&
  (saved.attempt === 1 ||
    (saved.attempt === 2 && saved.previous === "unclear"));
const retentionEnd = (saved: Payload) =>
  saved.event.receivedAt + saved.binding.retentionDays * 86_400_000;

/** What the ledger holds about one reply: the text only as its digest. */
async function replyInput(row: Row, saved: Payload, text: string) {
  return {
    applicationId: saved.event.applicationId,
    channelId: saved.event.threadId,
    contentSha256: await hash(text),
    nonce: nonce(row),
    attempt: saved.attempt,
  };
}

/**
 * The cases of followed messages beside the ONE native ledger. A row is the
 * case: what was asked (the report) and the draft. The ledger owns the
 * decision, the single send claim and what became of it. The text leaves the
 * row when the channel's retention ends; the ledger keeps only its digest.
 */
export class DiscordFollowOutput {
  constructor(private readonly ports: FollowOutputPorts) {
    ports.storage.sql.exec(
      discordFollowOutputSchema.createDiscordFollowOutputEvents,
    );
    ports.storage.sql.exec(discordFollowOutputSchema.createDiscordFollowDaily);
    ports.storage.sql.exec(
      discordFollowOutputSchema.createDiscordFollowDailyTime,
    );
    ports.storage.sql.exec(
      discordFollowOutputSchema.createDiscordFollowCreditRecovery,
    );
  }

  /** One funding pause; only its first good read fixes the recovery cutoff. */
  observeCredit(bindingId: string, halt: FollowHalt | null): void {
    if (halt === "no_credit")
      this.ports.storage.sql.exec(
        `INSERT INTO discord_follow_credit_recovery VALUES (?,NULL,'[]')
         ON CONFLICT(binding_id) DO UPDATE SET resumed_at=NULL,sources_json='[]'`,
        bindingId,
      );
    else if (halt === null)
      this.ports.storage.sql.exec(
        "UPDATE discord_follow_credit_recovery SET resumed_at=? WHERE binding_id=? AND resumed_at IS NULL",
        this.ports.now(),
        bindingId,
      );
  }

  private recovery(bindingId: string) {
    const [row] = this.ports.storage.sql
      .exec(
        "SELECT resumed_at,sources_json FROM discord_follow_credit_recovery WHERE binding_id=?",
        bindingId,
      )
      .toArray();
    if (row === undefined) return null;
    const saved = recoveryRowSchema.parse(row);
    return {
      resumedAt: saved.resumed_at,
      sources: recoverySourcesSchema.parse(JSON.parse(saved.sources_json)),
    };
  }

  /** Null is current traffic, not this recovery's old backlog. */
  private oldSources(bindingId: string, receivedAt: number): string[] | null {
    const recovery = this.recovery(bindingId);
    return recovery?.resumedAt != null && receivedAt <= recovery.resumedAt
      ? recovery.sources
      : null;
  }

  private takeOldPlace(
    bindingId: string,
    eventId: string,
    old: string[] | null,
  ): void {
    if (old === null || old.includes(eventId)) return;
    this.ports.storage.sql.exec(
      "UPDATE discord_follow_credit_recovery SET sources_json=? WHERE binding_id=?",
      JSON.stringify(recoverySourcesSchema.parse([...old, eventId])),
      bindingId,
    );
  }

  /** Five old questions per recovery, sharing the daily owner's replay identity. */
  room(bindingId: string, eventId: string, receivedAt: number): FollowRoom {
    const old = this.oldSources(bindingId, receivedAt);
    if (old !== null && old.length === 5 && !old.includes(eventId))
      return "discard";
    if (!this.admit(bindingId, eventId)) return "waiting";
    this.takeOldPlace(bindingId, eventId, old);
    return "ready";
  }

  private dailyCount(
    bindingId: string,
    column: "admitted_at" | "send_at",
  ): number {
    const [row] = this.ports.storage.sql
      .exec(
        `SELECT COUNT(*) AS count FROM discord_follow_daily WHERE binding_id=? AND ${column}>?`,
        bindingId,
        this.ports.now() - dayMs,
      )
      .toArray();
    return z.object({ count: z.number().int().nonnegative() }).parse(row).count;
  }

  /** Fail closed before a paid run; retries of one source retain one place. */
  admit(bindingId: string, eventId: string): boolean {
    this.ports.storage.sql.exec(
      "DELETE FROM discord_follow_daily WHERE binding_id=? AND admitted_at<=? AND (send_at IS NULL OR send_at<=?)",
      bindingId,
      this.ports.now() - dayMs,
      this.ports.now() - dayMs,
    );
    if (
      this.ports.storage.sql
        .exec(
          "SELECT 1 FROM discord_follow_daily WHERE binding_id=? AND event_id=?",
          bindingId,
          eventId,
        )
        .toArray().length > 0
    )
      return true;
    if (this.dailyLimited(bindingId)) return false;
    this.ports.storage.sql.exec(
      "INSERT INTO discord_follow_daily(binding_id,event_id,admitted_at) VALUES (?,?,?)",
      bindingId,
      eventId,
      this.ports.now(),
    );
    return true;
  }

  /** Refund a definite intake refusal, never a send or an uncertain effect. */
  release(bindingId: string, eventId: string): void {
    // Never refund a send, including one whose outcome is unknown.
    const refundable = this.ports.storage.sql
      .exec(
        "SELECT event_id FROM discord_follow_daily WHERE binding_id=? AND event_id=? AND send_at IS NULL",
        bindingId,
        eventId,
      )
      .toArray();
    if (refundable.length === 0) return;
    this.ports.storage.sql.exec(
      "DELETE FROM discord_follow_daily WHERE binding_id=? AND event_id=? AND send_at IS NULL",
      bindingId,
      eventId,
    );
    const recovery = this.recovery(bindingId);
    if (recovery?.sources.includes(eventId))
      this.ports.storage.sql.exec(
        "UPDATE discord_follow_credit_recovery SET sources_json=? WHERE binding_id=?",
        JSON.stringify(recovery.sources.filter((source) => source !== eventId)),
        bindingId,
      );
  }

  /** The Settings row's explanation, including uncertain or still-running work. */
  dailyLimited(bindingId: string): boolean {
    return (
      this.dailyCount(bindingId, "admitted_at") >=
        DEFAULT_FOLLOW_ANSWERS_PER_DAY ||
      this.dailyCount(bindingId, "send_at") >= DEFAULT_FOLLOW_ANSWERS_PER_DAY
    );
  }

  private reserveSend(
    event: FollowOutputEvent,
    approvedBy: FollowReply["approvedBy"],
  ): "ready" | "daily_limit" | "recovery_limit" {
    const eventId = followEventId({
      applicationId: event.applicationId,
      messageId: event.sourceMessageId,
    });
    // The automatic backlog bound never substitutes for an Owner's Approve.
    const old =
      approvedBy === "setting"
        ? this.oldSources(event.bindingId, event.receivedAt)
        : null;
    if (old !== null && old.length === 5 && !old.includes(eventId))
      return "recovery_limit";
    const [row] = this.ports.storage.sql
      .exec(
        "SELECT send_at FROM discord_follow_daily WHERE binding_id=? AND event_id=?",
        event.bindingId,
        eventId,
      )
      .toArray();
    if (row !== undefined) {
      const { send_at } = z
        .object({ send_at: z.number().nullable() })
        .parse(row);
      if (send_at !== null && send_at > this.ports.now() - dayMs) {
        this.takeOldPlace(event.bindingId, eventId, old);
        return "ready";
      }
    }
    if (
      this.dailyCount(event.bindingId, "send_at") >=
      DEFAULT_FOLLOW_ANSWERS_PER_DAY
    )
      return "daily_limit";
    // Older approved drafts share today's send ceiling with today's new runs.
    this.ports.storage.sql.exec(
      `INSERT INTO discord_follow_daily(binding_id,event_id,admitted_at,send_at) VALUES (?,?,?,?)
       ON CONFLICT(binding_id,event_id) DO UPDATE SET send_at=excluded.send_at`,
      event.bindingId,
      eventId,
      this.ports.now(),
      this.ports.now(),
    );
    this.takeOldPlace(event.bindingId, eventId, old);
    return "ready";
  }

  /** C captures this before the model runs, preserving the source even on retry. */
  portsFor(rawEvent: FollowOutputEvent): FollowEventOutputPort {
    const event = eventSchema.parse(rawEvent);
    return { recordFollowOutput: (input) => this.record(event, input) };
  }

  private row(column: "event_id" | "approval_id", id: string): Row | null {
    const [row] = this.ports.storage.sql
      .exec(`SELECT * FROM discord_follow_output_events WHERE ${column}=?`, id)
      .toArray();
    return row === undefined ? null : rowSchema.parse(row);
  }

  private kept(recordId: string): Row | null {
    const row = this.row("approval_id", recordId);
    return row === null || row.payload_json === "null" ? null : row;
  }

  /**
   * Why this case can no longer be posted, or null. An approval stands through
   * any edit that leaves the channel followed with the same bot, server,
   * channel and Agent.
   */
  private async blocked(saved: Payload): Promise<string | null> {
    const raw = await this.ports.current(saved.event);
    if (raw === null) return followBlockedWords.removed;
    const current = bindingSchema.parse(raw);
    if (!current.enabled) return followBlockedWords.off;
    if (current.lifecycle !== "active") return followBlockedWords.paused;
    const same = (
      ["agentId", "applicationId", "guildId", "parentChannelId"] as const
    ).every((key) => current[key] === saved.binding[key]);
    return same ? null : followBlockedWords.changed;
  }

  /**
   * Why nothing may be sent for this record right now, or null. Read at the
   * last moment, so a change after the draft stops the post.
   */
  private async stopped(
    row: Row,
    saved: Payload,
    record: ApprovalRecord,
  ): Promise<string | null> {
    const why = await this.blocked(saved);
    if (why !== null) return why;
    const halt = await this.ports.halted();
    this.observeCredit(saved.event.bindingId, halt);
    const byPolicy = record.by?.kind === "policy";
    // A person's Approve still posts what was already paid for.
    if (halt === "team_suspended" || (halt !== null && byPolicy))
      return followHaltWords[halt];
    if (!byPolicy) return null;
    const current = await this.ports.current(saved.event);
    if (current?.approval === "automatic") return null;
    // The owner now asks to see it: a card follows.
    this.save(row, { ...saved, send: "ask_first" });
    return followSendWords.ask_first;
  }

  /** Replies confirmed in Discord for this channel since `since`. */
  answered(bindingId: string, since: number): number {
    return this.rows(bindingId).filter((row) => {
      const { sentAt } = payload(row);
      return sentAt !== undefined && sentAt > since;
    }).length;
  }

  /** At a channel edit, end every waiting card that could no longer post. */
  async endUnpostable(bindingId: string): Promise<number> {
    let ended = 0;
    for (const row of this.rows(bindingId)) {
      if (row.approval_id === null) continue;
      const state = this.ports.ledger.get(row.approval_id)?.state;
      if (state !== "pending" && state !== "approved") continue;
      const why = await this.blocked(payload(row));
      if (why === null) continue;
      this.ports.ledger.end(row.approval_id, why);
      ended += 1;
    }
    return ended;
  }

  private rows(bindingId: string): readonly Row[] {
    return this.ports.storage.sql
      .exec(
        `SELECT * FROM discord_follow_output_events
         WHERE payload_json <> 'null'
           AND json_extract(payload_json,'$.event.bindingId') = ?
         ORDER BY json_extract(payload_json,'$.event.receivedAt') DESC`,
        bindingId,
      )
      .toArray()
      .map((row) => rowSchema.parse(row));
  }

  /** Reply ids already counted for other cases in this thread. */
  private repliesElsewhere(row: Row, threadId: string): string[] {
    return this.ports.storage.sql
      .exec(
        `SELECT * FROM discord_follow_output_events
         WHERE payload_json <> 'null' AND event_id <> ?
           AND json_extract(payload_json,'$.event.threadId') = ?`,
        row.event_id,
        threadId,
      )
      .toArray()
      .flatMap((other) => payload(rowSchema.parse(other)).posted ?? []);
  }

  /** Only a fully masked output or a fixed host failure reaches storage. */
  private async maskForStorage(
    input: RecordFollowOutput,
    discarded: boolean,
  ): Promise<RecordFollowOutput> {
    const output = { ...input };
    try {
      if (output.draftText !== undefined)
        output.draftText = followDraftTextSchema.parse(
          await this.ports.redact(output.draftText),
        );
      if (output.draftText?.trim().length === 0)
        output.draftText = discordFailureText({
          outcome: "completed",
          commandId: output.sourceMessageId,
          diagnostic: null,
          messages: [],
          hostCause: () => undefined,
        });
      if (output.question !== undefined)
        output.question = followAnswerDataSchema.shape.question.parse(
          await this.ports.redact(output.question),
        );
      return output;
    } catch {
      // A fixed host sentence is safe even when the masker itself is unavailable.
      delete output.question;
      if (!discarded)
        output.draftText = discordFailureText({
          outcome: "failed",
          commandId: output.sourceMessageId,
          diagnostic: null,
          messages: [],
          hostCause: () => undefined,
        });
      return output;
    }
  }

  private async record(
    event: FollowOutputEvent,
    raw: RecordFollowOutput,
  ): Promise<FollowOutputReceipt> {
    const input = recordFollowOutputSchema.parse(raw);
    if (
      input.bindingId !== event.bindingId ||
      input.sessionId !== event.sessionId ||
      input.sourceMessageId !== event.sourceMessageId ||
      input.threadId !== event.threadId
    )
      throw new Error("Follow output source identity mismatch");
    const id = await hash(
      JSON.stringify([event.applicationId, event.sourceMessageId]),
    );
    let row = this.row("event_id", id);
    if (row === null) {
      const current = await this.ports.current(event);
      if (current === null) throw new Error("Follow output no longer allowed");
      const binding = bindingSchema.parse(current);
      const discarded = binding.authorityVersion !== event.authorityVersion;
      if (
        !discarded &&
        (!binding.enabled ||
          binding.lifecycle !== "active" ||
          binding.applicationId !== event.applicationId ||
          binding.guildId !== event.guildId ||
          binding.parentChannelId !== event.parentChannelId)
      )
        throw new Error("Follow output binding changed");
      const output: RecordFollowOutput = discarded
        ? {
            bindingId: event.bindingId,
            sessionId: event.sessionId,
            sourceMessageId: event.sourceMessageId,
            threadId: event.threadId,
            question: input.question,
          }
        : { ...input };
      if (!discarded && tokenLimited({ output })) {
        // Reserve the one notice in the existing durable case, before a send.
        // There is no await between this check and the insert: concurrent
        // hand-overs and restart both see the same first obligation.
        const earlier = this.rows(event.bindingId).some((other) => {
          const prior = payload(other);
          return (
            tokenLimited(prior) &&
            prior.event.threadId === event.threadId &&
            prior.event.applicationId === event.applicationId &&
            prior.filedAt > this.ports.now() - dayMs &&
            prior.output.draftText !== undefined
          );
        });
        if (earlier) delete output.draftText;
        else output.draftText = followTokenLimitNotice;
      }
      const masked = await this.maskForStorage(output, discarded);
      this.ports.storage.sql.exec(
        "INSERT INTO discord_follow_output_events(event_id,payload_json) VALUES (?,?) ON CONFLICT(event_id) DO NOTHING",
        id,
        JSON.stringify({
          event,
          binding,
          output: masked,
          filedAt: this.ports.now(),
          ...(discarded && { discarded: "channel_changed" }),
        }),
      );
      row = this.row("event_id", id);
    }
    if (row === null) throw new Error("Follow receipt was not stored");
    if (row.payload_json === "null")
      throw new Error("Follow output retention ended");
    const saved = payload(row);
    if (JSON.stringify(saved.event) !== JSON.stringify(event))
      throw new Error("Follow event cannot be rebound");
    if (saved.discarded !== undefined) return { caseId: id };
    // A replay uses its FIRST output, not a new model result.
    if ((await this.blocked(saved)) !== null)
      throw new Error("Follow output binding changed");
    if (saved.output.draftText === undefined) return { caseId: id };
    const request = await this.ask(row, saved);
    return { caseId: id, approvalId: request.recordId };
  }

  /** File the card of one attempt; replaying an attempt returns the same card. */
  private async ask(row: Row, saved: Payload): Promise<ApprovalRecord> {
    const text = followDraftTextSchema.parse(saved.output.draftText);
    const id = row.event_id;
    const request = await this.ports.ledger.request({
      requester: {
        principalId: `agent:${saved.binding.agentId}`,
        agentId: saved.binding.agentId,
        sessionId: saved.event.sessionId,
        displayName: "Agent",
      },
      source: { kind: "channel", provider: "discord" },
      module: moduleId,
      operation: discordFollowReplyOperation,
      subject: {
        origin: "host",
        displayName: "Discord",
        operationLabel: "post a reply in Discord",
      },
      access: "external",
      reversibility: "irreversible-external",
      authorityFence: await hash(JSON.stringify([saved.event, saved.binding])),
      idempotencyKey:
        saved.attempt === 1
          ? `follow-event:${id}`
          : `follow-event:${id}:${String(saved.attempt)}`,
      inputJson: JSON.stringify(await replyInput(row, saved, text)),
      requireHumanApproval: !bySetting(saved),
      prefixPolicyApproved: bySetting(saved),
      // The card says a second try is one; the text it posts stays the same.
      ...(saved.previous !== undefined &&
        !bySetting(saved) && {
          summary: `Try ${String(saved.attempt)} for the same message and the same text. ${followSendWords[saved.previous]}`,
        }),
      expiresAt: Math.min(
        saved.filedAt + saved.attempt * answerWindowMs,
        retentionEnd(saved),
      ),
    });
    if (request.kind !== "record")
      throw new Error(`Follow approval refused: ${request.reason}`);
    this.ports.storage.sql.exec(
      "UPDATE discord_follow_output_events SET approval_id=? WHERE event_id=?",
      request.record.recordId,
      id,
    );
    // Only a card waits for a person and counts as waiting.
    if (request.record.state === "pending")
      this.ports.filed?.(request.record.recordId, saved.event.bindingId);
    return request.record;
  }

  private save(row: Row, saved: Payload): void {
    this.ports.storage.sql.exec(
      "UPDATE discord_follow_output_events SET payload_json=? WHERE event_id=? AND payload_json <> 'null'",
      JSON.stringify(saved),
      row.event_id,
    );
  }

  private unsettled(): readonly Row[] {
    return this.ports.storage.sql
      .exec(
        `SELECT * FROM discord_follow_output_events
         WHERE payload_json <> 'null' AND approval_id IS NOT NULL
           AND json_extract(payload_json,'$.send') IS NOT NULL`,
      )
      .toArray()
      .map((row) => rowSchema.parse(row));
  }

  private ended(row: Row): boolean {
    const state = this.ports.ledger.get(row.approval_id ?? "")?.state;
    return state === "denied" || state === "outcome_unknown";
  }

  /** A failed send still owes its card, for example after a restart. */
  raiseDue(): boolean {
    return this.unsettled().some((row) => this.ended(row));
  }

  /**
   * After a send that failed: one new attempt for the same message and text.
   * It is a card, unless the channel answers by itself and the first send was
   * unclear. None when nothing could ever post.
   */
  async raiseAgain(): Promise<readonly ApprovalRecord[]> {
    const raised: ApprovalRecord[] = [];
    for (const row of this.unsettled()) {
      const { send, ...saved } = payload(row);
      if (send === undefined || !this.ended(row)) continue;
      // What can never post is settled here, so it is not looked at again.
      if (
        send === "gone" ||
        send === "source_gone" ||
        send === "recovery_limit" ||
        (await this.blocked(saved)) !== null
      ) {
        this.save(row, saved);
        continue;
      }
      const next: Payload = {
        ...saved,
        attempt: saved.attempt + 1,
        unclear: saved.unclear || send === "unclear",
        previous: send,
      };
      if (
        Math.min(
          next.filedAt + next.attempt * answerWindowMs,
          retentionEnd(next),
        ) <= this.ports.now()
      ) {
        this.save(row, saved);
        continue;
      }
      // The card first: a stop in between files the same card again.
      const record = await this.ask(row, next);
      this.save(row, next);
      raised.push(record);
    }
    return raised;
  }

  /**
   * The exact text an approval of this record would post, for the card. Null
   * when it is gone or is no longer the text the ledger recorded: such a card
   * can only be denied.
   */
  async shown(
    recordId: string,
    inputJson: string,
  ): Promise<Readonly<{
    text: string;
    /** The message the card answers, so the host can show it. */
    event: FollowOutputEvent;
  }> | null> {
    const row = this.kept(recordId);
    if (row === null) return null;
    const saved = payload(row);
    const text = saved.output.draftText;
    if (
      text === undefined ||
      inputJson !== JSON.stringify(await replyInput(row, saved, text))
    )
      return null;
    return { text, event: saved.event };
  }

  /** TeamApprovals routes this host-owned operation here; the ledger owns claim, restart and uncertainty. */
  readonly applyHost: ApprovalApplyHost = {
    recheck: async (record) => {
      const row = this.kept(record.recordId);
      if (
        row === null ||
        record.module !== moduleId ||
        record.operation !== discordFollowReplyOperation
      )
        return refused();
      const why = await this.stopped(row, payload(row), record);
      if (why !== null) return ended(why);
      return { kind: "authorized", authorityFence: record.authorityFence };
    },
    dispatch: async ({ record, input }) => {
      const row = this.kept(record.recordId);
      if (row === null) return refused();
      let saved = payload(row);
      const text = saved.output.draftText;
      if (
        text === undefined ||
        JSON.stringify(input) !==
          JSON.stringify(await replyInput(row, saved, text))
      )
        return refused();
      const why = await this.stopped(row, saved, record);
      if (why !== null) return ended(why);
      const notice = saved.binding.readingNotice;
      if (notice !== undefined && saved.disclose === undefined) {
        const [earlier] = this.ports.storage.sql
          .exec(
            "SELECT 1 FROM discord_follow_output_events WHERE json_extract(payload_json,'$.event.bindingId')=? AND event_id<>? AND json_extract(payload_json,'$.event.threadId')=? AND json_extract(payload_json,'$.sentAt') IS NOT NULL LIMIT 1",
            saved.event.bindingId,
            row.event_id,
            saved.event.threadId,
          )
          .toArray();
        saved = { ...saved, disclose: earlier === undefined };
        this.save(row, saved);
      }
      const reply: FollowReply = {
        approvedBy: record.by?.kind === "policy" ? "setting" : "person",
        applicationId: saved.event.applicationId,
        parentChannelId: saved.event.parentChannelId,
        sourceMessageId: saved.event.sourceMessageId,
        threadId: saved.event.threadId,
        content:
          saved.disclose && notice !== undefined
            ? notice + "\n\n" + text
            : text,
        nonce: nonce(row),
      };
      const delivered = ({ messageId }: SentReply) => {
        this.save(row, {
          ...saved,
          send: undefined,
          sentAt: this.ports.now(),
          ...(messageId !== null && { posted: messageId }),
        });
        return {
          kind: "completed",
          output: { delivery: "confirmed" },
        } as const;
      };
      const stopped = (failure: FollowSendFailure) => {
        this.save(row, { ...saved, send: failure });
        return ended(followSendWords[failure]);
      };
      // A stop before anything is sent still owes a new card.
      this.save(row, { ...saved, send: "unreachable" });
      if (saved.unclear) {
        // Kept before the read and before the send: a stop in either is retried.
        this.save(row, { ...saved, send: "unreadable" });
        const found = await this.ports.findReply(
          saved.event.bindingId,
          reply,
          this.repliesElsewhere(row, saved.event.threadId),
        );
        switch (found) {
          case "absent": {
            // The read took a while: the channel may have been stopped.
            const since = await this.stopped(row, saved, record);
            if (since !== null) return ended(since);
            break;
          }
          case "gone":
            return stopped("source_gone");
          case "read_not_permitted":
          case "unreadable":
            return stopped(found);
          default:
            return delivered(found);
        }
      }
      const place = this.reserveSend(saved.event, reply.approvedBy);
      if (place !== "ready") return stopped(place);
      this.save(row, { ...saved, send: "unclear" });
      const sent = await this.ports.sendReply(saved.event.bindingId, reply);
      switch (sent) {
        case "unclear":
          throw new Error("Discord external delivery uncertain");
        case "ask_first":
        case "gone":
        case "daily_limit":
        case "recovery_limit":
        case "not_permitted":
        case "post_closed":
        case "rate_limited":
        case "unreachable":
        case "rejected":
          return stopped(sent);
        default:
          return delivered(sent);
      }
    },
  };

  /** The channel's newest cases; none once retention removed their text. */
  cases(bindingId: string): DiscordFollowCase[] {
    return this.rows(bindingId)
      .slice(0, 20)
      .map((row) => {
        const saved = payload(row);
        const record =
          row.approval_id === null
            ? null
            : this.ports.ledger.get(row.approval_id);
        return {
          at: saved.event.receivedAt,
          ...(saved.output.question !== undefined && {
            question: saved.output.question,
          }),
          ...(saved.output.draftText !== undefined && {
            reply: saved.output.draftText,
          }),
          attempt: saved.attempt,
          ...(saved.discarded === undefined
            ? outcome(record, saved.send)
            : {
                state: "not_posted" as const,
                problem:
                  "The channel settings changed while this answer was being written. Nothing was posted.",
              }),
          ...(tokenLimited(saved) && {
            problem: followTokenLimitReason,
          }),
        };
      });
  }

  /** When the next case's text is due to be removed. */
  nextSweepAt(): number | null {
    const [row] = this.ports.storage.sql
      .exec(
        `SELECT MIN(json_extract(payload_json,'$.event.receivedAt') +
           json_extract(payload_json,'$.binding.retentionDays') * 86400000) AS due
         FROM discord_follow_output_events WHERE payload_json <> 'null'`,
      )
      .toArray();
    return z.object({ due: z.number().nullable() }).parse(row).due;
  }

  /**
   * One bounded pass under the binding's retention. Keep only hashes as replay
   * tombstones. Discord's own message copies are not erased by this.
   */
  sweep(): number {
    const rows = this.ports.storage.sql
      .exec(
        `SELECT * FROM discord_follow_output_events
       WHERE payload_json <> 'null'
       AND json_extract(payload_json,'$.event.receivedAt') +
         json_extract(payload_json,'$.binding.retentionDays') * 86400000 <= ?
       ORDER BY event_id LIMIT 100`,
        this.ports.now(),
      )
      .toArray()
      .map((row) => rowSchema.parse(row));
    for (const row of rows) {
      if (row.approval_id !== null) this.ports.ledger.withdraw(row.approval_id);
      this.ports.storage.sql.exec(
        "UPDATE discord_follow_output_events SET payload_json='null' WHERE event_id=?",
        row.event_id,
      );
    }
    return rows.length;
  }
}
