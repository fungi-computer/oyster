import { partyLabel } from "./binding.js";
import { z } from "zod";
import { CredentialError } from "@fungi.computer/veil/credential-store";

import type { DiscordAsk } from "./discord-interactions.js";
import type {
  ChannelPrecheckDenial,
  PendingChannelIntake,
  ConversationSql,
} from "./conversations.js";
import type {
  SealedTable002,
  SecretSealer,
} from "../credential-migration-002.js";
import { discordRepliesSchema } from "./discord-replies-schema.js";

/**
 * The Discord replies an Agent still owes. An interaction token is valid for
 * about 15 minutes: until then the answer fills the original message. A run
 * that needs longer says it is still working before the token lapses, and its
 * answer then arrives as a normal channel message. One row per interaction
 * keeps the debt in the Agent's own store, so an evicted run still answers
 * after the Agent wakes. A row names no secret once it is closed, and a closed
 * row says honestly why: `expired` (no answer within two hours) or `failed`
 * (delivery kept failing). An open row's interaction token rests only in the
 * Agent's S1 envelope.
 */

/** The interaction token window we honour, a little under Discord's 15 minutes. */
const DISCORD_REPLY_WINDOW_MS = 14 * 60_000;
/** When a run still going tells the member so, safely inside the token window. */
const STILL_WORKING_AFTER_MS = 12 * 60_000;
/** How long an answer may take before the reply is given up as expired. */
const CHANNEL_WINDOW_MS = 2 * 3_600_000;
/** How soon a run past the token window is looked at again. */
const SLOW_POLL_MS = 10_000;
/** How long a closed row stays readable before it is pruned. */
const CLOSED_RETENTION_MS = 7 * 86_400_000;
/** Delivery attempts after which a reply is given up as failed. */
const MAX_DELIVERY_ATTEMPTS = 5;
/** Rows one pass works on, so a pass stays bounded. */
const PASS_LIMIT = 4;
/** How soon an unsettled run is looked at again. */
const POLL_MS = 1_000;

/** What one delivery attempt found. */
export type DiscordRecordDenial = ChannelPrecheckDenial | "person_blocked";

export type DiscordDelivery =
  /** Live person policy ended this obligation silently; nothing was delivered. */
  | "discarded"
  /** The answer, or a refusal, reached Discord; the debt is paid. */
  | "delivered"
  /** The run has not settled yet; look again soon. */
  | "waiting"
  /** Discord refuses every way of reaching the member; nothing more can be sent. */
  | "gone"
  /** A transient failure; try again with backoff. */
  | "retry";

/** One reply still owed. */
export type DiscordPendingReply = Readonly<{
  bindingId: string;
  ask: DiscordAsk;
  /** Known once intake accepted the question; recovery skips intake then. */
  accepted: Readonly<{ sessionId: string; commandId: string }> | null;
  attempts: number;
  /** This failed attempt closes the row rather than scheduling another retry. */
  finalAttempt: boolean;
  /** Messages of the answer Discord already has; a retry resumes after them. */
  deliveredParts: number;
  /** Whether the interaction token still works; past it, only the channel does. */
  tokenLive: boolean;
  /** The token is about to lapse and the member has not been told it is still working. */
  stillWorkingDue: boolean;
}>;

/** One reply that never reached Discord, as the owner's list shows it. */
export type DiscordClosedReply = Readonly<{
  interactionId: string;
  /** Discord-supplied name and the signed ID suffix; never the full ID. */
  label: string;
  state: "expired" | "failed";
  closedAt: number;
}>;

