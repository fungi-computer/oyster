import { RuntimeRecovery } from "../../../computer/dist/runtime-recovery.js";
import { setImmediate } from "node:timers";
import console from "node:console";
import { deliverCloudflareAlarms } from "@fungi.computer/shiitake/testing";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { ReadableStream } from "node:stream/web";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { URL } from "node:url";
import { withBackendConstruction } from "../boot-construction.fixture.ts";
import { fauxModel } from "@fungi.computer/mule/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.ts";

/**
 * An instance directory's storage: its SQL plus the key-value store that
 * holds sealed credentials. These directories store none, so their Agents'
 * Vault port answers an empty fingerprint set.
 */
function directoryStorage(database) {
  const credentials = new Map();
  let alarm = null;
  const storage = {
    ...fromNodeSqlite(database),
    getAlarm: async () => alarm,
    setAlarm: async (at) => {
      alarm = Number(at);
    },
    deleteAlarm: async () => {
      alarm = null;
    },
    get: async (key) => credentials.get(key),
    put: async (key, value) => {
      credentials.set(key, value);
    },
    delete: async (key) => credentials.delete(key),
    list: async ({ prefix }) =>
      new Map([...credentials].filter(([key]) => key.startsWith(prefix))),
    transaction: (run) => run(storage),
  };
  return storage;
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "cloudflare:workers" ||
      specifier === "cloudflare:workflows"
    )
      return {
        url: import.meta
          .resolve("@fungi.computer/oyster/testing/workers-runtime"),
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { fromNodeSqlite } = await import("@fungi.computer/watchdog/node-sqlite");
const { appInstanceErrorCodeSchema, selectionOf } =
  await import("@fungi.computer/oyster");
const { instanceIds } = await import("@fungi.computer/nacre/app-permissions");
const { createFrameBindingWire } =
  await import("@fungi.computer/oyster/testing");
const bindingWire = createFrameBindingWire(appInstanceErrorCodeSchema.literals);
const { approvedInstallation } = await import("@fungi.computer/oyster/testing");
const { createAppBuild, appBackendBindingKinds, appBackendBindingOperation } =
  await import("@fungi.computer/puffball/app");
const { deriveDeclaredOperations } =
  await import("@fungi.computer/oyster/apps");
const { applyInstallationCommand } =
  await import("@fungi.computer/nacre/app-permissions");
const Result = await import("effect/Result");
const { bindAgentExtension, bindSessionExtension } =
  await import("@fungi.computer/session-wire");
const { almanacContract } =
  await import("@fungi.computer/shiitake-extensions/almanac");
const { loopContract } =
  await import("@fungi.computer/shiitake-extensions/loop");
const { backendMediaType } = await import("@fungi.computer/puffball/backend");
const {
  standaloneWorkspace,
  standaloneComputerCapabilities,
  standaloneHomeInstructionsFile,
  ComputerDO,
  computerInvocation,
  computerFrameMethods,
} = await import("../../src/standalone/computer.ts");
const { serveCapability } = await import("../../src/authorization.ts");
const { StandaloneInstance, StandaloneAgent } =
  await import("../../src/standalone/worker.ts");
const {
  ComputerFileConflict,
  mintComputerProcessId,
  mintComputerRequestId,
  gitChangesCommand,
  ComputerPortConflictError,
  maximumRunningProcesses,
  processStartInputSchema,
} = await import("@fungi.computer/computer-contract");
const { advertisedComputerCapabilities } =
  await import("../../src/standalone/computer-capabilities.ts");
const { FleetGrantRefused, createFleetComputers } =
  await import("@fungi.computer/computer/fleet");
const { createWorkspaceFilesPort } =
  await import("@fungi.computer/computer/files");
const { OysterBinding, standaloneBindings } =
  await import("../../src/standalone/instance.ts");
const { defaultTenant, tenantScope } =
  await import("@fungi.computer/oyster/tenant");
/** The same default-tenant scope every test env here resolves under. */
const scopeOf = (env) => tenantScope(defaultTenant, env.OYSTER_ORIGIN);
/**
 * A passthrough `keysLive` port over the fixture's own `env.KEYS` mock, the
 * same one `oysterGitWorkerHost` would build from a real owner check; these
 * fixtures already decide a key's Computer access by what `KEYS.live`
 * returns, so this is not re-testing the owner check itself (tenant-host.test.mjs
 * does), just standing in for the one path `computerActor` now requires.
 */
const keysLiveOf = (env) => (keyId) =>
  env.KEYS.getByName(scopeOf(env).durableName("keys")).live(keyId);
const { backgroundOriginKey, sealBackgroundOrigin } =
  await import("@fungi.computer/puffball/background-replay");
const { AgentDirectory, agentFrameMethods } =
  await import("../../src/standalone/agents.ts");
const { StandaloneTenants, standaloneTenancy } =
  await import("../../src/standalone/tenancy.ts");
hooks.deregister();

/** What a fake Workspace answers about its syncs: nothing moves or restores. */
const quietSync = {
  restoring: () => null,
  syncProgressedAt: () => 0,
  settled: () => Promise.resolve(),
  whenRestoring: () => new Promise(() => undefined),
};

test("captured fleet frames keep A and B files and processes isolated from the configured default", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const fleet = createFleetComputers(fromNodeSqlite(database), {
      limit: 2,
      retryAfterSeconds: 30,
    });
    fleet.ensure();
    const actor = { kind: "owner", id: "owner" };
    const a = fleet.create(actor, { name: "A", requestId: "A" }, []).computer;
    const b = fleet.create(actor, { name: "B", requestId: "B" }, []).computer;
    const files = new Map();
    const processes = new Map();
    const scope = scopeOf({ OYSTER_ORIGIN: "https://fleet.test" });
    const env = {
      OYSTER_COMPUTER_ID: "configured-build-computer",
      REGISTRY: {
        getByName: (name) => {
          assert.equal(name, scope.durableName("registry"));
          return { ownsComputer: (id) => fleet.read(id) !== null };
        },
      },
      COMPUTER: {
        getByName: (id) => ({
          value: async (authority, action, input) => {
            assert.equal(authority.computerId, id);
            if (action === "files.write") {
              files.set(id, input.content);
              return { path: input.path, bytesWritten: input.content.length };
            }
            if (action === "files.readBytes") return { content: files.get(id) };
            if (action === "processStart") {
              processes.set(id, input.command);
              return { command: input.command };
            }
            throw new Error(`Unexpected action ${action}`);
          },
        }),
      },
    };
    const frame = (computerId) => ({
      signal: new globalThis.AbortController().signal,
      facts: {
        subject: {
          kind: "call",
          context: {
            scope: { kind: "standalone", tenant: "default" },
            computerId,
            actor: { kind: "member", memberId: "owner" },
            idempotencyKey: "start",
          },
        },
        selection: { owner: { kind: "installation", id: "shed" } },
        deadlineAt: Date.now() + 60_000,
      },
      host: { method: { name: "run" } },
    });
    const capturedA = frame(a.computerId);
    const capturedB = frame(b.computerId);
    for (const [captured, name] of [
      [capturedA, "A"],
      [capturedB, "B"],
    ]) {
      await computerInvocation(env, scope, captured, "write", [
        { path: "/workspace/same.txt", content: name },
      ]);
      await computerInvocation(env, scope, captured, "processStart", [
        { command: `echo ${name}` },
      ]);
    }
    assert.deepEqual(
      await computerInvocation(env, scope, capturedA, "read", [
        { path: "/workspace/same.txt" },
      ]),
      { content: "A" },
    );
    assert.deepEqual(
      await computerInvocation(env, scope, capturedB, "read", [
        { path: "/workspace/same.txt" },
      ]),
      { content: "B" },
    );
    assert.equal(processes.get(a.computerId), "echo A");
    assert.equal(processes.get(b.computerId), "echo B");
    await assert.rejects(
      computerInvocation(env, scope, frame("foreign"), "write", [
        { path: "/workspace/same.txt", content: "foreign" },
      ]),
      { code: "revoked" },
    );
    assert.equal(files.size, 2);
  } finally {
    database.close();
  }
});

test("a key's captured frame re-reads the key: revoked, regranted or disowned, its next call is refused", async () => {
  const scope = scopeOf({ OYSTER_ORIGIN: "https://key-frame.test" });
  const owned = new Set(["spare", "main"]);
  let live = {
    keyId: "composer",
    owner: "owner",
    grantVersion: 1,
    grants: [
      {
        capability: "computer.use",
        targets: { kind: "selected", ids: ["spare"] },
      },
    ],
  };
  const written = [];
  const env = {
    OYSTER_COMPUTER_ID: "main",
    REGISTRY: {
      getByName: () => ({
        ownsComputer: (id) => owned.has(id),
        computerFleet: async (memberId, request) =>
          memberId === "owner" && owned.has(request.computerId)
            ? { computerId: request.computerId }
            : { error: "owner_required" },
      }),
    },
    KEYS: {
      getByName: (name) => {
        assert.equal(name, scope.durableName("keys"));
        return { live: async (keyId) => (keyId === live?.keyId ? live : null) };
      },
    },
    COMPUTER: {
      getByName: (id) => ({
        value: async (authority, action, input) => {
          assert.equal(authority.computerId, id);
          written.push(id);
          return { path: input.path, bytesWritten: input.content.length };
        },
      }),
    },
  };
  const frame = (computerId) => ({
    signal: new globalThis.AbortController().signal,
    facts: {
      subject: {
        kind: "call",
        context: {
          computerId,
          actor: { kind: "team-key", keyId: "composer" },
          idempotencyKey: "write",
        },
      },
      selection: { owner: { kind: "installation", id: "shed" } },
      deadlineAt: Date.now() + 60_000,
    },
    host: { method: { name: "run" } },
  });
  const write = (computerId) =>
    computerInvocation(env, scope, frame(computerId), "write", [
      { path: "/workspace/a.txt", content: "a" },
    ]);
  await write("spare");
  assert.deepEqual(written, ["spare"]);
  // A frame captured on a Computer the key does not name never runs.
  await assert.rejects(write("main"), { code: "wrong_computer" });
  // The Computer leaves the owner's fleet.
  owned.delete("spare");
  await assert.rejects(write("spare"), { code: "revoked" });
  owned.add("spare");
  // Revoked or expired: the key reads as null.
  live = null;
  await assert.rejects(write("spare"), { code: "revoked" });
  assert.deepEqual(written, ["spare"]);
  // A key with no computer.use grant keeps the owner's Computer, as any App
  // call does; only a Computer the owner no longer holds refuses it.
  live = {
    keyId: "composer",
    owner: "owner",
    grantVersion: 2,
    grants: [{ capability: "apps.use", targets: { kind: "all" } }],
  };
  await write("main");
  assert.deepEqual(written, ["spare", "main"]);
  owned.delete("main");
  await assert.rejects(write("main"), { code: "revoked" });
});

test("a key starts a process on its own Computer under the requestId it names, and an Agent still cannot", async () => {
  const scope = scopeOf({ OYSTER_ORIGIN: "https://key-start.test" });
  const callerScope = { kind: "standalone", tenant: "default" };
  let live = {
    keyId: "composer",
    owner: "owner",
    grantVersion: 1,
    grants: [
      {
        capability: "computer.use",
        targets: { kind: "selected", ids: ["spare"] },
      },
    ],
  };
  const started = [];
  const env = {
    OYSTER_COMPUTER_ID: "main",
    REGISTRY: {
      getByName: () => ({
        ownsComputer: () => true,
        computerFleet: async (memberId, request) =>
          memberId === "owner" ? { computerId: request.computerId } : null,
      }),
    },
    KEYS: {
      getByName: () => ({
        live: async (keyId) => (keyId === live?.keyId ? live : null),
      }),
    },
    COMPUTER: {
      getByName: (id) => ({
        value: async (authority, action, input) => {
          assert.equal(authority.computerId, id);
          assert.deepEqual([...authority.actions], [action]);
          started.push({
            id,
            action,
            input,
            actor: authority.provenance.actor,
          });
          return { id: "process", state: "running", ...input };
        },
      }),
    },
  };
  const frame = (computerId, actor, idempotencyKey) => ({
    signal: new globalThis.AbortController().signal,
    facts: {
      subject: {
        kind: "call",
        context:
          idempotencyKey === undefined
            ? { scope: callerScope, computerId, actor }
            : { scope: callerScope, computerId, actor, idempotencyKey },
      },
      selection: { owner: { kind: "installation", id: "shed" } },
      deadlineAt: Date.now() + 60_000,
    },
    host: { method: { name: "start" } },
  });
  const key = { kind: "team-key", keyId: "composer" };
  const start = (computerId, actor, args, idempotencyKey) =>
    computerInvocation(
      env,
      scope,
      frame(computerId, actor, idempotencyKey),
      "processStart",
      args,
    );
  await start("spare", key, [{ command: "pnpm dev", requestId: "req_one" }]);
  assert.deepEqual(started, [
    {
      id: "spare",
      action: "processStart",
      input: {
        command: "pnpm dev",
        requestId: "req_one",
        requestScope: 'installation:["shed","start","team-key:composer"]',
      },
      actor: "team-key:composer",
    },
  ]);
  // The host's own key wins over the one the caller names.
  await start("spare", key, [{ command: "x", requestId: "named" }], "host");
  assert.equal(started[1].input.requestId, "host");
  // No key from the host or the caller: nothing starts.
  await assert.rejects(start("spare", key, [{ command: "x" }]), {
    code: "revoked",
  });
  // An Agent never starts a process here, with or without a requestId.
  await assert.rejects(
    start("spare", { kind: "agent", agentId: "agent" }, [
      { command: "x", requestId: "req_two" },
    ]),
    { code: "revoked" },
  );
  // Another Computer, or a revoked key: refused before any native call.
  await assert.rejects(
    start("main", key, [{ command: "x", requestId: "req_three" }]),
    { code: "wrong_computer" },
  );
  live = null;
  await assert.rejects(
    start("spare", key, [{ command: "x", requestId: "req_four" }]),
    { code: "revoked" },
  );
  assert.equal(started.length, 2);
});

test("a captured frame moves one file as files.move and the decoder keeps its refusals", async () => {
  const calls = [];
  const scope = scopeOf({ OYSTER_ORIGIN: "https://move.test" });
  const env = {
    OYSTER_COMPUTER_ID: "move-computer",
    REGISTRY: {
      getByName: () => ({ ownsComputer: () => true }),
    },
    COMPUTER: {
      getByName: () => ({
        value: async (authority, action, input) => {
          calls.push({ actions: [...authority.actions], action, input });
          return { from: input.from, to: input.to };
        },
      }),
    },
  };
  const frame = {
    signal: new globalThis.AbortController().signal,
    facts: {
      subject: {
        kind: "call",
        context: {
          scope: { kind: "standalone", tenant: "default" },
          computerId: "move-computer",
          actor: { kind: "member", memberId: "owner" },
          idempotencyKey: "move",
        },
      },
      selection: { owner: { kind: "installation", id: "prints" } },
      deadlineAt: Date.now() + 60_000,
    },
    host: { method: { name: "moveFiles" } },
  };
  assert.deepEqual(
    await computerInvocation(env, scope, frame, "move", [
      { from: "/lib/a.png", to: "/lib/Characters/a.png" },
    ]),
    { from: "/lib/a.png", to: "/lib/Characters/a.png" },
  );
  assert.deepEqual(calls, [
    {
      actions: ["files.move"],
      action: "files.move",
      input: {
        from: "/lib/a.png",
        to: "/lib/Characters/a.png",
        createParents: false,
      },
    },
  ]);
  await assert.rejects(
    computerInvocation(env, scope, frame, "move", [
      { from: "/lib/a.png", to: "/lib/b.png", extra: true },
    ]),
  );
  const move = computerFrameMethods.COMPUTER.move;
  assert.deepEqual(move.requiredOperations(), ["move"]);
  assert.deepEqual(move.decodeArgs([{ from: "/a", to: "/b" }]), [
    { from: "/a", to: "/b", createParents: false },
  ]);
  for (const error of ["conflict", "not_found", "invalid"])
    assert.deepEqual(move.decodeResult({ error }), { error });
  assert.throws(() => move.decodeResult({ error: "unavailable" }));
});

test("a captured frame removes one file as files.remove and the decoder keeps its refusals", async () => {
  const calls = [];
  const scope = scopeOf({ OYSTER_ORIGIN: "https://remove.test" });
  const env = {
    OYSTER_COMPUTER_ID: "remove-computer",
    REGISTRY: {
      getByName: () => ({ ownsComputer: () => true }),
    },
    COMPUTER: {
      getByName: () => ({
        value: async (authority, action, input) => {
          calls.push({ actions: [...authority.actions], action, input });
          return input.path === "/lib/gone.png"
            ? { error: "not_found" }
            : { path: input.path };
        },
      }),
    },
  };
  const frame = {
    signal: new globalThis.AbortController().signal,
    facts: {
      subject: {
        kind: "call",
        context: {
          scope: { kind: "standalone", tenant: "default" },
          computerId: "remove-computer",
          actor: { kind: "member", memberId: "owner" },
          idempotencyKey: "remove",
        },
      },
      selection: { owner: { kind: "installation", id: "prints" } },
      deadlineAt: Date.now() + 60_000,
    },
    host: { method: { name: "deleteFiles" } },
  };
  assert.deepEqual(
    await computerInvocation(env, scope, frame, "remove", [
      { path: "/lib/a.png" },
    ]),
    { path: "/lib/a.png" },
  );
  assert.deepEqual(
    await computerInvocation(env, scope, frame, "remove", [
      { path: "/lib/gone.png" },
    ]),
    { error: "not_found" },
  );
  assert.deepEqual(calls[0], {
    actions: ["files.remove"],
    action: "files.remove",
    input: { path: "/lib/a.png", recursive: false },
  });
  await computerInvocation(env, scope, frame, "remove", [
    { path: "/lib", recursive: true },
  ]);
  assert.deepEqual(calls.at(-1).input, { path: "/lib", recursive: true });
  await assert.rejects(
    computerInvocation(env, scope, frame, "remove", [
      { path: "/lib/a.png", extra: true },
    ]),
  );
  await assert.rejects(
    computerInvocation(env, scope, frame, "remove", [
      { path: "/lib/../a.png" },
    ]),
  );
  const remove = computerFrameMethods.COMPUTER.remove;
  assert.deepEqual(remove.requiredOperations(), ["remove"]);
  for (const error of ["not_found", "invalid"])
    assert.deepEqual(remove.decodeResult({ error }), { error });
  assert.deepEqual(remove.decodeResult({ path: "/a" }), { path: "/a" });
  assert.throws(() => remove.decodeResult({ error: "conflict" }));
});

for (const { name, env, expected } of [
  { name: "container", env: {}, expected: [{ kind: "platform-container" }] },
  {
    name: "VM",
    env: { COMPUTER_VM_DEFAULT_HOST: "proof-host" },
    expected: [{ kind: "on-box-vm", hostId: "proof-host" }],
  },
]) {
  test(`a fresh Computer selects its configured ${name} backing and retains it on reopen`, () => {
    class BackingSelection extends ComputerDO {
      selectBackends() {
        return this.attachedBackends();
      }
    }
    const database = new DatabaseSync(":memory:");
    try {
      const state = {
        id: { name: "host-selected-workspace" },
        storage: fromNodeSqlite(database),
      };
      const computer = new BackingSelection(state, env);
      assert.deepEqual(computer.selectBackends(), expected);
      assert.deepEqual(computer.selectBackends(), expected);
      const reopened = new BackingSelection(state, {
        COMPUTER_VM_DEFAULT_HOST: "changed-host",
      });
      assert.deepEqual(reopened.selectBackends(), expected);
    } finally {
      database.close();
    }
  });
}

test("a Computer woken by object id after a redeploy keeps its name and build preflight", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const storage = fromNodeSqlite(database);
    const env = { COMPUTER_VM_DEFAULT_HOST: "proof-host" };
    // The registry creates the Computer through a name-addressed stub.
    const named = new ComputerDO({ id: { name: "workspace" }, storage }, env);
    assert.deepEqual(named.buildBackend(), { kind: "hosted" });
    // A redeploy restarts the object; the container's WorkspaceProxy
    // reconnect wakes it by object id, so this instance never has a name,
    // and later name-addressed calls reach it.
    const reconnected = new ComputerDO({ id: {}, storage }, env);
    assert.deepEqual(reconnected.buildBackend(), { kind: "hosted" });
  } finally {
    database.close();
  }
});

const objectId = (name) => ({
  name: undefined,
  token: `id:${name}`,
  equals(other) {
    return other.token === this.token;
  },
});
const namespace = { idFromName: objectId };

test("a nameless Computer with no record learns its name from the configured id", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const storage = fromNodeSqlite(database);
    const env = { COMPUTER: namespace, COMPUTER_VM_DEFAULT_HOST: "proof-host" };
    // Woken by object id before any named wake, with no record: the state of
    // every Computer that predates the name record.
    const first = new ComputerDO(
      { id: objectId("workspace"), storage },
      { ...env, OYSTER_COMPUTER_ID: "workspace" },
    );
    assert.deepEqual(first.buildBackend(), { kind: "hosted" });
    // The name is now recorded for later nameless wakes.
    const later = new ComputerDO(
      { id: objectId("workspace"), storage },
      { ...env, OYSTER_COMPUTER_ID: "other" },
    );
    assert.deepEqual(later.buildBackend(), { kind: "hosted" });
  } finally {
    database.close();
  }
});

test("a name that does not derive the object id is refused and not stored", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const storage = fromNodeSqlite(database);
    const computer = new ComputerDO(
      { id: objectId("workspace"), storage },
      {
        COMPUTER: namespace,
        OYSTER_COMPUTER_ID: "someone-else",
        COMPUTER_VM_DEFAULT_HOST: "proof-host",
      },
    );
    assert.throws(() => computer.buildBackend(), {
      message: "Computer woken by object id before any named wake",
    });
    assert.deepEqual(
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE name='computer_name'")
        .all(),
      [],
    );
  } finally {
    database.close();
  }
});

test("a fleet Computer with no name record learns its name from a verified grant", () => {
  class FleetComputer extends ComputerDO {
    workspace() {
      return {};
    }
  }
  const grant = (computerId) => ({
    computerId,
    actions: new Set(["backing"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  });
  const database = new DatabaseSync(":memory:");
  try {
    const storage = fromNodeSqlite(database);
    const woken = () =>
      new FleetComputer(
        { id: objectId("fleet-two"), storage },
        { COMPUTER: namespace, OYSTER_COMPUTER_ID: "workspace" },
      );
    const recorded = () =>
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE name='computer_name'")
        .all();
    // A grant naming another Computer is refused and stores nothing.
    assert.throws(() => woken().readBackends(grant("workspace"), "owner"), {
      message: "Computer woken by object id before any named wake",
    });
    assert.deepEqual(recorded(), []);
    // The verified claim names the Computer, and the name is then recorded.
    assert.doesNotThrow(() =>
      woken().readBackends(grant("fleet-two"), "owner"),
    );
    assert.equal(recorded().length, 1);
    assert.doesNotThrow(() =>
      woken().readBackends(grant("fleet-two"), "owner"),
    );
  } finally {
    database.close();
  }
});

test("a Computer no named wake has reached refuses to guess its identity", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const computer = new ComputerDO(
      { id: {}, storage: fromNodeSqlite(database) },
      { COMPUTER_VM_DEFAULT_HOST: "proof-host" },
    );
    assert.throws(() => computer.buildBackend(), {
      message: "Computer woken by object id before any named wake",
    });
  } finally {
    database.close();
  }
});

