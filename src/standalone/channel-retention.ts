import { defineIdFamily } from "@fungi.computer/cairn/id";
import { z } from "zod";
import {
  channelRetentionDaysSchema,
  type ChannelRetentionDays,
} from "../channels/conversations.js";
import type { VisitorSql } from "../channels/visitors.js";

const periodRow = z.strictObject({
  binding_id: z.string(),
  days: channelRetentionDaysSchema,
});

/**
 * The retention periods one Agent last read from its bindings' owner. The
 * alarm needs them without an RPC; a binding that keeps conversations has none.
 */
export function createRetentionPeriods(sql: VisitorSql) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS oyster_channel_retention (binding_id TEXT PRIMARY KEY, days INTEGER NOT NULL) STRICT",
  );
  const all = () =>
    sql
      .exec("SELECT binding_id, days FROM oyster_channel_retention")
      .toArray()
      .map((row) => periodRow.parse(row));
  return {
    any: (): boolean => all().length > 0,
    bindings: (): readonly string[] => all().map((row) => row.binding_id),
    days: (bindingId: string): ChannelRetentionDays | null =>
      all().find((row) => row.binding_id === bindingId)?.days ?? null,
    record: (bindingId: string, days: ChannelRetentionDays | undefined) => {
      if (days === undefined)
        sql.exec(
          "DELETE FROM oyster_channel_retention WHERE binding_id=?",
          bindingId,
        );
      else
        sql.exec(
          "INSERT INTO oyster_channel_retention VALUES (?,?) ON CONFLICT(binding_id) DO UPDATE SET days=excluded.days",
          bindingId,
          days,
        );
    },
  };
}
/** One Agent's stored retention periods. */
export type RetentionPeriods = ReturnType<typeof createRetentionPeriods>;

const noticeRow = z.strictObject({
  binding_id: z.string(),
  agent_id: z.string(),
  attempts: z.number().int().nonnegative(),
  owed_as: z.string(),
});

/** Which owing of a notice a delivery read. */
const noticeIds = defineIdFamily({
  family: "channel-retention",
  version: 1,
  kinds: { owed: { prefix: "notice_owed" } },
});

const noticeBackoffMs = 30_000;
const maxNoticeBackoffMs = 60 * 60_000;

/**
 * The bindings' owner tells each Agent that a period changed, and owes that
 * until it lands. The notice carries no period: the Agent reads the saved one,
 * then and again before it deletes, so no second copy of it can go stale.
 */
export function createRetentionNotices(
  ports: Readonly<{
    sql: VisitorSql;
    now: () => number;
    tell: (agentId: string, bindingId: string) => Promise<void>;
    report: (operation: string, cause: unknown) => void;
  }>,
) {
  const { sql, report: reportFailure } = ports;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS oyster_channel_retention_notices (binding_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, attempts INTEGER NOT NULL, next_at INTEGER NOT NULL, owed_as TEXT NOT NULL) STRICT",
  );
  const owe = (agentId: string, bindingId: string): void => {
    sql.exec(
      "INSERT INTO oyster_channel_retention_notices VALUES (?,?,0,?,?) ON CONFLICT(binding_id) DO UPDATE SET agent_id=excluded.agent_id, attempts=0, next_at=excluded.next_at, owed_as=excluded.owed_as",
      bindingId,
      agentId,
      ports.now(),
      // A delivery settles only the notice it read, never a newer one.
      noticeIds.owed.generate(),
    );
  };
  const deliver = async (): Promise<void> => {
    const due = sql
      .exec(
        "SELECT binding_id, agent_id, attempts, owed_as FROM oyster_channel_retention_notices WHERE next_at <= ? ORDER BY next_at LIMIT 20",
        ports.now(),
      )
      .toArray()
      .map((row) => noticeRow.parse(row));
    for (const notice of due) {
      try {
        await ports.tell(notice.agent_id, notice.binding_id);
        sql.exec(
          "DELETE FROM oyster_channel_retention_notices WHERE binding_id=? AND owed_as=?",
          notice.binding_id,
          notice.owed_as,
        );
      } catch (cause) {
        reportFailure("channel-retention.notice", cause);
        sql.exec(
          "UPDATE oyster_channel_retention_notices SET attempts=attempts+1, next_at=? WHERE binding_id=? AND owed_as=?",
          ports.now() +
            Math.min(
              noticeBackoffMs * 2 ** notice.attempts,
              maxNoticeBackoffMs,
            ),
          notice.binding_id,
          notice.owed_as,
        );
      }
    }
  };
  return {
    owe,
    /** When the next undelivered notice is tried, or null when none is owed. */
    nextAt: (): number | null =>
      z
        .strictObject({ at: z.number().nullable() })
        .parse(
          sql
            .exec(
              "SELECT MIN(next_at) AS at FROM oyster_channel_retention_notices",
            )
            .toArray()[0],
        ).at,
    deliver,
    /**
     * Owes a change and tries it at once. The wake is set before the try, so a
     * stop while the Agent answers cannot leave the notice unwatched.
     */
    announce: async (
      agentId: string,
      bindingId: string,
      arm: () => Promise<void>,
    ): Promise<void> => {
      owe(agentId, bindingId);
      await arm();
      await deliver();
      await arm();
    },
  };
}
