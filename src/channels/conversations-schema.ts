/** SQL owned here; execution order and conditions stay with the caller. */
export const conversationsSchema = {
  createHubChannelConversations: `CREATE TABLE IF NOT EXISTS hub_channel_conversations (
      binding_id TEXT NOT NULL,
      conversation TEXT NOT NULL,
      session_id TEXT NOT NULL UNIQUE,
      party_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_event_at INTEGER NOT NULL,
      handoff_json TEXT NOT NULL DEFAULT '{"state":"agent","version":0}' CHECK (json_valid(handoff_json)),
      notify_due_at INTEGER,
      PRIMARY KEY (binding_id, conversation)
    ) STRICT`,
  createHubChannelChatOnlySessions: `CREATE TABLE IF NOT EXISTS hub_channel_chat_only_sessions (
      session_id TEXT PRIMARY KEY
    ) STRICT`,
  createHubChannelConversationAliases: `CREATE TABLE IF NOT EXISTS hub_channel_conversation_aliases (
      binding_id TEXT NOT NULL,
      alias TEXT NOT NULL,
      conversation TEXT NOT NULL,
      PRIMARY KEY (binding_id,alias)
    ) STRICT`,
  createHubChannelIntake: `CREATE TABLE IF NOT EXISTS hub_channel_intake (
      binding_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      conversation TEXT NOT NULL,
      party_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      text TEXT NOT NULL,
      images TEXT,
      context TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending','accepted','held')),
      command_id TEXT,
      received_at INTEGER NOT NULL,
      body_digest TEXT,
      PRIMARY KEY (binding_id, event_id)
    ) STRICT`,
  alterHubChannelIntake:
    "ALTER TABLE hub_channel_intake ADD COLUMN party_key TEXT NOT NULL DEFAULT ''",
  alterHubChannelIntakeImages:
    "ALTER TABLE hub_channel_intake ADD COLUMN images TEXT",
  alterHubChannelIntakeContext:
    "ALTER TABLE hub_channel_intake ADD COLUMN context TEXT",
  createHubChannelParties: `CREATE TABLE IF NOT EXISTS hub_channel_parties (
      binding_id TEXT NOT NULL,
      party_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (binding_id,party_key)
    ) STRICT`,
  createHubChannelIntakeBodyDigest:
    "CREATE UNIQUE INDEX IF NOT EXISTS hub_channel_intake_body_digest ON hub_channel_intake(binding_id, body_digest) WHERE body_digest IS NOT NULL",
  createHubChannelIntakeBinding:
    "CREATE INDEX IF NOT EXISTS hub_channel_intake_binding ON hub_channel_intake(binding_id, received_at)",
  createHubChannelIntakeAuthor:
    "CREATE INDEX IF NOT EXISTS hub_channel_intake_author ON hub_channel_intake(binding_id, party_key, received_at)",
  createHubChannelPartiesCreated:
    "CREATE INDEX IF NOT EXISTS hub_channel_parties_created ON hub_channel_parties(binding_id,created_at)",
  createHubChannelBans: `CREATE TABLE IF NOT EXISTS hub_channel_bans (
      binding_id TEXT NOT NULL,
      conversation TEXT NOT NULL,
      banned_at INTEGER NOT NULL,
      PRIMARY KEY (binding_id, conversation)
    ) STRICT`,
  createHubChannelTakeovers: `CREATE TABLE IF NOT EXISTS hub_channel_takeovers (
      session_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      member_id TEXT NOT NULL,
      member_name TEXT NOT NULL,
      previous_member_id TEXT,
      taken_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, version)
    ) STRICT`,
  createHubChannelTurns: `CREATE TABLE IF NOT EXISTS hub_channel_turns (
      session_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      handoff_version INTEGER NOT NULL,
      PRIMARY KEY (session_id, command_id)
    ) STRICT`,
  createHubChannelReplyDelivery: `CREATE TABLE IF NOT EXISTS hub_channel_reply_delivery (
      session_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('message','settlement')),
      reply_id TEXT NOT NULL,
      delivered INTEGER NOT NULL CHECK(delivered IN (0,1)),
      PRIMARY KEY (session_id, command_id, kind, reply_id)
    ) STRICT`,
};
