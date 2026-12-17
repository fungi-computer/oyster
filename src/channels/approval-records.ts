import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { z } from "zod";

const openRow = z.object({ count: z.number().int().nonnegative() });
const bindingRow = z.object({ binding_id: z.string().min(1) });

/** Host-local provenance beside the unchanged approvals ledger. */
export class ApprovalChannelRecords {
  constructor(private readonly storage: WatchdogSqliteOwner) {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS approval_channel_records (
      record_id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      created_at INTEGER NOT NULL CHECK(created_at >= 0)
    ) STRICT`);
  }

  /** Bind a parked record once; retries must never announce or rebind it. */
  park(recordId: string, bindingId: string, now: number): boolean {
    return (
      this.storage.sql
        .exec(
          "INSERT INTO approval_channel_records(record_id,binding_id,created_at) VALUES (?,?,?) ON CONFLICT(record_id) DO NOTHING RETURNING record_id",
          recordId,
          bindingId,
          now,
        )
        .toArray().length === 1
    );
  }

  /** Records that still owe a follow-up turn to this binding. */
  open(bindingId: string): number {
    const [row] = this.storage.sql
      .exec(
        "SELECT COUNT(*) AS count FROM approval_channel_records WHERE binding_id=?",
        bindingId,
      )
      .toArray();
    return openRow.parse(row).count;
  }

  /** Routing provenance, never answering authority. */
  binding(recordId: string): string | null {
    const [row] = this.storage.sql
      .exec(
        "SELECT binding_id FROM approval_channel_records WHERE record_id=?",
        recordId,
      )
      .toArray();
    return row === undefined ? null : bindingRow.parse(row).binding_id;
  }

  /** Native cancellation ends delivery silently; remove only its provenance, one bounded pass. */
  pruneCancelled(): number {
    return this.storage.sql
      .exec(
        `DELETE FROM approval_channel_records WHERE record_id IN (
        SELECT c.record_id FROM approval_channel_records c
        JOIN approval_deliveries d ON d.record_id=c.record_id
        WHERE d.state='cancelled' ORDER BY c.record_id LIMIT 100
      ) RETURNING record_id`,
      )
      .toArray().length;
  }

  /** Delivery is finished, so the provenance no longer has a consumer. */
  finish(recordId: string): void {
    this.storage.sql.exec(
      "DELETE FROM approval_channel_records WHERE record_id=?",
      recordId,
    );
  }
}
