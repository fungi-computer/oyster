import { z } from "zod";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";

const heldRow = z.strictObject({
  kind: z.enum(["almanac", "loop"]),
  id: z.string(),
});
type HeldKind = z.infer<typeof heldRow>["kind"];

/**
 * The schedules one holder paused in this Agent, so that it resumes those and
 * leaves the ones a person paused. Each holder keeps its own table.
 */
export function heldSchedules(
  sql: WatchdogSqliteOwner["sql"],
  table: "oyster_agent_archive_suspended" | "hub_agent_suspension_schedules",
) {
  sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    kind TEXT NOT NULL CHECK(kind IN ('almanac','loop')),
    id TEXT NOT NULL,
    PRIMARY KEY(kind,id)
  ) STRICT`);
  return {
    /** Only schedules this holder paused are eligible for auto-resume. */
    suspend(kind: HeldKind, id: string) {
      sql.exec(`INSERT OR IGNORE INTO ${table}(kind,id) VALUES(?,?)`, kind, id);
    },
    suspended(): readonly z.infer<typeof heldRow>[] {
      return sql
        .exec(`SELECT kind,id FROM ${table} ORDER BY kind,id LIMIT 64`)
        .toArray()
        .map((raw) => heldRow.parse(raw));
    },
    resumed(kind: HeldKind, id: string) {
      sql.exec(`DELETE FROM ${table} WHERE kind=? AND id=?`, kind, id);
    },
  };
}