test("only an admitted owner can restart a recovered unresponsive runtime after saving", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const storage = directoryStorage(database);
  const events = [];
  let running = true;
  let responsive = false;
  class Unresponsive extends ComputerDO {
    workspace() {
      return {
        ...quietSync,
        ready: async () => undefined,
        blockWrites: async () => {
          let held = true;
          return {
            assertHeld() {
              assert.equal(held, true);
            },
            [Symbol.dispose]() {
              held = false;
            },
          };
        },
        fs: { mkdir: async () => undefined },
        pull: async () => {
          events.push("pull");
        },
        close: async () => {
          events.push("close");
        },
        push: async () => {
          if (running && !responsive) {
            // This fake Workspace bypasses the backend that records a refused probe.
            await storage.put("computer:unresponsive:container", "before");
            throw Object.assign(
              new Error(
                "The Computer stopped responding. Restart is refused if its Workspace cannot be saved.",
              ),
              {
                code: "computer_unresponsive",
                runtimeId: "before",
              },
            );
          }
          await storage.delete("computer:unresponsive:container");
          events.push(running ? "push" : "start");
          running = true;
        },
      };
    }
    getWorkspaceContainer({ saveWorkspace } = {}) {
      return {
        status: async () => ({ running, runtimeId: "before", healthy: true }),
        discardForRestart: async (id) => {
          if (id !== "before") return false;
          await saveWorkspace(id);
          events.push("destroy");
          running = false;
          return true;
        },
      };
    }
    async containerRunning() {
      return running;
    }
  }
  const computer = new Unresponsive(
    {
      id: { name: "workspace", toString: () => "object" },
      storage,
      container: {
        get running() {
          return running;
        },
        setInactivityTimeout: async () => undefined,
      },
      waitUntil: (work) => {
        void work;
      },
    },
    {},
  );
  const grant = {
    computerId: "workspace",
    actions: new Set(["start", "stop"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  };
  const failed = await computer.startHostedComputer(grant);
  assert.equal(failed.error, "computer_unresponsive");
  assert.match(
    failed.message,
    /Restart is refused if its Workspace cannot be saved/u,
  );
  await assert.rejects(
    computer.restartHostedComputer(
      { ...grant, actions: new Set(["start"]) },
      "before",
    ),
    FleetGrantRefused,
  );
  assert.deepEqual(await computer.restartHostedComputer(grant, "stale"), {
    error: "runtime_changed",
  });
  assert.deepEqual(events, []);
  const cancelled = await computer.restartHostedComputer(
    grant,
    failed.runtimeId,
  );
  assert.equal(cancelled.error, "save_failed");
  assert.match(
    cancelled.message,
    /Restart cancelled.*Computer stopped responding/s,
  );
  assert.equal(running, true);
  assert.deepEqual(events, []);
  responsive = true;
  assert.deepEqual(
    await computer.restartHostedComputer(grant, failed.runtimeId),
    { state: "running" },
  );
  assert.deepEqual(events, ["push", "pull", "destroy", "close", "start"]);
});

test("a local trial refuses to start an extra Computer without a connected runner", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const computer = new ComputerDO(
    { id: { name: "extra" }, storage: fromNodeSqlite(database) },
    { OYSTER_COMPUTER_BACKEND: "local" },
  );
  const grant = {
    computerId: "extra",
    actions: new Set(["start"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  };
  assert.deepEqual(await computer.readHostedComputerState(grant), {
    state: "sleeping",
  });
  assert.deepEqual(await computer.startHostedComputer(grant), {
    error: "no_runtime",
  });
});

test("a host without a machine for its Computers says so at Start", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  // celld without COMPUTER_VM_DEFAULT_HOST gives the object no container.
  const computer = new ComputerDO(
    { id: { name: "workspace" }, storage: fromNodeSqlite(database) },
    {},
  );
  const started = await computer.startHostedComputer({
    computerId: "workspace",
    actions: new Set(["start"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  });
  const { fleetStatus } =
    await import("../../src/standalone/computer-fleet.ts");
  assert.deepEqual(started, {
    error: "no_backend",
    message: "This Oyster has no machine for its Computers.",
  });
  assert.equal(fleetStatus(started), 503);
});

test("multiple Computers start independently on standalone and foreign grants wake neither", async () => {
  const pushed = [];
  class HostedComputer extends ComputerDO {
    workspace() {
      return {
        ...quietSync,
        push: async () => {
          pushed.push(this.state.id.name);
          return 0;
        },
      };
    }
    async containerRunning() {
      return true;
    }
  }
  for (const computerId of ["A", "B"]) {
    const database = new DatabaseSync(":memory:");
    try {
      const computer = new HostedComputer(
        {
          id: { name: computerId },
          storage: fromNodeSqlite(database),
          container: {
            running: true,
            setInactivityTimeout: async () => undefined,
          },
          waitUntil: (work) => {
            void work;
          },
        },
        {},
      );
      const authority = {
        computerId,
        actions: new Set(["start"]),
        expiresAt: Date.now() + 60_000,
        provenance: { actor: "owner" },
      };
      await assert.rejects(
        computer.startHostedComputer({
          ...authority,
          computerId: "foreign",
        }),
        FleetGrantRefused,
      );
      assert.deepEqual(await computer.startHostedComputer(authority), {
        state: "running",
      });
    } finally {
      database.close();
    }
  }
  assert.deepEqual(pushed, ["A", "B"]);
});

test("an owner attaches and detaches a machine on one Computer through the fleet", () => {
  class AttachedComputer extends ComputerDO {
    rebuilt = 0;
    workspace() {
      this.rebuilt += 1;
      return {};
    }
  }
  const database = new DatabaseSync(":memory:");
  try {
    const computer = new AttachedComputer(
      { id: { name: "A" }, storage: fromNodeSqlite(database) },
      {},
    );
    const grant = (overrides = {}) => ({
      computerId: "A",
      actions: new Set(["backing"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: "owner" },
      ...overrides,
    });
    const attach = {
      computerId: "A",
      publicKey: Buffer.alloc(32, 7).toString("base64"),
      hostLabel: "Laptop",
      folderLabel: "notes",
      requestId: "local_attach_request_one",
    };
    assert.throws(
      () =>
        computer.attachLocalBackend(
          grant({ computerId: "B" }),
          "owner",
          attach,
        ),
      FleetGrantRefused,
    );
    assert.throws(
      () =>
        computer.attachLocalBackend(
          grant({ actions: new Set(["start"]) }),
          "owner",
          attach,
        ),
      FleetGrantRefused,
    );
    assert.deepEqual(
      computer.readBackends(grant(), "owner").map((backend) => backend.kind),
      ["platform-container"],
    );
    const attached = computer.attachLocalBackend(grant(), "owner", attach);
    assert.match(attached.backendId, /^local-[a-z2-7]{16}$/);
    assert.deepEqual(
      computer.attachLocalBackend(grant(), "owner", attach),
      attached,
      "a replayed request returns the same backend",
    );
    assert.deepEqual(
      computer.attachLocalBackend(grant(), "owner", {
        ...attach,
        folderLabel: "elsewhere",
      }),
      { error: "request_conflict" },
    );
    assert.deepEqual(computer.readBackends(grant(), "owner"), [
      {
        id: attached.backendId,
        kind: "local",
        status: "offline",
        queuePosition: null,
        hostId: null,
        hostLabel: "Laptop",
        folderLabel: "notes",
        detachable: true,
      },
      {
        id: "container",
        kind: "platform-container",
        status: "ready",
        queuePosition: null,
        hostId: null,
        hostLabel: null,
        folderLabel: null,
        detachable: false,
      },
    ]);
    assert.equal(
      computer
        .readBackends(grant(), "someone")
        .find((backend) => backend.kind === "local")?.detachable,
      false,
    );
    assert.deepEqual(
      computer.detachLocalBackend(grant(), "someone", {
        computerId: "A",
        backendId: attached.backendId,
      }),
      { error: "not_owner" },
    );
    const detach = {
      computerId: "A",
      backendId: attached.backendId,
    };
    assert.deepEqual(computer.detachLocalBackend(grant(), "owner", detach), {
      detached: true,
    });
    assert.deepEqual(
      computer.detachLocalBackend(grant(), "owner", detach),
      { detached: false },
      "detaching one already gone settles",
    );
    assert.deepEqual(
      computer.readBackends(grant(), "owner").map((backend) => backend.kind),
      ["platform-container"],
    );
    assert.deepEqual(
      computer.detachLocalBackend(grant(), "owner", {
        computerId: "A",
        requestId: "local_attach_request_two",
      }),
      { detached: false },
    );
    assert.deepEqual(
      computer.attachLocalBackend(grant(), "owner", {
        ...attach,
        requestId: "local_attach_request_two",
      }),
      { error: "request_conflict" },
      "a cancelled request cannot attach later",
    );
    assert.equal(
      computer.rebuilt >= 2,
      true,
      "attach and detach rebuild the Workspace",
    );
  } finally {
    database.close();
  }
});

// Exercise the public Instance and real shared gate. Only the Worker Loader,
// facet transport and native Computer port are supplied by this Node fixture.
async function instanceBinding(
  t,
  env,
  operations,
  installationId = "computer-proof",
  agentBindings = [],
  beforeBindingCall = () => Promise.resolve(),
  tenant,
  replay = false,
  host = {},
) {
  const database = new DatabaseSync(":memory:");
  const pending = [];
  t.after(async () => {
    await Promise.all(pending);
    database.close();
  });
  const artifacts = new Map();
  const api = {
    methods: Object.fromEntries(
      ["run", "other"].map((name) => [
        name,
        {
          description: `Fixture ${name} method`,
          input: { type: "object" },
          output: {},
          effect: "write",
          requires: [
            "computer.list",
            "computer.readFile",
            "computer.writeFile",
            "computer.execute",
            ...(replay ? ["workflow.run"] : []),
          ],
        },
      ]),
    ),
  };
  const persist = async (value) => {
    const bytes = new globalThis.TextEncoder().encode(JSON.stringify(value));
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    artifacts.set(artifactRef, bytes);
    return { artifactRef, digest, byteLength: bytes.length, version: digest };
  };
  const backend = {
    ...(await persist({
      runtime: { kind: "durable-facet", stateSchema: 1 },
      compatibilityDate: "2026-09-25",
      exportName: "Guest",
      code: "export class Guest {}",
    })),
    mediaType: backendMediaType,
  };
  const declaration = {
    capabilities: [
      ...new Set([
        "computer.list",
        "computer.readFile",
        "computer.writeFile",
        "computer.execute",
        ...agentBindings.flatMap(({ name, operations }) =>
          operations.flatMap((operation) => {
            const registered = appBackendBindingOperation(name, operation);
            assert.ok(
              registered,
              "The ordinary binding registry owns operations",
            );
            return registered.requires;
          }),
        ),
      ]),
    ],
    handlers: [],
    roles: [],
    api,
    backend: { bindings: [{ name: "COMPUTER", operations }, ...agentBindings] },
  };
  const root = await persist(createAppBuild(null, backend, declaration));
  const release = {
    appId: "app_computerproof",
    releaseId: "rel_computerproof",
    artifact: {
      artifactRef: root.artifactRef,
      artifactDigest: root.digest,
      provenance: {
        sourceRevision: `git:${"a".repeat(40)}`,
        sourceTreeDigest: root.digest,
        buildRecipeDigest: root.digest,
      },
    },
  };
  const instanceId = instanceIds.instance.generate();
  const defaultScope = tenantScope(defaultTenant, "https://oyster.invalid");
  let installation = await approvedInstallation({
    installationId,
    instanceId,
    release,
    declaration:
      host.upgradeOperation === undefined
        ? declaration
        : {
            ...declaration,
            backend: {
              bindings: declaration.backend.bindings.filter(
                ({ name }) => name !== "APPS",
              ),
            },
          },
  });
  if (host.upgradeOperation !== undefined) {
    const upgraded = applyInstallationCommand(
      installation,
      { kind: "select-release", release, releasePin: "pinned" },
      {
        by: { kind: "member", memberId: "fixture-owner" },
        role: "owner",
        expectedVersion: installation.authority.authorityVersion,
        declaration,
        declaredOperations: await deriveDeclaredOperations(
          release,
          declaration,
          [],
        ),
        now: Date.now(),
        identity: installation,
        ...(host.upgradeOperation && {
          accepts: { running: null, accepts: () => true },
        }),
      },
    );
    if (Result.isFailure(upgraded)) throw new Error(upgraded.failure.code);
    installation = upgraded.success.next;
  }
  // The actual owner command produces finite Agent selections; no frame grants
  // or DeclaredOperations snapshots are reconstructed by this fixture.
  const changeAgentResources = async (resources) => {
    const changed = applyInstallationCommand(
      installation,
      {
        kind: "change-grants",
        changes: installation.authority.approvedGrants
          .filter(({ capability }) =>
            ["agent.list", "agent.read", "agent.manage", "agent.send"].includes(
              capability,
            ),
          )
          .map(({ capability, operations }) => ({
            capability,
            grant: resources === null ? null : { operations, resources },
          })),
      },
      {
        by: { kind: "member", memberId: "fixture-owner" },
        role: "owner",
        expectedVersion: installation.authority.authorityVersion,
        declaration,
        declaredOperations: await deriveDeclaredOperations(
          release,
          declaration,
          [],
        ),
        now: Date.now(),
        identity: installation,
      },
    );
    if (Result.isFailure(changed)) throw new Error(changed.failure.code);
    installation = changed.success.next;
  };
  if (host.agentResources !== undefined)
    await changeAgentResources(host.agentResources);
  // The owner's own command limits "Run commands" to named Computers.
  if (host.commandComputers !== undefined) {
    const limited = applyInstallationCommand(
      installation,
      {
        kind: "change-grants",
        changes: installation.authority.approvedGrants
          .filter(({ capability }) => capability === "computer.execute")
          .map(({ capability, operations }) => ({
            capability,
            grant: {
              operations,
              resources: host.commandComputers.map((id) => ({
                kind: "computer",
                id,
              })),
            },
          })),
      },
      {
        by: { kind: "member", memberId: "fixture-owner" },
        role: "owner",
        expectedVersion: installation.authority.authorityVersion,
        declaration,
        declaredOperations: await deriveDeclaredOperations(
          release,
          declaration,
          [],
        ),
        now: Date.now(),
        identity: installation,
      },
    );
    if (Result.isFailure(limited)) throw new Error(limited.failure.code);
    installation = limited.success.next;
  }
  const selected = {
    instanceId,
    appId: release.appId,
    releaseId: release.releaseId,
    authorityVersion: installation.authority.authorityVersion,
    owner: { kind: "installation", id: installationId },
  };
  const registry = env.REGISTRY;
  const cache = new Map();
  const loaded = [];
  let perform;
  let facet;
  let instance;
  let registryReads = 0;
  const bindings = {
    ...env,
    OYSTER_ORIGIN: "https://oyster.invalid",
    RELEASES: {
      get: async (ref) => {
        const bytes = artifacts.get(ref);
        return bytes === undefined
          ? null
          : { arrayBuffer: async () => bytes.buffer };
      },
    },
    REGISTRY: {
      getByName: () => ({
        ownsComputer: (computerId) => computerId === env.OYSTER_COMPUTER_ID,
        // The fixture's keys belong to the canonical owner of this Computer.
        computerFleet: async (memberId, request) =>
          memberId === "owner" && request.computerId === env.OYSTER_COMPUTER_ID
            ? { computerId: request.computerId }
            : null,
        selectedComputer: async () => env.OYSTER_COMPUTER_ID,
        computerName: async () => null,
        get: async () => {
          registryReads += 1;
          return {
            ...installation,
            status: (await registry.getByName("registry").get("computer-proof"))
              .status,
          };
        },
      }),
    },
    INSTANCES: {
      getByName: (id) => {
        assert.equal(id, instanceId);
        return {
          bindingCall: async (props, method, args) => {
            await beforeBindingCall(props);
            return instance.bindingCall(props, method, args);
          },
        };
      },
    },
    LOADER: {
      get: (id, configure) => {
        if (!cache.has(id)) cache.set(id, configure());
        const configured = cache.get(id);
        assert.deepEqual(configured.env, {});
        assert.equal(configured.globalOutbound, null);
        loaded.push({ name: id, limits: configured.limits });
        return { getDurableObjectClass: () => cache.get(id) };
      },
    },
  };
  const Instance = host.Instance ?? StandaloneInstance;
  const context = {
    id: { name: instanceId },
    storage: fromNodeSqlite(database),
    blockConcurrencyWhile: (work) => {
      const result = work();
      pending.push(result);
      return result;
    },
    // Every binding in every frame is the root's one entrypoint.
    exports: host.withoutBindingEntrypoint
      ? {}
      : {
          OysterBinding: ({ props }) => new OysterBinding({ props }, bindings),
        },
    facets: {
      // The binding Guest has no App storage; copying it is empty.
      clone: (source, destination) => {
        assert.equal(source, "app");
        assert.equal(destination, "candidate");
      },
      get: (_name, prepare) => {
        facet ??= prepare().class;
        return {
          // A generated App method answers with its typed reply.
          invoke: async (_name, _args, rawBindings) => {
            const bindings = bindingWire.wrap(rawBindings);
            return {
              kind: "ok",
              value: await perform(bindings.COMPUTER, bindings),
            };
          },
          http: async (_input, rawBindings) => {
            const bindings = bindingWire.wrap(rawBindings);
            let value;
            try {
              value = await perform(bindings.COMPUTER, bindings);
            } catch (cause) {
              if (host.catchBindingFailure !== true) throw cause;
              return {
                status: 500,
                statusText: "Internal Server Error",
                headers: [],
                body: globalThis.Response.json({
                  error: "Independent guest failure",
                }).body,
              };
            }
            return {
              status: 200,
              statusText: "OK",
              headers: [],
              body: globalThis.Response.json(value).body,
            };
          },
        };
      },
      abort: () => {
        facet = undefined;
      },
      delete: () => {
        facet = undefined;
      },
    },
  };
  const construction = withBackendConstruction(context.facets, bindings.LOADER);
  bindings.LOADER = construction.loader;
  context.facets = construction.facets;
  t.after(() => {
    assert.ok(construction.probes.length > 0);
    for (const probe of construction.probes) {
      assert.equal(probe.completed, true);
      assert.equal(probe.aborted, true);
      assert.equal(probe.deleted, true);
      assert.equal(probe.name, "candidate");
      assert.match(probe.loaderId, /^boot:/);
      assert.ok(loaded.some((load) => load.name === probe.loaderId));
    }
    for (const load of loaded)
      assert.deepEqual(load.limits, { cpuMs: 1000, subRequests: 50 });
  });
  instance = new Instance(context, bindings);
  assert.equal(
    (
      await instance.apply(
        { ...selected, status: "enabled" },
        release,
        undefined,
        tenant ?? defaultScope,
      )
    ).ok,
    true,
  );
  const run = (
    work,
    context = {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor: { kind: "member", memberId: "owner" },
      idempotencyKey: "process-start-proof",
    },
    deadlineAt = Date.now() + 60_000,
    agentGrants = agentBindings.map(({ name, operations }) => ({
      binding: name,
      operations,
    })),
  ) => {
    perform = work;
    return instance.backend(
      {
        instanceId,
        selection: selected,
        artifactDigest: backend.digest,
        subject: {
          kind: "call",
          context: {
            ...context,
            scope: {
              kind: "standalone",
              tenant: (tenant ?? defaultScope).tenantId,
            },
          },
        },
        grants: [
          {
            binding: "COMPUTER",
            operations:
              host.upgradeOperation === false
                ? operations.filter((operation) => operation !== "processStart")
                : operations,
          },
          ...agentGrants,
        ],
        deadlineAt,
        ancestry: [],
      },
      new globalThis.Request("https://guest.invalid/"),
      undefined,
      tenant?.tenantId,
    );
  };
  // The Instance result with the method's ok reply unwrapped to its value.
  const call = async (
    work,
    name = "run",
    context = {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor: { kind: "member", memberId: "owner" },
      idempotencyKey: "process-start-proof",
    },
    deadlineAt = Date.now() + 60_000,
  ) => {
    perform = work;
    // The Instance host, not the caller fixture, supplies its tenant pin.
    const subject = {
      kind: "call",
      context: {
        ...context,
        scope: {
          kind: "standalone",
          tenant: (tenant ?? defaultScope).tenantId,
        },
      },
    };
    const grants = [
      {
        binding: "COMPUTER",
        operations:
          host.upgradeOperation === false
            ? operations.filter((operation) => operation !== "processStart")
            : operations,
      },
    ];
    if (replay) {
      subject.method = { name: "run", effect: "write" };
      subject.replay = { lane: "member:owner", epoch: 1, admitted: ["run"] };
      grants.push(
        ...agentBindings.map(({ name, operations }) => ({
          binding: name,
          operations,
        })),
        { binding: "BACKGROUND", operations: ["admit"] },
      );
    }
    const result = await instance.call(
      {
        instanceId,
        selection: selected,
        artifactDigest: backend.digest,
        subject,
        grants,
        deadlineAt,
        ancestry: [],
      },
      api,
      name,
      {},
    );
    if (!result.ok) return result;
    assert.equal(result.value.kind, "ok");
    return { ok: true, value: result.value.value };
  };
  const binding = Object.fromEntries(
    Object.keys(appBackendBindingKinds.COMPUTER.operations).map((method) => [
      method,
      async (input) => {
        if (method === "processStart") {
          const result = await call((computer) => computer.processStart(input));
          if (!result.ok) throw new Error(result.code);
          return result.value;
        }
        const response = await run((computer) => computer[method](input));
        if (response.status !== 200)
          throw new Error((await response.json()).error);
        return response.json();
      },
    ]),
  );
  return {
    binding,
    run,
    call,
    instanceId,
    selection: selected,
    releaseDigest: root.digest,
    installation,
    registryReads: () => registryReads,
    changeAgentResources,
    close: () => instance.revoke(installationId),
    /** The host commits the new owner state before delivering its activation. */
    disable: async () => {
      installation = {
        ...installation,
        status: "disabled",
        authority: {
          ...installation.authority,
          authorityVersion: installation.authority.authorityVersion + 1,
        },
      };
      assert.equal(
        (
          await instance.apply(
            {
              ...selected,
              authorityVersion: installation.authority.authorityVersion,
              status: "disabled",
            },
            release,
            undefined,
            tenant ?? defaultScope,
          )
        ).ok,
        true,
      );
    },
  };
}

async function nativeFileBinding(t, { missingParent = false } = {}) {
  const calls = [];
  let parentMade = !missingParent;
  class FilePorts extends ComputerDO {
    async readFileAfterAcceptance(input, accept) {
      accept();
      calls.push({ operation: "readBytes", input });
      const source = new Uint8Array([65, 0, 255, 66]);
      const offset = input.byteOffset ?? 0;
      const bytes = source.slice(
        offset,
        offset + (input.byteLength ?? source.length),
      );
      return {
        offset,
        total: source.length,
        length: bytes.length,
        body: new globalThis.Response(bytes).body,
      };
    }
    async replaceFileIfUnchangedAfterAcceptance(input, accept) {
      accept();
      calls.push({ operation: "replace", input });
      if (input.expectedContent === "stale") throw new ComputerFileConflict();
      return {
        path: input.path,
        bytes: new globalThis.TextEncoder().encode(input.content).length,
      };
    }
    async callAfterAcceptance(operation, input, accept) {
      accept();
      if (operation === "mkdir") {
        calls.push({ operation, input });
        parentMade = true;
        return { path: input.path };
      }
      assert.equal(
        operation,
        "write",
        "binary reads must use the native byte-read port",
      );
      assert.equal(
        Object.hasOwn(input, "expectedContent"),
        false,
        "CAS must use the native conditional replacement port",
      );
      if (!parentMade)
        throw Object.assign(
          new Error(`parent directory missing: ${input.path}`),
          { code: "ENOENT" },
        );
      calls.push({ operation, input });
      return {
        path: input.path,
        bytes: new globalThis.TextEncoder().encode(input.content).length,
      };
    }
  }
  const computerId = "host-selected-workspace";
  // The native Computer keeps its durable execution record in its storage.
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const computer = new FilePorts(
    { id: { name: computerId }, storage: fromNodeSqlite(database) },
    {},
  );
  const { binding } = await instanceBinding(
    t,
    {
      OYSTER_COMPUTER_ID: computerId,
      REGISTRY: {
        getByName: () => ({ get: async () => ({ status: "enabled" }) }),
      },
      COMPUTER: {
        getByName: (id) => {
          assert.equal(id, computerId);
          return computer;
        },
      },
    },
    ["read", "write", "mkdir"],
  );
  return { binding, calls };
}

test("a native write into a missing folder is answered plainly, and Inkcap creates the folder then writes", async (t) => {
  const { appBackend } =
    await import("../../../../apps/inkcap/backend/methods.ts");
  const { binding, calls } = await nativeFileBinding(t, {
    missingParent: true,
  });
  assert.deepEqual(
    await binding.write({ path: "/home/levi/deep/note.md", content: "hi" }),
    { error: "not_found" },
  );
  const written = await appBackend.call(
    "writeFile",
    { path: "/home/levi/deep/note.md", content: "hi" },
    {
      env: {
        COMPUTER: {
          write: (input) => binding.write(input),
          mkdir: (input) => binding.mkdir(input),
        },
      },
    },
    {
      scope: { kind: "standalone", tenant: "default" },
      actor: { kind: "agent", agentId: "agent-a" },
      computerId: "computer-a",
    },
  );
  assert.deepEqual(written, { path: "/home/levi/deep/note.md", bytes: 2 });
  assert.deepEqual(
    calls.map((call) => call.operation),
    ["mkdir", "write"],
  );
  assert.deepEqual(calls[0].input, {
    path: "/home/levi/deep",
    recursive: true,
  });
});

test("the scoped native read binding preserves binary byte windows and base64 replies", async (t) => {
  const { binding, calls } = await nativeFileBinding(t);
  const input = { path: "/standalone.bin", byteOffset: 1, byteLength: 2 };
  assert.deepEqual(await binding.read(input), {
    path: input.path,
    byteOffset: 1,
    content: "AP8=",
    encoding: "base64",
    truncated: true,
  });
  assert.deepEqual(await binding.read({ ...input, byteOffset: 4 }), {
    path: input.path,
    byteOffset: 4,
    content: "",
    encoding: "base64",
    truncated: false,
  });
  assert.deepEqual(calls, [
    { operation: "readBytes", input },
    { operation: "readBytes", input: { ...input, byteOffset: 4 } },
  ]);
});

test("the scoped native write binding selects atomic CAS and preserves conflicts", async (t) => {
  const { binding, calls } = await nativeFileBinding(t);
  const replacement = {
    path: "/standalone.txt",
    expectedContent: "before",
    content: "after",
  };
  assert.deepEqual(await binding.write(replacement), {
    path: replacement.path,
    bytes: 5,
  });
  assert.deepEqual(
    await binding.write({ ...replacement, expectedContent: "stale" }),
    { error: "conflict" },
  );
  const ordinary = { path: replacement.path, content: "ordinary" };
  assert.deepEqual(await binding.write(ordinary), {
    path: replacement.path,
    bytes: 8,
  });
  assert.deepEqual(calls, [
    { operation: "replace", input: replacement },
    {
      operation: "replace",
      input: { ...replacement, expectedContent: "stale" },
    },
    { operation: "write", input: ordinary },
  ]);
});

function fixture() {
  const processes = new Map();
  const requests = new Map();
  const calls = [];
  const authorities = [];
  let enabled = true;
  const env = {
    OYSTER_COMPUTER_ID: "host-selected-workspace",
    REGISTRY: {
      getByName: () => ({
        get: async () => ({ status: enabled ? "enabled" : "disabled" }),
      }),
    },
    COMPUTER: {
      getByName(id) {
        assert.equal(id, "host-selected-workspace");
        return {
          value: async (authority, action, input) => {
            assert.equal(authority.computerId, id);
            assert.ok(authority.actions.has(action));
            authorities.push(authority);
            calls.push({ action, input, actor: authority.provenance.actor });
            if (action === "files.list")
              return { path: input.path, entries: [], nextOffset: null };
            if (action === "files.readBytes")
              return {
                path: input.path,
                byteOffset: 0,
                content: "bmF0aXZlIGZpbGVz",
                encoding: "base64",
                truncated: false,
              };
            if (action === "files.write")
              return { path: input.path, bytes: input.content.length };
            if (action === "processStart") {
              const prior = requests.get(
                JSON.stringify([input.requestScope, input.requestId]),
              );
              if (prior) {
                if (prior.input !== JSON.stringify(input))
                  return { error: "conflict" };
                return processes.get(prior.id);
              }
              const process = {
                id: mintComputerProcessId(),
                command: input.command,
                port: input.port ?? null,
                cwd: input.cwd ?? null,
                state: "running",
                exitCode: null,
                sync: "unknown",
                startedAt: Date.now(),
                endedAt: null,
                endedReason: null,
              };
              requests.set(
                JSON.stringify([input.requestScope, input.requestId]),
                {
                  id: process.id,
                  input: JSON.stringify(input),
                },
              );
              processes.set(process.id, process);
              return process;
            }
            if (action === "processKill") {
              const process = processes.get(input.id);
              assert.ok(process);
              const ended = {
                ...process,
                state: "exited",
                endedAt: Date.now(),
              };
              processes.set(input.id, ended);
              return { process: ended, signalled: true };
            }
            if (action === "processList")
              return { processes: [...processes.values()] };
            return action === "listPorts" ? { ports: [] } : { processes: [] };
          },
          fileRead: async (authority, path) => {
            assert.equal(authority.computerId, id);
            assert.equal(path, "/proof.txt");
            return new globalThis.TextEncoder().encode("native files");
          },
          fileStream: async (authority, path) => {
            assert.equal(authority.computerId, id);
            assert.equal(path, "/proof.txt");
            return {
              body: new globalThis.Response("native files").body,
              total: 12,
              length: 12,
            };
          },
          issueKeyPortConnect: async (keyId, port) => {
            calls.push({ action: "key-preview", keyId, computerId: id, port });
            return {
              port,
              previewUrl:
                "https://workspace-3000.preview.example.net/?token=fixture",
              openMode: "external-only",
            };
          },
          portPreviews: async (authority, selector) => {
            authorities.push(authority);
            calls.push({
              action: "preview",
              selector,
              actor: authority.provenance.actor,
            });
            return {
              kind: "ok",
              value: {
                ports: [
                  {
                    port: 3000,
                    previewUrl: "https://workspace-3000.preview.example.net/",
                    openMode: "external-only",
                  },
                ],
              },
            };
          },
          fetch: async (request) => {
            const authority = JSON.parse(
              request.headers.get("X-Oyster-Computer-Grant"),
            );
            assert.equal(authority.computerId, id);
            calls.push({
              actor: authority.provenance.actor,
              path: new URL(request.url).pathname,
            });
            return new globalThis.Response("native upgrade");
          },
        };
      },
    },
    OYSTER_ORIGIN: "https://oyster.invalid",
    // Every key in this fixture carries its own computer.use grant, the
    // same Computer access every other actor kind here already has.
    KEYS: {
      getByName: () => ({
        live: async (keyId) => ({
          keyId,
          owner: "owner",
          grantVersion: 1,
          grants: [{ capability: "computer.use", targets: { kind: "all" } }],
        }),
      }),
    },
  };
  return {
    env,
    calls,
    authorities,
    revoke: () => {
      enabled = false;
    },
  };
}

/** The approved grant the host dispatcher admits a Computer route under. */
const computerGrant = {
  capability: "computer.execute",
  capabilityApproved: true,
  operations: [],
  fingerprints: {},
  resources: "tenant-scope",
};

/** The host's admission; these routes read only the principal from it. */
const admitted = (principal) => ({
  principal,
  installation: { installationId: "computer-proof", status: "enabled" },
  grant: computerGrant,
});

test("owner and key routes use the same fixed Computer as workspace files, ignoring guest selectors", async () => {
  for (const principal of [
    { actor: { kind: "member", memberId: "caller" }, role: "owner" },
    { actor: { kind: "team-key", keyId: "caller" } },
  ]) {
    const { env, calls } = fixture();
    const workspace = standaloneWorkspace(env, keysLiveOf(env));
    assert.equal(workspace.computerId, "host-selected-workspace");
    assert.equal(
      new globalThis.TextDecoder().decode(
        await workspace.files.read("/proof.txt"),
      ),
      "native files",
    );
    const routes = serveCapability(
      standaloneComputerCapabilities(env, workspace, scopeOf(env))[0].routes,
      { liveKey: keysLiveOf(env), appToolPolicy: () => null },
    );
    const response = await routes.request(
      "/processes?computerId=guest-selected",
      {},
      admitted(principal),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { processes: [] });
    const upgrade = await routes.request(
      "/terminal?computerId=guest-selected&session=one&cols=80&rows=24",
      {
        headers: {
          Upgrade: "websocket",
          "X-Oyster-Computer-Grant": JSON.stringify({ computerId: "forged" }),
        },
      },
      admitted(principal),
    );
    assert.equal(await upgrade.text(), "native upgrade");
    assert.deepEqual(calls, [
      { action: "processList", input: {}, actor: JSON.stringify(principal) },
      { actor: JSON.stringify(principal), path: "/_oyster/terminal" },
    ]);
  }
});

test("owner and key process starts preserve the client requestId and reject missing or forged identity", async () => {
  for (const principal of [
    { actor: { kind: "member", memberId: "caller" }, role: "owner" },
    { actor: { kind: "team-key", keyId: "caller" } },
  ]) {
    const { env, calls } = fixture();
    const routes = serveCapability(
      standaloneComputerCapabilities(
        env,
        standaloneWorkspace(env, keysLiveOf(env)),
        scopeOf(env),
      )[0].routes,
      { liveKey: keysLiveOf(env), appToolPolicy: () => null },
    );
    const start = ({ requestId, ...input }) => {
      const headers = { "Content-Type": "application/json" };
      if (requestId !== undefined) headers["Idempotency-Key"] = requestId;
      return routes.request(
        "/processes/start",
        { method: "POST", headers, body: JSON.stringify(input) },
        admitted(principal),
      );
    };
    for (const requestId of [undefined, "", "   "]) {
      const refused = await start({ command: "serve", requestId });
      assert.equal(refused.status, 400);
      assert.deepEqual(await refused.json(), {
        error: "idempotency_key_required",
      });
      assert.deepEqual(
        calls,
        [],
        "a missing replay identity must never reach the Computer",
      );
    }
    for (const header of [undefined, "header-proof"]) {
      const headers = { "Content-Type": "application/json" };
      if (header !== undefined) headers["Idempotency-Key"] = header;
      const oldBody = await routes.request(
        "/processes/start",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ command: "serve", requestId: "body-proof" }),
        },
        admitted(principal),
      );
      assert.equal(oldBody.status, 400);
    }
    assert.equal(
      (
        await start({
          command: "serve",
          requestScope: "forged",
          requestId: "client-proof",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await start({
          command: "serve",
          requestId: "x".repeat(257),
        })
      ).status,
      400,
    );
    assert.deepEqual(calls, []);
    const response = await start({
      command: "serve",
      cwd: "/app",
      requestId: "client-proof",
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).command, "serve");
    assert.deepEqual(calls, [
      {
        action: "processStart",
        input: {
          command: "serve",
          cwd: "/app",
          requestId: "client-proof",
          requestScope: `rest:${JSON.stringify(principal)}`,
        },
        actor: JSON.stringify(principal),
      },
    ]);
    const conflict = await start({
      command: "other",
      requestId: "client-proof",
    });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { error: "conflict" });
  }
});

test("owner HTTP process replay keys and running limits belong to each caller", async () => {
  const { ComputerProcessInventory } =
    await import("../../../computer/dist/process-inventory.js");
  const database = new DatabaseSync(":memory:");
  const storage = fromNodeSqlite(database);
  const inventory = new ComputerProcessInventory(storage, Date.now);
  // Retain real route admission, grant validation and SQLite replay/limit
  // decisions. Only execution after admission is outside this scope.
  class AdmissionComputer extends ComputerDO {
    async startProcessAfterAcceptance(raw, accept) {
      const input = processStartInputSchema.parse(raw);
      const hash = createHash("sha256")
        .update(
          JSON.stringify({
            command: input.command,
            cwd: input.cwd ?? null,
            port: input.port ?? null,
          }),
        )
        .digest("hex");
      return inventory.admit("local", input, hash, accept).process;
    }
  }
  try {
    const { env } = fixture();
    const computer = new AdmissionComputer(
      { id: { name: "host-selected-workspace" }, storage },
      env,
    );
    env.COMPUTER = { getByName: () => computer };
    const routes = serveCapability(
      standaloneComputerCapabilities(
        env,
        standaloneWorkspace(env, keysLiveOf(env)),
        scopeOf(env),
      )[0].routes,
      { liveKey: keysLiveOf(env), appToolPolicy: () => null },
    );
    const callers = [
      { actor: { kind: "team-key", keyId: "a" } },
      { actor: { kind: "team-key", keyId: "b" } },
      { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    ];
    const start = async (principal, key = "same-key", command = "serve") => {
      const response = await routes.request(
        "/processes/start",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ command }),
        },
        admitted(principal),
      );
      assert.equal(response.status, 200);
      return await response.json();
    };
    const first = await start(callers[0]);
    for (let index = 1; index < maximumRunningProcesses; index += 1)
      await start(callers[0], `a-${index}`);
    const second = await start(callers[1]);
    const owner = await start(callers[2]);
    assert.equal(
      new Set([first.id, second.id, owner.id]).size,
      3,
      "the same key must never return another caller's process, even with one caller at its limit",
    );
    for (const [caller, expected] of [
      [callers[0], first],
      [callers[1], second],
      [callers[2], owner],
    ])
      assert.equal((await start(caller)).id, expected.id);
    assert.equal(inventory.list().length, maximumRunningProcesses + 2);
    const changed = await routes.request(
      "/processes/start",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "same-key",
        },
        body: JSON.stringify({ command: "different" }),
      },
      admitted(callers[1]),
    );
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { error: "conflict" });
  } finally {
    database.close();
  }
});

