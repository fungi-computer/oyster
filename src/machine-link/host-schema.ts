/** SQL owned here; execution order and conditions stay with the caller. */
export const hostSchema = {
  createHubMachineMailAuthority: `CREATE TABLE IF NOT EXISTS hub_machine_mail_authority (
      mail_key TEXT PRIMARY KEY,
      source TEXT NOT NULL
    ) STRICT`,
  createHubMachineMailRefused: `CREATE TABLE IF NOT EXISTS hub_machine_mail_refused (
      mail_key TEXT PRIMARY KEY
    ) STRICT`,
};
