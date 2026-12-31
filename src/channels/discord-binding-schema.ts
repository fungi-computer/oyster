/** SQL owned here; execution order and conditions stay with the caller. */
export const discordBindingSql = {
  createOysterDiscordBindings: `CREATE TABLE IF NOT EXISTS oyster_discord_bindings (
      binding_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      application_id TEXT NOT NULL UNIQUE,
      token_credential_id TEXT NOT NULL,
      request_id TEXT UNIQUE,
      input_json TEXT,
      payload TEXT NOT NULL
    ) STRICT`,
};