test("Shed's start -> list -> kill sequence round-trips over the standalone HTTP routes", async () => {
  const principal = {
    actor: { kind: "member", memberId: "caller" },
    role: "owner",
  };
  const { env } = fixture();
  const routes = serveCapability(
    standaloneComputerCapabilities(
      env,
      standaloneWorkspace(env, keysLiveOf(env)),
      scopeOf(env),
    )[0].routes,
    { liveKey: keysLiveOf(env), appToolPolicy: () => null },
  );
  const start = await routes.request(
    "/processes/start",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "shed-start",
      },
      body: JSON.stringify({
        command: "node server.mjs",
      }),
    },
    admitted(principal),
  );
  assert.equal(start.status, 200);
  const started = await start.json();
  assert.equal(started.command, "node server.mjs");
  assert.equal(started.state, "running");

  const list = await routes.request("/processes", {}, admitted(principal));
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { processes: [started] });

  const kill = await routes.request(
    "/processes/kill",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: started.id }),
    },
    admitted(principal),
  );
  assert.equal(kill.status, 200);
  const killed = await kill.json();
  assert.equal(killed.process.id, started.id);
  assert.equal(killed.process.state, "exited");
  assert.equal(killed.signalled, true);
});

test("Expose, Unexpose and Stop accept exactly the page's wire bodies and refuse bare arguments typed", async () => {
  const database = new DatabaseSync(":memory:");
  const received = [];
  class WirePorts extends ComputerDO {
    exposePortAfterAcceptance(input, accept) {
      accept();
      received.push(["expose", input]);
      return Promise.resolve({ port: input.port, exposed: true });
    }
    unexposePortAfterAcceptance(input, accept) {
      accept();
      received.push(["unexpose", input]);
      return Promise.resolve({ port: input.port, removed: true });
    }
    killProcessAfterAcceptance(input, accept) {
      accept();
      received.push(["kill", input]);
      return Promise.resolve({
        process: {
          id: input.id,
          command: "node server.mjs",
          port: 8099,
          cwd: null,
          state: "exited",
          exitCode: null,
          startedAt: 1,
          endedAt: 2,
          endedReason: null,
          sync: null,
        },
        signalled: true,
      });
    }
  }
  try {
    const computer = new WirePorts(
      { id: { name: "workspace" }, storage: fromNodeSqlite(database) },
      {},
    );
    const env = {
      OYSTER_COMPUTER_ID: "workspace",
      OYSTER_ORIGIN: "https://oyster.test",
      COMPUTER: { getByName: () => computer },
    };
    const routes = serveCapability(
      standaloneComputerCapabilities(
        env,
        standaloneWorkspace(env),
        scopeOf(env),
      )[0].routes,
      { liveKey: async () => null, appToolPolicy: () => null },
    );
    const post = (path, body) =>
      routes.request(
        path,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        admitted({
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        }),
      );
    const id = "computer_process_es2qzb7hbuxyxn8etwrg2";
    // packages/oyster/src/computer-handles.ts sends these bodies.
    const expose = await post("/ports/expose", { port: 8099 });
    assert.equal(expose.status, 200);
    assert.deepEqual(await expose.json(), { port: 8099, exposed: true });
    const unexpose = await post("/ports/unexpose", { port: 8099 });
    assert.equal(unexpose.status, 200);
    assert.deepEqual(await unexpose.json(), { port: 8099, removed: true });
    const kill = await post("/processes/kill", { id });
    assert.equal(kill.status, 200);
    assert.equal((await kill.json()).signalled, true);
    assert.deepEqual(received, [
      ["expose", { port: 8099 }],
      ["unexpose", { port: 8099 }],
      ["kill", { id }],
    ]);
    // A bare argument is not the wire contract: a typed 400, never a 500.
    for (const [path, body] of [
      ["/ports/expose", 8099],
      ["/ports/unexpose", 8099],
      ["/processes/kill", id],
    ]) {
      const response = await post(path, body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: "invalid_input" });
    }
    assert.equal(received.length, 3);
  } finally {
    database.close();
  }
});

test("disabled previews offer each diagnosis only through the owner-admitted ports route", async (t) => {
  const valid = {
    OYSTER_ORIGIN: "https://owner.example.com",
    OYSTER_PREVIEW_DOMAIN: "preview.example.net",
  };
  for (const [bindings, reason] of [
    [{}, "owner_origin_missing"],
    [{ ...valid, OYSTER_ORIGIN: "broken" }, "owner_origin_invalid"],
    [{ OYSTER_ORIGIN: valid.OYSTER_ORIGIN }, "preview_domain_missing"],
    [
      { ...valid, OYSTER_PREVIEW_DOMAIN: "https://preview.example.net" },
      "preview_domain_invalid",
    ],
    [
      {
        OYSTER_ORIGIN: valid.OYSTER_ORIGIN,
        OYSTER_PREVIEW_ORIGIN: "https://shared.example.net",
      },
      "preview_origin_retired",
    ],
    [{ ...valid, OYSTER_PREVIEW_DOMAIN: "other.example.com" }, "same_site"],
    [{ ...valid, OYSTER_ORIGIN: "https://localhost" }, "owner_site_invalid"],
    [{ ...valid, OYSTER_PREVIEW_DOMAIN: "localhost" }, "preview_site_invalid"],
  ]) {
    await t.test(reason, async (t) => {
      const { env } = fixture();
      // Keep the admitted host scope while diagnosing the preview bindings.
      const scope = scopeOf(env);
      delete env.OYSTER_ORIGIN;
      Object.assign(env, bindings);
      const { installation } = await instanceBinding(t, env, ["ports"]);
      const routes = serveCapability(
        standaloneComputerCapabilities(
          env,
          standaloneWorkspace(env, keysLiveOf(env)),
          scope,
        )[0].routes,
        { liveKey: keysLiveOf(env), appToolPolicy: () => null },
      );
      const ports = (principal) =>
        routes.request(
          "/ports",
          {},
          {
            principal,
            installation,
            grant: computerGrant,
            stillAdmitted: () => Promise.resolve(true),
          },
        );
      const response = await ports({
        actor: { kind: "member", memberId: "owner" },
        role: "owner",
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        error: "port_previews_not_configured",
        setup: reason,
      });
      const key = await ports({ actor: { kind: "team-key", keyId: "caller" } });
      assert.equal(key.status, 403);
      assert.deepEqual(await key.json(), { error: "Owner only" });
    });
  }
});

test("a canonical owner principal can request the frozen installation port preview", async (t) => {
  const { env, calls } = fixture();
  const { installation, selection, releaseDigest } = await instanceBinding(
    t,
    env,
    ["ports"],
  );
  env.OYSTER_ORIGIN = "https://oyster.shiit.app";
  env.OYSTER_PREVIEW_DOMAIN = "preview.example.net";
  const routes = serveCapability(
    standaloneComputerCapabilities(
      env,
      standaloneWorkspace(env, keysLiveOf(env)),
      scopeOf(env),
    )[0].routes,
    { liveKey: keysLiveOf(env), appToolPolicy: () => null },
  );
  const ports = (principal) =>
    routes.request(
      "/ports",
      {},
      {
        principal,
        installation,
        grant: computerGrant,
        stillAdmitted: () => Promise.resolve(true),
      },
    );
  // Port previews stay owner-only even for an admitted key.
  const key = await ports({ actor: { kind: "team-key", keyId: "caller" } });
  assert.equal(key.status, 403);
  assert.deepEqual(await key.json(), {
    error: "Owner only",
  });
  assert.deepEqual(calls, []);
  const response = await ports({
    actor: { kind: "member", memberId: "owner" },
    role: "owner",
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ports[0].port, 3000);
  assert.equal(calls[0].actor, "owner:owner");
  assert.deepEqual(calls[0].selector, {
    ownerId: "owner",
    installationId: "computer-proof",
    selection,
    artifactDigest: releaseDigest,
  });
});

test("an admitted Agent cannot use Computer routes", async () => {
  const { env, calls } = fixture();
  const routes = serveCapability(
    standaloneComputerCapabilities(
      env,
      standaloneWorkspace(env, keysLiveOf(env)),
      scopeOf(env),
    )[0].routes,
    { liveKey: keysLiveOf(env), appToolPolicy: () => null },
  );
  const agent = admitted({ actor: { kind: "agent", agentId: "caller" } });
  assert.equal((await routes.request("/processes", {}, agent)).status, 403);
  assert.equal(
    (
      await routes.request(
        "/processes/start",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "agent-proof",
          },
          body: JSON.stringify({ command: "serve" }),
        },
        agent,
      )
    ).status,
    403,
  );
  assert.deepEqual(calls, []);
});

test("native port conflicts become safe frame and HTTP conflict replies", async (t) => {
  class UnavailablePort extends ComputerDO {
    async startProcessAfterAcceptance(_input, accept) {
      accept();
      throw new ComputerPortConflictError();
    }
  }
  const { env } = fixture();
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const native = new UnavailablePort(
    { id: { name: env.OYSTER_COMPUTER_ID }, storage: fromNodeSqlite(database) },
    {},
  );
  env.COMPUTER = { getByName: () => native };
  const { binding } = await instanceBinding(t, env, ["processStart"]);
  assert.deepEqual(
    await binding.processStart({ command: "serve", port: 3000 }),
    { error: "conflict" },
  );
  const routes = serveCapability(
    standaloneComputerCapabilities(
      env,
      standaloneWorkspace(env, keysLiveOf(env)),
      scopeOf(env),
    )[0].routes,
    { liveKey: keysLiveOf(env), appToolPolicy: () => null },
  );
  const response = await routes.request(
    "/processes/start",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "port-conflict-proof",
      },
      body: JSON.stringify({
        command: "serve",
        port: 3000,
      }),
    },
    admitted({
      actor: { kind: "member", memberId: "owner" },
      role: "owner",
    }),
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "conflict" });
});

test("standalone frame processStart preserves the maintained process packet and exact grant", async (t) => {
  const { env, calls, authorities } = fixture();
  const { binding } = await instanceBinding(t, env, ["processStart"]);
  const result = await binding.processStart({
    command: "node server.mjs",
    cwd: "/app",
  });
  assert.equal(result.state, "running");
  assert.equal(result.command, "node server.mjs");
  assert.deepEqual(calls, [
    {
      action: "processStart",
      input: {
        command: "node server.mjs",
        cwd: "/app",
        requestId: "process-start-proof",
        requestScope: 'installation:["computer-proof","run","member:owner"]',
      },
      actor: "member:owner",
    },
  ]);
  assert.deepEqual([...authorities[0].actions], ["processStart"]);
});

test("a declared port reaches native processStart with the host key and returns on the process", async (t) => {
  const { env, calls } = fixture();
  const { binding } = await instanceBinding(t, env, ["processStart"]);
  const process = await binding.processStart({
    command: "serve",
    cwd: "/app",
    port: 3000,
  });
  assert.equal(process.port, 3000);
  assert.deepEqual(calls[0].input, {
    command: "serve",
    cwd: "/app",
    port: 3000,
    requestId: "process-start-proof",
    requestScope: 'installation:["computer-proof","run","member:owner"]',
  });
});

test("a Computer reply the descriptor rejects fails the call with its recorded reason and ref", async (t) => {
  const { env } = fixture();
  const { call } = await instanceBinding(t, env, ["processStart"]);
  const native = env.COMPUTER.getByName;
  env.COMPUTER.getByName = (id) => {
    const computer = native(id);
    return {
      ...computer,
      // The Shed bad reply: a process without its `endedReason`.
      value: async (...args) => {
        const process = await computer.value(...args);
        return Object.fromEntries(
          Object.entries(process).filter(([field]) => field !== "endedReason"),
        );
      },
    };
  };
  const logs = [];
  const original = globalThis.console.error;
  globalThis.console.error = (...args) => logs.push(args);
  t.after(() => {
    globalThis.console.error = original;
  });
  const failed = await call((computer) =>
    computer.processStart({ command: "node server.mjs" }),
  );
  globalThis.console.error = original;
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "failed");
  assert.equal(failed.reason, "binding_reply_invalid");
  assert.match(failed.ref, /^app_frame_/);
  const logged = logs.find(([line]) => line === "App binding reply invalid");
  assert.deepEqual(logged[1], {
    binding: "COMPUTER",
    method: "processStart",
    path: "endedReason",
    frameId: failed.ref,
  });
});

test("law 2a: closing the frame immediately before native send creates no process", async (t) => {
  const { env, calls } = fixture();
  const { call, close } = await instanceBinding(t, env, ["processStart"]);
  const native = env.COMPUTER.getByName;
  let closed;
  env.COMPUTER.getByName = (id) => {
    closed = close();
    return native(id);
  };
  const response = await call((computer) =>
    computer.processStart({ command: "node server.mjs" }),
  );
  await closed;
  assert.equal(response.ok, false);
  assert.equal(response.code, "revoked");
  assert.deepEqual(calls, []);
});

test("law 2b/c: a process dispatched before frame close remains listed, replayable and killable", async (t) => {
  const { env, calls } = fixture();
  const { call, close, binding } = await instanceBinding(t, env, [
    "processStart",
    "processKill",
    "processes",
  ]);
  const native = env.COMPUTER.getByName;
  const dispatched = Promise.withResolvers();
  const accept = Promise.withResolvers();
  const completed = Promise.withResolvers();
  env.COMPUTER.getByName = (id) => {
    const computer = native(id);
    return {
      ...computer,
      value: async (...args) => {
        dispatched.resolve();
        await accept.promise;
        const result = await computer.value(...args);
        completed.resolve(result);
        return result;
      },
    };
  };
  const running = call((computer) =>
    computer.processStart({ command: "node server.mjs" }),
  );
  await dispatched.promise;
  assert.deepEqual(calls, []);
  await close();
  const response = await running;
  assert.equal(response.ok, false);
  assert.equal(response.code, "revoked");
  accept.resolve();
  const accepted = await completed.promise;
  env.COMPUTER.getByName = native;
  const replay = await binding.processStart({ command: "node server.mjs" });
  assert.equal(replay.id, accepted.id);
  assert.deepEqual((await binding.processes({})).processes, [accepted]);
  const killed = await binding.processKill({ id: accepted.id });
  assert.equal(killed.process.id, accepted.id);
  assert.equal(killed.signalled, true);
  assert.equal(killed.process.state, "exited");
  assert.deepEqual(
    calls
      .filter((call) => call.action === "processStart")
      .map((call) => call.input.requestId),
    ["process-start-proof", "process-start-proof"],
  );
});

// The 180 s hang: a root missing one per-binding export threw while minting the
// guest env, the frame failed untyped and a dispatch-awaiting caller never woke.
// One entrypoint serves every binding; a missing export or row is a typed refusal.
test("a root without its binding entrypoint refuses the frame with binding_unavailable within 5 s", async (t) => {
  const { env, calls } = fixture();
  const { call } = await instanceBinding(
    t,
    env,
    ["processStart"],
    undefined,
    [],
    undefined,
    undefined,
    false,
    { withoutBindingEntrypoint: true },
  );
  const started = Date.now();
  const response = await call((computer) =>
    computer.processStart({ command: "node server.mjs" }),
  );
  assert.equal(response.ok, false);
  assert.equal(response.code, "binding_unavailable");
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(calls, []);
});

test("an Instance without a binding's row refuses that binding with binding_unavailable within 5 s", async (t) => {
  class WithoutComputer extends StandaloneInstance {
    bindings = { ...standaloneBindings, COMPUTER: undefined };
  }
  const { env, calls } = fixture();
  const { call } = await instanceBinding(
    t,
    env,
    ["list"],
    undefined,
    [],
    undefined,
    undefined,
    false,
    { Instance: WithoutComputer },
  );
  const started = Date.now();
  const response = await call(async (computer) => ({
    code: await refusedCode(computer.list({ path: "/" })),
  }));
  assert.deepEqual(response, {
    ok: true,
    value: { code: "binding_unavailable" },
  });
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(calls, []);
});

// A guest observes a host refusal as its typed local code. The host records
// its own refusal separately; guest-thrown codes never classify host failures.
const refusedCode = (pending) =>
  pending.then(
    () => null,
    (error) => error.code,
  );

test("processStart refuses a missing key and guest-owned scope and method fields", async (t) => {
  const { env, calls } = fixture();
  const { call, binding } = await instanceBinding(t, env, ["processStart"]);
  const response = await call(
    async (computer) => ({
      refused: await refusedCode(computer.processStart({ command: "serve" })),
    }),
    "run",
    {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor: { kind: "member", memberId: "owner" },
    },
  );
  assert.deepEqual(response, { ok: true, value: { refused: "revoked" } });
  await assert.rejects(
    binding.processStart({ command: "serve", requestScope: "guest" }),
  );
  await assert.rejects(
    binding.processStart({ command: "serve", method: "guest" }),
  );
  assert.deepEqual(calls, []);
});

test("raw backend processStart has no verified method and cannot dispatch", async (t) => {
  const { env, calls } = fixture();
  const { run } = await instanceBinding(t, env, ["processStart"]);
  const response = await run(async (computer) => ({
    refused: await refusedCode(computer.processStart({ command: "serve" })),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { refused: "revoked" });
  assert.deepEqual(calls, []);
});

test("processKill requires its declared operation and a maintained process id before native send", async (t) => {
  const { env, calls } = fixture();
  const missing = await instanceBinding(t, env, ["processes"]);
  await assert.rejects(
    missing.binding.processKill({ id: mintComputerProcessId() }),
  );
  const allowed = await instanceBinding(t, env, ["processKill"]);
  await assert.rejects(allowed.binding.processKill({ id: "forged" }));
  await assert.rejects(
    allowed.binding.processKill({
      id: mintComputerProcessId(),
      computerId: "forged",
    }),
  );
  assert.deepEqual(calls, []);
});

test("reusing a process key with changed input returns a typed conflict", async (t) => {
  const { env } = fixture();
  const { binding } = await instanceBinding(t, env, ["processStart"]);
  await binding.processStart({ command: "serve" });
  assert.deepEqual(await binding.processStart({ command: "other" }), {
    error: "conflict",
  });
});

test("one declared invocation cannot start a second command with its host key", async (t) => {
  const { env } = fixture();
  const { call, binding } = await instanceBinding(t, env, [
    "processStart",
    "processes",
  ]);
  const result = await call(async (computer) => {
    const process = await computer.processStart({ command: "serve" });
    const second = await computer.processStart({ command: "other" });
    return { process, second };
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.second, { error: "conflict" });
  assert.deepEqual((await binding.processes({})).processes, [
    result.value.process,
  ]);
});

test("the same opaque key in two installations receives separate host-owned process scopes", async (t) => {
  const { env, calls } = fixture();
  const first = await instanceBinding(t, env, ["processStart"], "first-app");
  const second = await instanceBinding(t, env, ["processStart"], "second-app");
  const a = await first.binding.processStart({ command: "serve" });
  const b = await second.binding.processStart({ command: "serve" });
  assert.notEqual(a.id, b.id);
  assert.deepEqual(
    calls.map((call) => [call.input.requestScope, call.input.requestId]),
    [
      [
        'installation:["first-app","run","member:owner"]',
        "process-start-proof",
      ],
      [
        'installation:["second-app","run","member:owner"]',
        "process-start-proof",
      ],
    ],
  );
});

test("the same opaque key in two admitted actors cannot replay another actor's process", async (t) => {
  const { env, calls } = fixture();
  const { call } = await instanceBinding(t, env, ["processStart"]);
  const work = (computer) => computer.processStart({ command: "serve" });
  const first = await call(work, "run", {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "member", memberId: "first" },
    idempotencyKey: "process-start-proof",
  });
  const second = await call(work, "run", {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "member", memberId: "second" },
    idempotencyKey: "process-start-proof",
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.value.id, second.value.id);
  assert.deepEqual(
    calls.map((call) => call.input.requestId),
    ["process-start-proof", "process-start-proof"],
  );
});

test("the same opaque key in two declared methods cannot replay another method's process", async (t) => {
  const { env } = fixture();
  const { call } = await instanceBinding(t, env, ["processStart"]);
  const work = (computer) => computer.processStart({ command: "serve" });
  const context = {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "member", memberId: "owner" },
    idempotencyKey: "process-start-proof",
  };
  const first = await call(work, "run", context);
  const second = await call(work, "other", context);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.value.id, second.value.id);
});

// A key starts a process under its own name (see "a key starts a process on its
// own Computer"); an Agent never does.
for (const actor of [{ kind: "agent", agentId: "owner" }]) {
  test(`processStart refuses ${actor.kind} actors without a member fallback`, async (t) => {
    const { env, calls } = fixture();
    const { call } = await instanceBinding(t, env, ["processStart"]);
    const result = await call(
      async (computer) => ({
        refused: await refusedCode(computer.processStart({ command: "serve" })),
      }),
      "run",
      {
        scope: { kind: "standalone", tenant: "default" },
        computerId: env.OYSTER_COMPUTER_ID,
        actor,
        idempotencyKey: "process-start-proof",
      },
    );
    assert.deepEqual(result, { ok: true, value: { refused: "revoked" } });
    assert.deepEqual(calls, []);
  });
}

test("distinct opaque invocation keys in the same member method start distinct processes and replay unchanged", async (t) => {
  const { env, calls } = fixture();
  const { call } = await instanceBinding(t, env, ["processStart"]);
  const work = (computer) => computer.processStart({ command: "serve" });
  const start = (idempotencyKey) =>
    call(work, "run", {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor: { kind: "member", memberId: "owner" },
      idempotencyKey,
    });
  const first = await start("first-intent");
  const second = await start("second-intent");
  const replay = await start("first-intent");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(replay.ok, true);
  assert.notEqual(first.value.id, second.value.id);
  assert.equal(replay.value.id, first.value.id);
  assert.deepEqual(
    calls.map((entry) => entry.input.requestId),
    ["first-intent", "second-intent", "first-intent"],
  );
  assert.deepEqual(
    new Set(calls.map((entry) => entry.input.requestScope)),
    new Set(['installation:["computer-proof","run","member:owner"]']),
  );
});

test("standalone frame preview requires the owner role and selects by the admitted member id", async (t) => {
  const { env, calls } = fixture();
  env.OYSTER_OWNER_NAME = "configured-owner-label";
  const { run, selection, releaseDigest } = await instanceBinding(t, env, [
    "preview",
  ]);
  for (const context of [
    { actor: { kind: "member", memberId: "owner" }, role: "member" },
    { actor: { kind: "member", memberId: "owner" } },
    { actor: { kind: "agent", agentId: "owner" }, role: "owner" },
  ]) {
    const response = await run(
      async (computer) => ({
        refused: await refusedCode(computer.preview({ port: 3000 })),
      }),
      {
        computerId: env.OYSTER_COMPUTER_ID,
        ...context,
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { refused: "revoked" });
  }
  assert.deepEqual(calls, []);
  // The owner's tenant member id is never its configured sign-in label; the
  // frame hands the admitted id to the Computer owner, which proves it live.
  const accepted = await run((computer) => computer.preview({ port: 3000 }), {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "member", memberId: "member_canonical_owner" },
    role: "owner",
  });
  assert.equal(accepted.status, 200);
  assert.equal(
    (await accepted.json()).previewUrl,
    "https://workspace-3000.preview.example.net/",
  );
  assert.equal(calls[0].actor, "owner:member_canonical_owner");
  assert.deepEqual(calls[0].selector, {
    ownerId: "member_canonical_owner",
    installationId: "computer-proof",
    selection,
    artifactDigest: releaseDigest,
  });
});

