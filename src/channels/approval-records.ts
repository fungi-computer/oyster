import type { ApprovalAdmissionRefusal } from "@fungi.computer/approvals";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { z } from "zod";
import { approvalRecordsSchema } from "./approval-records-schema.js";

/** Bounds open approval cards and their owed Agent follow-ups for one channel binding. */
export const MAX_PENDING_CHANNEL_APPROVALS = 5;
/** Plain words for the refusal at that bound. */
export const CHANNEL_APPROVAL_LIMIT_MESSAGE =
  "This channel already has 5 approval requests waiting for an answer or a result. Ask again once they finish.";

const openRow = z.object({ count: z.number().int().nonnegative() });
const bindingRow = z.object({ binding_id: z.string().min(1) });
const recordRow = z.object({ record_id: z.string().min(1) });

/** Host-local provenance beside the unchanged approvals ledger. */
export class ApprovalChannelRecords {
  constructor(private readonly storage: WatchdogSqliteOwner) {
    storage.sql.exec(approvalRecordsSchema.createApprovalChannelRecords);
    storage.sql.exec(approvalRecordsSchema.createApprovalChannelOutcomeNotices);
    // Quotas include every inherited source; notification routing remains singular.
    storage.sql.exec(approvalRecordsSchema.createApprovalChannelQuotas);
    storage.sql.exec(approvalRecordsSchema.createApprovalChannelQuotasBinding);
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

  /**
   * Approval slots this binding still holds at `now`: a pending request until
   * its `expiresAt`, and approved work until its result delivery finishes. An
   * expired request frees its slot even while its expiry notice is owed.
   */
  open(bindingId: string, now: number): number {
    const [row] = this.storage.sql
      .exec(
        `SELECT COUNT(*) AS count FROM approval_records r
         WHERE r.record_id IN (
           SELECT record_id FROM approval_channel_records WHERE binding_id=?
           UNION SELECT record_id FROM approval_channel_quotas WHERE binding_id=?
         )
           AND json_extract(r.record_json, '$.state') <> 'expired'
           AND (json_extract(r.record_json, '$.state') NOT IN ('requested','pending')
             OR json_extract(r.record_json, '$.expiresAt')>?)
           AND (
             json_extract(r.record_json, '$.state') IN ('requested','pending','approved','claimed')
             OR EXISTS (SELECT 1 FROM approval_deliveries d WHERE d.record_id=r.record_id AND d.state='owed')
           )`,
        bindingId,
        bindingId,
        now,
      )
      .toArray();
    return openRow.parse(row).count;
  }

  /** The refusal for a new request, or null while the binding has room. Runs inside the ledger's write transaction. */
  admission(bindingId: string, now: number): ApprovalAdmissionRefusal | null {
    return this.open(bindingId, now) < MAX_PENDING_CHANNEL_APPROVALS
      ? null
      : {
          refusalCode: "channel_approval_limit",
          refusalDetail: CHANNEL_APPROVAL_LIMIT_MESSAGE,
        };
  }

  /**
   * Re-admit the same credit-denied record before its explicit retry. The ledger
   * calls this inside its answer transaction; retained bindings become occupied
   * by the approved state in that transaction, never by a new reservation owner.
   */
  retryAdmission(
    recordId: string,
    now: number,
  ): ApprovalAdmissionRefusal | null {
    const creditDenied =
      this.storage.sql
        .exec(
          "SELECT record_id FROM approval_records WHERE record_id=? AND json_extract(record_json,'$.state')='denied' AND json_extract(record_json,'$.refusalCode')='credit_required' LIMIT 1",
          recordId,
        )
        .toArray().length === 1;
    if (!creditDenied)
      throw new Error("Retry admission requires an existing credit refusal");
    const bindings = this.storage.sql
      .exec(
        "SELECT binding_id FROM approval_channel_records WHERE record_id=? UNION SELECT binding_id FROM approval_channel_quotas WHERE record_id=?",
        recordId,
        recordId,
      )
      .toArray()
      .map((row) => bindingRow.parse(row).binding_id);
    // A denied result that is still owed already occupies one place in each
    // retained binding. Count other work, not the same place twice.
    const ownPlace = this.storage.sql
      .exec(
        "SELECT record_id FROM approval_deliveries WHERE record_id=? AND state='owed' LIMIT 1",
        recordId,
      )
      .toArray().length;
    for (const binding of bindings) {
      const occupied = this.open(binding, now);
      if (occupied < ownPlace)
        throw new Error("Retry binding lost its owed result");
      if (occupied - ownPlace >= MAX_PENDING_CHANNEL_APPROVALS)
        return {
          refusalCode: "channel_approval_limit",
          refusalDetail: CHANNEL_APPROVAL_LIMIT_MESSAGE,
        };
    }
    return null;
  }

  /** Reserve all causes atomically; an already-held slot survives an identical replay. */
  reserve(
    recordId: string,
    bindingIds: readonly string[],
    now: number,
  ): ApprovalAdmissionRefusal | null {
    return this.storage.transactionSync(() => {
      const bindings = [...new Set(bindingIds)];
      for (const bindingId of bindings) {
        const held =
          this.storage.sql
            .exec(
              `SELECT record_id FROM approval_channel_records WHERE record_id=? AND binding_id=?
           UNION SELECT record_id FROM approval_channel_quotas WHERE record_id=? AND binding_id=? LIMIT 1`,
              recordId,
              bindingId,
              recordId,
              bindingId,
            )
            .toArray().length > 0;
        if (held) continue;
        const refusal = this.admission(bindingId, now);
        if (refusal !== null) return refusal;
      }
      for (const bindingId of bindings)
        this.storage.sql.exec(
          "INSERT OR IGNORE INTO approval_channel_quotas(record_id,binding_id) VALUES (?,?)",
          recordId,
          bindingId,
        );
      return null;
    });
  }

  /** Count a card that is already filed; its admission was decided before. */
  hold(recordId: string, bindingId: string): void {
    this.storage.sql.exec(
      "INSERT OR IGNORE INTO approval_channel_quotas(record_id,binding_id) VALUES (?,?)",
      recordId,
      bindingId,
    );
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

  /** Claim one best-effort public notice before I/O, independently of Agent retries. */
  claimOutcomeNotice(recordId: string): boolean {
    return (
      this.storage.sql
        .exec(
          `INSERT INTO approval_channel_outcome_notices(record_id)
       SELECT record_id FROM approval_channel_records WHERE record_id=?
       ON CONFLICT(record_id) DO NOTHING RETURNING record_id`,
          recordId,
        )
        .toArray().length === 1
    );
  }

  /** Native cancellation ends delivery silently; remove only its provenance, one bounded pass. */
  pruneCancelled(): number {
    return this.storage.transactionSync(() => {
      const records = this.storage.sql
        .exec(
          `SELECT record_id FROM approval_deliveries
         WHERE state='cancelled' AND record_id IN (
           SELECT record_id FROM approval_channel_records
           UNION SELECT record_id FROM approval_channel_quotas
         ) ORDER BY record_id LIMIT 100`,
        )
        .toArray()
        .map((row) => recordRow.parse(row).record_id);
      for (const recordId of records) this.finish(recordId);
      return records.length;
    });
  }

  /** Delivery is finished, so the provenance no longer has a consumer. */
  finish(recordId: string): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        "DELETE FROM approval_channel_quotas WHERE record_id=?",
        recordId,
      );
      this.storage.sql.exec(
        "DELETE FROM approval_channel_records WHERE record_id=?",
        recordId,
      );
    });
  }
}
