/** SQL owned here; execution order and conditions stay with the caller. */
export const agentsSchema = {
  dropIF: "DROP TABLE IF EXISTS agent_instructions",
  createVisits:
    "CREATE TABLE IF NOT EXISTS visits (agent_id TEXT NOT NULL, session_id TEXT NOT NULL, visited_at INTEGER NOT NULL, PRIMARY KEY (agent_id, session_id)) STRICT",
  createCounters:
    "CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT",
  createAppToolPolicies:
    "CREATE TABLE IF NOT EXISTS app_tool_policies (agent_id TEXT PRIMARY KEY, policy TEXT NOT NULL) STRICT",
};
