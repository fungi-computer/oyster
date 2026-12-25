import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { TextEncoder } from "node:util";
import { URL } from "node:url";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { defaultTenant, tenantScope } from "../src/tenant.ts";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: new URL("../src/testing/workers-runtime.ts", import.meta.url).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { OysterRegistry } = await import("../src/workers.ts");
hooks.deregister();
const { applyGrantCommand, unstampedFingerprint } =
  await import("@fungi.computer/nacre/app-permissions");
const { deriveDeclaredOperations } = await import("../src/apps/operations.ts");
const { declaration, descriptors, release } = await import("./apps-fixture.ts");

const origin = "https://oyster.invalid";

function registryOver(db, env = {}) {
  const storage = fromNodeSqlite(db);
  return new OysterRegistry(
    {
      id: { name: tenantScope(defaultTenant, origin).durableName("registry") },
      exports: {},
      storage: { ...storage, getAlarm: async () => null },
      blockConcurrencyWhile: (work) => work(),
    },
    { OYSTER_ORIGIN: origin, ...env },
  );
}

const grantsOf = (db) =>
  JSON.parse(db.prepare("SELECT record FROM installations").get().record)
    .authority.approvedGrants;

test("a registry written by Oyster 0.28.1 stays readable, keeps its approvals and is stamped on first selection", async () => {
  const snapshot = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  // The exact 0.28.1 stored shape: grants carry no fingerprints.
  const legacy = {
    installationId: "notes",
    instanceId: null,
    appId: release.appId,
    release,
    releasePin: "pinned",
    status: "enabled",
    authority: {
      authorityVersion: 2,
      declaredOperationsDigest: snapshot.digest,
      approvedGrants: snapshot.capabilities.map((row) => ({
        capability: row.capability,
        capabilityApproved: true,
        operations: row.operations,
        resources: "tenant-scope",
      })),
      approval: null,
    },
  };
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE installations (installation_id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT",
  );
  db.prepare("INSERT INTO installations VALUES (?, ?)").run(
    "notes",
    JSON.stringify(legacy),
  );

  const registry = registryOver(db);
  // One legacy row never breaks the directory.
  const listed = registry.list();
  assert.equal(listed.length, 1);
  assert.deepEqual(
    listed[0].authority.approvedGrants.map((g) => [g.capability, g.operations]),
    snapshot.capabilities.map((row) => [row.capability, row.operations]),
  );
  // The legacy shape is gone from storage at once.
  for (const grant of grantsOf(db))
    assert.deepEqual(
      Object.values(grant.fingerprints),
      grant.operations.map(() => unstampedFingerprint),
    );

  // The first selection carries every approval by name and stamps the snapshot.
  const selected = applyGrantCommand(
    listed[0].authority,
    { kind: "select-release" },
    {
      principal: {
        actor: { kind: "member", memberId: "owner" },
        role: "owner",
      },
      expectedVersion: 2,
      declaration,
      declaredOperations: snapshot,
      now: 1,
    },
  );
  assert.equal(selected.success !== undefined, true);
  assert.deepEqual(
    selected.success.approvedGrants.map((g) => [g.capability, g.operations]),
    snapshot.capabilities.map((row) => [row.capability, row.operations]),
  );
  const written = await registry.compareAndPut(
    { ...listed[0], authority: selected.success },
    2,
    registry.generation(),
  );
  assert.deepEqual(written, { ok: true });
  const stored = grantsOf(db);
  assert.deepEqual(
    stored.map((g) => g.fingerprints),
    snapshot.capabilities.map((row) => row.fingerprints),
  );
  assert.equal(registry.list().length, 1);
});

test("retained installation commands carry the same migration", () => {
  const legacyInstallation = {
    installationId: "notes",
    authority: {
      authorityVersion: 1,
      approvedGrants: [
        {
          capability: "apps.open",
          capabilityApproved: true,
          operations: ["route:app.methods:open"],
          resources: "tenant-scope",
        },
      ],
    },
  };
  const db = new DatabaseSync(":memory:");
  registryOver(db);
  db.prepare(
    "INSERT INTO installation_commands(request_id, installation_id, command, provisional_outcome) VALUES (?,?,?,?)",
  ).run(
    "req_1",
    "notes",
    JSON.stringify({ baseline: legacyInstallation, plan: null }),
    JSON.stringify({ state: "succeeded", installation: legacyInstallation }),
  );
  registryOver(db);
  const row = db.prepare("SELECT * FROM installation_commands").get();
  const expected = {
    "route:app.methods:open": unstampedFingerprint,
  };
  assert.deepEqual(
    JSON.parse(row.command).baseline.authority.approvedGrants[0].fingerprints,
    expected,
  );
  assert.deepEqual(
    JSON.parse(row.provisional_outcome).installation.authority.approvedGrants[0]
      .fingerprints,
    expected,
  );
});

