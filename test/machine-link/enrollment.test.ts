import { machineAgentReservations } from "@fungi.computer/shiitake/delegation";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import {
  createAgentDirectory,
  type AgentGrant,
} from "@fungi.computer/shiitake/fleet";
import { importSeamVerifiers } from "@fungi.computer/seam";
import {
  createMachineEnrollment,
  type MachineMember,
} from "../../src/machine-link/enrollment.js";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import type { MachineLinkFacts } from "@fungi.computer/seam/machine-link-protocol";

const pair = await crypto.subtle.generateKey("Ed25519", true, [
  "sign",
  "verify",
]);
if (!("publicKey" in pair))
  throw new Error("Ed25519 did not generate a key pair");
const exported = await crypto.subtle.exportKey("raw", pair.publicKey);
if (!(exported instanceof ArrayBuffer))
  throw new Error("Raw Ed25519 export did not return bytes");
const rawKey = new Uint8Array(exported);
const publicKey = btoa(String.fromCharCode(...rawKey));
const grant: AgentGrant = {
  agents: "all",
  actions: ["read"],
  expiresAt: Number.MAX_SAFE_INTEGER,
  provenance: { actor: "member" },
};
const selected = { name: "Laptop Agent" };
const input = {
  requestId: "join-once",
  publicKey,
  machineLabel: "My laptop",
  agents: [selected],
};
const limits = { machines: 2, agentsPerMachine: 4 };
const member = {
  memberId: "member",
  clientId: "local-client",
  loginId: "live-login",
};
const announced: string[] = [];
const open = (
  owner: WatchdogSqliteOwner,
  policy = limits,
  authorizeLogin: (member: MachineMember) => Promise<boolean> = () =>
    Promise.resolve(true),
) =>
  createMachineEnrollment({
    agents: machineAgentReservations,
    owner,
    limits: policy,
    authorizeLogin,
    authorizeMember: (memberId) => {
      if (memberId !== "member" && memberId !== "other-member")
        return Promise.reject(new Error("not_member"));
      return Promise.resolve();
    },
    onAgentCreated: (agentId) => {
      announced.push(agentId);
    },
  });

await test("login fencing selects only the member's matching retained devices without retirement", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const enrollment = open(fromNodeSqlite(database), {
      machines: 8,
      agentsPerMachine: 4,
    });
    const enroll = async (principal: MachineMember, requestId: string) => {
      const keys = await crypto.subtle.generateKey("Ed25519", true, [
        "sign",
        "verify",
      ]);
      assert.ok("publicKey" in keys);
      const bytes = await crypto.subtle.exportKey("raw", keys.publicKey);
      assert.ok(bytes instanceof ArrayBuffer);
      return enrollment.enroll(principal, {
        ...input,
        requestId,
        agents: [{ name: requestId }],
        publicKey: btoa(String.fromCharCode(...new Uint8Array(bytes))),
      });
    };
    const first = await enroll(member, "first");
    const second = await enroll(
      { ...member, loginId: "other-login" },
      "second",
    );
    const outsider = await enroll(
      { ...member, memberId: "other-member" },
      "outsider",
    );
    assert.deepEqual(
      enrollment.fenceLogins(member.memberId, { loginId: member.loginId }),
      [{ deviceId: first.deviceId, fenceEpoch: 1 }],
    );
    assert.equal(enrollment.device(first.deviceId)?.fenceEpoch, 1);
    assert.equal(enrollment.device(second.deviceId)?.fenceEpoch, 0);
    assert.equal(enrollment.device(outsider.deviceId)?.fenceEpoch, 0);
    assert.deepEqual(
      enrollment.fenceLogins(member.memberId, { clientId: "missing" }),
      [],
    );
    assert.ok(enrollment.retainedDevices().every(({ revoked }) => !revoked));
    assert.deepEqual(
      enrollment
        .fenceMember(member.memberId)
        .map(({ deviceId }) => deviceId)
        .sort(),
      [first.deviceId, second.deviceId].sort(),
    );
    // Removal is not sign-out: adding the member again must not revive a link.
    await assert.rejects(enrollment.authorizeDevice(first.deviceId), {
      reason: "device_revoked",
    });
    await assert.rejects(enrollment.authorizeDevice(second.deviceId), {
      reason: "device_revoked",
    });
    assert.ok(enrollment.device(outsider.deviceId));
  } finally {
    database.close();
  }
});