test("a Computer-scoped key receives a private ticket through the frame preview binding", async (t) => {
  const { env, calls } = fixture();
  const { run } = await instanceBinding(t, env, ["preview"]);
  const response = await run((computer) => computer.preview({ port: 3000 }), {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "team-key", keyId: "composer" },
  });
  assert.equal(response.status, 200);
  assert.equal(
    (await response.json()).previewUrl,
    "https://workspace-3000.preview.example.net/?token=fixture",
  );
  assert.deepEqual(calls, [
    {
      action: "key-preview",
      keyId: "composer",
      computerId: env.OYSTER_COMPUTER_ID,
      port: 3000,
    },
  ]);
});

test("the frame preview preserves a wrong-Computer key refusal", async (t) => {
  const { env, calls } = fixture();
  env.KEYS = {
    getByName: () => ({
      live: async (keyId) => ({
        keyId,
        owner: "owner",
        grantVersion: 1,
        grants: [
          {
            capability: "computer.use",
            targets: { kind: "selected", ids: ["another"] },
          },
        ],
      }),
    }),
  };
  const { run } = await instanceBinding(t, env, ["preview"]);
  const response = await run(
    async (computer) => ({
      refused: await refusedCode(computer.preview({ port: 3000 })),
    }),
    {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor: { kind: "team-key", keyId: "composer" },
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { refused: "wrong_computer" });
  assert.deepEqual(calls, []);
});

test("the Computer preview owner requires a live key grant for its own Computer", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  let live = {
    keyId: "composer",
    owner: "owner",
    grantVersion: 1,
    grants: [
      {
        capability: "computer.use",
        targets: { kind: "selected", ids: ["workspace"] },
      },
    ],
  };
  let held = true;
  const env = {
    OYSTER_ORIGIN: "https://oyster.example.com",
    OYSTER_PREVIEW_DOMAIN: "preview.example.net",
    OYSTER_COMPUTER_ID: "workspace",
    KEYS: {
      getByName: (name) => {
        assert.equal(name, "keys");
        return { live: async (id) => (id === live?.keyId ? live : null) };
      },
    },
    REGISTRY: {
      getByName: () => ({
        computerFleet: async (owner, request) =>
          held && owner === "owner" && request.computerId === "workspace"
            ? { computerId: "workspace" }
            : { error: "owner_required" },
      }),
    },
  };
  const computer = new ComputerDO(kvState(database, "workspace"), env);
  await computer.exposePort({ port: 8099 });
  const issued = await computer.issueKeyPortConnect("composer", 8099);
  assert.equal(issued.port, 8099);
  assert.ok(new URL(issued.previewUrl).searchParams.has("token"));
  held = false;
  await assert.rejects(computer.issueKeyPortConnect("composer", 8099), {
    code: "revoked",
  });
  held = true;
  live.grants[0].targets.ids = ["another"];
  await assert.rejects(computer.issueKeyPortConnect("composer", 8099), {
    code: "wrong_computer",
    message: "This key does not grant access to this Computer.",
  });
  live.grants = [];
  await assert.rejects(computer.issueKeyPortConnect("composer", 8099), {
    code: "wrong_computer",
    message: "This key does not grant access to this Computer.",
  });
  live = null;
  await assert.rejects(computer.issueKeyPortConnect("composer", 8099), {
    code: "revoked",
  });
});

/** A durable-object state over one in-memory database, with the KV both owners read. */
function kvState(database, name) {
  const storage = fromNodeSqlite(database);
  storage.sql.exec(
    "CREATE TABLE fixture_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  return {
    id: { name },
    storage: {
      ...storage,
      get: async (key) => {
        const row = storage.sql
          .exec("SELECT value FROM fixture_kv WHERE key=?", key)
          .toArray()[0];
        return row === undefined ? undefined : JSON.parse(row.value);
      },
      put: async (key, value) => {
        storage.sql.exec(
          "INSERT INTO fixture_kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          key,
          JSON.stringify(value),
        );
      },
    },
    blockConcurrencyWhile: (work) => work(),
  };
}

test("the Computer owner issues port previews to the live canonical owner member, never its configured label", async (t) => {
  const tenantsDatabase = new DatabaseSync(":memory:");
  const computerDatabase = new DatabaseSync(":memory:");
  t.after(() => {
    tenantsDatabase.close();
    computerDatabase.close();
  });
  const artifacts = new Map();
  const persist = async (value) => {
    const bytes = new globalThis.TextEncoder().encode(JSON.stringify(value));
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    artifacts.set(artifactRef, bytes);
    return { artifactRef, digest, byteLength: bytes.length, version: digest };
  };
  const declaration = {
    capabilities: ["computer.execute"],
    handlers: [],
    roles: [],
    api: {
      methods: {
        run: {
          description: "Fixture run method",
          input: { type: "object" },
          output: {},
          effect: "write",
          requires: ["computer.execute"],
        },
      },
    },
    backend: { bindings: [{ name: "COMPUTER", operations: ["preview"] }] },
  };
  const backend = {
    ...(await persist({
      runtime: { kind: "durable-facet", stateSchema: 1 },
      compatibilityDate: "2026-09-25",
      exportName: "Guest",
      code: "export class Guest {}",
    })),
    mediaType: backendMediaType,
  };
  const root = await persist(createAppBuild(null, backend, declaration));
  const release = {
    appId: "app_computerproof",
    releaseId: "rel_computerproof",
    artifact: {
      artifactRef: root.artifactRef,
      artifactDigest: root.digest,
      provenance: {
        sourceRevision: `git:${"a".repeat(40)}`,
        sourceTreeDigest: root.digest,
        buildRecipeDigest: root.digest,
      },
    },
  };
  const installation = await approvedInstallation({
    installationId: "shed",
    instanceId: instanceIds.instance.generate(),
    release,
    declaration,
  });
  const tenants = new StandaloneTenants(kvState(tenantsDatabase, "registry"));
  const env = {
    OYSTER_ORIGIN: "https://oyster.shiit.app",
    OYSTER_PREVIEW_DOMAIN: "preview.example.net",
    OYSTER_OWNER_NAME: "levi",
    OYSTER_OWNER_KEY: "computer-preview-owner-key-24-characters",
    OYSTER_COMPUTER_ID: "workspace",
    TENANTS: { getByName: () => tenants },
    KEYS: { getByName: () => assert.fail("No credential lookup expected") },
    REGISTRY: {
      getByName: () => ({
        get: async (id) =>
          id === installation.installationId ? installation : null,
      }),
    },
    RELEASES: {
      get: async (ref) => {
        const bytes = artifacts.get(ref);
        return bytes === undefined
          ? null
          : { arrayBuffer: async () => bytes.buffer };
      },
    },
  };
  const computer = new ComputerDO(kvState(computerDatabase, "workspace"), env);
  await computer.exposePort({ port: 8099 });
  const owner = await (await standaloneTenancy(env)).owner();
  assert.ok(owner);
  assert.notEqual(owner.actor.memberId, env.OYSTER_OWNER_NAME);
  const previews = (ownerId) =>
    computer.portPreviews(
      {
        computerId: "workspace",
        actions: new Set(["listPorts"]),
        expiresAt: Date.now() + 60_000,
        provenance: { actor: `owner:${ownerId}` },
      },
      {
        ownerId,
        installationId: installation.installationId,
        selection: selectionOf(installation),
        artifactDigest: release.artifact.artifactDigest,
      },
    );
  const listed = await previews(owner.actor.memberId);
  assert.equal(listed.kind, "ok");
  const { ports } = listed.value;
  assert.equal(ports.length, 1);
  assert.equal(ports[0].port, 8099);
  assert.equal(ports[0].openMode, "external-only");
  assert.equal(
    ports[0].previewUrl,
    "https://oyster.shiit.app/computers/workspace/ports/8099",
  );
  // Polling must not mint credentials, and the same listed link is reusable.
  for (let poll = 0; poll < 70; poll++) {
    const again = await previews(owner.actor.memberId);
    assert.equal(again.kind, "ok");
    assert.equal(again.value.ports[0].previewUrl, ports[0].previewUrl);
  }
  assert.equal(
    computerDatabase
      .prepare("SELECT COUNT(*) AS n FROM computer_port_connect")
      .get().n,
    0,
  );
  assert.equal(
    (await computer.issuePortConnect(owner.actor.memberId, 8099)).kind,
    "issued",
  );
  assert.deepEqual(await computer.issuePortConnect("not-owner", 8099), {
    kind: "refused",
    reason: "owner_required",
  });
  // The configured sign-in label and any other member id are refused typed.
  const refused = {
    kind: "refused",
    code: "forbidden",
    message:
      "Port previews belong to the current owner of an enabled installation.",
  };
  for (const forged of [env.OYSTER_OWNER_NAME, "member_not_the_owner"])
    assert.deepEqual(await previews(forged), refused);
  // The owner route presents the same decision: 200 for the live owner, a
  // typed 403 (never an uncaught 500) for an owner-role principal that is not.
  env.COMPUTER = { getByName: () => computer };
  const routes = serveCapability(
    standaloneComputerCapabilities(
      env,
      standaloneWorkspace(env),
      scopeOf(env),
    )[0].routes,
    { liveKey: async () => null, appToolPolicy: () => null },
  );
  const portsRoute = (memberId) =>
    routes.request(
      "/ports",
      {},
      {
        principal: { actor: { kind: "member", memberId }, role: "owner" },
        installation,
        grant: computerGrant,
      },
    );
  const accepted = await portsRoute(owner.actor.memberId);
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).ports[0].port, 8099);
  for (const forged of [env.OYSTER_OWNER_NAME, "member_not_the_owner"]) {
    const response = await portsRoute(forged);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      error: refused.code,
      message: refused.message,
    });
  }
  await computer.unexposePort({ port: 8099 });
  assert.deepEqual(
    await computer.issuePortConnect(owner.actor.memberId, 8099),
    {
      kind: "refused",
      reason: "unexposed",
    },
  );
});

test("standalone preview and processStart reject missing operations and forged selectors before native effects", async (t) => {
  const { env, calls, revoke } = fixture();
  const missing = await instanceBinding(t, env, ["ports"]);
  await assert.rejects(
    missing.binding.processStart({ command: "node server.mjs" }),
  );
  await assert.rejects(missing.binding.preview({ port: 3000 }));
  const admitted = await instanceBinding(t, env, ["preview", "processStart"]);
  for (const input of [
    { command: "" },
    { command: "node server.mjs", computerId: "forged" },
    { command: "node server.mjs", actorId: "owner" },
  ])
    await assert.rejects(admitted.binding.processStart(input));
  revoke();
  await admitted.disable();
  await assert.rejects(
    admitted.binding.processStart({ command: "node server.mjs" }),
  );
  assert.deepEqual(calls, []);
});

test("Computer binding packets return to their originating Instance with immutable frame authority", async () => {
  const { env, calls } = fixture();
  const props = {
    instanceId: instanceIds.instance.generate(),
    binding: "COMPUTER",
    frameId: "app_frame_7rid3mf288uvsdldxmu5l",
  };
  const packets = [];
  env.INSTANCES = {
    getByName(instanceId) {
      assert.equal(instanceId, props.instanceId);
      return {
        async bindingCall(authority, method, args) {
          packets.push({ authority, method, args });
          return { kind: "result", value: { ports: [] } };
        },
      };
    },
  };
  const binding = bindingWire.wrap({
    COMPUTER: new OysterBinding({ props }, env),
  }).COMPUTER;
  assert.deepEqual(await binding.ports({}), { ports: [] });
  assert.deepEqual(packets, [
    { authority: props, method: "ports", args: [{}] },
  ]);
  assert.deepEqual(
    calls,
    [],
    "only the resolved Instance may contact the Computer",
  );
});

test("declared file and process bindings preserve native inputs, replies and caller attribution", async (t) => {
  const { env, calls } = fixture();
  const { binding } = await instanceBinding(t, env, [
    "list",
    "read",
    "write",
    "processes",
  ]);
  const listing = { path: "/", limit: 10, offset: 2 };
  const reading = { path: "/proof.txt" };
  const writing = { path: "/proof.txt", content: "new text" };
  assert.deepEqual(await binding.list(listing), {
    path: "/",
    entries: [],
    nextOffset: null,
  });
  assert.deepEqual(await binding.read(reading), {
    path: "/proof.txt",
    byteOffset: 0,
    content: "bmF0aXZlIGZpbGVz",
    encoding: "base64",
    truncated: false,
  });
  assert.deepEqual(await binding.write(writing), {
    path: "/proof.txt",
    bytes: 8,
  });
  assert.deepEqual(await binding.processes({}), { processes: [] });
  assert.deepEqual(calls, [
    { action: "files.list", input: listing, actor: "member:owner" },
    { action: "files.readBytes", input: reading, actor: "member:owner" },
    { action: "files.write", input: writing, actor: "member:owner" },
    { action: "processList", input: {}, actor: "member:owner" },
  ]);
});

test("the standalone Computer serves every COMPUTER operation an App may declare", () => {
  assert.deepEqual(
    Object.keys(computerFrameMethods.COMPUTER).sort(),
    Object.keys(appBackendBindingKinds.COMPUTER.operations).sort(),
  );
});

test("the COMPUTER binding refuses the showing purpose on an App read", () => {
  assert.throws(
    () =>
      computerFrameMethods.COMPUTER.read.decodeArgs([
        { path: "/a.txt", purpose: "display" },
      ]),
    { name: "ZodError" },
  );
});

test("gitChanges reads the workspace folder: a plain folder, a new repository, no Git, and each failure by name", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "oyster-changes-"));
  const tools = mkdtempSync(join(tmpdir(), "oyster-no-git-"));
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(tools, { recursive: true, force: true });
  });
  symlinkSync(
    execFileSync("sh", ["-c", "command -v dirname"], {
      encoding: "utf8",
    }).trim(),
    join(tools, "dirname"),
  );
  const { env } = fixture();
  let path = process.env.PATH;
  let answer = (stdout) => ({
    status: "completed",
    exitCode: 0,
    stdout,
    stderr: "",
    truncated: false,
  });
  env.COMPUTER = {
    getByName: () => ({
      value: async (authority, action, input) => {
        assert.deepEqual([...authority.actions], [action]);
        assert.equal(action, "exec");
        assert.equal(input.cwd, "/workspace");
        const output = answer(
          execFileSync("/bin/sh", ["-c", input.command], {
            cwd: folder,
            encoding: "utf8",
            env: { PATH: path },
          }),
        );
        return {
          requestId: mintComputerRequestId(),
          status: output === null ? "unknown" : "succeeded",
          output,
        };
      },
    }),
  };
  const { binding } = await instanceBinding(t, env, ["gitChanges"]);
  const changes = () => binding.gitChanges({ path: "/workspace" });
  assert.deepEqual(await changes(), { kind: "not_repository" });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  writeFileSync(join(folder, "first.txt"), "first\n");
  const unborn = await changes();
  assert.equal(unborn.kind, "changes");
  assert.equal(unborn.root, "/workspace");
  assert.deepEqual(unborn.files, [{ path: "first.txt", status: "untracked" }]);
  path = tools;
  assert.deepEqual(await changes(), { kind: "git_missing" });
  path = process.env.PATH;
  answer = () => null;
  assert.deepEqual(await changes(), { error: "unavailable" });
  answer = () => ({
    status: "cancelled",
    exitCode: 143,
    stdout: "",
    stderr: "",
    truncated: false,
  });
  assert.deepEqual(await changes(), { error: "timeout" });
  answer = () => {
    throw Object.assign(new Error("No attached Computer backend"), {
      code: "no_backend",
    });
  };
  assert.deepEqual(await changes(), { error: "backend_unavailable" });
  await assert.rejects(() => binding.gitChanges({ path: "/workspace/../etc" }));
});

test("App bindings enforce declared operations and refuse selectors and disabled installations", async (t) => {
  const { env, calls, revoke } = fixture();
  const { binding, run, disable } = await instanceBinding(t, env, [
    "ports",
    "exec",
  ]);
  assert.deepEqual(await binding.ports({}), { ports: [] });
  const denied = await run(async (computer) => {
    await assert.rejects(computer.read({ path: "/proof.txt" }), {
      code: "binding_not_granted",
    });
    return { refused: true };
  });
  assert.equal(denied.status, 200);
  await assert.rejects(() => binding.ports({ computerId: "guest-selected" }));
  await assert.rejects(() =>
    binding.exec({ command: "pwd", computerId: "guest-selected" }),
  );
  revoke();
  await disable();
  await assert.rejects(binding.ports({}), /instance_inactive/u);
  assert.deepEqual(calls, [
    { action: "listPorts", input: {}, actor: "member:owner" },
  ]);
});

