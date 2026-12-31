/** SQL owned here; execution order and conditions stay with the caller. */
export const workflowsSchema = {
  createStandaloneWorkflowLibrary: `CREATE TABLE IF NOT EXISTS standalone_workflow_library (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), installation_id TEXT NOT NULL
    ) STRICT`,
};