await test("link approval columns migrate together or not at all", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`CREATE TABLE hub_machine_devices (
      device_id TEXT PRIMARY KEY, member_id TEXT NOT NULL,
      client_id TEXT NOT NULL, login_id TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE, input TEXT NOT NULL,
      public_key TEXT NOT NULL UNIQUE, machine_label TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0, fence_epoch INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE index_conflict (member_id TEXT);
    CREATE INDEX hub_machine_devices_approval ON index_conflict(member_id);`);
    const owner = fromNodeSqlite(database);
    assert.throws(() => open(owner), /already exists/);
    const columns = database
      .prepare("PRAGMA table_info(hub_machine_devices)")
      .all();
    assert.ok(!columns.some((column) => column.name === "work_from"));
    assert.ok(!columns.some((column) => column.name === "approved_login_id"));
    database.exec("DROP INDEX hub_machine_devices_approval");
    assert.doesNotThrow(() => open(owner));
  } finally {
    database.close();
  }
});

await test("erasure retires every live device, retains its roster, and is idempotent", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    const enrollment = open(owner);
    const joined = await enrollment.enroll(member, input);
    assert.deepEqual(enrollment.retireAllForErasure(), [
      { deviceId: joined.deviceId, fenceEpoch: 1 },
    ]);
    assert.equal(enrollment.device(joined.deviceId), null);
    assert.equal(enrollment.keyRetired(joined.deviceId), true);
    assert.equal(enrollment.retainedDevices().length, 1);
    assert.deepEqual(enrollment.retireAllForErasure(), [
      { deviceId: joined.deviceId, fenceEpoch: 1 },
    ]);
    await assert.rejects(enrollment.authorizeDevice(joined.deviceId), {
      reason: "device_revoked",
    });
  } finally {
    database.close();
  }
});

await test("selected Local Agent becomes one ordinary Team identity, stable over physical reopen", async () => {
  const work = await mkdtemp(join(tmpdir(), "mesh-enroll-"));
  let database = new DatabaseSync(join(work, "team.sqlite"));
  try {
    let owner = fromNodeSqlite(database);
    let enrollment = open(owner);
    const first = await enrollment.enroll(member, input);
    assert.equal(first.agents.length, 1);
    const mapping = first.agents[0];
    assert.ok(mapping);
    assert.ok(announced.includes(mapping.agentId));
    assert.equal(mapping.selection, 0);
    assert.deepEqual(
      createAgentDirectory(owner.sql)
        .list(grant)
        .map(({ agentId }) => agentId),
      [mapping.agentId],
    );
    assert.deepEqual(enrollment.home(mapping.agentId), {
      kind: "machine",
      deviceId: first.deviceId,
      workFrom: { kind: "owner" },
    });
    assert.equal(enrollment.home("unjoined"), null);
    await importSeamVerifiers({ [first.deviceId]: publicKey });
    database.close();
    database = new DatabaseSync(join(work, "team.sqlite"));
    owner = fromNodeSqlite(database);
    enrollment = open(owner);
    assert.deepEqual(await enrollment.enroll(member, input), first);
    await assert.rejects(
      enrollment.enroll({ ...member, memberId: "other-member" }, input),
      { reason: "request_conflict" },
    );
    await assert.rejects(
      enrollment.enroll({ ...member, memberId: "outsider" }, input),
      { message: "not_member" },
    );
    // The same person's next sign-in moves the same device to that login.
    const next = { ...member, clientId: "next", loginId: "another-login" };
    assert.deepEqual(await enrollment.enroll(next, input), first);
    assert.equal(enrollment.device(first.deviceId)?.clientId, "next");
    assert.equal(enrollment.device(first.deviceId)?.loginId, "another-login");
    await assert.rejects(
      enrollment.enroll(member, { ...input, machineLabel: "Changed intent" }),
      { reason: "request_conflict" },
    );
    assert.equal(enrollment.revoke("other-member", first.deviceId), false);
    assert.equal(enrollment.revoke("member", first.deviceId), true);
    assert.equal(enrollment.device(first.deviceId), null);
    await assert.rejects(enrollment.enroll(member, input), {
      reason: "device_revoked",
    });
    await assert.rejects(
      enrollment.enroll({ ...member, loginId: "third-login" }, input),
      { reason: "device_revoked" },
    );
  } finally {
    database.close();
    await rm(work, { recursive: true, force: true });
  }
});