test("an apps.use-only key still calls an App's Computer binding on the owner's Computer", async (t) => {
  const { env, calls } = fixture();
  // A key granted Apps but no computer.use: the App reaches the Computer
  // through the permissions the owner approved for it, not through the key.
  env.KEYS = {
    getByName: () => ({
      live: async (keyId) => ({
        keyId,
        owner: "owner",
        grantVersion: 1,
        grants: [{ capability: "apps.use", targets: { kind: "all" } }],
      }),
    }),
  };
  const { run } = await instanceBinding(t, env, ["ports"]);
  const response = await run((computer) => computer.ports({}), {
    scope: { kind: "standalone", tenant: "default" },
    computerId: env.OYSTER_COMPUTER_ID,
    actor: { kind: "team-key", keyId: "media-caller" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ports: [] });
  assert.deepEqual(calls, [
    { action: "listPorts", input: {}, actor: "team-key:media-caller" },
  ]);
});

for (const [actor, expected] of [
  [{ kind: "member", memberId: "owner" }, "member:owner"],
  [{ kind: "agent", agentId: "agent_one" }, "agent:agent_one"],
  [{ kind: "team-key", keyId: "key_one" }, "team-key:key_one"],
]) {
  test(`Computer effects use the admitted ${actor.kind} on a Workflow node`, async (t) => {
    const { env, calls, authorities } = fixture();
    const { run } = await instanceBinding(t, env, ["ports"]);
    const response = await run((computer) => computer.ports({}), {
      scope: { kind: "standalone", tenant: "default" },
      computerId: env.OYSTER_COMPUTER_ID,
      actor,
      workflow: {
        workflowId: "workflow_one",
        runId: "run_one",
        nodeId: "node_one",
        armedBy: actor,
      },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ports: [] });
    assert.deepEqual(calls, [
      { action: "listPorts", input: {}, actor: expected },
    ]);
    assert.deepEqual([...authorities[0].actions], ["listPorts"]);
  });
}

test("a retained routing stub is refused between frames and during every successor", async (t) => {
  const { env, calls } = fixture();
  const { run } = await instanceBinding(t, env, ["ports"]);
  let retained;
  assert.equal(
    (
      await run(async (computer) => {
        retained = computer;
        return computer.ports({});
      })
    ).status,
    200,
  );
  await assert.rejects(retained.ports({}), { code: "revoked" });
  for (const actor of [
    { kind: "agent", agentId: "next" },
    { kind: "member", memberId: "owner" },
  ]) {
    const response = await run(
      async (computer) => {
        await assert.rejects(retained.ports({}), { code: "revoked" });
        return computer.ports({});
      },
      {
        scope: { kind: "standalone", tenant: "default" },
        computerId: env.OYSTER_COMPUTER_ID,
        actor,
      },
    );
    assert.equal(response.status, 200);
  }
  assert.deepEqual(
    calls.map((call) => call.actor),
    ["member:owner", "agent:next", "member:owner"],
  );
});

test("a Computer grant cannot outlive its admitted frame deadline", async (t) => {
  const { env, authorities } = fixture();
  const { run } = await instanceBinding(t, env, ["ports"]);
  const deadlineAt = Date.now() + 30_000;
  const response = await run(
    (computer) => computer.ports({}),
    undefined,
    deadlineAt,
  );
  assert.equal(response.status, 200);
  assert.equal(authorities[0].expiresAt, deadlineAt);
});

for (const computerId of [null, "another-workspace"]) {
  test(`a Computer binding refuses an admitted context pinned to ${computerId}`, async (t) => {
    const { env, calls } = fixture();
    const { run } = await instanceBinding(t, env, ["ports"]);
    const response = await run(
      async (computer) => {
        await assert.rejects(computer.ports({}), { code: "revoked" });
        return { refused: true };
      },
      {
        scope: { kind: "standalone", tenant: "default" },
        computerId,
        actor: { kind: "member", memberId: "owner" },
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { refused: true });
    assert.deepEqual(calls, []);
  });
}

test("App send packets require a caller-owned requestId with the ordinary UTF-8 bound", () => {
  const { decodeArgs } = agentFrameMethods.AGENTS.send;
  const input = {
    agentId: "morel",
    sessionId: "conversation",
    text: "Continue",
    delivery: "followUp",
  };
  assert.throws(() => decodeArgs([input]));
  for (const requestId of ["intent", "a".repeat(256), "é".repeat(128)]) {
    assert.deepEqual(decodeArgs([{ ...input, requestId }]), [
      { ...input, requestId },
    ]);
  }
  for (const requestId of ["", "a".repeat(257), "é".repeat(129)]) {
    assert.throws(() => decodeArgs([{ ...input, requestId }]));
  }
});

test("App send retries the same intent after an UNKNOWN reply with one real Agent delivery", async (t) => {
  const database = new DatabaseSync(":memory:");
  const agentDatabase = new DatabaseSync(":memory:");
  const tasks = [];
  let stopAlarms = () => undefined;
  t.after(async () => {
    stopAlarms();
    for (const task of tasks) await task;
    agentDatabase.close();
    database.close();
  });
  // A named directory Durable Object, as the Worker addresses it.
  const directory = new AgentDirectory(
    { id: { name: "agents" }, storage: directoryStorage(database) },
    { OYSTER_OWNER_NAME: "Levi", OYSTER_ORIGIN: "https://oyster.invalid" },
  );
  const entry = directory.create(
    "Morel",
    "create-morel",
    { actor: { kind: "member", memberId: "Levi" }, role: "owner" },
    "owner-direct",
  );
  const model = fauxModel([
    fauxAssistantMessage("Delivered once"),
    fauxAssistantMessage("A second delivery would be a defect"),
  ]);
  class Receiver extends StandaloneAgent {
    modelSource() {
      return {
        acquire: async () => ({
          model: model.model,
          stream: model.stream,
          release: () => Promise.resolve(),
        }),
      };
    }
    client() {
      return this.shiitake();
    }
    async shiitakeOptions() {
      const options = await super.shiitakeOptions();
      return {
        ...options,
        // This recipient replies with text; App/tool execution is not under test.
        tools: [],
      };
    }
  }
  const { env } = fixture();
  const values = new Map();
  env.AGENT_DIRECTORY = { getByName: () => directory };
  const state = {
    id: { name: entry.agentId },
    storage: {
      ...cloudflareStorageFixture(fromNodeSqlite(agentDatabase)),
      get: async (key) => values.get(key),
      put: async (key, value) => {
        values.set(key, value);
      },
    },
    waitUntil: (task) => tasks.push(task),
  };
  const receiver = new Receiver(state, env);
  stopAlarms = deliverCloudflareAlarms(state, () => receiver.alarm());
  await receiver.usePolicyDirectory({
    directoryName: "agents",
    tenantId: defaultTenant,
  });
  const client = await receiver.client();
  const sessionId = await client.createSession("app-send-session");
  let lostReceipt;
  let attempts = 0;
  env.AGENTS = {
    getByName: (agentId) => {
      assert.equal(agentId, entry.agentId);
      return {
        sendFromApp: async (...args) => {
          attempts += 1;
          const receipt = await receiver.sendFromApp(...args);
          if (attempts === 1) {
            lostReceipt = receipt;
            throw new Error("UNKNOWN: receipt lost after real Agent admission");
          }
          return receipt;
        },
      };
    },
  };
  const { run } = await instanceBinding(t, env, ["ports"], "computer-proof", [
    { name: "AGENTS", operations: ["send"] },
  ]);
  // Mint once for this user intent, outside either invocation/retry.
  const input = {
    agentId: entry.agentId,
    sessionId,
    requestId: "app-intent-once",
    text: "Deliver this once",
    delivery: "followUp",
  };
  const send = (_computer, bindings) => bindings.AGENTS.send(input);
  const unknown = await run(send);
  assert.equal(unknown.status, 502);
  assert.ok(
    lostReceipt?.commandId,
    "the real Agent admitted before reply loss",
  );
  const retry = await run(send);
  assert.equal(retry.status, 200, await retry.clone().text());
  const receipt = await retry.json();
  assert.equal(attempts, 2, "the retry reaches the real recipient again");
  for (const task of tasks) await task;
  const snapshot = await client.session(sessionId).read();
  assert.equal(
    snapshot.messages.filter(({ value }) => value.role === "user").length,
    1,
  );
  assert.equal(
    snapshot.terminals.filter(({ outcome }) => outcome === "completed").length,
    1,
  );
  assert.equal(receipt.commandId, lostReceipt.commandId);
});

/** A real standalone Agent kernel and directory; only Worker transport is supplied. */
async function nativeScheduleAgent(t) {
  const database = new DatabaseSync(":memory:");
  const agentDatabase = new DatabaseSync(":memory:");
  const tasks = [];
  const { env } = fixture();
  const scope = scopeOf({ OYSTER_ORIGIN: "https://oyster.invalid" });
  const pin = {
    directoryName: scope.durableName("agents"),
    tenantId: scope.tenantId,
  };
  const directory = new AgentDirectory(
    { id: { name: pin.directoryName }, storage: directoryStorage(database) },
    { OYSTER_OWNER_NAME: "Levi", OYSTER_ORIGIN: "https://oyster.invalid" },
  );
  const principal = {
    actor: { kind: "member", memberId: "owner" },
    role: "owner",
  };
  const a = directory.create("A", "create-A", principal, "owner-direct");
  const b = directory.create("B", "create-B", principal, "owner-direct");
  const calls = { addressed: 0, reads: 0, controls: 0, sends: 0, opened: 0 };
  const model = fauxModel([
    fauxAssistantMessage("Retained native history"),
    fauxAssistantMessage("Replacement native work"),
  ]);
  class ScheduleAgent extends StandaloneAgent {
    modelSource() {
      return {
        acquire: async () => ({
          model: model.model,
          stream: model.stream,
          release: () => Promise.resolve(),
        }),
      };
    }
    async shiitakeOptions() {
      calls.opened += 1;
      return { ...(await super.shiitakeOptions()), tools: [] };
    }
    client() {
      return this.shiitake();
    }
    close() {
      return this.closeShiitake();
    }
    readSchedules(...args) {
      calls.reads += 1;
      return super.readSchedules(...args);
    }
    controlSchedule(...args) {
      calls.controls += 1;
      return super.controlSchedule(...args);
    }
    sendFromApp(...args) {
      calls.sends += 1;
      return super.sendFromApp(...args);
    }
  }
  const values = new Map();
  env.AGENT_DIRECTORY = {
    getByName: (name) => {
      assert.equal(name, pin.directoryName);
      return directory;
    },
  };
  const state = {
    id: { name: a.agentId },
    storage: {
      ...cloudflareStorageFixture(fromNodeSqlite(agentDatabase)),
      get: async (key) => values.get(key),
      put: async (key, value) => {
        values.set(key, value);
      },
    },
    waitUntil: (task) => tasks.push(task),
  };
  const agent = new ScheduleAgent(state, env);
  const stopAlarms = deliverCloudflareAlarms(state, () => agent.alarm());
  env.AGENTS = {
    getByName: (agentId) => {
      calls.addressed += 1;
      assert.equal(agentId, a.agentId);
      return agent;
    },
  };
  t.after(async () => {
    stopAlarms();
    for (const task of tasks) await task;
    await agent.close();
    agentDatabase.close();
    database.close();
  });
  return { env, agent, a, b, pin, calls, tasks };
}

test("standalone native schedules retain bounded keys, exact receipts and Session history", async (t) => {
  const { agent, a, pin, tasks } = await nativeScheduleAgent(t);
  await agent.usePolicyDirectory(pin);
  const client = await agent.client();
  const sessionId = await client.createSession("retained-schedule-session");
  const almanac = bindAgentExtension(client, almanacContract);
  const loop = bindSessionExtension(client.session(sessionId), loopContract);
  for (const requestId of ["c", "a", "b"])
    await almanac.call("createOneShot", {
      requestId,
      sessionId,
      prompt: "Private Almanac instruction",
      dueAt: Date.now() + 3_600_000,
    });
  const started = await loop.call("startFixedInterval", {
    requestId: "first-loop",
    prompt: "Private Loop instruction",
    expression: "0 * * * *",
    timeZone: "UTC",
  });
  const first = await agent.readSchedules(pin, {
    agentId: a.agentId,
    limit: 2,
  });
  assert.deepEqual(
    first.items.map((row) => row.schedule.id),
    ["a", "b"],
  );
  assert.deepEqual(first.next, {
    agentId: a.agentId,
    kind: "almanac",
    after: "b",
  });
  const second = await agent.readSchedules(pin, {
    agentId: a.agentId,
    limit: 2,
    after: first.next,
  });
  assert.equal(second.items.length, 2);
  assert.equal(second.items[0].schedule.id, "c");
  assert.partialDeepStrictEqual(second.items[1], {
    agentId: a.agentId,
    kind: "loop",
    schedule: {
      sessionId,
      loopId: started.loop.loopId,
      prompt: "Private Loop instruction",
    },
  });
  assert.deepEqual(second.next, {
    agentId: a.agentId,
    kind: "loop",
    after: sessionId,
  });
  assert.deepEqual(
    await agent.readSchedules(pin, {
      agentId: a.agentId,
      limit: 2,
      after: second.next,
    }),
    { items: [], next: null },
  );
  await assert.rejects(
    agent.readSchedules(pin, { agentId: a.agentId, limit: 65 }),
  );
  await assert.rejects(
    agent.readSchedules(pin, {
      agentId: a.agentId,
      after: { agentId: "foreign", kind: "loop" },
    }),
    /another Agent/u,
  );

  for (const task of tasks) await task;
  const history = await client.session(sessionId).read();
  assert.ok(history.messages.length > 0);
  assert.ok(
    history.terminals.some(
      (row) =>
        row.commandId === started.accepted.commandId &&
        row.outcome === "completed",
    ),
  );
  const targets = [
    { agentId: a.agentId, kind: "almanac", scheduleId: "a" },
    {
      agentId: a.agentId,
      kind: "loop",
      sessionId,
      loopId: started.loop.loopId,
    },
  ];
  for (const target of targets) {
    assert.deepEqual(await agent.controlSchedule(pin, target, "pause"), {
      ...target,
      state: "paused",
    });
    assert.deepEqual(await agent.controlSchedule(pin, target, "delete"), {
      ...target,
      state: "cancelled",
    });
  }
  const retained = await client.session(sessionId).read();
  assert.deepEqual(retained.messages, history.messages);
  assert.deepEqual(retained.terminals, history.terminals);
  const replacement = await loop.call("startFixedInterval", {
    requestId: "replacement",
    prompt: "Replacement instruction",
    expression: "0 * * * *",
    timeZone: "UTC",
  });
  for (const action of ["pause", "delete"])
    await assert.rejects(agent.controlSchedule(pin, targets[1], action), {
      boundary: "store",
      cause: "conflict",
    });
  await assert.rejects(
    agent.controlSchedule(
      pin,
      {
        agentId: a.agentId,
        kind: "almanac",
        scheduleId: "missing",
      },
      "pause",
    ),
  );
  assert.deepEqual(
    await agent.controlSchedule(
      pin,
      {
        ...targets[1],
        loopId: replacement.loop.loopId,
      },
      "pause",
    ),
    {
      ...targets[1],
      loopId: replacement.loop.loopId,
      state: "paused",
    },
  );
});

test("standalone schedule initialization refuses before opening the native owner", async (t) => {
  const { agent, a, b, pin, calls } = await nativeScheduleAgent(t);
  const input = { agentId: a.agentId };
  const target = { ...input, kind: "almanac", scheduleId: "once" };
  for (const invoke of [
    () => agent.readSchedules(pin, input),
    () => agent.controlSchedule(pin, target, "pause"),
    () => agent.controlSchedule(pin, target, "delete"),
  ])
    await assert.rejects(invoke(), { code: "revoked" });
  assert.equal(
    calls.opened,
    0,
    "an existing directory row is not initialization",
  );
  await agent.usePolicyDirectory(pin);
  for (const expected of [
    { ...pin, directoryName: "another-directory" },
    { ...pin, tenantId: "another-tenant" },
  ]) {
    await assert.rejects(agent.readSchedules(expected, input), {
      code: "revoked",
    });
    await assert.rejects(agent.controlSchedule(expected, target, "pause"), {
      code: "revoked",
    });
    await assert.rejects(agent.controlSchedule(expected, target, "delete"), {
      code: "revoked",
    });
  }
  await assert.rejects(agent.readSchedules(pin, { agentId: b.agentId }), {
    code: "revoked",
  });
  assert.equal(calls.opened, 0);
  assert.deepEqual(await agent.readSchedules(pin, input), {
    items: [],
    next: null,
  });
  assert.equal(calls.opened, 1);
});

test("standalone AGENTS packets match finite selected Agents with one live Registry read", async (t) => {
  const { env, agent, a, b, pin, calls } = await nativeScheduleAgent(t);
  await agent.usePolicyDirectory(pin);
  const client = await agent.client();
  const almanac = bindAgentExtension(client, almanacContract);
  await almanac.call("createOneShot", {
    requestId: "once",
    sessionId: "garden",
    prompt: "Private native prompt",
    dueAt: Date.now() + 3_600_000,
  });
  const methods = ["schedules", "pauseSchedule", "deleteSchedule", "send"];
  const proof = await instanceBinding(
    t,
    env,
    ["ports"],
    "schedule-proof",
    [{ name: "AGENTS", operations: methods }],
    undefined,
    undefined,
    false,
    { agentResources: [{ kind: "agent", id: a.agentId }] },
  );
  const result = await proof.run(async (_computer, { AGENTS }) => {
    const packet = async (invoke) => {
      const before = proof.registryReads();
      try {
        return await invoke();
      } finally {
        assert.equal(proof.registryReads() - before, 1);
      }
    };
    const target = { agentId: a.agentId, kind: "almanac", scheduleId: "once" };
    const inputFor = (method, agentId) =>
      method === "schedules"
        ? { agentId }
        : method === "send"
          ? {
              agentId,
              sessionId: "garden",
              requestId: "finite-send",
              text: "An independently admitted send",
              delivery: "followUp",
            }
          : { ...target, agentId };
    const dispatches = () => calls.reads + calls.controls + calls.sends;
    for (const method of methods) {
      const before = dispatches();
      await assert.rejects(
        packet(() => AGENTS[method](inputFor(method, b.agentId))),
        { code: "binding_not_granted" },
      );
      assert.equal(dispatches(), before);
      assert.equal(
        calls.addressed,
        0,
        "finite selection refuses before AGENTS addressing",
      );
    }
    for (const invalid of [
      { agentId: a.agentId, limit: 65 },
      {
        agentId: a.agentId,
        after: {
          agentId: a.agentId,
          kind: "almanac",
          after: "not/a/native/key",
        },
      },
    ])
      await assert.rejects(packet(() => AGENTS.schedules(invalid)));
    assert.equal(
      dispatches(),
      0,
      "invalid serialized inputs never reach the owner",
    );
    assert.equal(calls.addressed, 0);
    const page = await packet(() =>
      AGENTS.schedules({ agentId: a.agentId, limit: 1 }),
    );
    assert.partialDeepStrictEqual(page, {
      items: [
        {
          kind: "almanac",
          schedule: { id: "once", prompt: "Private native prompt" },
        },
      ],
      next: { agentId: a.agentId, kind: "almanac", after: "once" },
    });
    assert.deepEqual(await packet(() => AGENTS.pauseSchedule(target)), {
      ...target,
      state: "paused",
    });
    assert.deepEqual(await packet(() => AGENTS.deleteSchedule(target)), {
      ...target,
      state: "cancelled",
    });
    assert.equal(
      (await packet(() => AGENTS.send(inputFor("send", a.agentId)))).status,
      "accepted",
    );
    const beforeRevocation = dispatches();
    const addressedBeforeRevocation = calls.addressed;
    await proof.changeAgentResources(null);
    for (const method of methods)
      await assert.rejects(
        packet(() => AGENTS[method](inputFor(method, a.agentId))),
        { code: "revoked" },
      );
    assert.equal(dispatches(), beforeRevocation);
    assert.equal(calls.addressed, addressedBeforeRevocation);
    return { refused: true };
  });
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual(await result.json(), { refused: true });
});

test("standalone AGENTS.list names only the Agents the installation may list", async (t) => {
  const { env, agent, a, b, pin } = await nativeScheduleAgent(t);
  await agent.usePolicyDirectory(pin);
  const listed = async (host, id) => {
    const proof = await instanceBinding(
      t,
      env,
      ["ports"],
      id,
      [{ name: "AGENTS", operations: ["list"] }],
      undefined,
      undefined,
      false,
      host,
    );
    const result = await proof.run(async (_computer, { AGENTS }) => ({
      agents: (await AGENTS.list()).agents,
    }));
    assert.equal(result.status, 200, await result.clone().text());
    return (await result.json()).agents;
  };
  // The directory lists by Agent id, which is random: compare as a set.
  const byId = (left, right) => left.agentId.localeCompare(right.agentId);
  assert.deepEqual(
    (await listed({}, "list-all")).toSorted(byId),
    [
      { agentId: a.agentId, name: "A" },
      { agentId: b.agentId, name: "B" },
    ].toSorted(byId),
  );
  assert.deepEqual(
    await listed(
      { agentResources: [{ kind: "agent", id: b.agentId }] },
      "list-one",
    ),
    [{ agentId: b.agentId, name: "B" }],
  );
});

test("standalone AGENTS initialization failure addresses the owner but opens no native runtime", async (t) => {
  const { env, agent, a, pin, calls } = await nativeScheduleAgent(t);
  const methods = ["schedules", "pauseSchedule", "deleteSchedule"];
  const proof = await instanceBinding(
    t,
    env,
    ["ports"],
    "schedule-init-proof",
    [{ name: "AGENTS", operations: methods }],
  );
  const result = await proof.run(async (_computer, { AGENTS }) => {
    const target = { agentId: a.agentId, kind: "almanac", scheduleId: "once" };
    for (const method of methods) {
      const before = proof.registryReads();
      await assert.rejects(
        AGENTS[method](
          method === "schedules" ? { agentId: a.agentId } : target,
        ),
        { code: "revoked" },
      );
      assert.equal(proof.registryReads() - before, 1);
    }
    assert.equal(calls.addressed, 3, "initialization is an owner-side fence");
    assert.equal(calls.opened, 0, "no schedule extension was opened");
    await agent.usePolicyDirectory(pin);
    const before = proof.registryReads();
    assert.deepEqual(await AGENTS.schedules({ agentId: a.agentId }), {
      items: [],
      next: null,
    });
    assert.equal(proof.registryReads() - before, 1);
    assert.equal(calls.opened, 1);
    return { initialized: true };
  });
  assert.equal(result.status, 200, await result.clone().text());
});

for (const operation of ["schedules", "pauseSchedule", "deleteSchedule"]) {
  test(`standalone ${operation} does not acquire the other schedule authority`, async (t) => {
    const { env, agent, a, pin, calls } = await nativeScheduleAgent(t);
    await agent.usePolicyDirectory(pin);
    const client = await agent.client();
    await bindAgentExtension(client, almanacContract).call("createOneShot", {
      requestId: "once",
      sessionId: "garden",
      prompt: "Not a manage receipt",
      dueAt: Date.now() + 3_600_000,
    });
    const proof = await instanceBinding(
      t,
      env,
      ["ports"],
      "schedule-authority-proof",
      [{ name: "AGENTS", operations: [operation] }],
    );
    const result = await proof.run(async (_computer, { AGENTS }) => {
      const target = {
        agentId: a.agentId,
        kind: "almanac",
        scheduleId: "once",
      };
      const input = operation === "schedules" ? { agentId: a.agentId } : target;
      const before = proof.registryReads();
      const accepted = await AGENTS[operation](input);
      assert.equal(proof.registryReads() - before, 1);
      const denied =
        operation === "schedules"
          ? ["pauseSchedule", "deleteSchedule", "send"]
          : ["schedules", "send"];
      const dispatches = calls.reads + calls.controls + calls.sends;
      for (const method of denied) {
        const args =
          method === "schedules"
            ? { agentId: a.agentId }
            : method === "send"
              ? {
                  agentId: a.agentId,
                  sessionId: "garden",
                  requestId: "not-granted",
                  text: "Must not send",
                  delivery: "followUp",
                }
              : target;
        const before = proof.registryReads();
        await assert.rejects(AGENTS[method](args), {
          code: "binding_not_granted",
        });
        assert.equal(proof.registryReads() - before, 1);
      }
      assert.equal(calls.reads + calls.controls + calls.sends, dispatches);
      if (operation !== "schedules")
        assert.deepEqual(accepted, {
          ...target,
          state: operation === "pauseSchedule" ? "paused" : "cancelled",
        });
      return { admitted: true };
    });
    assert.equal(result.status, 200, await result.clone().text());
  });
}

test("cached Agent bindings admit only the current frame before fleet effects", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  // A named directory Durable Object, as the Worker addresses it.
  const directory = new AgentDirectory(
    { id: { name: "agents" }, storage: directoryStorage(database) },
    { OYSTER_OWNER_NAME: "Levi", OYSTER_ORIGIN: "https://oyster.invalid" },
  );
  const agent = directory.create(
    "Morel",
    "create-morel",
    { actor: { kind: "member", memberId: "Levi" }, role: "owner" },
    "owner-direct",
  );
  const sends = [];
  const { env } = fixture();
  const { run } = await instanceBinding(
    t,
    {
      ...env,
      AGENT_DIRECTORY: { getByName: () => directory },
      AGENTS: {
        getByName: (agentId) => {
          assert.equal(agentId, agent.agentId);
          return {
            inboxRows: async () => ({ rows: [], revision: 10 }),
            sendFromApp: async (installationId, sessionId, message) => {
              sends.push({ installationId, sessionId, message });
              return { status: "accepted", commandId: "command_one" };
            },
          };
        },
      },
    },
    ["ports"],
    "computer-proof",
    [
      { name: "INBOX", operations: ["page", "visit"] },
      { name: "AGENTS", operations: ["send"] },
    ],
  );
  const input = {
    agentId: agent.agentId,
    sessionId: "conversation",
    requestId: "continue-work",
    text: "Continue the work",
    delivery: "followUp",
  };
  let retained;
  const send = (_computer, bindings) => {
    retained = bindings.AGENTS;
    return bindings.AGENTS.send(input);
  };
  const first = await run(send);
  assert.equal(first.status, 200, await first.clone().text());
  assert.deepEqual(await first.json(), {
    status: "accepted",
    commandId: "command_one",
  });
  assert.equal(sends.length, 1);
  assert.equal(sends[0].installationId, "computer-proof");
  assert.equal(sends[0].sessionId, input.sessionId);
  assert.equal(sends[0].message.text, input.text);
  assert.equal(sends[0].message.delivery, input.delivery);
  assert.equal(sends[0].message.requestId, input.requestId);
  const missing = await run(async (_computer, bindings) => {
    await assert.rejects(
      bindings.AGENTS.send({ ...input, agentId: "unknown" }),
      /No such agent/u,
    );
    await assert.rejects(
      bindings.INBOX.visit({ agentId: "unknown", sessionId: "conversation" }),
      /No such agent/u,
    );
    return { refused: true };
  });
  assert.equal(missing.status, 200);
  assert.equal(sends.length, 1, "missing targets never dispatch");
  await assert.rejects(retained.send(input), /revoked/u);
  const denied = await run(
    async (_computer, bindings) => {
      await assert.rejects(bindings.AGENTS.send(input), {
        code: "binding_not_granted",
      });
      return { refused: true };
    },
    undefined,
    undefined,
    [],
  );
  assert.equal(denied.status, 200);
  assert.equal(sends.length, 1);
  const page = await run((_computer, bindings) => bindings.INBOX.page());
  assert.deepEqual(await page.json(), { items: [], next: null, cursor: 11 });
  const visit = await run((_computer, bindings) =>
    bindings.INBOX.visit({ agentId: agent.agentId, sessionId: "conversation" }),
  );
  assert.deepEqual(await visit.json(), { visited: true });
  const deniedVisit = await run(
    async (_computer, bindings) => {
      await assert.rejects(
        bindings.INBOX.visit({ agentId: agent.agentId, sessionId: "other" }),
        { code: "binding_not_granted" },
      );
      return { refused: true };
    },
    undefined,
    undefined,
    [],
  );
  assert.equal(deniedVisit.status, 200);
  assert.equal(directory.visits().length, 1);
  assert.equal((await run(send)).status, 200);
  assert.equal(sends.length, 2);
});

test("INBOX packets stay within the installation's selected Agents", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const directory = new AgentDirectory(
    { id: { name: "agents" }, storage: directoryStorage(database) },
    { OYSTER_OWNER_NAME: "Levi", OYSTER_ORIGIN: "https://oyster.invalid" },
  );
  const owner = { actor: { kind: "member", memberId: "Levi" }, role: "owner" };
  const a = directory.create("Alpha", "create-alpha", owner, "owner-direct");
  const b = directory.create("Bravo", "create-bravo", owner, "owner-direct");
  const row = {
    sessionId: "garden",
    title: "Garden",
    createdAt: 1,
    lastActivityAt: 2,
    state: "done",
  };
  const { env } = fixture();
  const inboxEnv = {
    ...env,
    AGENT_DIRECTORY: { getByName: () => directory },
    AGENTS: {
      getByName: () => ({
        inboxRows: async () => ({ rows: [row], revision: 3 }),
      }),
    },
  };
  const inbox = [{ name: "INBOX", operations: ["page", "visit"] }];
  const narrowed = await instanceBinding(
    t,
    inboxEnv,
    ["ports"],
    "inbox-selected",
    inbox,
    undefined,
    undefined,
    false,
    { agentResources: [{ kind: "agent", id: a.agentId }] },
  );
  const selected = await narrowed.run(async (_computer, { INBOX }) => {
    const page = await INBOX.page();
    await assert.rejects(
      INBOX.visit({ agentId: b.agentId, sessionId: "garden" }),
      {
        code: "binding_not_granted",
      },
    );
    const visit = await INBOX.visit({
      agentId: a.agentId,
      sessionId: "garden",
    });
    return { page, visit };
  });
  assert.equal(selected.status, 200, await selected.clone().text());
  assert.deepEqual(await selected.json(), {
    page: { items: [{ ...row, agentId: a.agentId }], next: null, cursor: 0 },
    visit: { visited: true },
  });
  assert.deepEqual(
    directory.visits().map(({ agentId }) => agentId),
    [a.agentId],
    "an unselected Agent's Session is never marked visited",
  );
  const tenant = await instanceBinding(
    t,
    inboxEnv,
    ["ports"],
    "inbox-tenant",
    inbox,
  );
  const everyAgent = await tenant.run((_computer, { INBOX }) => INBOX.page());
  assert.equal(everyAgent.status, 200, await everyAgent.clone().text());
  const page = await everyAgent.json();
  assert.deepEqual(
    page.items.map(({ agentId }) => agentId).sort(),
    [a.agentId, b.agentId].sort(),
  );
  assert.equal(page.cursor, directory.revision() + 6);
});

for (const binding of ["COMPUTER", "WORKFLOWS"]) {
  test(`a delayed Bonsai ${binding} packet cannot borrow the successor frame`, async (t) => {
    const { env, calls } = fixture();
    const workflowCalls = [];
    env.WORKFLOW_RUNS = {
      getByName: () => ({
        catalog: async (facts) => {
          workflowCalls.push(facts.subject.context.actor);
          return { apps: [] };
        },
      }),
    };
    const arrived = Promise.withResolvers();
    const release = Promise.withResolvers();
    let hold = false;
    const { run } = await instanceBinding(
      t,
      env,
      ["ports"],
      "computer-proof",
      [{ name: "WORKFLOWS", operations: ["catalog"] }],
      async (props) => {
        if (hold && props.binding === binding) {
          hold = false;
          arrived.resolve();
          await release.promise;
        }
      },
    );
    const invoke = (stub) =>
      binding === "COMPUTER" ? stub.ports({}) : stub.catalog({});
    let retained;
    let delayed;
    const first = await run(async (_computer, bindings) => {
      retained = bindings[binding];
      hold = true;
      delayed = assert.rejects(invoke(retained), { code: "revoked" });
      await arrived.promise;
      return {};
    });
    assert.equal(first.status, 200);
    await assert.rejects(invoke(retained), { code: "revoked" });
    const second = await run(async (_computer, bindings) => {
      release.resolve();
      await delayed;
      assert.equal(calls.length + workflowCalls.length, 0);
      return invoke(bindings[binding]);
    });
    assert.equal(second.status, 200);
    assert.equal(calls.length + workflowCalls.length, 1);
    await assert.rejects(invoke(retained), { code: "revoked" });
    assert.equal(calls.length + workflowCalls.length, 1);
  });
}

for (const [binding, method, valid] of [
  ["INBOX", "page", { items: [], next: null, cursor: 0 }],
  ["INBOX", "visit", { visited: true }],
  ["AGENTS", "send", { status: "accepted", commandId: "work-1" }],
]) {
  test(`${binding}.${method} decodes its domain reply separately from local refusals`, () => {
    const { decodeResult } = agentFrameMethods[binding][method];
    assert.deepEqual(decodeResult(valid), valid);
    for (const invalid of [
      null,
      false,
      [],
      {},
      { kind: "local_refusal", code: "revoked" },
    ]) {
      assert.throws(() => decodeResult(invalid));
    }
  });
}

for (const tenantId of ["default", "alpha"]) {
  test(`Agent provider uses the host-selected ${tenantId} directory`, async (t) => {
    const { tenantScope } = await import("@fungi.computer/oyster/tenant");
    const origin = "https://oyster.invalid";
    const scope = tenantScope(tenantId, origin);
    const directories = [];
    const sends = [];
    const { env } = fixture();
    const { run } = await instanceBinding(
      t,
      {
        ...env,
        AGENT_DIRECTORY: {
          getByName: (name) => {
            directories.push(name);
            assert.equal(name, scope.durableName("agents"));
            return {
              has: async () => true,
              agentHome: async () => ({ kind: "hosted" }),
            };
          },
        },
        AGENTS: {
          getByName: () => ({
            sendFromApp: async (...args) => {
              sends.push(args);
              return { status: "accepted", commandId: "command_one" };
            },
          }),
        },
      },
      ["ports"],
      "computer-proof",
      [{ name: "AGENTS", operations: ["send"] }],
      () => Promise.resolve(),
      { tenantId, origin },
    );
    const response = await run((_computer, bindings) =>
      bindings.AGENTS.send({
        agentId: "morel",
        sessionId: "conversation",
        requestId: "continue-work",
        text: "Continue",
        delivery: "followUp",
      }),
    );
    assert.deepEqual(directories, [scope.durableName("agents")]);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(sends.length, 1);
  });
}

test("StandaloneInstance blocks Computer and Workflow replay effects until claimed-origin admission", async (t) => {
  const { env, calls } = fixture();
  env.OYSTER_OWNER_KEY = "computer-replay-fixture-not-a-real-secret";
  const workflowCalls = [];
  env.WORKFLOW_RUNS = {
    getByName: (installationId) => ({
      catalog: async (facts) => {
        workflowCalls.push({
          installationId,
          actor: facts.subject.context.actor,
        });
        return { apps: [] };
      },
    }),
  };
  const { call, instanceId } = await instanceBinding(
    t,
    env,
    ["ports"],
    "computer-proof",
    [{ name: "WORKFLOWS", operations: ["catalog"] }],
    undefined,
    undefined,
    true,
  );
  const key = await backgroundOriginKey(env.OYSTER_OWNER_KEY);
  const origin = await sealBackgroundOrigin(key, {
    instanceId,
    lane: "member:owner",
    method: "run",
  });
  const result = await call(async (computer, { WORKFLOWS, BACKGROUND }) => {
    await assert.rejects(computer.ports({}), { code: "revoked" });
    await assert.rejects(WORKFLOWS.catalog({}), { code: "revoked" });
    assert.deepEqual(calls, []);
    assert.deepEqual(workflowCalls, []);
    assert.deepEqual(await BACKGROUND.admit(origin), { kind: "admitted" });
    assert.deepEqual(await computer.ports({}), { ports: [] });
    assert.deepEqual(await WORKFLOWS.catalog({}), { apps: [] });
    return { admitted: true };
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { admitted: true });
  assert.deepEqual(calls, [
    { action: "listPorts", input: {}, actor: "member:owner" },
  ]);
  assert.deepEqual(workflowCalls, [
    {
      installationId: "computer-proof",
      actor: { kind: "member", memberId: "owner" },
    },
  ]);
});

test("MCP Computer tools carry the HTTP routes' caller grant; visitors and Agents get none", async () => {
  const id = "host-selected-workspace";
  const calls = [];
  const env = {
    OYSTER_COMPUTER_ID: id,
    OYSTER_ORIGIN: "https://oyster.invalid",
    COMPUTER: {
      getByName: (name) => {
        assert.equal(name, id);
        return {
          tool: async (authority, capabilityId, input) => {
            calls.push({ authority, capabilityId, input });
            return { status: "succeeded", output: null };
          },
        };
      },
    },
    // The "named" key below carries its own computer.use grant.
    KEYS: {
      getByName: () => ({
        live: async (keyId) => ({
          keyId,
          owner: "owner",
          grantVersion: 1,
          grants: [{ capability: "computer.use", targets: { kind: "all" } }],
        }),
      }),
    },
  };
  const workspace = standaloneWorkspace(env, keysLiveOf(env));
  assert.equal(
    await workspace.computer({
      actor: { kind: "agent", agentId: "agent-one" },
    }),
    null,
  );
  for (const principal of [
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    { actor: { kind: "team-key", keyId: "named" } },
    { actor: { kind: "member", memberId: "member-one" }, role: "member" },
  ]) {
    const actor = JSON.stringify(principal);
    calls.length = 0;
    const computer = await workspace.computer(principal);
    assert.ok(computer);
    assert.deepEqual(
      await computer.getCapabilities(new globalThis.AbortController().signal),
      advertisedComputerCapabilities(),
    );
    assert.deepEqual(await computer.call("exec", { command: "ls" }), {
      status: "succeeded",
      output: null,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].capabilityId, "exec");
    assert.equal(calls[0].authority.computerId, id);
    assert.equal(calls[0].authority.provenance.actor, actor);
    assert.ok(calls[0].authority.actions.has("exec"));
  }
});

// The standalone Computer's native execution hooks: each library's run owner
// issues, renews and closes its own credential; nothing is live before the
// native Computer proves it.
test("standalone execution hooks reach the grant's own library issuer; an unopened invocation is not live", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const calls = [];
    const issuer = (library) => ({
      async issueWorkflowGit(invocationId, grant) {
        calls.push(["issue", library, invocationId, grant.runId]);
        return {
          bearer: "wgp." + library + "." + "d".repeat(64),
          remote: "https://oyster.test/git/bonsai/pond.git",
          expiresAt: 61_000,
        };
      },
      async renewWorkflowGit(invocationId) {
        calls.push(["renew", library, invocationId]);
      },
      async closeWorkflowGit(invocationId) {
        calls.push(["close", library, invocationId]);
      },
    });
    const computer = new ComputerDO(
      { id: { name: "workspace" }, storage: fromNodeSqlite(database) },
      { WORKFLOW_RUNS: { getByName: issuer } },
    );
    const grant = (library) => ({
      teamId: library,
      computerId: "workspace",
      memberId: "owner",
      runId: "run-" + library,
      workflow: {
        workflowId: "save",
        runId: "run-" + library,
        nodeId: "push",
        armedBy: { kind: "member", memberId: "owner" },
      },
      nodeId: "push",
      iteration: "0",
      scope: "write",
      gitAccess: {
        repository: {
          kind: "installation",
          installationId: "bonsai",
          repository: "pond",
        },
        branches: ["refs/heads/main"],
      },
    });
    const hooks = computer.executionHooks();
    const opened = await hooks.open(
      { id: "exec:a", kind: "exec" },
      { workflowGit: grant("library-a") },
    );
    assert.deepEqual(opened, {
      env: {
        FUNGI_GIT_REMOTE: "https://oyster.test/git/bonsai/pond.git",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0:
          "http.https://oyster.test/git/bonsai/pond.git.extraHeader",
        GIT_CONFIG_VALUE_0:
          "Authorization: Bearer wgp.library-a." + "d".repeat(64),
      },
    });
    await hooks.renew(
      { id: "process:b", kind: "process" },
      { workflowGit: grant("library-b") },
    );
    await hooks.close(
      { id: "exec:a", kind: "exec" },
      { workflowGit: grant("library-a") },
      "native_exit",
    );
    assert.deepEqual(calls, [
      ["issue", "library-a", "exec:a", "run-library-a"],
      ["renew", "library-b", "process:b"],
      ["close", "library-a", "exec:a"],
    ]);
    // A context that is not exactly a public grant reaches no issuer.
    await assert.rejects(
      hooks.open(
        { id: "exec:c", kind: "exec" },
        { workflowGit: { ...grant("library-a"), bearer: "wgp.x" } },
      ),
    );
    assert.equal(calls.length, 3);
    // No native subscriber was ever opened for this invocation.
    assert.equal(await computer.executionIsLive("exec:a"), false);
  } finally {
    database.close();
  }
});

