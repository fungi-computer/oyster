/** SQL owned here; execution order and conditions stay with the caller. */
export const workflowHostSchema = {
  createStandaloneWorkflowCallers: `CREATE TABLE IF NOT EXISTS standalone_workflow_callers (
    run_id TEXT PRIMARY KEY, caller TEXT NOT NULL
  ) STRICT`,
  createStandaloneWorkflowGitNodes: `CREATE TABLE IF NOT EXISTS standalone_workflow_git_nodes (
    idempotency_key TEXT PRIMARY KEY, run_id TEXT NOT NULL, record TEXT NOT NULL
  ) STRICT`,
  createStandaloneWorkflowCatalog: `CREATE TABLE IF NOT EXISTS standalone_workflow_catalog (
    installation_id TEXT PRIMARY KEY, release_key TEXT NOT NULL, record TEXT NOT NULL
  ) STRICT`,
};