await test("removing a computer removes its Agents from the Team and frees their names", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    const enrollment = open(owner);
    const directory = createAgentDirectory(owner.sql);
    const first = await enrollment.enroll(member, input);
    const [agent] = first.agents;
    assert.ok(agent);
    assert.equal(enrollment.revoke("other-member", first.deviceId), false);
    assert.equal(directory.list(grant).length, 1);
    assert.equal(enrollment.revoke(member.memberId, first.deviceId), true);
    assert.deepEqual(directory.list(grant), []);
    // Erasing the Team later still reaches the removed Agent and computer.
    assert.deepEqual(directory.listErasureIds(), [agent.agentId]);
    assert.equal(enrollment.keyRetired(first.deviceId), true);

    const keys = await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]);
    assert.ok("publicKey" in keys);
    const bytes = await crypto.subtle.exportKey("raw", keys.publicKey);
    assert.ok(bytes instanceof ArrayBuffer);
    const again = await enrollment.enroll(member, {
      ...input,
      requestId: "join-again",
      publicKey: btoa(String.fromCharCode(...new Uint8Array(bytes))),
    });
    assert.deepEqual(
      directory.list(grant).map(({ agentId, name }) => ({ agentId, name })),
      [{ agentId: again.agents[0]?.agentId, name: selected.name }],
    );
    // A closing Team keeps its list; its own erasure removes it.
    enrollment.retireAllForErasure();
    assert.equal(directory.list(grant).length, 1);
  } finally {
    database.close();
  }
});

await test("no default enrollment, no duplicate selectors or local path fields, and host policy bounds admission", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    const enrollment = open(owner, { machines: 1, agentsPerMachine: 1 });
    await assert.rejects(
      enrollment.enroll(member, { ...input, agents: [selected, selected] }),
    );
    const withPrivatePath = {
      ...input,
      databasePath: "/home/member/private.sqlite",
    };
    await assert.rejects(enrollment.enroll(member, withPrivatePath));
    const empty = await enrollment.enroll(member, { ...input, agents: [] });
    assert.deepEqual(empty.agents, []);
    assert.deepEqual(createAgentDirectory(owner.sql).list(grant), []);
    await assert.rejects(
      enrollment.enroll(member, { ...input, requestId: "second-machine" }),
      { reason: "capacity" },
    );
  } finally {
    database.close();
  }
});

await test("an ordinary-directory refusal rolls back device and all Agent reservations together", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const enrollment = open(fromNodeSqlite(database));
    await assert.rejects(
      enrollment.enroll(member, {
        ...input,
        agents: [{ name: "Same" }, { name: "Same" }],
      }),
      { code: "name_taken" },
    );
    // This changes the failed intent with the same request id: it can succeed
    // only if the entire failed transaction left no receipt or device behind.
    const admitted = await enrollment.enroll(member, input);
    assert.equal(admitted.agents.length, 1);
  } finally {
    database.close();
  }
});

await test("a device's stored member/client/login are reauthorized, not just its membership", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    const seen: MachineMember[] = [];
    let current = true;
    const authorizeLogin = (identity: MachineMember) => {
      seen.push(identity);
      return Promise.resolve(current);
    };
    let enrollment = open(owner, limits, authorizeLogin);
    const joined = await enrollment.enroll(member, input);
    await enrollment.authorizeDevice(joined.deviceId);
    assert.deepEqual(seen, [member]);
    current = false;
    await assert.rejects(enrollment.authorizeDevice(joined.deviceId), {
      reason: "login_not_current",
    });
    enrollment = open(owner, limits, authorizeLogin);
    await assert.rejects(enrollment.authorizeDevice(joined.deviceId), {
      reason: "login_not_current",
    });
    // A temporarily non-current client/consent/Terms decision denies work,
    // but must not silently become permanent per-device revocation.
    assert.notEqual(enrollment.device(joined.deviceId), null);
    current = true;
    await enrollment.authorizeDevice(joined.deviceId);
    enrollment.revoke(member.memberId, joined.deviceId);
    await assert.rejects(enrollment.authorizeDevice(joined.deviceId), {
      reason: "device_revoked",
    });
  } finally {
    database.close();
  }
});

await test("device revocation wins while the primary login read is in flight", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    let enterRead: (() => void) | undefined;
    let releaseLogin: ((current: boolean) => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enterRead = resolve;
    });
    const login = new Promise<boolean>((resolve) => {
      releaseLogin = resolve;
    });
    const enrollment = open(fromNodeSqlite(database), limits, () => {
      assert.ok(enterRead);
      enterRead();
      return login;
    });
    const joined = await enrollment.enroll(member, input);
    const authorizing = enrollment.authorizeDevice(joined.deviceId);
    await entered;
    assert.equal(enrollment.revoke(member.memberId, joined.deviceId), true);
    assert.ok(releaseLogin);
    releaseLogin(true);
    await assert.rejects(authorizing, { reason: "device_revoked" });
  } finally {
    database.close();
  }
});