test("only a native command carries an exact public Workflow Git context", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const computer = new ComputerDO(
      { id: { name: "workspace" }, storage: fromNodeSqlite(database) },
      {},
    );
    const grant = {
      teamId: "library",
      computerId: "workspace",
      memberId: "owner",
      runId: "run_1",
      workflow: {
        workflowId: "save",
        runId: "run_1",
        nodeId: "push",
        armedBy: { kind: "member", memberId: "owner" },
      },
      nodeId: "push",
      iteration: "0",
      scope: "read",
      gitAccess: {
        repository: {
          kind: "installation",
          installationId: "bonsai",
          repository: "pond",
        },
        access: "read",
      },
    };
    const authority = {
      computerId: "workspace",
      actions: new Set(["exec"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: "member:owner" },
    };
    const exec = { command: "git fetch" };
    // Anything beyond the public grant is not an execution context at all.
    await assert.rejects(
      computer.value(authority, "exec", exec, {
        workflowGit: { ...grant, bearer: "wgp.library." + "e".repeat(64) },
      }),
      { code: "binding_unavailable" },
    );
    // A file or port operation never carries one.
    await assert.rejects(
      computer.value(
        { ...authority, actions: new Set(["files.list"]) },
        "files.list",
        { path: "/" },
        { workflowGit: grant },
      ),
      { code: "binding_unavailable" },
    );
  } finally {
    database.close();
  }
});

test("the Computer owner refuses a tool call whose grant does not admit it", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const computer = new ComputerDO(
      {
        id: { name: "host-selected-workspace" },
        storage: fromNodeSqlite(database),
      },
      {},
    );
    const grant = {
      computerId: "host-selected-workspace",
      actions: new Set(["exec"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: "owner:owner" },
    };
    for (const refused of [
      { ...grant, computerId: "another-workspace" },
      { ...grant, actions: new Set(["files.read"]) },
      { ...grant, expiresAt: Date.now() - 1 },
    ])
      await assert.rejects(
        computer.tool(refused, "exec", { command: "ls" }),
        FleetGrantRefused,
      );
    await assert.rejects(
      computer.tool(grant, "terminal", {}),
      /Invalid option/u,
    );
  } finally {
    database.close();
  }
});

test("a silent App build drops its session and a fresh session can build for fifteen minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  let sessions = 0;
  let connected = false;
  const dispatched = [Promise.withResolvers(), Promise.withResolvers()];
  const listening = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  let dropped = false;
  const workspace = {
    ...quietSync,
    close: async () => {
      connected = false;
    },
    runtime: {
      exec: async () => {
        if (!connected) {
          sessions++;
          connected = true;
        }
        if (dropped) {
          return {
            [Symbol.dispose]: () => undefined,
            result: () => {
              listening.resolve();
              return disconnected.promise;
            },
          };
        }
        dispatched[sessions - 1].resolve();
        if (sessions === 1) return new Promise(() => undefined);
        return {
          [Symbol.dispose]: () => undefined,
          result: async () => ({
            status: "completed",
            exitCode: 0,
            stdout: "",
            stderr: "",
            sync: { status: "complete" },
          }),
        };
      },
    },
  };
  class BuildComputer extends ComputerDO {
    workspace() {
      return workspace;
    }
    async readyWorkspace() {
      return workspace;
    }
  }
  const computer = new BuildComputer(
    {
      id: { name: "workspace", toString: () => "build-object" },
      waitUntil: (task) => t.after(() => task),
      storage: fromNodeSqlite(database),
    },
    {
      REGISTRY: {
        getByName: () => ({ admitBuildExecution: async () => true }),
      },
    },
  );
  const build = (jobId) =>
    computer.runBuild({ jobId, command: "true", timeoutMs: 900_000 });
  const first = build("first");
  await dispatched[0].promise;
  t.mock.timers.tick(16 * 60_000);
  await nextTurn();
  assert.equal(connected, false);
  assert.equal((await first).output, null);
  const retry = build("retry");
  await dispatched[1].promise;
  t.mock.timers.tick(15 * 60_000);
  assert.equal((await retry).output.exitCode, 0);
  assert.equal(sessions, 2);
  dropped = true;
  const lost = build("lost");
  await listening.promise;
  disconnected.reject(
    new Error("WebSocket closed during Computer backend RPC"),
  );
  assert.equal((await lost).output, null);
});

test("App build preflight reports typed no_backend for a local-only Computer", async () => {
  const { createFleetBacking } = await import("@fungi.computer/computer/fleet");
  const { Buffer } = await import("node:buffer");
  const database = new DatabaseSync(":memory:");
  try {
    const storage = fromNodeSqlite(database);
    const backing = createFleetBacking(storage);
    backing.ensure();
    backing.computerCreated("local-build", []);
    backing.attachLocal("owner", {
      computerId: "local-build",
      requestId: "local-build-attach",
      publicKey: Buffer.alloc(32, 7).toString("base64"),
      hostLabel: "Laptop",
      folderLabel: "App",
    });
    const computer = new ComputerDO(
      {
        id: { name: "local-build", toString: () => "local-build-object" },
        storage,
      },
      {
        REGISTRY: {
          getByName: () => ({ admitBuildExecution: async () => true }),
        },
      },
    );
    assert.deepEqual(await computer.buildBackend(), { kind: "no_backend" });
    await assert.rejects(
      computer.runBuild({
        jobId: "build_fixture",
        command: "echo must-not-run",
        timeoutMs: 1000,
      }),
      { code: "no_backend" },
    );
  } finally {
    database.close();
  }
});

/**
 * A Computer whose Workspace is seeded as an older release left it: through the
 * raw Workspace, before any request reaches `prepareFiles` and its copy. With
 * `guest`, a hosted runtime is attached and running; its pull and push are the
 * fake below, since a real container is not part of this proof.
 *
 * The fake guest keeps `files` (what the machine holds) and `dirty` (paths it
 * changed since the last pull). `pull` copies dirty paths into the Workspace;
 * `push` writes the Workspace's AGENTS.md over the guest's ("the Computer
 * wins"), so a push that precedes a pull loses the guest's edit.
 */
function fakeGuest(files = {}, dirty = []) {
  return {
    files: new Map(Object.entries(files)),
    dirty: new Set(dirty),
    pullFails: false,
    calls: [],
  };
}

function seededHomeComputer(t, guest) {
  let building = false;
  const patched = new WeakSet();
  class Seeded extends ComputerDO {
    // The Workspace is built with no backend; only the routing questions below
    // see the fake guest, so no container or VM is constructed for this proof.
    attachedBackends() {
      return guest === undefined || building
        ? []
        : [{ kind: "platform-container" }];
    }
    containerRunning() {
      return Promise.resolve(guest !== undefined);
    }
    workspace() {
      building = true;
      try {
        const workspace = super.workspace();
        if (guest !== undefined && !patched.has(workspace)) {
          patched.add(workspace);
          workspace.pull = async () => {
            guest.calls.push("pull");
            if (guest.pullFails) throw new Error("the guest is unreachable");
            for (const path of guest.dirty)
              await workspace.fs.writeFile(path, guest.files.get(path));
            guest.dirty.clear();
            return { applied: 0, skipped: 0 };
          };
          workspace.push = async () => {
            guest.calls.push("push");
            for (const path of ["/workspace/AGENTS.md"]) {
              const present = await workspace.fs.stat(path).then(
                () => true,
                () => false,
              );
              if (present)
                guest.files.set(
                  path,
                  await workspace.fs.readFile(path, "utf8"),
                );
            }
            return 0;
          };
        }
        return workspace;
      } finally {
        building = false;
      }
    }
    async seedWorkspace(seed) {
      const workspace = this.workspace();
      await workspace.ready();
      await workspace.fs.mkdir("/workspace", { recursive: true });
      for (const [path, text] of Object.entries(seed))
        await workspace.fs.writeFile(path, text);
    }
    async workspaceText(path) {
      const workspace = this.workspace();
      await workspace.ready();
      const stat = await workspace.fs.stat(path).then(
        () => true,
        (cause) => (cause?.code === "ENOENT" ? false : Promise.reject(cause)),
      );
      return stat ? await workspace.fs.readFile(path, "utf8") : null;
    }
    async files() {
      await this.prepareFiles();
      return createWorkspaceFilesPort(await this.readyWorkspace(), this);
    }
  }
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const computer = new Seeded(kvState(database, "workspace"), {});
  const authority = {
    computerId: "workspace",
    actions: new Set(["files.readBytes", "files.edit"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner:owner" },
  };
  return { computer, authority };
}

/** Run `work` with console.warn and console.error captured. */
async function withCapturedConsole(work) {
  const lines = { warn: [], error: [] };
  const { warn, error } = globalThis.console;
  globalThis.console.warn = (...args) => lines.warn.push(args);
  globalThis.console.error = (...args) => lines.error.push(args);
  try {
    await work();
  } finally {
    globalThis.console.warn = warn;
    globalThis.console.error = error;
  }
  return lines;
}

const readAgentsMd = (files) =>
  files.read({ path: "AGENTS.md", offset: 0, limit: 1_000 });

test("an Agent's byte read refuses the showing purpose", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  await computer.seedWorkspace({ "/workspace/a.txt": "text" });
  await assert.rejects(
    computer.tool(authority, "files.readBytes", {
      path: "/workspace/a.txt",
      purpose: "display",
    }),
    { name: "ZodError" },
  );
});

test("source metadata checks stat the real Computer workspace without opening file bodies", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  await computer.seedWorkspace({ "/workspace/voice.mp3": "recorded speech" });
  const read = t.mock.method(computer, "readFileAfterAcceptance");
  assert.deepEqual(await computer.fileStat(authority, "/workspace/voice.mp3"), {
    size: 15,
  });
  assert.equal(
    await computer.fileStat(authority, "/workspace/absent.mp3"),
    null,
  );
  assert.equal(await computer.fileStat(authority, "/workspace"), null);
  assert.equal(read.mock.callCount(), 0);
  await assert.rejects(
    computer.fileStat(
      { ...authority, actions: new Set() },
      "/workspace/voice.mp3",
    ),
  );
});

test("source metadata checks recheck the read grant after the real filesystem stat", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  const path = "/workspace/voice.mp3";
  await computer.seedWorkspace({ [path]: "recorded speech" });
  const workspace = computer.workspace();
  const stat = workspace.fs.stat.bind(workspace.fs);
  t.mock.method(workspace.fs, "stat", async (target) => {
    const result = await stat(target);
    if (target === path) authority.expiresAt = Date.now() - 1;
    return result;
  });
  await assert.rejects(computer.fileStat(authority, path), FleetGrantRefused);
});

test("an owner's Home AGENTS.md saved at the Workspace root is copied under /workspace once and the root copy is kept", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  await computer.seedWorkspace({ "/AGENTS.md": "Owner text.\n" });
  // The first request that reaches the Workspace does the copy.
  const files = await computer.files();
  assert.equal(await computer.workspaceText("/AGENTS.md"), "Owner text.\n");
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Owner text.\n",
  );
  // Files (the Home loader reads exactly "AGENTS.md" through it), the owner's
  // editor and the native byte read all return the owner's text.
  assert.equal((await readAgentsMd(files)).content, "Owner text.\n");
  const editor = standaloneHomeInstructionsFile(
    computer,
    "workspace",
    "owner:owner",
  );
  assert.equal(await editor.read(), "Owner text.\n");
  assert.deepEqual(await editor.replace("Owner text.\n", "Edited.\n"), {
    kind: "replaced",
    path: "/workspace/AGENTS.md",
    bytes: 8,
  });
  assert.equal((await readAgentsMd(files)).content, "Edited.\n");
  assert.equal(
    new globalThis.TextDecoder().decode(
      await computer.fileRead(authority, "/workspace/AGENTS.md"),
    ),
    "Edited.\n",
  );
  // The marker holds: a root file that changes later is not copied again.
  await computer.seedWorkspace({ "/AGENTS.md": "Root changed later.\n" });
  await computer.files();
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Edited.\n",
  );
});

test("when both a root and a /workspace AGENTS.md exist, neither changes and the /workspace file is the one loaded", async (t) => {
  const { computer } = seededHomeComputer(t);
  await computer.seedWorkspace({
    "/AGENTS.md": "Owner text at the root.\n",
    "/workspace/AGENTS.md": "Agent text in the guest.\n",
  });
  let files;
  const lines = await withCapturedConsole(async () => {
    files = await computer.files();
  });
  assert.equal(
    await computer.workspaceText("/AGENTS.md"),
    "Owner text at the root.\n",
  );
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Agent text in the guest.\n",
  );
  assert.equal(
    (await readAgentsMd(files)).content,
    "Agent text in the guest.\n",
  );
  assert.deepEqual(lines.warn, [
    ["home-instructions-root-conflict", { computerId: "workspace" }],
  ]);
});

test("a Computer with no root AGENTS.md is marked without change", async (t) => {
  const { computer } = seededHomeComputer(t);
  await computer.seedWorkspace({ "/workspace/AGENTS.md": "Guest only.\n" });
  const files = await computer.files();
  assert.equal((await readAgentsMd(files)).content, "Guest only.\n");
  assert.equal(await computer.workspaceText("/AGENTS.md"), null);
});

test("the copy pulls a running guest first, so a guest edit the Workspace has not seen wins and the root copy is kept", async (t) => {
  const guest = fakeGuest({ "/workspace/AGENTS.md": "Guest edit.\n" }, [
    "/workspace/AGENTS.md",
  ]);
  const { computer, authority } = seededHomeComputer(t, guest);
  await computer.seedWorkspace({ "/AGENTS.md": "Owner text.\n" });
  const lines = await withCapturedConsole(async () => {
    await computer.fileRead(authority, "/workspace/AGENTS.md");
  });
  assert.equal(guest.calls[0], "pull");
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Guest edit.\n",
  );
  assert.equal(guest.files.get("/workspace/AGENTS.md"), "Guest edit.\n");
  assert.equal(await computer.workspaceText("/AGENTS.md"), "Owner text.\n");
  assert.deepEqual(lines.warn, [
    ["home-instructions-root-conflict", { computerId: "workspace" }],
  ]);
});

test("a guest that cannot be pulled leaves the copy undone and the marker unset until a later request can pull it", async (t) => {
  const guest = fakeGuest({ "/workspace/AGENTS.md": "Guest edit.\n" }, [
    "/workspace/AGENTS.md",
  ]);
  guest.pullFails = true;
  const { computer, authority } = seededHomeComputer(t, guest);
  await computer.seedWorkspace({ "/AGENTS.md": "Owner text.\n" });
  await withCapturedConsole(async () => {
    await computer.fileRead(authority, "/AGENTS.md");
  });
  // Nothing was copied or pushed: the guest's unpulled edit is intact.
  assert.equal(await computer.workspaceText("/workspace/AGENTS.md"), null);
  assert.equal(guest.files.get("/workspace/AGENTS.md"), "Guest edit.\n");
  assert.equal(guest.calls.includes("push"), false);
  // The next request pulls the guest's edit in; it wins over the owner's file.
  guest.pullFails = false;
  await withCapturedConsole(async () => {
    await computer.fileRead(authority, "/AGENTS.md");
  });
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Guest edit.\n",
  );
  assert.equal(guest.files.get("/workspace/AGENTS.md"), "Guest edit.\n");
  assert.equal(await computer.workspaceText("/AGENTS.md"), "Owner text.\n");
});

test("a copy made with a running guest attached is pushed to it after the pull, never before", async (t) => {
  const guest = fakeGuest();
  const { computer, authority } = seededHomeComputer(t, guest);
  await computer.seedWorkspace({ "/AGENTS.md": "Owner text.\n" });
  await computer.fileRead(authority, "/workspace/AGENTS.md");
  assert.equal(
    await computer.workspaceText("/workspace/AGENTS.md"),
    "Owner text.\n",
  );
  assert.equal(await computer.workspaceText("/AGENTS.md"), "Owner text.\n");
  assert.equal(guest.files.get("/workspace/AGENTS.md"), "Owner text.\n");
  assert.equal(guest.calls[0], "pull");
  assert.ok(guest.calls.indexOf("push") > guest.calls.indexOf("pull"));
});

test("an Oyster Computer advertises the declared-service tools after the native ones", async () => {
  const { advertisedComputerCapabilities } =
    await import("../../dist/standalone/computer-capabilities.js");
  const ids = advertisedComputerCapabilities().map(({ id }) => id);
  assert.deepEqual(ids.slice(-7), [
    "declare_service",
    "list_services",
    "service_logs",
    "stop_service",
    "start_service",
    "restart_service",
    "remove_service",
  ]);
  assert.ok(ids.includes("start_process"));
  assert.equal(new Set(ids).size, ids.length);
});

test("Agent tools declare, list, stop, start and remove services on a sleeping Computer without waking it", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const computer = new ComputerDO(
      { id: { name: "services-host" }, storage: fromNodeSqlite(database) },
      {},
    );
    const grant = {
      computerId: "services-host",
      actions: new Set([
        "serviceDeclare",
        "serviceList",
        "serviceLogs",
        "serviceStop",
        "serviceStart",
        "serviceRestart",
        "serviceRemove",
      ]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: "owner:owner" },
    };
    const declared = await computer.tool(grant, "declare_service", {
      name: "web",
      command: "node server.js",
      port: 3000,
    });
    assert.equal(declared.name, "web");
    assert.equal(declared.enabled, true);
    assert.deepEqual(declared.status, { state: "asleep" });
    assert.equal(declared.declaredBy, "agent");
    assert.deepEqual(
      (await computer.tool(grant, "list_services", {})).services.map(
        ({ name, status }) => [name, status.state],
      ),
      [["web", "asleep"]],
    );
    assert.equal(
      (await computer.tool(grant, "stop_service", { name: "web" })).enabled,
      false,
    );
    assert.equal(
      (await computer.tool(grant, "start_service", { name: "web" })).enabled,
      true,
    );
    assert.equal(
      (await computer.tool(grant, "restart_service", { name: "web" })).enabled,
      true,
    );
    assert.deepEqual(
      await computer.tool(grant, "service_logs", { name: "web" }),
      {
        name: "web",
        lines: [],
        truncated: false,
      },
    );
    // The declaration holds its port against a process, and unknown names are refused plainly.
    await assert.rejects(
      computer.tool(grant, "declare_service", {
        name: "api",
        command: "true",
        port: 8080,
      }),
      /reserved/u,
    );
    await assert.rejects(
      computer.tool(grant, "stop_service", { name: "missing" }),
      /no service named missing/u,
    );
    assert.deepEqual(
      await computer.tool(grant, "remove_service", { name: "web" }),
      {
        name: "web",
        removed: true,
      },
    );
    assert.deepEqual(await computer.tool(grant, "list_services", {}), {
      services: [],
    });
    // A grant without the action is refused before any declaration is stored.
    for (const [tool, input] of [
      ["declare_service", { name: "x", command: "true" }],
      ["list_services", {}],
      ["remove_service", { name: "x" }],
    ])
      await assert.rejects(
        computer.tool({ ...grant, actions: new Set(["exec"]) }, tool, input),
        FleetGrantRefused,
      );
    assert.deepEqual(await computer.tool(grant, "list_services", {}), {
      services: [],
    });
  } finally {
    database.close();
  }
});

test("REST commands retain caller request identity, native budgets and owner-scoped process replay", async (t) => {
  const calls = [];
  class RestComputer extends ComputerDO {
    async executeOperationAfterAcceptance(input, accept, kind, budget) {
      accept();
      calls.push({ kind, input, budget });
      return { requestId: input.requestId, status: "running", output: null };
    }
    async startProcessAfterAcceptance(input, accept) {
      accept();
      calls.push({ kind: "start", input });
      return { error: "no_runtime" };
    }
  }
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const computer = new RestComputer(
    { id: { name: "rest-a" }, storage: fromNodeSqlite(database) },
    {},
  );
  const authority = {
    computerId: "rest-a",
    actions: new Set(["exec", "processStart"]),
    expiresAt: Date.now() + 60000,
    provenance: { actor: "owner:member-a" },
  };
  const requestId = "019b0123-4567-7890-8123-456789abcdef";
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await computer.apiOperation(authority, {
      operation: "exec",
      input: { requestId, command: "printf ok", timeoutMs: 600000 },
    });
    assert.equal(result.requestId, requestId);
  }
  assert.deepEqual(
    calls.map((call) => call.input.requestId),
    [requestId, requestId],
  );
  assert.deepEqual(calls[0].budget, { maximumTimeMs: 600000 });
  assert.equal(calls[0].kind, "exec");
  await computer.apiOperation(authority, {
    operation: "start",
    input: { requestId: "same", command: "sleep 60" },
  });
  assert.equal(calls.at(-1).input.requestScope, "rest:owner:member-a");
  const prior = calls.length;
  assert.deepEqual(
    await computer.apiOperation(
      { ...authority, actions: new Set() },
      { operation: "exec", input: { requestId, command: "x" } },
    ),
    { error: "denied" },
  );
  assert.equal(calls.length, prior);
});

test("REST file and port operations preserve native bounds and redact thrown details", async (t) => {
  const calls = [];
  class RestFiles extends ComputerDO {
    async callAfterAcceptance(operation, input, accept) {
      accept();
      calls.push({ operation, input });
      if (input.path === "/private") throw new Error("synthetic-file-secret");
      if (operation === "read")
        return { path: input.path, content: "file text" };
      if (operation === "write")
        return { path: input.path, bytes: input.content.length };
      if (operation === "list")
        return { path: input.path, entries: [], nextOffset: null };
      if (operation === "remove") return { path: input.path };
      throw new Error("Unexpected native operation");
    }
    async exposePortAfterAcceptance(input, accept) {
      accept();
      calls.push({ operation: "exposePort", input });
      return { port: input.port, exposed: true };
    }
  }
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const computer = new RestFiles(
    { id: { name: "rest-files" }, storage: fromNodeSqlite(database) },
    {},
  );
  const authority = {
    computerId: "rest-files",
    actions: new Set([
      "files.read",
      "files.write",
      "files.list",
      "files.remove",
      "exposePort",
    ]),
    expiresAt: Date.now() + 60000,
    provenance: { actor: "owner:member-a" },
  };
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "read",
      input: { path: "/a" },
    }),
    { path: "/a", content: "file text" },
  );
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "write",
      input: { path: "/a", content: "a" },
    }),
    { path: "/a", bytes: 1 },
  );
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "list",
      input: { path: "/", limit: 10, offset: 0 },
    }),
    { path: "/", entries: [], nextOffset: null },
  );
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "remove",
      input: { path: "/a" },
    }),
    { path: "/a" },
  );
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "expose",
      input: { port: 8080 },
    }),
    { port: 8080, exposed: true },
  );
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "read",
      input: { path: "/private" },
    }),
    { error: "unavailable" },
  );
  const prior = calls.length;
  assert.deepEqual(
    await computer.apiOperation(authority, {
      operation: "write",
      input: { path: "/a", content: "é".repeat(70000) },
    }),
    { error: "too_large" },
  );
  assert.equal(calls.length, prior);
});

test("original downloads stream native windows for a 30 MiB file and stop on cancel", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  const text = "0123456789".repeat(3 * 1024 * 1024);
  await computer.seedWorkspace({ "/workspace/video.mp4": text });
  const readWindow = computer.readFileAfterAcceptance.bind(computer);
  let reads = 0;
  t.mock.method(computer, "readFileAfterAcceptance", (...args) => {
    reads += 1;
    assert.ok(args[0].byteLength <= 128 * 1024);
    return readWindow(...args);
  });
  const file = await computer.fileStream(authority, "/workspace/video.mp4");
  assert.equal(file.total, text.length);
  assert.equal(file.length, text.length);
  assert.equal(reads, 1, "opening a download must not drain the source");
  const reader = file.body.getReader();
  let received = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    assert.ok(chunk.value.byteLength <= 128 * 1024);
    received += chunk.value.byteLength;
    assert.equal(
      new globalThis.TextDecoder().decode(chunk.value),
      text.slice(received - chunk.value.byteLength, received),
    );
  }
  assert.equal(received, text.length);
  for (const offset of [0, 15 * 1024 * 1024, text.length - 1024]) {
    const window = await computer.fileStream(
      authority,
      "/workspace/video.mp4",
      offset,
      1024,
    );
    assert.equal(window.length, 1024);
    assert.equal(
      await new globalThis.Response(window.body).text(),
      text.slice(offset, offset + 1024),
    );
  }
  const beforeCancel = reads;
  const cancelled = await computer.fileStream(
    authority,
    "/workspace/video.mp4",
  );
  await cancelled.body.cancel();
  assert.equal(reads - beforeCancel, 1, "cancelling must stop source reads");
  assert.equal(
    await computer.fileStream(authority, "/workspace/missing"),
    null,
  );
});

test("original downloads preserve the extent-change cause and log it once", async (t) => {
  const { FileDownloadChangedError } =
    await import("../../src/file-response.ts");
  const { computer, authority } = seededHomeComputer(t);
  const text = "a".repeat(4 * 128 * 1024);
  await computer.seedWorkspace({ "/workspace/changing.bin": text });
  const file = await computer.fileStream(authority, "/workspace/changing.bin");
  await computer.seedWorkspace({ "/workspace/changing.bin": `${text}b` });
  const logged = [];
  t.mock.method(globalThis.console, "error", (...args) => logged.push(args));
  const cause = {
    expectedSize: text.length,
    actualSize: text.length + 1,
    byteOffset: 128 * 1024,
    receivedBytes: 128 * 1024,
  };
  await assert.rejects(
    async () => {
      const reader = file.body.getReader();
      while (!(await reader.read()).done) {
        /* consume through the changed window */
      }
    },
    (error) => {
      assert.ok(error instanceof FileDownloadChangedError);
      assert.equal(error.code, "file_changed");
      assert.deepEqual(error.cause, cause);
      return true;
    },
  );
  assert.deepEqual(logged, [
    ["file_download_failed", { code: "file_changed", cause }],
  ]);
});

for (const [change, first] of [
  ["stops", false],
  ["starts", true],
])
  test(`an original download fails when the Computer ${change} answering between windows`, async (t) => {
    const { FileDownloadMixedError } =
      await import("../../src/file-response.ts");
    const { computer, authority } = seededHomeComputer(t);
    const text = "a".repeat(3 * 128 * 1024);
    await computer.seedWorkspace({ "/workspace/video.mp4": text });
    const readWindow = computer.readFileAfterAcceptance.bind(computer);
    const answers = [];
    t.mock.method(computer, "readFileAfterAcceptance", async (...args) => ({
      ...(await readWindow(...args)),
      savedCopy: answers.shift(),
    }));
    const logged = [];
    t.mock.method(globalThis.console, "error", (...args) => logged.push(args));
    answers.push(first, first, !first);
    const file = await computer.fileStream(authority, "/workspace/video.mp4");
    assert.equal(file.savedCopy, first);
    let received = 0;
    await assert.rejects(
      async () => {
        const reader = file.body.getReader();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          received += chunk.value.byteLength;
        }
      },
      (error) => {
        assert.ok(error instanceof FileDownloadMixedError);
        assert.match(
          error.message,
          /Your Computer stopped or started answering/,
        );
        return true;
      },
    );
    assert.equal(received, 2 * 128 * 1024, "the other kind was not handed out");
    assert.deepEqual(logged, [
      [
        "file_download_failed",
        { code: "file_mixed", cause: { byteOffset: 2 * 128 * 1024 } },
      ],
    ]);
    // One kind from the first window to the last is a whole file.
    answers.push(first, first, first);
    const whole = await computer.fileStream(authority, "/workspace/video.mp4");
    assert.equal(whole.savedCopy, first);
    assert.equal(await new globalThis.Response(whole.body).text(), text);
  });