const pendingRow = z.strictObject({
  interaction_id: z.string(),
  binding_id: z.string(),
  application_id: z.string(),
  sealed_token: z.string(),
  guild_id: z.string(),
  channel_id: z.string(),
  user_id: z.string(),
  text: z.string(),
  echo: z.string().nullable(),
  display_name: z.string().nullable(),
  session_id: z.string().nullable(),
  command_id: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  delivered_parts: z.number().int().nonnegative(),
  still_working: z.union([z.literal(0), z.literal(1)]),
  created_at: z.number().int(),
  expires_at: z.number().int(),
});
const pendingIntakeRow = z.strictObject({
  eventId: z.string(),
  conversation: z.string(),
  partyKey: z.string(),
  receivedAt: z.number().int(),
});
const closedRow = z.strictObject({
  interaction_id: z.string(),
  guild_id: z.string(),
  user_id: z.string(),
  display_name: z.string().nullable(),
  state: z.enum(["expired", "failed"]),
  closed_at: z.number().int(),
});
const dueRow = z.strictObject({ due: z.number().int().nullable() });
const tokenContext = (interactionId: string) => [
  "discord-reply",
  interactionId,
];

function ensureReplies(sql: Pick<ConversationSql, "exec">) {
  sql.exec(discordRepliesSchema.createOysterDiscordReplies);
}

const legacyReply = z.looseObject({
  interaction_id: z.string(),
  token: z.string(),
  state: z.enum(["waiting", "expired", "failed"]),
});

/** Migration 002's step: an open row's token is sealed; a closed row holds none. */
export const discordReplies002: SealedTable002 = {
  table: "oyster_discord_replies",
  plaintext: (columns) => columns.includes("token"),
  secretColumns: ["token"],
  ensure: ensureReplies,
  async seal(sealer, raw) {
    const { token, ...row } = legacyReply.parse(raw);
    return z
      .record(z.string(), z.union([z.string(), z.number(), z.null()]))
      .parse({
        ...row,
        sealed_token:
          row.state === "waiting" && token !== ""
            ? await sealer.seal(tokenContext(row.interaction_id), token)
            : null,
      });
  },
};