await test("device fence epochs survive physical reopen and do not advance a sibling device", async () => {
  const work = await mkdtemp(join(tmpdir(), "mesh-device-fence-"));
  let database = new DatabaseSync(join(work, "team.sqlite"));
  try {
    let enrollment = open(fromNodeSqlite(database));
    const first = await enrollment.enroll(member, input);
    const siblingKeys = await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]);
    if (!("publicKey" in siblingKeys))
      throw new Error("Ed25519 did not generate a key pair");
    const siblingExport = await crypto.subtle.exportKey(
      "raw",
      siblingKeys.publicKey,
    );
    if (!(siblingExport instanceof ArrayBuffer))
      throw new Error("Raw Ed25519 export did not return bytes");
    const siblingKey = new Uint8Array(siblingExport);
    const second = await enrollment.enroll(member, {
      ...input,
      requestId: "sibling-device",
      publicKey: btoa(String.fromCharCode(...siblingKey)),
      agents: [],
    });
    assert.equal(
      (await enrollment.authorizeDevice(first.deviceId)).fenceEpoch,
      0,
    );
    assert.equal(enrollment.fenceDevice("unknown-device"), null);
    assert.equal(enrollment.keyRetired("unknown-device"), false);
    assert.equal(enrollment.keyRetired(first.deviceId), false);
    assert.equal(enrollment.fenceDevice(first.deviceId), 1);
    assert.equal(
      enrollment.keyRetired(first.deviceId),
      false,
      "a resumable suspension fence cannot authorize replay erasure",
    );
    assert.equal(
      (await enrollment.authorizeDevice(second.deviceId)).fenceEpoch,
      0,
    );
    database.close();
    database = new DatabaseSync(join(work, "team.sqlite"));
    enrollment = open(fromNodeSqlite(database));
    assert.equal(
      (await enrollment.authorizeDevice(first.deviceId)).fenceEpoch,
      1,
    );
    assert.equal(enrollment.fenceDevice(first.deviceId), 2);
    assert.equal(enrollment.revoke(member.memberId, first.deviceId), true);
    assert.equal(enrollment.keyRetired(first.deviceId), true);
    assert.equal(enrollment.keyRetired(second.deviceId), false);
    assert.equal(enrollment.device(first.deviceId), null);
    const retained = enrollment.retainedDevices();
    assert.equal(retained.length, 2);
    assert.deepEqual(
      retained.find(({ deviceId }) => deviceId === first.deviceId),
      { deviceId: first.deviceId, ...member, revoked: true, fenceEpoch: 3 },
    );
    assert.equal(
      (await enrollment.authorizeDevice(second.deviceId)).fenceEpoch,
      0,
    );
    database.close();
    database = new DatabaseSync(join(work, "team.sqlite"));
    enrollment = open(fromNodeSqlite(database));
    assert.equal(enrollment.keyRetired(first.deviceId), true);
    assert.equal(enrollment.keyRetired(second.deviceId), false);
  } finally {
    database.close();
    await rm(work, { recursive: true, force: true });
  }
});

await test("a revoked device public key remains UNIQUE across physical SQLite reopen", async () => {
  const work = await mkdtemp(join(tmpdir(), "mesh-retired-key-"));
  let database = new DatabaseSync(join(work, "team.sqlite"));
  try {
    let owner = fromNodeSqlite(database);
    let enrollment = open(owner);
    const joined = await enrollment.enroll(member, input);
    assert.equal(enrollment.revoke(member.memberId, joined.deviceId), true);
    database.close();
    database = new DatabaseSync(join(work, "team.sqlite"));
    owner = fromNodeSqlite(database);
    enrollment = open(owner);
    assert.equal(enrollment.keyRetired(joined.deviceId), true);
    await assert.rejects(
      enrollment.enroll(member, { ...input, requestId: "reuse-revoked-key" }),
      { reason: "request_conflict" },
    );
    assert.throws(
      () =>
        owner.sql.exec(
          `INSERT INTO hub_machine_devices(
            device_id, member_id, client_id, login_id, request_id, input,
            public_key, machine_label
          ) SELECT ?, member_id, client_id, login_id, ?, input,
            public_key, machine_label FROM hub_machine_devices WHERE device_id = ?`,
          "duplicate-public-key",
          "duplicate-key-intent",
          joined.deviceId,
        ),
      /UNIQUE constraint failed: hub_machine_devices.public_key/,
    );
  } finally {
    database.close();
    await rm(work, { recursive: true, force: true });
  }
});