test("original downloads recheck expired authority at the next native window", async (t) => {
  const { computer, authority } = seededHomeComputer(t);
  await computer.seedWorkspace({
    "/workspace/video.mp4": "v".repeat(4 * 128 * 1024),
  });
  const file = await computer.fileStream(authority, "/workspace/video.mp4");
  t.mock.method(Date, "now", () => authority.expiresAt + 1);
  await assert.rejects(
    async () => {
      const reader = file.body.getReader();
      while (!(await reader.read()).done) {
        /* consume through re-admission */
      }
    },
    (error) => {
      assert.ok(error instanceof FleetGrantRefused);
      return true;
    },
  );
});

for (const accepted of [false, true])
  test(`an upgraded binding keeps its approval cause across the guest facet (accepted=${accepted})`, async (t) => {
    const { env } = fixture();
    const { call } = await instanceBinding(
      t,
      env,
      ["read", "processStart"],
      "computer-proof",
      [],
      undefined,
      undefined,
      false,
      { upgradeOperation: accepted },
    );
    const result = await call((computer) =>
      computer.processStart({ command: "node server.mjs" }),
    );
    if (accepted) {
      assert.equal(result.ok, true);
      assert.equal(result.value.state, "running");
    } else {
      assert.equal(result.ok, false);
      assert.equal(result.reason, "approval_required");
      assert.deepEqual(result.approval, {
        appName: "app_computerproof",
        capability: "computer.execute",
      });
    }
  });

test("an upgraded binding keeps its approval cause when the guest catches it and answers HTTP 500", async (t) => {
  const { env } = fixture();
  const { run } = await instanceBinding(
    t,
    env,
    ["read", "processStart"],
    "computer-proof",
    [],
    undefined,
    undefined,
    false,
    { upgradeOperation: false, catchBindingFailure: true },
  );
  const response = await run((computer) =>
    computer.processStart({ command: "node server.mjs" }),
  );
  assert.equal(response.status, 403);
  const body = await response.json();
  // Every failed execution names its one log line.
  assert.match(body.ref, /^app_frame_/u);
  assert.deepEqual(body, {
    error: "App execution unavailable",
    reason: "approval_required",
    approval: { appName: "app_computerproof", capability: "computer.execute" },
    ref: body.ref,
  });
});

test("an uncaught binding_unavailable keeps its cause in method and HTTP results and logs", async (t) => {
  class WithoutComputer extends StandaloneInstance {
    bindings = { ...standaloneBindings, COMPUTER: undefined };
  }
  const { env } = fixture();
  const { call, run } = await instanceBinding(
    t,
    env,
    ["list"],
    undefined,
    [],
    undefined,
    undefined,
    false,
    { Instance: WithoutComputer },
  );
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  const method = await call((computer) => computer.list({ path: "/" }));
  assert.equal(method.ok, false);
  assert.equal(method.reason, "not_offered");
  assert.deepEqual(method.where, {
    binding: "COMPUTER",
    method: "list",
    path: "",
  });
  const response = await run((computer) => computer.list({ path: "/" }));
  assert.equal(response.status, 501);
  const body = await response.json();
  assert.match(body.ref, /^app_frame_/u);
  assert.deepEqual(body, {
    error: "App execution unavailable",
    reason: "not_offered",
    where: { binding: "COMPUTER", method: "list", path: "" },
    ref: body.ref,
  });
  assert.equal(
    logs.some(([, fields]) => fields.code === "binding_unavailable"),
    true,
  );
});

test("a caught unavailable binding does not replace a later guest HTTP refusal", async (t) => {
  class WithoutComputer extends StandaloneInstance {
    bindings = { ...standaloneBindings, COMPUTER: undefined };
  }
  const { env } = fixture();
  const { run } = await instanceBinding(
    t,
    env,
    ["list"],
    undefined,
    [],
    undefined,
    undefined,
    false,
    { Instance: WithoutComputer, catchBindingFailure: true },
  );
  const response = await run(async (computer) => {
    // The guest handles this optional feature.
    await assert.rejects(computer.list({ path: "/" }));
    throw new Error("Independent guest failure");
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: "Independent guest failure",
  });
});

for (const route of ["method", "http"])
  test(`an approval refusal after a caught unavailable binding still asks for approval (${route})`, async (t) => {
    class WithoutComputer extends StandaloneInstance {
      bindings = { ...standaloneBindings, COMPUTER: undefined };
    }
    const { env } = fixture();
    const { call, run } = await instanceBinding(
      t,
      env,
      ["list", "processStart"],
      "computer-proof",
      [],
      undefined,
      undefined,
      false,
      {
        Instance: WithoutComputer,
        upgradeOperation: false,
        catchBindingFailure: true,
      },
    );
    const work = async (computer) => {
      // The guest handles this optional feature, then needs approval.
      await assert.rejects(computer.list({ path: "/" }));
      return computer.processStart({ command: "node server.mjs" });
    };
    const approval = {
      appName: "app_computerproof",
      capability: "computer.execute",
    };
    if (route === "method") {
      const result = await call(work);
      assert.equal(result.ok, false);
      assert.equal(result.reason, "approval_required");
      assert.deepEqual(result.approval, approval);
      return;
    }
    const response = await run(work);
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.match(body.ref, /^app_frame_/u);
    assert.deepEqual(body, {
      error: "App execution unavailable",
      reason: "approval_required",
      approval,
      ref: body.ref,
    });
  });

test("a caught unavailable binding does not replace a later guest method failure", async (t) => {
  class WithoutComputer extends StandaloneInstance {
    bindings = { ...standaloneBindings, COMPUTER: undefined };
  }
  const { env } = fixture();
  const { call } = await instanceBinding(
    t,
    env,
    ["list"],
    undefined,
    [],
    undefined,
    undefined,
    false,
    { Instance: WithoutComputer },
  );
  t.mock.method(console, "error", () => undefined);
  const result = await call(async (computer) => {
    // The guest handles this optional feature.
    await assert.rejects(computer.list({ path: "/" }));
    throw new Error("Independent guest failure");
  });
  assert.equal(result.ok, false);
  assert.notEqual(result.reason, "not_offered");
  assert.equal(result.where, undefined);
});

for (const catchBindingFailure of [false, true])
  test(`a withdrawn connection answers HTTP 403 permission_changed (guest catches=${catchBindingFailure})`, async (t) => {
    const { env } = fixture();
    const { run } = await instanceBinding(
      t,
      env,
      ["list"],
      undefined,
      [],
      undefined,
      undefined,
      false,
      { catchBindingFailure },
    );
    t.mock.method(console, "error", () => undefined);
    const response = await run((computer) =>
      computer.read({ path: "/workspace/a.txt" }),
    );
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.match(body.ref, /^app_frame_/u);
    assert.deepEqual(body, {
      error: "App execution unavailable",
      reason: "permission_changed",
      where: { binding: "COMPUTER", method: "read", path: "" },
      ref: body.ref,
    });
  });

test("a refused probe survives Workspace push and frozen Stop as a restartable 503", async (t) => {
  const { fleetResponse } =
    await import("../../src/standalone/computer-fleet.ts");
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const grant = {
    computerId: "workspace",
    actions: new Set(["start", "stop"]),
    expiresAt: now + 600_000,
    provenance: { actor: "owner" },
  };
  const events = [];
  const pending = [];
  const exit = Promise.withResolvers();
  const ctx = {
    id: { name: "workspace", toString: () => "object" },
    storage: directoryStorage(database),
    waitUntil: (task) => pending.push(task),
    exports: { WorkspaceProxy: () => ({}), OysterComputerEgress: () => ({}) },
    container: {
      running: true,
      interceptOutboundHttp: async () => undefined,
      interceptAllOutboundHttp: async () => undefined,
      setInactivityTimeout: async () => undefined,
      interceptOutboundHttps: async () => undefined,
      monitor: () => exit.promise,
      getTcpPort: () => ({
        fetch: async () => {
          events.push("probe");
          now += 31_000;
          throw new Error("Connection refused");
        },
      }),
      destroy: async () => {
        events.push("destroy");
      },
    },
  };
  const computer = new ComputerDO(ctx, {});
  const response = fleetResponse(await computer.startHostedComputer(grant));
  assert.equal(response.status, 503);
  const failure = await response.json();
  assert.equal(failure.error, "computer_unresponsive");
  assert.ok(failure.runtimeId);
  assert.deepEqual(events, ["probe"]);
  const rebuilt = new ComputerDO({ ...ctx }, {});
  assert.deepEqual(await rebuilt.readHostedComputerState(grant), {
    state: "running",
    runtimeId: failure.runtimeId,
    unresponsive: true,
  });
  const stopped = await rebuilt.stopHostedComputer(grant);
  assert.equal(stopped.error, "computer_unresponsive");
  assert.equal(stopped.runtimeId, failure.runtimeId);
  await Promise.all(pending);
  assert.deepEqual(events, ["probe", "probe"]);
});

async function failedColdLaunch(t) {
  const { fleetResponse } =
    await import("../../src/standalone/computer-fleet.ts");
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const events = [];
  const files = new Map();
  const pending = [];
  const exit = Promise.withResolvers();
  const ctx = {
    id: { name: "workspace", toString: () => "object" },
    storage: directoryStorage(database),
    waitUntil: (work) => pending.push(work),
    exports: { WorkspaceProxy: () => ({}), OysterComputerEgress: () => ({}) },
    container: {
      running: false,
      start() {
        this.running = true;
        if (!events.includes("start"))
          files.set("/workspace/boot-draft", "unsaved startup edit");
        events.push("start");
      },
      interceptOutboundHttp: async () => undefined,
      interceptAllOutboundHttp: async () => undefined,
      interceptOutboundHttps: async () => undefined,
      setInactivityTimeout: async () => undefined,
      monitor: () => exit.promise,
      getTcpPort: () => ({
        fetch: async () => {
          events.push("probe");
          now += 31_000;
          throw new Error("Startup daemon connection refused");
        },
      }),
      destroy: async () => {
        events.push("destroy");
        files.clear();
        ctx.container.running = false;
        exit.resolve();
      },
    },
  };
  const grant = {
    computerId: "workspace",
    actions: new Set(["start", "stop"]),
    expiresAt: now + 600_000,
    provenance: { actor: "owner" },
  };
  const first = new ComputerDO(ctx, {});
  const response = fleetResponse(await first.startHostedComputer(grant));
  assert.equal(response.status, 503);
  const failure = await response.json();
  assert.equal(failure.error, "computer_unresponsive");
  assert.equal(
    failure.message,
    "The Computer did not finish starting. Choose Restart to try a fresh Computer; this one has not received your Workspace files.",
  );
  assert.equal(files.get("/workspace/boot-draft"), "unsaved startup edit");
  assert.deepEqual(events, ["start", "probe"]);
  return { ctx, grant, failure, files, events, pending };
}

test("a failed cold launch, ordinary retry and Stop preserve startup writes without destruction", async (t) => {
  const f = await failedColdLaunch(t);
  const rebuilt = new ComputerDO({ ...f.ctx }, {});
  const retry = await rebuilt.startHostedComputer(f.grant);
  assert.equal(retry.error, "computer_unresponsive");
  assert.equal(retry.runtimeId, f.failure.runtimeId);
  assert.equal(f.files.get("/workspace/boot-draft"), "unsaved startup edit");
  await assert.rejects(
    rebuilt.getWorkspaceContainer().restart({}, false, f.failure.runtimeId),
    {
      code: "computer_unresponsive",
      runtimeId: f.failure.runtimeId,
    },
  );
  assert.equal(f.files.get("/workspace/boot-draft"), "unsaved startup edit");
  const stopped = await rebuilt.stopHostedComputer(f.grant);
  assert.equal(f.files.get("/workspace/boot-draft"), "unsaved startup edit");
  assert.equal(stopped.error, "computer_unresponsive");
  assert.equal(f.ctx.container.running, true);
  await Promise.all(f.pending);
  assert.equal(f.events.filter((event) => event === "start").length, 1);
  assert.equal(f.events.filter((event) => event === "destroy").length, 0);
});

test("the admitted owner Restart discards a never-healthy generation's startup writes", async (t) => {
  const f = await failedColdLaunch(t);
  const rebuilt = new ComputerDO({ ...f.ctx }, {});
  // The HTTP boundary separately proves unconfirmed requests never enter here.
  const replacement = await rebuilt.restartHostedComputer(
    f.grant,
    f.failure.runtimeId,
  );
  // This fixture's replacement daemon also refuses connections; it must retain
  // that named failure rather than pretend the replacement became ready.
  assert.equal(replacement.error, "computer_unresponsive");
  assert.notEqual(replacement.runtimeId, f.failure.runtimeId);
  assert.equal(f.files.has("/workspace/boot-draft"), false);
  await Promise.all(f.pending);
  assert.equal(f.events.filter((event) => event === "start").length, 2);
  assert.equal(f.events.filter((event) => event === "destroy").length, 1);
});

test("a VM owner restarts only the observed generation after reconstruction", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const events = [];
  let running = true;
  class Vm extends ComputerDO {
    onBoxVmHost() {
      return {
        running: async () => running,
        status: async () => ({
          running,
          runtimeId: running ? "one" : null,
          healthy: true,
        }),
        state: async () => ({ running, runtimeId: running ? "one" : null }),
        discardForRestart: async (id, beforeDiscard) => {
          beforeDiscard();
          if (id !== "one") return false;
          running = false;
          events.push("destroy");
          return true;
        },
      };
    }
    workspace() {
      return {
        ...quietSync,
        ready: async () => undefined,
        blockWrites: async () => {
          let held = true;
          return {
            assertHeld() {
              assert.equal(held, true);
            },
            [Symbol.dispose]() {
              held = false;
            },
          };
        },
        fs: { mkdir: async () => undefined },
        pull: async () => {
          events.push("pull");
        },
        close: async () => events.push("close"),
        push: async () => {
          events.push(running ? "push" : "start");
          running = true;
        },
      };
    }
  }
  const ctx = {
    id: { name: "workspace", toString: () => "object" },
    storage: directoryStorage(database),
  };
  const grant = {
    computerId: "workspace",
    actions: new Set(["start", "stop"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  };
  const build = () => new Vm({ ...ctx }, { COMPUTER_VM_DEFAULT_HOST: "box" });
  const state = await build().readHostedComputerState(grant);
  assert.equal(state.runtimeId, "one");
  for (const partial of [
    { actions: new Set(["stop"]) },
    { actions: new Set(["start"]) },
    { expiresAt: 0 },
    { computerId: "other" },
  ]) {
    await assert.rejects(
      build().discardHostedRuntime({ ...grant, ...partial }, state.runtimeId),
      { name: "FleetGrantRefused" },
    );
  }
  const key = "computer:unresponsive:vm-box";
  for (const failed of [undefined, "another"]) {
    if (failed) await ctx.storage.put(key, failed);
    assert.deepEqual(
      await build().restartHostedComputer(grant, state.runtimeId),
      { error: "runtime_changed" },
    );
  }
  await ctx.storage.put(key, state.runtimeId);
  assert.deepEqual(events, []);
  assert.deepEqual(
    await build().restartHostedComputer(grant, state.runtimeId),
    { state: "running" },
  );
  assert.deepEqual(events, [
    "push",
    "pull",
    "push",
    "pull",
    "destroy",
    "close",
    "start",
  ]);
});

/**
 * The real Computer, its real Workspace and its real save, over a guest that
 * answers every pull with `guest.unsavedFiles`.
 */
async function guestReportFixture(t, kind) {
  const { SystemTrustContainerBackend } = await import(
    new URL(
      "./container-system-trust.js",
      import.meta.resolve("@fungi.computer/computer"),
    )
  );
  const database = new DatabaseSync(":memory:");
  const cursor = { rev: 0, path: null };
  let applied = cursor;
  const guest = { unsavedFiles: undefined, runtimeId: "one", running: true };
  const restored = [];
  t.mock.method(SystemTrustContainerBackend.prototype, "connect", () =>
    Promise.resolve({
      sync: "remote",
      runtimeId: guest.runtimeId,
      close: async () => undefined,
      rpc: {
        sync: {
          push: async ({ senderRev, changes }) => {
            await changes.cancel();
            applied = { rev: senderRev, path: null };
            return { rev: 0, appliedPushCursor: applied };
          },
          watermarks: async () => ({
            currentRev: 0,
            pushRev: 0,
            fetchCursor: cursor,
          }),
          fetchChanges: async () => ({
            currentCursor: cursor,
            appliedPushCursor: applied,
            openFilesFlushed: true,
            stream: new ReadableStream({
              start: (controller) => controller.close(),
            }),
            unsavedFiles: guest.unsavedFiles,
          }),
        },
        shell: {},
      },
    }),
  );
  const backing =
    kind === "on-box-vm" ? { kind, hostId: "box" } : { kind: kind };
  const host = {
    state: async () => ({
      running: guest.running,
      runtimeId: guest.running ? guest.runtimeId : null,
      healthy: true,
      exit: null,
    }),
    status: () => host.state(),
    markRestored: async (runtimeId) => {
      assert.equal(runtimeId, guest.runtimeId);
      restored.push(runtimeId);
    },
    running: async () => guest.running,
    inventory: async () => [],
    destroy: async () => {
      guest.running = false;
      return { ok: true };
    },
  };
  const storage = directoryStorage(database);
  class Reported extends ComputerDO {
    attachedBackends() {
      return [backing];
    }
    onBoxVmHost() {
      return host;
    }
    getWorkspaceContainer() {
      return host;
    }
  }
  const opened = [];
  // Each owner starts with an empty memory; only its storage is shared.
  const open = () => {
    const computer = new Reported(
      {
        id: { name: "workspace", toString: () => "object" },
        storage,
        exports: { OysterComputerEgress: () => ({}) },
        container: {
          setInactivityTimeout: async () => undefined,
          monitor: () => new Promise(() => undefined),
          get running() {
            return guest.running;
          },
          destroy: async () => {
            guest.running = false;
          },
        },
        waitUntil: () => undefined,
      },
      kind === "on-box-vm" ? { COMPUTER_VM_DEFAULT_HOST: "box" } : {},
    );
    opened.push(computer);
    return computer;
  };
  /** Another runtime takes over, and an owner that did not see it start. */
  const start = (runtimeId) => {
    guest.runtimeId = runtimeId;
    guest.running = true;
    new RuntimeRecovery(storage).started({
      runtimeId,
      backing,
      size: "default",
      startedAt: Date.now(),
    });
    return open();
  };
  const computer = start("one");
  t.after(async () => {
    for (const owner of opened) await owner.workspace().close();
    database.close();
  });
  const grant = {
    computerId: "workspace",
    actions: new Set(["start", "stop"]),
    expiresAt: Date.now() + 60_000,
    provenance: { actor: "owner" },
  };
  return { computer, guest, backing, grant, start, open, storage, restored };
}

for (const kind of ["platform-container", "on-box-vm"]) {
  test(`${kind}: what a guest reports with a pull reaches the owner's state`, async (t) => {
    const { computer, guest, backing, grant, restored } =
      await guestReportFixture(t, kind);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    await computer.saveTerminalWorkspace(backing, "one");
    const state = await computer.readHostedComputerState(grant);
    assert.deepEqual(state.unsavedFiles, guest.unsavedFiles);
    assert.deepEqual(restored, kind === "on-box-vm" ? ["one"] : []);
    guest.unsavedFiles = undefined;
    await computer.saveTerminalWorkspace(backing, "one");
    assert.equal(
      "unsavedFiles" in (await computer.readHostedComputerState(grant)),
      false,
    );
  });

  /** Commands stood in for; the sync after each is the real pull. */
  async function commandsFixture(t) {
    const fixture = await guestReportFixture(t, kind);
    const { computer, backing, guest } = fixture;
    const { runtime } = computer.workspace();
    t.mock.method(runtime, "exec", async () => ({
      result: async () => {
        if (guest.running)
          await computer.saveTerminalWorkspace(backing, guest.runtimeId);
        return {
          status: "completed",
          exitCode: 0,
          stdout: "written",
          stderr: "as the command said",
          sync: { status: "completed" },
        };
      },
      [Symbol.dispose]: () => undefined,
    }));
    const run = async (kind = "exec", command = "true") => {
      const done = await computer.executeOperationAfterAcceptance(
        { requestId: mintComputerRequestId(), command },
        () => undefined,
        kind,
      );
      assert.equal(done.output.exitCode, 0);
      return done.output.stderr;
    };
    return { ...fixture, run };
  }
  const note = (counted) =>
    `Note from Fungi, not an error from this command: ${counted}. The Computers page shows which files.\nas the command said`;

  test(`${kind}: a command's result tells whoever ran it that files can't be saved, once for each change`, async (t) => {
    const { guest, run } = await commandsFixture(t);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    assert.equal(
      await run(),
      note(
        "1 file can't be saved right now. It may be lost when this Computer sleeps; an earlier saved version may come back",
      ),
    );
    assert.equal(await run(), "as the command said");
    guest.unsavedFiles = {
      paths: ["/workspace/disk.img", "/workspace/notes.txt"],
      total: 2,
    };
    assert.equal(
      await run(),
      note(
        "2 files can't be saved right now. They may be lost when this Computer sleeps; earlier saved versions may come back",
      ),
    );
    guest.unsavedFiles = undefined;
    assert.equal(await run(), "as the command said");
  });

  test(`${kind}: Fungi's own commands leave the note for a command whose output is read`, async (t) => {
    const { guest, run } = await commandsFixture(t);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    // An App build or the Computer's setup, then the Git changes view.
    assert.equal(await run("hosted"), "as the command said");
    assert.equal(await run("bash", gitChangesCommand), "as the command said");
    assert.equal(
      await run(),
      note(
        "1 file can't be saved right now. It may be lost when this Computer sleeps; an earlier saved version may come back",
      ),
    );
  });

  test(`${kind}: a command after the Computer slept says nothing about files it no longer has`, async (t) => {
    const { computer, guest, backing, run } = await commandsFixture(t);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    await computer.saveTerminalWorkspace(backing, "one");
    guest.running = false;
    assert.equal(await run(), "as the command said");
  });

  test(`${kind}: a list that does not parse leaves a finished command finished`, async (t) => {
    const { computer, backing, storage, guest, run } = await commandsFixture(t);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    await computer.saveTerminalWorkspace(backing, "one");
    storage.sql.exec("UPDATE computer_unsaved_files SET files='{}'");
    // No pull after this one, so the stored row is what the note reads.
    guest.running = false;
    const errors = t.mock.method(console, "error", () => undefined);
    assert.equal(await run(), "as the command said");
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /command\.unsaved_files_note/u,
    );
  });

  test(`${kind}: an alarm after a restart saves and sleeps an idle Computer, and a failed save keeps it up`, async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const errors = t.mock.method(console, "error", () => undefined);
    const { computer, guest, backing, open, storage } =
      await guestReportFixture(t, kind);
    computer.containerRuntimeStarted({
      runtimeId: "one",
      backing,
      size: "default",
      startedAt: now,
    });
    guest.unsavedFiles = {
      paths: ["/workspace/notes.txt"],
      total: 1,
      failed: 1,
    };

    // A new object has only the stored rows: its alarm must still find them.
    now += 11 * 60_000;
    await open().alarm();
    assert.equal(guest.running, true, "a failed save must not end the runtime");
    assert.ok(
      errors.mock.calls.some(
        ({ arguments: [event] }) => event === "computer_idle_stop_failed",
      ),
    );
    assert.notEqual(await storage.getAlarm(), null, "it looks again");

    guest.unsavedFiles = undefined;
    now += 11 * 60_000;
    await open().alarm();
    assert.equal(guest.running, false);
  });

  test(`${kind}: a save that failed to store a file never ends the Computer unasked`, async (t) => {
    const { computer, guest, backing, grant, start } = await guestReportFixture(
      t,
      kind,
    );
    guest.unsavedFiles = {
      paths: ["/workspace/disk.img", "/workspace/notes.txt"],
      total: 2,
      failed: 1,
    };
    await assert.rejects(
      computer.saveTerminalWorkspace(backing, "one"),
      (error) =>
        error.name === "ComputerFilesNotStoredError" &&
        !/notes|disk\.img/u.test(error.message),
    );
    const { unsavedFiles } = await computer.readHostedComputerState(grant);
    assert.deepEqual(unsavedFiles, guest.unsavedFiles);

    const refused = await computer.stopHostedComputer(grant);
    assert.equal(refused.error, "unsaved_files");
    assert.equal(refused.runtimeId, "one");
    assert.deepEqual(refused.unsavedFiles, guest.unsavedFiles);
    assert.doesNotMatch(refused.message, /notes|disk/u);
    assert.equal(guest.running, true);

    // One more file fails during the final save: the old answer is not enough.
    const answer = {
      agreed: { runtimeId: "one", losingFiles: refused.confirmation },
    };
    guest.unsavedFiles = {
      paths: ["/workspace/disk.img", "/workspace/notes.txt"],
      total: 3,
      failed: 2,
    };
    const again = await computer.stopHostedComputer(grant, answer);
    assert.equal(again.error, "unsaved_files");
    assert.equal(again.unsavedFiles.total, 3);
    assert.equal(guest.running, true);

    // The same list on another runtime is another question.
    const next = start("two");
    const other = await next.stopHostedComputer(grant, {
      agreed: {
        runtimeId: "one",
        losingFiles: again.confirmation,
        losingOthers: true,
      },
    });
    assert.equal(other.error, "unsaved_files");
    assert.equal(other.runtimeId, "two");
    assert.equal(guest.running, true);

    assert.deepEqual(
      await next.stopHostedComputer(grant, {
        agreed: { runtimeId: "two", losingFiles: other.confirmation },
      }),
      { state: "sleeping" },
    );
    assert.equal(guest.running, false);
  });

  test(`${kind}: an owner's Stop asks about every file its own save left behind`, async (t) => {
    const { computer, guest, backing, grant, start } = await guestReportFixture(
      t,
      kind,
    );
    // Too large, unreadable or in conflict: the save itself did not fail.
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    await computer.saveTerminalWorkspace(backing, "one");
    const refused = await computer.stopHostedComputer(grant);
    assert.equal(refused.error, "unsaved_files");
    assert.equal(refused.repeated, false);
    assert.deepEqual(refused.unsavedFiles, guest.unsavedFiles);
    assert.equal(guest.running, true);

    // As many files, but another one: the person never read this name.
    guest.unsavedFiles = { paths: ["/workspace/other.img"], total: 1 };
    const other = await computer.stopHostedComputer(grant, {
      agreed: { runtimeId: "one", losingFiles: refused.confirmation },
    });
    assert.equal(other.error, "unsaved_files");
    assert.deepEqual(other.unsavedFiles, guest.unsavedFiles);
    assert.equal(guest.running, true);

    // The same names, but now the Computer failed to store one of them.
    guest.unsavedFiles = { ...guest.unsavedFiles, failed: 1 };
    const failed = await computer.stopHostedComputer(grant, {
      agreed: { runtimeId: "one", losingFiles: other.confirmation },
    });
    assert.equal(failed.error, "unsaved_files");
    assert.equal(guest.running, true);

    // An old answer never stops a newer runtime, not even one that loses nothing.
    guest.unsavedFiles = undefined;
    const next = start("two");
    assert.deepEqual(
      await next.stopHostedComputer(grant, {
        agreed: { runtimeId: "one", losingFiles: failed.confirmation },
      }),
      { error: "busy" },
    );
    assert.equal(guest.running, true);
    assert.deepEqual(await next.stopHostedComputer(grant), {
      state: "sleeping",
    });
  });

  test(`${kind}: a list that changes at every save can still be given up`, async (t) => {
    const { computer, guest, grant } = await guestReportFixture(t, kind);
    let save = 0;
    const list = () => {
      save += 1;
      guest.unsavedFiles = {
        paths: [`/workspace/build-${String(save)}.o`],
        total: 1,
      };
      return guest.unsavedFiles;
    };
    const stop = async (losingFiles, losingOthers) => {
      const left = list();
      const answer = await computer.stopHostedComputer(grant, {
        agreed:
          losingFiles === undefined
            ? undefined
            : { runtimeId: "one", losingFiles, losingOthers },
      });
      if ("error" in answer) assert.deepEqual(answer.unsavedFiles, left);
      return answer;
    };
    const first = await stop();
    assert.equal(first.repeated, false);
    // Giving up anything else is offered only after a confirmed list changed.
    const early = await stop(first.confirmation, true);
    assert.equal(early.error, "unsaved_files");
    assert.equal(early.repeated, true);
    const second = await stop(early.confirmation);
    assert.equal(second.repeated, true);
    // Only the newest list counts, and a new question starts over.
    const old = await stop(early.confirmation, true);
    assert.equal(old.error, "unsaved_files");
    assert.equal(old.repeated, false);
    const again = await stop(old.confirmation);
    assert.equal(guest.running, true);
    assert.deepEqual(await stop(again.confirmation, true), {
      state: "sleeping",
    });
    assert.equal(guest.running, false);
  });

  test(`${kind}: a save that leaves nothing behind ends an old question`, async (t) => {
    const { computer, guest, backing, grant } = await guestReportFixture(
      t,
      kind,
    );
    const stop = (losingFiles, losingOthers) =>
      computer.stopHostedComputer(grant, {
        agreed: losingFiles && { runtimeId: "one", losingFiles, losingOthers },
      });
    guest.unsavedFiles = { paths: ["/workspace/a.img"], total: 1 };
    const first = await stop();
    guest.unsavedFiles = { paths: ["/workspace/b.img"], total: 1 };
    const old = await stop(first.confirmation);
    assert.equal(old.repeated, true);
    guest.unsavedFiles = undefined;
    await computer.saveTerminalWorkspace(backing, "one");
    guest.unsavedFiles = { paths: ["/workspace/never-shown.img"], total: 1 };
    const asked = await stop(old.confirmation, true);
    assert.equal(asked.error, "unsaved_files");
    assert.equal(asked.repeated, false);
    assert.equal(guest.running, true);
  });

  test(`${kind}: a Stop nobody can answer keeps a person's question open`, async (t) => {
    const { computer, guest, grant } = await guestReportFixture(t, kind);
    const list = (name) => {
      guest.unsavedFiles = {
        paths: [`/workspace/${name}`],
        total: 1,
        failed: 1,
      };
    };
    const stop = (losingFiles, losingOthers) =>
      computer.stopHostedComputer(grant, {
        agreed: losingFiles && { runtimeId: "one", losingFiles, losingOthers },
      });
    const unattended = async () => {
      const refused = await computer.stopHostedComputer(grant, {
        leavesSkippedFiles: true,
        unanswerable: true,
      });
      assert.equal(refused.error, "unsaved_files");
    };
    list("a");
    const first = await stop();
    list("b");
    await unattended();
    const second = await stop(first.confirmation);
    assert.equal(second.repeated, true);
    list("c");
    await unattended();
    list("d");
    assert.deepEqual(await stop(second.confirmation, true), {
      state: "sleeping",
    });
  });

  test(`${kind}: files a save skips do not hold a Stop nobody can answer`, async (t) => {
    const { computer, guest, grant } = await guestReportFixture(t, kind);
    const unattended = { leavesSkippedFiles: true };
    guest.unsavedFiles = {
      paths: ["/workspace/disk.img"],
      total: 1,
      failed: 1,
    };
    const refused = await computer.stopHostedComputer(grant, unattended);
    assert.equal(refused.error, "unsaved_files");
    assert.equal(guest.running, true);
    guest.unsavedFiles = { paths: ["/workspace/disk.img"], total: 1 };
    assert.deepEqual(await computer.stopHostedComputer(grant, unattended), {
      state: "sleeping",
    });
  });
}