/** The pending-reply store and the host work that pays it off. */
export function createDiscordReplies(
  options: Readonly<{
    sql: ConversationSql;
    now: () => number;
    /** Absent without a configured keyring: recording and delivery refuse. */
    sealer: SecretSealer | undefined;
    /** The host's migration 002; it runs before any row is read or written. */
    ready: () => Promise<void>;
    /** Live host authority; checked before custody, on recovery and by the sender. */
    personAllowed: (
      bindingId: string,
      applicationId: string,
      userId: string,
    ) => Promise<boolean>;
    /** One delivery attempt; it may itself call `attach`. */
    deliver: (
      reply: DiscordPendingReply & Readonly<{ interactionId: string }>,
    ) => Promise<DiscordDelivery>;
    onExpired: (interactionId: string) => void;
    /** An attempt failed; contains no credential or provider prose. */
    onFailed?: (stage: "unseal" | "person_policy") => void;
  }>,
) {
  const { sql } = options;
  const ensure = () => {
    ensureReplies(sql);
  };
  const sealer = () => {
    if (options.sealer === undefined) throw new CredentialError("unavailable");
    return options.sealer;
  };
  const close = (interactionId: string, state: "expired" | "failed") => {
    sql.exec(
      "UPDATE oyster_discord_replies SET state=?, sealed_token=NULL, text='', echo=NULL, closed_at=? WHERE interaction_id=?",
      state,
      options.now(),
      interactionId,
    );
  };
  const reschedule = (interactionId: string, at: number, attempts: number) => {
    sql.exec(
      "UPDATE oyster_discord_replies SET next_at=?, attempts=? WHERE interaction_id=?",
      at,
      attempts,
      interactionId,
    );
  };
  /** A policy outage defers only its own row; terminal age always wins. */
  const mayRecover = async (
    row: z.infer<typeof pendingRow>,
  ): Promise<boolean> => {
    const at = options.now();
    if (at >= row.created_at + CHANNEL_WINDOW_MS) {
      close(row.interaction_id, "expired");
      options.onExpired(row.interaction_id);
      return false;
    }
    let allowed: boolean;
    try {
      allowed = await options.personAllowed(
        row.binding_id,
        row.application_id,
        row.user_id,
      );
    } catch {
      options.onFailed?.("person_policy");
      reschedule(
        row.interaction_id,
        options.now() + SLOW_POLL_MS,
        row.attempts,
      );
      return false;
    }
    if (allowed) return true;
    sql.exec(
      "DELETE FROM oyster_discord_replies WHERE interaction_id=?",
      row.interaction_id,
    );
    return false;
  };
  let active: Promise<void> | undefined;
  const pass = async (): Promise<void> => {
    await options.ready();
    ensure();
    const now = options.now();
    sql.exec(
      "DELETE FROM oyster_discord_replies WHERE state!='waiting' AND closed_at<?",
      now - CLOSED_RETENTION_MS,
    );
    const rows = sql
      .exec(
        "SELECT interaction_id,binding_id,application_id,sealed_token,guild_id,channel_id,user_id,text,echo,display_name,session_id,command_id,attempts,delivered_parts,still_working,created_at,expires_at FROM oyster_discord_replies WHERE state='waiting' AND next_at<=? ORDER BY next_at LIMIT ?",
        now,
        PASS_LIMIT,
      )
      .toArray()
      .map((raw) => pendingRow.parse(raw));
    for (const row of rows) {
      if (!(await mayRecover(row))) continue;
      const at = options.now();
      let interactionToken: string;
      try {
        interactionToken = await sealer().open(
          tokenContext(row.interaction_id),
          row.sealed_token,
        );
      } catch (cause) {
        // A missing keyring waits for one; a token that never opens is lost.
        if (cause instanceof CredentialError && cause.code === "unavailable")
          throw cause;
        close(row.interaction_id, "failed");
        options.onFailed?.("unseal");
        continue;
      }
      const tokenLive = at < row.expires_at;
      const delivery = await options.deliver({
        interactionId: row.interaction_id,
        bindingId: row.binding_id,
        ask: {
          interactionId: row.interaction_id,
          applicationId: row.application_id,
          interactionToken,
          guildId: row.guild_id,
          channelId: row.channel_id,
          userId: row.user_id,
          text: row.text,
          echo: row.echo ?? undefined,
          displayName: row.display_name ?? undefined,
        },
        accepted:
          row.session_id !== null && row.command_id !== null
            ? { sessionId: row.session_id, commandId: row.command_id }
            : null,
        attempts: row.attempts,
        finalAttempt: row.attempts + 1 >= MAX_DELIVERY_ATTEMPTS,
        deliveredParts: row.delivered_parts,
        tokenLive,
        stillWorkingDue:
          tokenLive &&
          row.still_working === 0 &&
          at >= row.created_at + STILL_WORKING_AFTER_MS,
      });
      switch (delivery) {
        case "discarded":
        case "delivered":
          sql.exec(
            "DELETE FROM oyster_discord_replies WHERE interaction_id=?",
            row.interaction_id,
          );
          break;
        case "waiting":
          reschedule(
            row.interaction_id,
            options.now() + (tokenLive ? POLL_MS : SLOW_POLL_MS),
            row.attempts,
          );
          break;
        case "gone":
          close(row.interaction_id, "expired");
          options.onExpired(row.interaction_id);
          break;
        case "retry":
          if (row.attempts + 1 >= MAX_DELIVERY_ATTEMPTS)
            close(row.interaction_id, "failed");
          else
            reschedule(
              row.interaction_id,
              options.now() + 1_000 * 2 ** (row.attempts + 1),
              row.attempts + 1,
            );
          break;
      }
    }
  };
  return {
    /** Owe one reply. A second record of the same interaction is the first. */
    record: async (
      bindingId: string,
      ask: DiscordAsk,
      precheck: (
        pending: readonly PendingChannelIntake[],
      ) => ChannelPrecheckDenial | null,
    ): Promise<DiscordRecordDenial | null> => {
      if (
        !(await options.personAllowed(bindingId, ask.applicationId, ask.userId))
      )
        return "person_blocked";
      await options.ready();
      ensure();
      const sealedToken = await sealer().seal(
        tokenContext(ask.interactionId),
        ask.interactionToken,
      );
      if (
        !(await options.personAllowed(bindingId, ask.applicationId, ask.userId))
      )
        return "person_blocked";
      // Sealing and live authority yielded: read capacity and insert without another await, so
      // concurrent asks cannot all spend the same remaining allowance.
      if (
        sql
          .exec(
            "SELECT 1 FROM oyster_discord_replies WHERE interaction_id=?",
            ask.interactionId,
          )
          .toArray().length > 0
      )
        return null;
      const denied = precheck(
        sql
          .exec(
            "SELECT interaction_id AS eventId, guild_id || ':' || channel_id || ':' || user_id AS conversation, json_array('discord-user',guild_id,user_id) AS partyKey, created_at AS receivedAt FROM oyster_discord_replies WHERE binding_id=? AND state='waiting' AND session_id IS NULL",
            bindingId,
          )
          .toArray()
          .map((row) => pendingIntakeRow.parse(row)),
      );
      if (denied !== null) return denied;
      const now = options.now();
      sql.exec(
        "INSERT OR IGNORE INTO oyster_discord_replies (interaction_id,binding_id,application_id,sealed_token,guild_id,channel_id,user_id,text,echo,display_name,state,attempts,created_at,expires_at,next_at) VALUES (?,?,?,?,?,?,?,?,?,?,'waiting',0,?,?,?)",
        ask.interactionId,
        bindingId,
        ask.applicationId,
        sealedToken,
        ask.guildId,
        ask.channelId,
        ask.userId,
        ask.text,
        ask.echo ?? null,
        ask.displayName ?? null,
        now,
        now + DISCORD_REPLY_WINDOW_MS,
        now,
      );
      return null;
    },
    /** The member has been told the run is still going. */
    markStillWorking: (interactionId: string): void => {
      sql.exec(
        "UPDATE oyster_discord_replies SET still_working=1 WHERE interaction_id=?",
        interactionId,
      );
    },
    /** Discord no longer knows the token: only the channel reaches the member now. */
    tokenGone: (interactionId: string): void => {
      sql.exec(
        "UPDATE oyster_discord_replies SET expires_at=? WHERE interaction_id=?",
        options.now(),
        interactionId,
      );
    },
    /** Remember how many messages of the answer Discord has. */
    progress: (interactionId: string, parts: number): void => {
      sql.exec(
        "UPDATE oyster_discord_replies SET delivered_parts=? WHERE interaction_id=?",
        parts,
        interactionId,
      );
    },
    /** Replies of one binding that never reached Discord, newest first. */
    closed: (bindingId: string): readonly DiscordClosedReply[] => {
      ensure();
      return sql
        .exec(
          "SELECT interaction_id,guild_id,user_id,display_name,state,closed_at FROM oyster_discord_replies WHERE binding_id=? AND state!='waiting' ORDER BY closed_at DESC LIMIT 50",
          bindingId,
        )
        .toArray()
        .map((raw) => {
          const row = closedRow.parse(raw);
          return {
            interactionId: row.interaction_id,
            label: partyLabel({
              kind: "discord-user",
              guildId: row.guild_id,
              userId: row.user_id,
              displayName: row.display_name ?? undefined,
            }),
            state: row.state,
            closedAt: row.closed_at,
          };
        });
    },
    /** Remember which command answers this interaction. */
    attach: (
      interactionId: string,
      accepted: Readonly<{ sessionId: string; commandId: string }>,
    ): void => {
      sql.exec(
        "UPDATE oyster_discord_replies SET session_id=?, command_id=? WHERE interaction_id=?",
        accepted.sessionId,
        accepted.commandId,
        interactionId,
      );
    },
    /** Host work on the Agent's one durable wake. */
    work: {
      pending: () => {
        ensure();
        const row = dueRow.parse(
          sql
            .exec(
              "SELECT MIN(next_at) AS due FROM oyster_discord_replies WHERE state='waiting'",
            )
            .toArray()[0],
        );
        return {
          due: row.due !== null && row.due <= options.now(),
          nextWakeAt: row.due,
        };
      },
      run: (): Promise<void> => {
        // Passes never overlap, so one reply is never delivered twice at once.
        const next = (active ?? Promise.resolve()).then(pass, pass);
        active = next;
        return next;
      },
    },
  };
}
/** The Discord reply store. */
export type DiscordReplies = ReturnType<typeof createDiscordReplies>;
