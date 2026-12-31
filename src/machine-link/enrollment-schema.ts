/** SQL owned here; execution order and conditions stay with the caller. */
export const enrollmentSchema = {
  createHubMachineDevices: `CREATE TABLE IF NOT EXISTS hub_machine_devices (
    device_id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    login_id TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    input TEXT NOT NULL,
    public_key TEXT NOT NULL UNIQUE,
    machine_label TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
    fence_epoch INTEGER NOT NULL DEFAULT 0
      CHECK(fence_epoch BETWEEN 0 AND 9007199254740991)
  ) STRICT`,
  alterHubMachineDevices:
    "ALTER TABLE hub_machine_devices ADD COLUMN work_from TEXT NOT NULL DEFAULT 'member' CHECK(work_from IN ('member','team','owner'))",
  alterHubMachineDevices2:
    "ALTER TABLE hub_machine_devices ADD COLUMN approved_login_id TEXT",
  createHubMachineDevicesApproval:
    "CREATE UNIQUE INDEX hub_machine_devices_approval ON hub_machine_devices(member_id, approved_login_id)",
  createHubMachineAgents: `CREATE TABLE IF NOT EXISTS hub_machine_agents (
    device_id TEXT NOT NULL REFERENCES hub_machine_devices(device_id),
    selection INTEGER NOT NULL,
    agent_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(device_id, selection)
  ) STRICT`,
};
