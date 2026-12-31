/** SQL owned here; execution order and conditions stay with the caller. */
export const machineLinkSchema = {
  createStandaloneMachineEnrollKeys:
    "CREATE TABLE IF NOT EXISTS standalone_machine_enroll_keys (key_id TEXT PRIMARY KEY, request_id TEXT NOT NULL) STRICT",
};
