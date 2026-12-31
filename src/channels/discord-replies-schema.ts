/** SQL owned here; execution order and conditions stay with the caller. */
export const discordRepliesSchema = {
  createOysterDiscordReplies: `CREATE TABLE IF NOT EXISTS oyster_discord_replies (
    interaction_id TEXT PRIMARY KEY,
    binding_id TEXT NOT NULL,
    application_id TEXT NOT NULL,
    sealed_token TEXT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    text TEXT NOT NULL,
    echo TEXT,
    display_name TEXT,
    delivered_parts INTEGER NOT NULL DEFAULT 0,
    still_working INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    command_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('waiting','expired','failed')),
    attempts INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    closed_at INTEGER
  ) STRICT`,
};