test("reopening a shipped shell preserves its stored consent and retained command snapshots", () => {
  const db = new DatabaseSync(":memory:");
  const initial = registryOver(db);
  const generation = initial.generation();
  const approval = {
    by: { kind: "member", memberId: "owner" },
    at: 1234,
    authorityVersion: 7,
  };
  const oldGrant = {
    capability: "team.workbenchHost",
    capabilityApproved: true,
    operations: ["route:app.methods:open"],
    fingerprints: { "route:app.methods:open": "shipped-operation-fingerprint" },
    resources: "tenant-scope",
  };
  const old = {
    installationId: "home",
    instanceId: null,
    appId: release.appId,
    release,
    releasePin: "pinned",
    status: "enabled",
    authority: {
      authorityVersion: 7,
      declaredOperationsDigest: release.artifact.artifactDigest,
      approvedGrants: [oldGrant],
      approval,
    },
  };
  const revoked = {
    ...old,
    installationId: "revoked",
    authority: { ...old.authority, approvedGrants: [] },
  };
  for (const installation of [old, revoked])
    db.prepare("INSERT INTO installations VALUES (?, ?)").run(
      installation.installationId,
      JSON.stringify(installation),
    );
  db.prepare(
    "INSERT INTO installation_commands(request_id, installation_id, command, provisional_outcome) VALUES (?,?,?,?)",
  ).run(
    "old-shell-command",
    "home",
    JSON.stringify({ baseline: old, plan: { installation: old } }),
    JSON.stringify({ state: "succeeded", installation: old }),
  );

  const reopened = registryOver(db);
  const expected = {
    ...old,
    authority: {
      ...old.authority,
      approvedGrants: [{ ...oldGrant, capability: "team.shell" }],
    },
  };
  assert.deepEqual(
    reopened.list().find((row) => row.installationId === "home"),
    expected,
  );
  assert.deepEqual(
    reopened.list().find((row) => row.installationId === "revoked"),
    revoked,
  );
  assert.equal(reopened.generation(), generation);
  const readStored = () => ({
    installations: db
      .prepare("SELECT record FROM installations ORDER BY installation_id")
      .all(),
    command: db
      .prepare("SELECT command, provisional_outcome FROM installation_commands")
      .get(),
  });
  const stored = readStored();
  assert.deepEqual(JSON.parse(stored.command.command), {
    baseline: expected,
    plan: { installation: expected },
  });
  assert.deepEqual(JSON.parse(stored.command.provisional_outcome), {
    state: "succeeded",
    installation: expected,
  });
  registryOver(db);
  assert.deepEqual(
    readStored(),
    stored,
    "the migration is idempotent and keeps retained outcomes",
  );
  db.close();
});

