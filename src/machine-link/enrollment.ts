import { defineIdFamily } from "@fungi.computer/cairn/id";
import { importSeamVerifiers } from "@fungi.computer/seam";
import {
  machineAgentModes,
  machineLinkApproved,
  type MachineLinkFacts,
  type MachineWorkFrom,
} from "@fungi.computer/seam/machine-link-protocol";
import type { MachineAgentHome } from "./home.js";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { z } from "zod";

const identity = z.string().min(1).max(256);
const selectedAgent = z.strictObject({
  name: z.string().trim().min(1).max(256),
  /**
   * The permission mode the machine says this Agent has. A host whose links a
   * person approves needs it; a link saved before it was sent replays without.
   */
  mode: z.enum(machineAgentModes).exactOptional(),
});

/** Public keys and selected identities only; a local store path never crosses. */
export const machineEnrollmentSchema = z.strictObject({
  requestId: identity,
  publicKey: z.base64().length(44),
  machineLabel: z.string().trim().min(1).max(256),
  agents: z.array(selectedAgent).max(256),
  /**
   * Let any member's work reach this machine. Absent, it takes only the work of
   * the member who links it, and an earlier request replays unchanged.
   */
  openToTeam: z.literal(true).exactOptional(),
});
export type MachineEnrollment = z.infer<typeof machineEnrollmentSchema>;

/** Trusted Local OAuth facts, never supplied in the public enrollment body. */
export const machineMemberSchema = z.strictObject({
  memberId: identity,
  clientId: identity,
  loginId: identity,
});
export type MachineMember = z.infer<typeof machineMemberSchema>;

/**
 * What a host with members decides about one join. A host with one owner, whose
 * enrollment key is itself the owner's approval, passes none.
 */
export type MachineLinkApproval = Readonly<{
  /**
   * What a person approved on the host's own page a moment ago and the sign-in
   * that came of it, or null when nobody approved a link to this Team. It
   * counts once, for exactly those facts.
   */
  approved: Readonly<{ loginId: string; link: MachineLinkFacts }> | null;
}>;

/** Server-selected issuer facts; omitted fields match all of this member's devices. */
export const machineLoginSelectionSchema = z.strictObject({
  clientId: identity.optional(),
  loginId: identity.optional(),
});
export type MachineLoginSelection = z.infer<typeof machineLoginSelectionSchema>;

/** Host-owned Agent identities over the enrollment's own store. */
export type MachineAgentReservations = Readonly<{
  /** The same receipt yields the same Team Agent; no hosted Agent is opened. */
  reserve(
    reservation: Readonly<{
      memberId: string;
      requestId: string;
      name: string;
    }>,
  ): Readonly<{ agentId: string }>;
  /** Take the Agent out of the Team and free its name. */
  release(agent: Readonly<{ memberId: string; agentId: string }>): void;
}>;

const ids = defineIdFamily({
  family: "machine-enrollment",
  version: 1,
  kinds: { device: { prefix: "machine" } },
});
const rowSchema = z.strictObject({
  device_id: identity,
  member_id: identity,
  client_id: identity,
  login_id: identity,
  input: z.string(),
});
const mappingSchema = z.strictObject({
  selection: z.number().int().min(0).max(255),
  agent_id: identity,
});
const limitsSchema = z.strictObject({
  machines: z.number().int().positive(),
  agentsPerMachine: z.number().int().positive().max(256),
});

/** Honest enrollment refusals; none denotes command acceptance. */
export class MachineEnrollmentRefused extends Error {
  constructor(
    readonly reason:
      | "request_conflict"
      | "capacity"
      | "device_revoked"
      | "login_not_current"
      | "approval_required",
  ) {
    super(reason);
    this.name = "MachineEnrollmentRefused";
  }
}

/**
 * Team-owned enrollment state over the ordinary Agent directory, not a second
 * hosted runtime. Its caller must supply the live, member-authorized identity.
 * Limits are captured host policy; this module does not invent a Team quota.
 */