await test("a link takes its own member's work unless the join opened it, and only as approved", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const enrollment = open(fromNodeSqlite(database), {
      machines: 8,
      agentsPerMachine: 4,
    });
    const join = async (
      name: string,
      approvedLoginId: string | null,
      openToTeam?: true,
      shown: Partial<MachineLinkFacts> = {},
    ) => {
      const keys = await crypto.subtle.generateKey("Ed25519", true, [
        "sign",
        "verify",
      ]);
      assert.ok("publicKey" in keys);
      const bytes = await crypto.subtle.exportKey("raw", keys.publicKey);
      assert.ok(bytes instanceof ArrayBuffer);
      const request = {
        ...input,
        requestId: name,
        agents: [{ name, mode: "workspace" as const }],
        publicKey: btoa(String.fromCharCode(...new Uint8Array(bytes))),
      };
      const link: MachineLinkFacts = {
        teamId: "team",
        machineLabel: request.machineLabel,
        openToTeam: openToTeam === true,
        agents: request.agents,
        ...shown,
      };
      const body = openToTeam ? { ...request, openToTeam } : request;
      const replay = () => enrollment.enroll(member, body, { approved: null });
      const joined = await enrollment.enroll(member, body, {
        approved:
          approvedLoginId === null ? null : { loginId: approvedLoginId, link },
      });
      const agentId = joined.agents[0]?.agentId ?? "";
      const home = enrollment.home(agentId);
      assert.equal(home?.kind, "machine");
      assert.equal(home.approvedMode, "workspace");
      return { joined, replay, workFrom: home.workFrom };
    };
    const personal = await join("personal", "approved-one");
    assert.deepEqual(personal.workFrom, { kind: "member", memberId: "member" });
    assert.equal(personal.joined.openToTeam, false);
    const opened = await join("opened", "approved-two", true);
    assert.deepEqual(opened.workFrom, { kind: "team" });
    assert.equal(opened.joined.openToTeam, true);

    // Only a person's approval makes a link, and it makes one.
    await assert.rejects(join("silent", null), {
      reason: "approval_required",
    });
    await assert.rejects(join("second", "approved-one"), {
      reason: "approval_required",
    });
    // The person was shown something else: none of these is their approval.
    for (const [index, shown] of [
      { machineLabel: "Another computer" },
      { openToTeam: false },
      { agents: [{ name: "other", mode: "read-only" as const }] },
      { agents: [{ name: "different", mode: "workspace" as const }] },
      { agents: [] },
    ].entries())
      await assert.rejects(
        join("other", `approved-other-${String(index)}`, true, shown),
        { reason: "approval_required" },
      );
    // A refusal spends nothing: the approval still makes the link it named.
    await join("other", "approved-other-0", true);
    // An old request repeated by a new sign-in asks nobody again.
    assert.deepEqual(await personal.replay(), personal.joined);
  } finally {
    database.close();
  }
});

await test("a link from before the choice existed is personal", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    owner.sql.exec(`CREATE TABLE hub_machine_devices (
      device_id TEXT PRIMARY KEY, member_id TEXT NOT NULL,
      client_id TEXT NOT NULL, login_id TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE, input TEXT NOT NULL,
      public_key TEXT NOT NULL UNIQUE, machine_label TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
      fence_epoch INTEGER NOT NULL DEFAULT 0
    ) STRICT`);
    owner.sql.exec(
      "INSERT INTO hub_machine_devices(device_id, member_id, client_id, login_id, request_id, input, public_key, machine_label) VALUES('old','member','client','login','request',?,'key','Old laptop')",
      JSON.stringify(input),
    );
    // Opened twice: the change is made once.
    open(owner);
    const enrollment = open(owner);
    owner.sql.exec(
      "INSERT INTO hub_machine_agents(device_id, selection, agent_id) VALUES('old',0,'agent')",
    );
    assert.deepEqual(enrollment.home("agent"), {
      kind: "machine",
      deviceId: "old",
      workFrom: { kind: "member", memberId: "member" },
    });
  } finally {
    database.close();
  }
});