// Exercise the shared Computer owner for both hosted backings. Cloudflare's
// container/VM transport is replaced; identity and saved files use real SQLite.
for (const backing of ["platform-container", "on-box-vm"]) {
  // A container saves once behind a write barrier. A VM's guest kernel cannot
  // pause writes, so it saves twice instead.
  const saves =
    backing === "platform-container"
      ? ["push", "pull"]
      : ["push", "pull", "push", "pull"];
  function restartFixture(t, failAt) {
    const database = new DatabaseSync(":memory:");
    const storage = directoryStorage(database);
    class SavedFiles extends ComputerDO {
      attachedBackends() {
        return [];
      }
    }
    const durable = new SavedFiles(
      { id: { name: "workspace" }, storage },
      {},
    ).workspace();
    const events = [];
    let writesBlocked = false;
    let beforeDestroy;
    class GuestFiles extends Map {
      set(path, value) {
        if (writesBlocked)
          throw new Error("Guest writes are paused while saving");
        return super.set(path, value);
      }
    }
    const guest = new GuestFiles([
      ["/workspace/draft.txt", "unsaved terminal edit"],
    ]);
    let runtimeId = "one";
    let running = true;
    let healthy = true;
    const exited = Promise.withResolvers();
    const id = backing === "platform-container" ? "container" : "vm-box";
    const host = {
      start: async () => ({ runtimeId }),
      status: async () => ({
        running,
        runtimeId: running ? runtimeId : null,
        healthy,
      }),
      state: async () => ({ running, runtimeId: running ? runtimeId : null }),
      discardForRestart: async (expected, beforeDiscard) => {
        beforeDiscard?.();
        if (!running || expected !== runtimeId) return false;
        beforeDestroy?.();
        events.push("destroy");
        guest.clear();
        running = false;
        return true;
      },
    };
    const workspace = {
      ...quietSync,
      blockWrites: async () => {
        // What the kernel we ship answers inside a VM.
        if (backing === "on-box-vm")
          throw new Error("This Computer cannot pause file writes safely");
        writesBlocked = true;
        return {
          assertHeld() {
            if (!writesBlocked)
              throw new Error(
                "The Computer connection closed while protecting saved files",
              );
          },
          [Symbol.dispose]() {
            writesBlocked = false;
          },
        };
      },
      push: async (_backendId, options) => {
        assert.ok(options.signal instanceof globalThis.AbortSignal);
        events.push("push");
        if (failAt === "push") throw new Error("Workspace push timed out");
      },
      pull: async (_backendId, options) => {
        assert.equal(options.flushOpenFiles, true);
        assert.ok(options.signal instanceof globalThis.AbortSignal);
        events.push("pull");
        if (failAt === "pull") throw new Error("Workspace storage is full");
        await durable.fs.mkdir("/workspace", { recursive: true });
        for (const [path, content] of guest)
          await durable.fs.writeFile(path, content);
      },
      close: async () => {
        events.push("close");
      },
    };
    class Restartable extends ComputerDO {
      containerRuntimeStarted(start) {
        assert.equal(start.runtimeId, runtimeId);
      }
      hostedRuntimeStarted() {
        events.push("admitted-start");
      }
      onBoxVmHost() {
        return host;
      }
      readyWorkspace() {
        return Promise.resolve(workspace);
      }
      workspace() {
        return workspace;
      }
    }
    const ctx = {
      id: { name: "workspace", toString: () => "object" },
      storage,
      container: {
        get running() {
          return running;
        },
        setInactivityTimeout: async () => undefined,
        monitor: () => exited.promise,
        destroy: async () => {
          beforeDestroy?.();
          events.push("destroy");
          guest.clear();
          running = false;
          exited.resolve();
        },
      },
      waitUntil: (work) => {
        void work;
      },
    };
    const computer = new Restartable(
      ctx,
      backing === "on-box-vm" ? { COMPUTER_VM_DEFAULT_HOST: "box" } : {},
    );
    const recoveryBacking =
      backing === "on-box-vm"
        ? { kind: backing, hostId: "box" }
        : { kind: backing };
    new RuntimeRecovery(storage).started({
      runtimeId,
      backing: recoveryBacking,
      size: "default",
      startedAt: Date.now(),
    });
    const grant = {
      computerId: "workspace",
      actions: new Set(["start", "stop"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: "owner" },
    };
    t.after(async () => {
      await durable.close();
      database.close();
    });
    return {
      computer,
      grant,
      markNeverHealthy: async () => {
        healthy = false;
        guest.clear();
        if (backing === "platform-container")
          await storage.put("computer:container-runtime-identity", {
            id: runtimeId,
            healthy: false,
          });
      },
      recoveryAfterWake: () => {
        const recovery = new RuntimeRecovery(storage);
        recovery.started({
          runtimeId: "replacement",
          backing: recoveryBacking,
          size: "default",
          startedAt: Date.now(),
          recoveredFrom: { reason: "owner restart", exitedAt: Date.now() },
        });
        return recovery.reason(id, "replacement");
      },
      writesBlocked: () => writesBlocked,
      leaveUnsaved: (files) => {
        new RuntimeRecovery(storage).leftUnsaved(id, runtimeId, files);
      },
      recordSave: (at) => {
        t.mock.method(Date, "now", () => at);
        new RuntimeRecovery(storage).saved(recoveryBacking, runtimeId);
        Date.now.mock.restore();
      },
      beforeDestroy: (check) => {
        beforeDestroy = check;
      },
      events,
      guest,
      durable,
      workspace,
      markUnresponsive: async () => {
        if (backing === "platform-container")
          await storage.put("computer:container-runtime-identity", {
            id: runtimeId,
            healthy: true,
          });
        await storage.put("computer:unresponsive:" + id, "one");
      },
      replace: async () => {
        runtimeId = "two";
        if (backing === "platform-container")
          await storage.put("computer:container-runtime-identity", {
            id: runtimeId,
            healthy: true,
          });
      },
      running: () => running,
      reconstruct: () =>
        new Restartable(
          ctx,
          backing === "on-box-vm" ? { COMPUTER_VM_DEFAULT_HOST: "box" } : {},
        ),
      exit: async () => {
        if (backing === "platform-container")
          await storage.put("computer:container-runtime-identity", {
            id: runtimeId,
            healthy: true,
            exit: {
              reason: "container exited with code 137",
              exitedAt: Date.now(),
            },
          });
        running = false;
        guest.clear();
        exited.resolve();
      },
    };
  }

  for (const reconstructed of [false, true]) {
    test(`owner Restart accepts an exited ${backing}${reconstructed ? " after reconstruction" : " without a prior unresponsive probe"}`, async (t) => {
      const f = restartFixture(t, "push");
      await f.durable.fs.mkdir("/workspace", { recursive: true });
      await f.durable.fs.writeFile("/workspace/saved.txt", "last saved files");
      await f.exit();
      const computer = reconstructed ? f.reconstruct() : f.computer;
      assert.equal(await computer.discardHostedRuntime(f.grant, "one"), true);
      assert.deepEqual(
        f.events,
        ["close"],
        "there is no live guest to flush or deliberately destroy",
      );
      assert.equal(
        await f.durable.fs.readFile("/workspace/saved.txt", "utf8"),
        "last saved files",
      );
    });
  }

  if (backing === "on-box-vm") {
    for (const cold of [false, true]) {
      test(`VM ${cold ? "never-healthy" : "saved"} owner Restart wakes without a false crash warning`, async (t) => {
        const f = restartFixture(t);
        if (cold) await f.markNeverHealthy();
        else await f.markUnresponsive();
        assert.equal(
          await f.computer.discardHostedRuntime(f.grant, "one"),
          true,
        );
        assert.deepEqual(
          f.events,
          cold ? ["destroy", "close"] : [...saves, "destroy", "close"],
        );
        assert.equal(f.recoveryAfterWake(), undefined);
      });
    }
  }

  test(`${backing} owner Restart saves terminal edits before destroying the runtime`, async (t) => {
    const f = restartFixture(t);
    await f.markUnresponsive();
    assert.equal(await f.computer.discardHostedRuntime(f.grant, "one"), true);
    assert.deepEqual(f.events, [...saves, "destroy", "close"]);
    assert.equal(f.guest.size, 0);
    assert.equal(
      await f.durable.fs.readFile("/workspace/draft.txt", "utf8"),
      "unsaved terminal edit",
    );
  });

  if (backing === "platform-container") {
    test(`${backing} owner Restart holds guest writes from the checkpoint through destruction`, async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      const pull = f.workspace.pull;
      f.workspace.pull = async (...args) => {
        await pull(...args);
        assert.throws(
          () => f.guest.set("/workspace/racing.txt", "late"),
          /paused.*saving/,
        );
      };
      f.beforeDestroy(() => {
        assert.equal(f.writesBlocked(), true);
        assert.throws(
          () => f.guest.set("/workspace/racing.txt", "late"),
          /paused.*saving/,
        );
      });
      assert.equal(await f.computer.discardHostedRuntime(f.grant, "one"), true);
      assert.equal(f.writesBlocked(), false);
      assert.equal(
        await f.durable.fs.readFile("/workspace/draft.txt", "utf8"),
        "unsaved terminal edit",
      );
      assert.equal(f.guest.has("/workspace/racing.txt"), false);
    });

    test(`${backing} owner Restart refuses when its write barrier is lost after the snapshot`, async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      let barrier;
      const blockWrites = f.workspace.blockWrites;
      f.workspace.blockWrites = async (...args) => {
        barrier = await blockWrites(...args);
        return barrier;
      };
      const pull = f.workspace.pull;
      f.workspace.pull = async (...args) => {
        await pull(...args);
        barrier[Symbol.dispose]();
      };
      const result = await f.computer.restartHostedComputer(f.grant, "one");
      assert.equal(result.error, "save_failed");
      assert.match(result.message, /connection closed/);
      assert.equal(f.running(), true);
      assert.equal(f.events.includes("destroy"), false);
      assert.equal(f.writesBlocked(), false);
    });
  }

  for (const stage of ["push", "pull"]) {
    test(`${backing} owner Restart times out a hung ${stage} save and releases its reconnect lease`, async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      const entered = Promise.withResolvers();
      const hung = Promise.withResolvers();
      t.after(() => hung.resolve());
      f.workspace[stage] = async () => {
        f.events.push(stage);
        entered.resolve();
        await hung.promise;
      };
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let result;
      const restarting = f.computer
        .restartHostedComputer(f.grant, "one")
        .then((value) => {
          result = value;
        });
      await entered.promise;
      t.mock.timers.tick(30_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(result?.error, "save_failed");
      assert.match(
        result.message,
        /Restart cancelled: saving files made no progress for 30s/,
      );
      assert.equal(f.running(), true);
      assert.equal(f.writesBlocked(), false);
      assert.equal(f.events.includes("destroy"), false);
      const route =
        backing === "platform-container"
          ? { kind: "platform-container" }
          : { kind: "on-box-vm", hostId: "box" };
      await f.computer.hostedContainerHost(route).start({}, false);
      assert.equal(f.events.includes("admitted-start"), true);
      hung.resolve();
      await restarting;
      await new Promise((resolve) => setImmediate(resolve));
      if (stage === "push") assert.equal(f.events.includes("pull"), false);
      assert.equal(f.events.includes("destroy"), false);
    });
  }

  test(`${backing} owner Restart refuses a checkpoint completed after a delayed deadline timer`, async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const f = restartFixture(t);
    await f.markUnresponsive();
    const pull = f.workspace.pull;
    f.workspace.pull = async (...args) => {
      await pull(...args);
      now += 30_001;
    };
    await assert.rejects(
      f.computer.discardHostedRuntime(f.grant, "one"),
      /Restart cancelled: saving files made no progress for 30s/,
    );
    assert.equal(f.writesBlocked(), false);
    assert.equal(f.events.includes("destroy"), false);
    assert.equal(f.running(), true);
  });

  if (backing === "platform-container")
    test(`${backing} owner Restart releases a write barrier that arrives after its deadline`, async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      const entered = Promise.withResolvers();
      const late = Promise.withResolvers();
      const blockWrites = f.workspace.blockWrites;
      f.workspace.blockWrites = async (...args) => {
        entered.resolve();
        await late.promise;
        return blockWrites(...args);
      };
      t.after(() => late.resolve());
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let result;
      const restarting = f.computer
        .restartHostedComputer(f.grant, "one")
        .then((value) => {
          result = value;
        });
      await entered.promise;
      t.mock.timers.tick(30_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(result?.error, "save_failed");
      late.resolve();
      await restarting;
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.writesBlocked(), false);
      assert.equal(f.events.includes("pull"), false);
      assert.equal(f.events.includes("destroy"), false);
      f.guest.set("/workspace/after-timeout", "kept");
      assert.equal(f.running(), true);
    });

  if (backing === "on-box-vm")
    test("a VM Restart that would lose files names them and waits for exactly that answer", async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      const disk = { paths: ["/workspace/disk.img"], total: 1 };
      f.leaveUnsaved(disk);
      const refused = await f.computer.restartHostedComputer(f.grant, "one");
      assert.equal(refused.error, "unsaved_files");
      assert.deepEqual(refused.unsavedFiles, disk);
      assert.doesNotMatch(refused.message, /disk\.img/u);
      const { fleetResponse } =
        await import("../../src/standalone/computer-fleet.ts");
      assert.equal(fleetResponse(refused).status, 409);
      assert.equal(f.running(), true);
      assert.equal(f.events.includes("destroy"), false);

      // The list grew after the person read it, so they are asked again.
      const both = {
        paths: ["/workspace/db.raw", "/workspace/disk.img"],
        total: 2,
      };
      f.leaveUnsaved(both);
      const again = await f.computer.restartHostedComputer(f.grant, "one", {
        losingFiles: refused.confirmation,
      });
      assert.equal(again.error, "unsaved_files");
      assert.deepEqual(again.unsavedFiles, both);
      assert.equal(f.running(), true);

      // A key's Restart in between asks nobody, so the person's question stays.
      const unattended = await f.computer.restartHostedComputer(
        f.grant,
        "one",
        { unanswerable: true },
      );
      assert.equal(unattended.error, "unsaved_files");
      // It changes again: now the newest list goes together with anything else.
      assert.equal(refused.repeated, false);
      assert.equal(again.repeated, true);
      f.leaveUnsaved(disk);
      f.events.length = 0;
      assert.equal(
        await f.computer.discardHostedRuntime(f.grant, "one", {
          losingFiles: again.confirmation,
          losingOthers: true,
        }),
        true,
      );
      assert.deepEqual(f.events, [...saves, "destroy", "close"]);
      assert.match(
        f.recoveryAfterWake(),
        /could not be saved .*\/workspace\/disk\.img/u,
      );
    });

  if (backing === "on-box-vm")
    test("a VM's second save takes what the guest wrote during the first", async (t) => {
      const f = restartFixture(t);
      await f.markUnresponsive();
      const pull = f.workspace.pull;
      let written = false;
      f.workspace.pull = async (...args) => {
        await pull(...args);
        if (!written) f.guest.set("/workspace/racing.txt", "typed meanwhile");
        written = true;
      };
      assert.equal(await f.computer.discardHostedRuntime(f.grant, "one"), true);
      assert.equal(
        await f.durable.fs.readFile("/workspace/racing.txt", "utf8"),
        "typed meanwhile",
      );
    });

  test(`${backing} owner may give up unsaved changes only after Restart could not save them`, async (t) => {
    const saved = Date.parse("2026-12-22T08:00:00Z");
    const f = restartFixture(t, "pull");
    f.recordSave(saved);
    await f.markUnresponsive();
    const giveUp = (runtimeId = "one", grant = f.grant) =>
      f.computer.discardHostedRuntime(grant, runtimeId, {
        withoutSaving: true,
      });
    assert.equal(await giveUp(), false, "nothing was refused yet");
    const refused = await f.computer.restartHostedComputer(f.grant, "one");
    assert.equal(refused.error, "save_failed");
    assert.equal(refused.lastSavedAt, saved);
    assert.equal(await giveUp("two"), false, "another runtime");
    await assert.rejects(giveUp("one", { ...f.grant, expiresAt: 0 }), {
      name: "FleetGrantRefused",
    });
    assert.equal(f.running(), true);
    f.events.length = 0;
    assert.equal(await giveUp(), true);
    assert.deepEqual(f.events, ["destroy", "close"]);
    // The person chose this; the next wake is no crash.
    if (backing === "on-box-vm") assert.equal(f.recoveryAfterWake(), undefined);
  });

  for (const failure of ["push", "pull"]) {
    test(`${backing} owner Restart keeps the runtime when ${failure} fails and names the cause`, async (t) => {
      const f = restartFixture(t, failure);
      await f.markUnresponsive();
      const result = await f.computer.restartHostedComputer(f.grant, "one");
      assert.equal(result.error, "save_failed");
      const { fleetResponse } =
        await import("../../src/standalone/computer-fleet.ts");
      const response = fleetResponse(result);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), result);
      assert.match(result.message, /Restart cancelled/);
      assert.match(
        result.message,
        failure === "push" ? /push timed out/ : /storage is full/,
      );
      assert.equal(f.running(), true);
      assert.equal(
        f.guest.get("/workspace/draft.txt"),
        "unsaved terminal edit",
      );
      assert.equal(f.events.includes("destroy"), false);
      assert.equal(f.events.includes("close"), false);
    });
  }

  test(`${backing} owner Restart refuses a replacement before saving`, async (t) => {
    const f = restartFixture(t);
    await f.markUnresponsive();
    await f.replace();
    assert.equal(await f.computer.discardHostedRuntime(f.grant, "one"), false);
    assert.deepEqual(f.events, []);
    assert.equal(f.running(), true);
  });

  test(`${backing} concurrent owner Restarts destroy the confirmed runtime once`, async (t) => {
    const f = restartFixture(t);
    await f.markUnresponsive();
    const results = await Promise.all([
      f.computer.discardHostedRuntime(f.grant, "one"),
      f.computer.discardHostedRuntime(f.grant, "one"),
    ]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal(f.events.filter((event) => event === "destroy").length, 1);
    assert.equal(
      await f.durable.fs.readFile("/workspace/draft.txt", "utf8"),
      "unsaved terminal edit",
    );
  });

  test(`${backing} owner Restart cannot stop a replacement during the save`, async (t) => {
    const f = restartFixture(t);
    await f.markUnresponsive();
    const pull = f.workspace.pull;
    f.workspace.pull = async (...args) => {
      await pull(...args);
      await f.replace();
    };
    assert.equal(await f.computer.discardHostedRuntime(f.grant, "one"), false);
    assert.deepEqual(f.events, ["push", "pull"]);
    assert.equal(f.running(), true);
  });

  test(`${backing} owner Restart rechecks authority after the Workspace save`, async (t) => {
    const f = restartFixture(t);
    await f.markUnresponsive();
    const pull = f.workspace.pull;
    f.workspace.pull = async (...args) => {
      await pull(...args);
      f.grant.expiresAt = 0;
    };
    await assert.rejects(f.computer.discardHostedRuntime(f.grant, "one"), {
      name: "FleetGrantRefused",
    });
    assert.equal(f.running(), true);
    assert.equal(f.guest.get("/workspace/draft.txt"), "unsaved terminal edit");
    assert.deepEqual(f.events, ["push", "pull"]);
  });
}

test("Home instructions name native Computer failures before the RPC boundary", async (t) => {
  const {
    ComputerBackendUnavailableError,
    OnBoxVmTimeoutError,
    OnBoxVmUnavailableError,
  } = await import("@fungi.computer/computer");
  const { ComputerFileWriteError } =
    await import("@fungi.computer/computer-contract");
  const { AppFailureCodec } = await import("@fungi.computer/agar/failure");
  for (const [cause, match] of [
    [
      new ComputerBackendUnavailableError("no_backend"),
      /Computer is not ready.*waking/,
    ],
    [
      new OnBoxVmTimeoutError({ operation: "start", timeoutMs: 60_000 }),
      /timed out/,
    ],
    [
      new OnBoxVmUnavailableError("start", 503, "private fixture diagnostic"),
      /Computer is unavailable/,
    ],
    [new ComputerFileWriteError("storage_full"), /storage is full/],
    [new ComputerFileWriteError("read_only"), /read-only/],
  ]) {
    await t.test(cause.name, async () => {
      class FailedHome extends ComputerDO {
        async readFileAfterAcceptance() {
          throw cause;
        }
        async replaceFileIfUnchangedAfterAcceptance() {
          throw cause;
        }
      }
      const database = new DatabaseSync(":memory:");
      try {
        const native = new FailedHome(
          { id: { name: "home" }, storage: fromNodeSqlite(database) },
          {},
        );
        const file = standaloneHomeInstructionsFile(native, "home", "owner");
        for (const [operationName, operation] of [
          ["read", () => file.read()],
          ["save", () => file.replace("old", "new")],
        ]) {
          await assert.rejects(operation, (error) => {
            // Workers RPC retains only the message; decode exactly that hop.
            const wire = AppFailureCodec.fromRpcError(new Error(error.message));
            assert.ok(wire, "known Home failure must survive message-only RPC");
            const shown = AppFailureCodec.toAppError(wire);
            assert.match(shown.message, match);
            if (
              operationName === "save" &&
              (cause instanceof OnBoxVmTimeoutError ||
                cause instanceof OnBoxVmUnavailableError)
            )
              assert.equal(
                wire.retryable,
                false,
                "an unconfirmed save must not invite a blind retry",
              );
            console.log("Home Computer: " + shown.message);
            return true;
          });
        }
        await assert.rejects(
          native.fileRead({}, "/workspace/another.txt"),
          (error) => error === cause,
        );
      } finally {
        database.close();
      }
    });
  }
});

// Builds run on the configured Computer, so that is the one the limit names.
for (const [limit, admitted] of [
  ["selected", false],
  ["configured", true],
]) {
  test(`"Run commands" limited to the ${limit} Computer ${admitted ? "allows" : "refuses"} an App build from another selection`, async (t) => {
    const { env } = fixture();
    let builds = 0;
    class Builds extends StandaloneInstance {
      bindings = {
        ...standaloneBindings,
        APPS: {
          ...standaloneBindings.APPS,
          dispatch: () => {
            builds += 1;
            return { status: 200, body: null };
          },
        },
      };
    }
    const elsewhere = "selected-computer";
    const { run } = await instanceBinding(
      t,
      env,
      ["list"],
      undefined,
      [{ name: "APPS", operations: ["build"] }],
      undefined,
      undefined,
      false,
      {
        Instance: Builds,
        commandComputers: [
          limit === "selected" ? elsewhere : env.OYSTER_COMPUTER_ID,
        ],
      },
    );
    let refusal = null;
    const response = await run(
      async (_computer, { APPS }) => {
        refusal = await refusedCode(
          APPS.build({
            appId: "app_notes",
            sourceRevision: `git:${"a".repeat(40)}`,
          }),
        );
        return null;
      },
      {
        scope: { kind: "standalone", tenant: "default" },
        computerId: elsewhere,
        actor: { kind: "member", memberId: "owner" },
        idempotencyKey: "app-build-limit",
      },
    );
    assert.equal(response.status, 200);
    assert.equal(refusal, admitted ? null : "binding_not_granted");
    assert.equal(builds, admitted ? 1 : 0);
  });
}

test("a role change keeps a member's App on its open shell", async () => {
  const shellOwner = async (principal, installationId) => {
    const { env } = fixture();
    let grant;
    const stub = env.COMPUTER.getByName;
    env.COMPUTER.getByName = (id) => ({
      ...stub(id),
      fetch: async (request) => {
        grant = JSON.parse(request.headers.get("X-Oyster-Computer-Grant"));
        return new globalThis.Response("native upgrade");
      },
    });
    const routes = serveCapability(
      standaloneComputerCapabilities(
        env,
        standaloneWorkspace(env, keysLiveOf(env)),
        scopeOf(env),
      )[0].routes,
      { liveKey: keysLiveOf(env), appToolPolicy: () => null },
    );
    await routes.request(
      "/terminal?session=one&cols=80&rows=24",
      { headers: { Upgrade: "websocket" } },
      {
        ...admitted(principal),
        installation: { installationId, status: "enabled" },
      },
    );
    return grant.terminalOwner;
  };
  const member = { actor: { kind: "member", memberId: "caller" } };
  const before = await shellOwner({ ...member, role: "owner" }, "shed");
  assert.equal(
    await shellOwner({ ...member, role: "owner", soleMember: true }, "shed"),
    before,
  );
  assert.notEqual(
    await shellOwner({ ...member, role: "owner" }, "other-app"),
    before,
  );
});
