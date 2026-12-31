/** SQL owned here; execution order and conditions stay with the caller. */
export const approvalRecordsSchema = {
  createApprovalChannelRecords: `CREATE TABLE IF NOT EXISTS approval_channel_records (
      record_id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      created_at INTEGER NOT NULL CHECK(created_at >= 0)
    ) STRICT`,
  createApprovalChannelOutcomeNotices: `CREATE TABLE IF NOT EXISTS approval_channel_outcome_notices (
      record_id TEXT PRIMARY KEY REFERENCES approval_channel_records(record_id) ON DELETE CASCADE
    ) STRICT`,
  createApprovalChannelQuotas: `CREATE TABLE IF NOT EXISTS approval_channel_quotas (
      record_id TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      PRIMARY KEY (record_id, binding_id)
    ) STRICT`,
  createApprovalChannelQuotasBinding: `CREATE INDEX IF NOT EXISTS approval_channel_quotas_binding
      ON approval_channel_quotas(binding_id, record_id)`,
};