test("an Oyster 0.18 desktop upgrades its stored selection and consent without losing its data", async () => {
  const { sha256, resolveBackend } = await import("../src/release.ts");
  const { applyInstallationCommand, instanceIds } =
    await import("@fungi.computer/nacre/app-permissions");
  const oldRoot = new TextEncoder().encode(
    JSON.stringify({
      format: "fungi-app-v1",
      ui: {
        artifactRef: "artifact:old-ui",
        digest: release.artifact.artifactDigest,
        mediaType: "application/vnd.fungi.app-assets+json",
        version: "0.18.2",
        byteLength: 100,
      },
      backend: {
        artifactRef: "artifact:old-backend",
        digest: release.artifact.artifactDigest,
        mediaType: "application/vnd.fungi.app-backend+json",
        version: "0.18.2",
        byteLength: 100,
      },
      declaration: {
        capabilities: ["team.workbenchHost", "app.storage"],
        roles: ["dashboard"],
        handlers: [],
      },
    }),
  );
  const oldRelease = {
    ...release,
    releaseId: "rel_olddesktop",
    artifact: {
      ...release.artifact,
      artifactRef: "artifact:old-desktop",
      artifactDigest: await sha256(oldRoot),
    },
  };
  const artifacts = {
    get: async (ref) =>
      ref === oldRelease.artifact.artifactRef ? oldRoot : null,
  };
  // Retired executable metadata stays retired. Fencing its Instance must not
  // require admitting the old capability or role under the new contract.
  await assert.rejects(
    resolveBackend(artifacts, oldRelease),
    /Invalid App root/,
  );
  const db = new DatabaseSync(":memory:");
  registryOver(db);
  const instanceId = instanceIds.instance.generate();
  const legacy = {
    installationId: "tourtois",
    instanceId,
    appId: release.appId,
    release: oldRelease,
    releasePin: "pinned",
    status: "enabled",
    authority: {
      authorityVersion: 2,
      declaredOperationsDigest: oldRelease.artifact.artifactDigest,
      approvedGrants: [
        {
          capability: "team.workbenchHost",
          capabilityApproved: true,
          operations: ["binding:APPS:catalog"],
          resources: "tenant-scope",
        },
      ],
      approval: {
        by: { kind: "member", memberId: "owner" },
        at: 1234,
        authorityVersion: 2,
      },
    },
  };
  db.prepare("INSERT INTO installations VALUES (?, ?)").run(
    "tourtois",
    JSON.stringify(legacy),
  );
  db.prepare(
    "INSERT INTO hub_app_storage(address,app_id,key,scope,member_id,membership_version,value,revision,bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "installation:tourtois",
    release.appId,
    "desktop-layout",
    "team",
    "",
    0,
    JSON.stringify({ windows: ["my-saved-window"] }),
    17,
    100,
  );
  const savedData = db.prepare("SELECT * FROM hub_app_storage").all();
  const revoked = [];
  const registry = registryOver(db, {
    RELEASES: {
      get: async (ref) => {
        const bytes = await artifacts.get(ref);
        return bytes === null
          ? null
          : { arrayBuffer: async () => bytes.buffer };
      },
    },
    INSTANCES: {
      getByName: (id) => ({
        revoke: async (...args) => {
          revoked.push([id, ...args]);
        },
      }),
    },
  });
  const before = registry.get("tourtois");
  assert.equal(before.authority.approvedGrants[0].capability, "team.shell");
  assert.equal(grantsOf(db)[0].capability, "team.shell");
  const generation = registry.generation();
  const currentDeclaration = {
    capabilities: ["team.shell"],
    roles: ["shell"],
    handlers: [],
    backend: { bindings: [{ name: "APPS", operations: ["catalog"] }] },
  };
  const selected = applyInstallationCommand(
    before,
    { kind: "select-release", release, releasePin: "pinned" },
    {
      by: { kind: "member", memberId: "owner" },
      role: "owner",
      expectedVersion: 2,
      declaration: currentDeclaration,
      declaredOperations: await deriveDeclaredOperations(
        release,
        currentDeclaration,
        [],
      ),
      now: 5678,
      identity: { installationId: "tourtois", instanceId },
    },
  );
  assert.equal(selected._tag, "Success");
  const next = selected.success.next;
  try {
    assert.deepEqual(await registry.compareAndPut(next, 2, generation), {
      ok: true,
    });
    assert.deepEqual(revoked, [
      [instanceId, "tourtois", undefined, defaultTenant],
    ]);
    assert.deepEqual(registry.get("tourtois"), next);
    assert.equal(next.instanceId, instanceId);
    assert.equal(next.authority.approvedGrants[0].capability, "team.shell");
    assert.deepEqual(next.authority.approvedGrants[0].operations, [
      "binding:APPS:catalog",
    ]);
    assert.deepEqual(
      db.prepare("SELECT * FROM hub_app_storage").all(),
      savedData,
    );
    assert.equal(registry.generation(), generation);
    const reopened = registryOver(db);
    assert.deepEqual(reopened.get("tourtois"), next);
    assert.deepEqual(
      db.prepare("SELECT * FROM hub_app_storage").all(),
      savedData,
    );
  } finally {
    db.close();
  }
});

for (const [name, bytes] of [
  ["invalid JSON", new TextEncoder().encode("{invalid")],
  ["invalid UTF-8", new Uint8Array([0xff])],
  [
    "invalid root format",
    new TextEncoder().encode(JSON.stringify({ format: "unknown" })),
  ],
]) {
  test(`invalid stored root (${name}) refuses selection with its artifact named`, async () => {
    const { sha256, ReleaseError } = await import("../src/release.ts");
    const { approvedInstallation } =
      await import("../src/testing/installation.ts");
    const { instanceIds } =
      await import("@fungi.computer/nacre/app-permissions");
    const badRelease = {
      ...release,
      artifact: {
        ...release.artifact,
        artifactRef: "artifact:invalid-root",
        artifactDigest: await sha256(bytes),
      },
    };
    const db = new DatabaseSync(":memory:");
    const registry = registryOver(db, {
      RELEASES: {
        get: async () => ({ arrayBuffer: async () => bytes.buffer }),
      },
      INSTANCES: {
        getByName: () => {
          throw new Error("Invalid root must not reach revocation");
        },
      },
    });
    try {
      const previous = await approvedInstallation({
        release: badRelease,
        declaration,
        installationId: "notes",
        instanceId: instanceIds.instance.generate(),
        descriptors,
      });
      const generation = registry.generation();
      assert.deepEqual(await registry.compareAndPut(previous, 0, generation), {
        ok: true,
      });
      const next = {
        ...previous,
        release,
        authority: {
          ...previous.authority,
          authorityVersion: previous.authority.authorityVersion + 1,
        },
      };
      await assert.rejects(
        registry.compareAndPut(
          next,
          previous.authority.authorityVersion,
          generation,
        ),
        (cause) => {
          assert.ok(cause instanceof ReleaseError);
          assert.equal(cause.code, "invalid_release");
          assert.ok(cause.message.includes(badRelease.artifact.artifactRef));
          return true;
        },
      );
      assert.deepEqual(registry.get("notes"), previous);
    } finally {
      db.close();
    }
  });
}