export function createMachineEnrollment(options: {
  owner: WatchdogSqliteOwner;
  limits: z.infer<typeof limitsSchema>;
  authorizeMember: (memberId: string) => Promise<void>;
  authorizeLogin: (member: MachineMember) => Promise<boolean>;
  onAgentCreated: (agentId: string) => void;
  /** Claim host enrollment authority inside the identity commit, never schema setup. */
  claimEnrollment?: () => void;
  /** The host's Agent directory, opened over this enrollment's store. */
  agents: (sql: WatchdogSqliteOwner["sql"]) => MachineAgentReservations;
}) {
  const { owner } = options;
  const limits = limitsSchema.parse(options.limits);
  const reservations = options.agents(owner.sql);
  owner.sql.exec(`CREATE TABLE IF NOT EXISTS hub_machine_devices (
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
  ) STRICT`);
  // Links from before this choice existed take only their own member's work.
  owner.transactionSync(() => {
    const columns = owner.sql
      .exec("PRAGMA table_info(hub_machine_devices)")
      .toArray();
    if (!columns.some((column) => column.name === "work_from")) {
      owner.sql.exec(
        "ALTER TABLE hub_machine_devices ADD COLUMN work_from TEXT NOT NULL DEFAULT 'member' CHECK(work_from IN ('member','team','owner'))",
      );
      owner.sql.exec(
        "ALTER TABLE hub_machine_devices ADD COLUMN approved_login_id TEXT",
      );
      owner.sql.exec(
        "CREATE UNIQUE INDEX hub_machine_devices_approval ON hub_machine_devices(member_id, approved_login_id)",
      );
    }
  });
  owner.sql.exec(`CREATE TABLE IF NOT EXISTS hub_machine_agents (
    device_id TEXT NOT NULL REFERENCES hub_machine_devices(device_id),
    selection INTEGER NOT NULL,
    agent_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(device_id, selection)
  ) STRICT`);

  const mappings = (deviceId: string) =>
    owner.sql
      .exec(
        "SELECT selection, agent_id FROM hub_machine_agents WHERE device_id = ? ORDER BY selection",
        deviceId,
      )
      .toArray()
      .map((row) => {
        const parsed = mappingSchema.parse(row);
        return { selection: parsed.selection, agentId: parsed.agent_id };
      });

  const joined = (
    deviceId: string,
    input: MachineEnrollment,
    memberId: string,
  ) => ({
    deviceId,
    agents: mappings(deviceId),
    memberId,
    openToTeam: input.openToTeam === true,
  });

  const enroll = async (
    rawMember: MachineMember,
    raw: MachineEnrollment,
    approval?: MachineLinkApproval,
  ) => {
    const member = machineMemberSchema.parse(rawMember);
    const { memberId } = member;
    const input = machineEnrollmentSchema.parse(raw);
    // Use the maintained Ed25519 decoder before storing an unusable pin.
    await importSeamVerifiers({ device: input.publicKey });
    await options.authorizeMember(memberId);
    const canonical = JSON.stringify(input);
    return owner.transactionSync(() => {
      options.claimEnrollment?.();
      const prior = owner.sql
        .exec(
          "SELECT device_id, member_id, client_id, login_id, input FROM hub_machine_devices WHERE request_id = ?",
          input.requestId,
        )
        .toArray()[0];
      if (prior !== undefined) {
        const row = rowSchema.parse(prior);
        if (row.member_id !== memberId || row.input !== canonical)
          throw new MachineEnrollmentRefused("request_conflict");
        const revoked = z
          .object({ revoked: z.number() })
          .parse(
            owner.sql
              .exec(
                "SELECT revoked FROM hub_machine_devices WHERE device_id = ?",
                row.device_id,
              )
              .toArray()[0],
          ).revoked;
        if (revoked !== 0) throw new MachineEnrollmentRefused("device_revoked");
        // A new sign-in by the same person on the same machine: the replayed
        // receipt moves the device to the login that was just admitted.
        owner.sql.exec(
          "UPDATE hub_machine_devices SET client_id = ?, login_id = ? WHERE device_id = ?",
          member.clientId,
          member.loginId,
          row.device_id,
        );
        return joined(row.device_id, input, memberId);
      }
      // An Agent on the machine holds the saved sign-in and any terminal, so
      // only the host's own page can tell that a person wants this link.
      if (
        approval !== undefined &&
        (approval.approved === null ||
          !machineLinkApproved(approval.approved.link, input) ||
          owner.sql
            .exec(
              "SELECT 1 FROM hub_machine_devices WHERE member_id = ? AND approved_login_id = ?",
              memberId,
              approval.approved.loginId,
            )
            .toArray().length > 0)
      )
        throw new MachineEnrollmentRefused("approval_required");
      // Bound retained identity/replay history, including revoked devices;
      // counting only active devices would leave that history unbounded.
      const count = z
        .object({ count: z.number().int().nonnegative() })
        .parse(
          owner.sql
            .exec("SELECT COUNT(*) AS count FROM hub_machine_devices")
            .toArray()[0],
        ).count;
      if (
        count >= limits.machines ||
        input.agents.length > limits.agentsPerMachine
      )
        throw new MachineEnrollmentRefused("capacity");
      if (
        owner.sql
          .exec(
            "SELECT 1 FROM hub_machine_devices WHERE public_key = ?",
            input.publicKey,
          )
          .toArray().length > 0
      )
        throw new MachineEnrollmentRefused("request_conflict");
      const deviceId = ids.device.generate();
      owner.sql.exec(
        "INSERT INTO hub_machine_devices(device_id, member_id, client_id, login_id, request_id, input, public_key, machine_label, work_from, approved_login_id) VALUES(?,?,?,?,?,?,?,?,?,?)",
        deviceId,
        memberId,
        member.clientId,
        member.loginId,
        input.requestId,
        canonical,
        input.publicKey,
        input.machineLabel,
        approval === undefined
          ? "owner"
          : input.openToTeam === true
            ? "team"
            : "member",
        approval?.approved?.loginId ?? null,
      );
      for (const [index, selected] of input.agents.entries()) {
        // A bounded server-owned receipt, stable across retries.
        const agent = reservations.reserve({
          memberId,
          requestId: `${deviceId}:${String(index)}`,
          name: selected.name,
        });
        owner.sql.exec(
          "INSERT INTO hub_machine_agents(device_id, selection, agent_id) VALUES(?,?,?)",
          deviceId,
          index,
          agent.agentId,
        );
        options.onAgentCreated(agent.agentId);
      }
      return joined(deviceId, input, memberId);
    });
  };
  const device = (deviceId: string) => {
    const row = owner.sql
      .exec(
        "SELECT device_id, member_id, client_id, login_id, public_key, machine_label, fence_epoch FROM hub_machine_devices WHERE device_id = ? AND revoked = 0",
        deviceId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    const value = z
      .strictObject({
        device_id: identity,
        member_id: identity,
        client_id: identity,
        login_id: identity,
        public_key: z.string(),
        machine_label: z.string(),
        fence_epoch: z.int().nonnegative(),
      })
      .parse(row);
    return {
      deviceId: value.device_id,
      memberId: value.member_id,
      clientId: value.client_id,
      loginId: value.login_id,
      publicKey: value.public_key,
      machineLabel: value.machine_label,
      fenceEpoch: value.fence_epoch,
    };
  };
  const home = (agentId: string): MachineAgentHome | null => {
    const row = owner.sql
      .exec(
        `SELECT a.selection, d.device_id, d.member_id, d.work_from, d.input FROM hub_machine_agents a
       JOIN hub_machine_devices d ON d.device_id = a.device_id WHERE a.agent_id = ?`,
        agentId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    const value = z
      .strictObject({
        selection: z.number().int().min(0).max(255),
        device_id: identity,
        member_id: identity,
        work_from: z.enum(["member", "team", "owner"]),
        input: z.string(),
      })
      .parse(row);
    const workFrom: MachineWorkFrom =
      value.work_from === "member"
        ? { kind: "member", memberId: value.member_id }
        : { kind: value.work_from };
    const approvedMode = machineEnrollmentSchema.parse(JSON.parse(value.input))
      .agents[value.selection]?.mode;
    const machine = {
      kind: "machine",
      deviceId: value.device_id,
      workFrom,
    } as const;
    return approvedMode === undefined ? machine : { ...machine, approvedMode };
  };
  /** Retire the key for good. The Agents stay until the caller removes them. */
  const retire = (memberId: string, deviceId: string) =>
    owner.transactionSync(() => {
      const current = device(deviceId);
      if (current?.memberId !== memberId) return false;
      owner.sql.exec(
        "UPDATE hub_machine_devices SET revoked = 1, fence_epoch = fence_epoch + 1 WHERE device_id = ?",
        deviceId,
      );
      return true;
    });
  /** A person removes the computer: its Agents leave the Team with it. */
  const revoke = (memberId: string, deviceId: string) =>
    owner.transactionSync(() => {
      if (!retire(memberId, deviceId)) return false;
      for (const { agentId } of mappings(deviceId))
        reservations.release({ memberId, agentId });
      return true;
    });
  const authorizeDevice = async (deviceId: string) => {
    const current = device(deviceId);
    if (current === null) throw new MachineEnrollmentRefused("device_revoked");
    await options.authorizeMember(current.memberId);
    if (
      !(await options.authorizeLogin({
        memberId: current.memberId,
        clientId: current.clientId,
        loginId: current.loginId,
      }))
    )
      throw new MachineEnrollmentRefused("login_not_current");
    // The primary login read yields to other RPCs. A concurrent per-device
    // revoke must win before this call lends the device to transport again.
    const authorized = device(deviceId);
    if (authorized === null)
      throw new MachineEnrollmentRefused("device_revoked");
    return authorized;
  };
  /** Retained rows include revoked devices: their replay owner still exists. */
  const retainedDevices = () =>
    owner.sql
      .exec(
        "SELECT device_id, member_id, client_id, login_id, revoked, fence_epoch FROM hub_machine_devices ORDER BY device_id",
      )
      .toArray()
      .map((raw) => {
        const row = z
          .strictObject({
            device_id: identity,
            member_id: identity,
            client_id: identity,
            login_id: identity,
            revoked: z.union([z.literal(0), z.literal(1)]),
            fence_epoch: z.int().nonnegative(),
          })
          .parse(raw);
        return {
          deviceId: row.device_id,
          memberId: row.member_id,
          clientId: row.client_id,
          loginId: row.login_id,
          revoked: row.revoked === 1,
          fenceEpoch: row.fence_epoch,
        };
      });
  /** Commit the authority fence before attempting any remote socket close. */
  const fenceDevice = (deviceId: string): number | null =>
    owner.transactionSync(() => {
      const row = owner.sql
        .exec(
          "UPDATE hub_machine_devices SET fence_epoch = fence_epoch + 1 WHERE device_id = ? RETURNING fence_epoch",
          deviceId,
        )
        .toArray()[0];
      return row === undefined
        ? null
        : z.strictObject({ fence_epoch: z.int().nonnegative() }).parse(row)
            .fence_epoch;
    });
  const fenceSelected = (devices: ReturnType<typeof retainedDevices>) =>
    devices.map(({ deviceId }) => {
      const fenceEpoch = fenceDevice(deviceId);
      if (fenceEpoch === null) throw new Error("Retained device disappeared");
      return { deviceId, fenceEpoch };
    });
  /** Logout/removal closes old sockets, but does not retire keys or replay. */
  const fenceLogins = (memberId: string, selection: MachineLoginSelection) =>
    owner.transactionSync(() =>
      fenceSelected(
        retainedDevices().filter(
          (device) =>
            device.memberId === memberId &&
            (selection.clientId === undefined ||
              device.clientId === selection.clientId) &&
            (selection.loginId === undefined ||
              device.loginId === selection.loginId),
        ),
      ),
    );
  /** Leaving the Team retires its links; rejoining needs a fresh approval. */
  const fenceMember = (memberId: string) =>
    owner.transactionSync(() =>
      retainedDevices()
        .filter((device) => device.memberId === memberId)
        .map((device) => {
          if (!device.revoked && !revoke(memberId, device.deviceId))
            throw new Error("Device retirement did not commit");
          return {
            deviceId: device.deviceId,
            fenceEpoch: device.fenceEpoch + (device.revoked ? 0 : 1),
          };
        }),
    );
  /** Irreversible erasure acceptance, not suspension. Keep every roster row
   * until its link's replay and storage have been erased and read back.
   */
  const retireAllForErasure = () =>
    owner.transactionSync(() => {
      for (const device of retainedDevices()) {
        if (!device.revoked && !retire(device.memberId, device.deviceId))
          throw new Error("Device retirement did not commit");
      }
      return retainedDevices().map(({ deviceId, fenceEpoch }) => ({
        deviceId,
        fenceEpoch,
      }));
    });
  /** Revocation is irreversible. Keep its UNIQUE public-key row, even after
   * the device's link replay is erased; a resumable fence is not retirement.
   */
  const keyRetired = (deviceId: string): boolean =>
    retainedDevices().some(
      (device) => device.deviceId === deviceId && device.revoked,
    );
  return {
    enroll,
    device,
    home,
    revoke,
    authorizeDevice,
    retainedDevices,
    fenceDevice,
    fenceMember,
    fenceLogins,
    retireAllForErasure,
    keyRetired,
  };
}
