/** SQL owned here; execution order and conditions stay with the caller. */
export const discordFollowOutputSchema = {
  createDiscordFollowOutputEvents: `CREATE TABLE IF NOT EXISTS discord_follow_output_events (
      event_id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      approval_id TEXT UNIQUE
    ) STRICT`,
  createDiscordFollowDaily: `CREATE TABLE IF NOT EXISTS discord_follow_daily (
      binding_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      admitted_at INTEGER NOT NULL,
      send_at INTEGER,
      PRIMARY KEY(binding_id,event_id)
    ) STRICT`,
  createDiscordFollowDailyTime:
    "CREATE INDEX IF NOT EXISTS discord_follow_daily_time ON discord_follow_daily(binding_id,admitted_at,send_at)",
  createDiscordFollowCreditRecovery: `CREATE TABLE IF NOT EXISTS discord_follow_credit_recovery (
      binding_id TEXT PRIMARY KEY,
      resumed_at INTEGER,
      sources_json TEXT NOT NULL
    ) STRICT`,
};
