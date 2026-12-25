import assert from "node:assert/strict";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import process from "node:process";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Cli } from "@fungi.computer/lantern";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";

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
const { StandaloneTenants, standaloneTenancy } =
  await import("../../src/standalone/tenancy.ts");
const { OysterRegistry } = await import("../../src/standalone/worker.ts");
const { tenantScope, defaultTenant } = await import("../../src/tenant.ts");
const { standaloneComputerCapabilities } =
  await import("../../src/standalone/computer.ts");
const { standaloneComputerFleetRoutes } =
  await import("../../src/standalone/computer-fleet.ts");
const { serveHost } = await import("../../src/authorization.ts");
const { standaloneAgentComputerRoutes } =
  await import("../../src/standalone/agent-computers.ts");
const { stopComputers } =
  await import("../../src/standalone/stop-computers-cli.ts");
hooks.deregister();

// A local trial runs its folder as the Computer "workspace". The fleet never
// created it, so the registry reports it from configuration, never from a row.

function state(database) {
  const storage = fromNodeSqlite(database);
  storage.sql.exec(
    "CREATE TABLE fixture_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  return {
    id: { name: "registry" },
    storage: {
      ...storage,
      transaction: async (body) => body(),
      deleteAlarm: async () => undefined,
      getAlarm: async () => null,
      setAlarm: () => Promise.resolve(),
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

async function trial(backend, attachedBackends, computers) {
  const tenants = new StandaloneTenants(state(new DatabaseSync(":memory:")));
  const registryDatabase = new DatabaseSync(":memory:");
  const env = {
    OYSTER_ORIGIN: "https://trial.test",
    OYSTER_OWNER_KEY: ["trial", "fixture", "owner", "key"]
      .join("-")
      .padEnd(40, "k"),
    OYSTER_COMPUTER_ID: "workspace",
    OYSTER_OWNER_NAME: "owner",
    TENANTS: { getByName: () => tenants },
    COMPUTER: {
      getByName: (id) => ({
        initializeFleetBackings: () => Promise.resolve(),
        stopHostedComputer: () => Promise.resolve(computers.stop(id)),
        readHostedComputerState: () =>
          Promise.resolve({ state: computers?.states.get(id) ?? "running" }),
        readBackends: () =>
          Promise.resolve(
            attachedBackends ?? [
              {
                id: "local-abcdefghijklmnop",
                kind: "local",
                status: "online",
                queuePosition: null,
                hostId: null,
                hostLabel: "Laptop",
                folderLabel: "Code",
                detachable: true,
              },
            ],
          ),
      }),
    },
  };
  if (backend !== undefined) env.OYSTER_COMPUTER_BACKEND = backend;
  const owner = await (await standaloneTenancy(env)).owner();
  const registry = new OysterRegistry(state(registryDatabase), env);
  env.REGISTRY = { getByName: () => registry };
  const fleet = (request) =>
    registry.computerFleet(owner.actor.memberId, request);
  return {
    fleet,
    registry,
    instrument: serveHost(
      standaloneComputerCapabilities(
        env,
        { computerId: "workspace" },
        tenantScope(defaultTenant, env.OYSTER_ORIGIN),
      )[0].routes,
      () => Promise.resolve({ kind: "admitted", principal: owner }),
      { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
    ),
    /** The owner's own HTTP routes, as Settings reaches them. */
    routes: serveHost(
      standaloneComputerFleetRoutes(() => registry),
      () => Promise.resolve({ kind: "admitted", principal: owner }),
      { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
    ),
    fleetRows: () =>
      registryDatabase
        .prepare("SELECT COUNT(*) AS count FROM hub_team_computers")
        .get().count,
  };
}

const workspace = {
  computerId: "workspace",
  name: "workspace",
  size: "default",
  createdAt: 0,
  updatedAt: 0,
};

test("App context names come from the configured Computer or its fleet entry", async () => {
  for (const backend of ["local", undefined]) {
    const { registry, fleet } = await trial(backend);
    const choices = await fleet({
      operation: "choices",
      page: { limit: 10, offset: 0 },
    });
    assert.equal(registry.computerName("workspace"), choices.computers[0].name);
    assert.equal(registry.computerName("not-in-this-fleet"), null);
    const created = await fleet({
      operation: "create",
      request: {
        name: "Workshop",
        size: "default",
        requestId: "named-computer",
      },
    });
    assert.equal(registry.computerName(created.computerId), "Workshop");
    assert.notEqual(created.computerId, "Workshop");
    // The captured selection, not whichever Computer is now the default.
    await fleet({ operation: "select", computerId: created.computerId });
    assert.equal(registry.computerName("workspace"), choices.computers[0].name);
    assert.equal(
      registry.computerName(await registry.selectedComputer()),
      "Workshop",
    );
  }
});
const everything = { limit: 100, offset: 0 };

test("a local trial lists its configured Computer in Settings", async () => {
  const { fleet } = await trial("local");
  assert.deepEqual(await fleet({ operation: "list", page: everything }), {
    computers: [workspace],
    nextOffset: null,
  });
});

test("a local trial reads its Computer by id with the facts the list gives", async () => {
  const { fleet } = await trial("local");
  assert.deepEqual(
    await fleet({ operation: "read", computerId: "workspace" }),
    workspace,
  );
});

test("the list and the picker's choices name the same Computer", async () => {
  const { fleet } = await trial("local");
  const listed = await fleet({ operation: "list", page: everything });
  const chosen = await fleet({ operation: "choices", page: everything });
  assert.deepEqual(
    listed.computers.map(({ computerId, name }) => ({ computerId, name })),
    chosen.computers,
  );
});

test("a local trial's Computer can be selected, and the default then reads back", async () => {
  const { fleet, registry } = await trial("local");
  assert.deepEqual(
    await fleet({ operation: "select", computerId: "workspace" }),
    workspace,
  );
  assert.equal(await registry.selectedComputer(), "workspace");
});

test("reporting the configured Computer never writes a fleet row", async () => {
  const { fleet, fleetRows } = await trial("local");
  await fleet({ operation: "list", page: everything });
  await fleet({ operation: "read", computerId: "workspace" });
  await fleet({ operation: "select", computerId: "workspace" });
  assert.equal(fleetRows(), 0);
});

test("the configured Computer pages first, then the Computers the owner created", async () => {
  const { fleet } = await trial("local");
  const created = await fleet({
    operation: "create",
    request: { name: "second", requestId: "second" },
  });
  assert.equal(created.size, "default");
  assert.equal(
    (await fleet({ operation: "read", computerId: created.computerId })).size,
    "default",
  );
  assert.deepEqual(
    await fleet({ operation: "list", page: { limit: 1, offset: 0 } }),
    { computers: [workspace], nextOffset: 1 },
  );
  assert.deepEqual(
    await fleet({ operation: "list", page: { limit: 1, offset: 1 } }),
    { computers: [created], nextOffset: null },
  );
});

test("a hosted fleet's inventory stays the Computers it created", async () => {
  const { fleet } = await trial(undefined);
  assert.deepEqual(await fleet({ operation: "list", page: everything }), {
    computers: [],
    nextOffset: null,
  });
  assert.equal(
    await fleet({ operation: "read", computerId: "workspace" }),
    null,
  );
});

test("a caller that is not the owner is refused the configured Computer", async () => {
  const { registry } = await trial("local");
  assert.deepEqual(
    await registry.computerFleet("someone-else", {
      operation: "list",
      page: everything,
    }),
    { error: "owner_required" },
  );
});

test("a local trial's Computer reports both Settings switches as unavailable, not as a failed check", async () => {
  const { fleet } = await trial("local");
  for (const [read, set] of [
    ["read-internet-access", "set-internet-access"],
    ["read-keep-awake", "set-keep-awake"],
  ]) {
    assert.deepEqual(
      await fleet({ operation: read, computerId: "workspace" }),
      { error: "unavailable" },
    );
    assert.deepEqual(
      await fleet({ operation: set, computerId: "workspace", enabled: false }),
      { error: "unavailable" },
    );
  }
});

test("the unavailable switch reaches Settings as a typed 409", async () => {
  const { routes } = await trial("local");
  for (const path of ["internet-access", "keep-awake"]) {
    const response = await routes.request(`/api/computers/workspace/${path}`);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "unavailable" });
  }
});

test("a hosted fleet still finds no switches for the configured Computer", async () => {
  const { fleet } = await trial(undefined);
  assert.equal(
    await fleet({ operation: "read-keep-awake", computerId: "workspace" }),
    null,
  );
  assert.equal(
    await fleet({ operation: "read-internet-access", computerId: "workspace" }),
    null,
  );
  assert.equal(
    await fleet({
      operation: "set-internet-access",
      computerId: "workspace",
      enabled: false,
    }),
    null,
  );
});

test("every view of the configured Computer agrees on one identity", async () => {
  const { fleet, registry } = await trial("local");
  assert.equal(registry.ownsComputer("workspace"), true);
  assert.equal(registry.ownsComputer("other"), false);
  assert.equal(await registry.selectedComputer(), "workspace");
  const chosen = await fleet({ operation: "choices", page: everything });
  assert.deepEqual(chosen.computers, [
    { computerId: "workspace", name: "workspace" },
  ]);
});

test("Agent Computer attachments refuse App-mediated owners before reaching the directory", async () => {
  const commands = [];
  const control = async (...command) => {
    commands.push(command);
    return { kind: "refused", error: "not_found" };
  };
  const app = serveHost(
    standaloneAgentComputerRoutes({
      attach: control,
      detach: control,
      read: control,
    }),
    () =>
      Promise.resolve({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
    { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
  );
  for (const operation of ["attach", "detach", "read"]) {
    const body =
      operation === "read"
        ? { agentId: "agent_a" }
        : {
            agentId: "agent_a",
            computerId: "computer_a",
            attachmentId: "home",
            requestId: "request_a",
          };
    const response = await app.request(
      `https://oyster.test/api/agents/agent_a/computers/${operation}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Oyster-Installation": "notes",
        },
        body: JSON.stringify(body),
      },
    );
    assert.equal(response.status, 403, operation);
  }
  assert.deepEqual(commands, [], "no Agent or Computer directory command ran");
  const direct = await app.request(
    "https://oyster.test/api/agents/agent_a/computers/attach",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agentId: "agent_a",
        computerId: "computer_a",
        attachmentId: "home",
        requestId: "request_a",
      }),
    },
  );
  assert.equal(direct.status, 404);
  assert.equal(commands.length, 1, "the direct owner reaches the directory");
});

test("the App instrument reads native local facts and explicitly unmetered usage", async () => {
  const { instrument } = await trial("local");
  const read = await instrument.request("/instrument");
  assert.equal(read.status, 200);
  const snapshot = await read.json();
  assert.equal(snapshot.computerId, "workspace");
  assert.equal(snapshot.size, null);
  assert.equal(snapshot.internet, null);
  assert.deepEqual(snapshot.rates, [{ kind: "local", hourlyCoefficient: 0 }]);
  const usage = await instrument.request("/instrument/usage");
  assert.equal(usage.status, 200);
  assert.deepEqual(await usage.json(), { kind: "unmetered" });
});

test("New Computer is its own App permission, never a side effect of running commands", () => {
  const slots = standaloneComputerCapabilities(
    { OYSTER_COMPUTER_ID: "workspace" },
    { computerId: "workspace" },
    tenantScope(defaultTenant, "https://trial.test"),
  );
  const created = slots.filter((slot) => slot.id === "computer.fleet.create");
  assert.equal(created.length, 1);
  assert.equal(created[0].permission, "computer.create");
  const grants = new Map();
  for (const slot of slots)
    for (const method of Object.keys(slot.methods))
      grants.set(`${slot.id}:${method}`, slot.permission);
  const running = [...grants]
    .filter(([, permission]) => permission === "computer.execute")
    .map(([method]) => method);
  assert.ok(running.includes("computer.instrument.control:start"));
  assert.ok(running.includes("computer.instrument.control:stop"));
  assert.ok(running.includes("computer.terminal:open"));
  // Turning the internet on and detaching a machine never follow from it.
  assert.deepEqual(
    [...grants]
      .filter(([, permission]) => permission !== "computer.execute")
      .sort(),
    [
      ["computer.fleet.create:create", "computer.create"],
      ["computer.fleet.create:offers", "computer.create"],
      ["computer.instrument.control:detachLocal", "computer.manage"],
      ["computer.instrument.control:setInternetAccess", "computer.manage"],
    ],
  );
});

test("the App's New Computer lists unbilled sizes and creates through the owner's fleet", async () => {
  const { instrument, fleet } = await trial("local");
  const offers = await instrument.request("/fleet/offers");
  assert.equal(offers.status, 200);
  assert.deepEqual(await offers.json(), [
    { id: "small", hourlyUsd: null },
    { id: "default", hourlyUsd: null },
    { id: "large", hourlyUsd: null },
  ]);
  const created = await instrument.request("/fleet/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "field-notes",
      size: "large",
      internet: true,
      requestId: "request-1",
    }),
  });
  assert.equal(created.status, 200);
  const outcome = await created.json();
  assert.equal(outcome.kind, "created");
  assert.equal(outcome.computer.name, "field-notes");
  assert.equal(outcome.computer.size, "large");
  const listed = await fleet({
    operation: "read",
    computerId: outcome.computer.computerId,
  });
  assert.equal(listed.name, "field-notes");
  const taken = await instrument.request("/fleet/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "field-notes",
      size: "small",
      internet: true,
      requestId: "request-2",
    }),
  });
  assert.deepEqual(await taken.json(), {
    kind: "refused",
    cause: "name_taken",
    message: "A Computer with that name already exists.",
  });
});

test("the App instrument follows the first hosted backend rather than a fallback VM", async () => {
  const hosted = {
    id: "primary",
    kind: "platform-container",
    status: "ready",
    queuePosition: null,
    hostId: "host_one",
    hostLabel: "Own host",
    folderLabel: null,
    detachable: false,
  };
  const { instrument } = await trial("local", [
    hosted,
    { ...hosted, id: "fallback", kind: "on-box-vm" },
  ]);
  const response = await instrument.request("/instrument");
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  assert.deepEqual(snapshot.size, {
    id: "standard-4",
    vcpus: 4,
    memoryGib: 12,
  });
  assert.deepEqual(snapshot.rates, [
    { kind: "platform-container", hourlyCoefficient: 0 },
    { kind: "on-box-vm", hourlyCoefficient: 0 },
  ]);
});

test("invalid detail query is a 400 at the owner's Oyster HTTP boundary", async () => {
  const { routes } = await trial();
  for (const reason of ["", "false", "yes"]) {
    const response = await routes.fetch(
      new globalThis.Request(
        "https://trial.test/api/computers/workspace/state?reason=" + reason,
      ),
    );
    assert.equal(response.status, 400);
  }
});

test("owner Restart requires explicit confirmation with the startup-file loss warning", async (t) => {
  const { registry, routes } = await trial();
  const calls = t.mock.method(registry, "computerFleet", async () => ({
    state: "running",
  }));
  for (const confirmation of [{}, { confirmUnsavedFileLoss: false }]) {
    const response = await routes.fetch(
      new globalThis.Request(
        "https://trial.test/api/computers/workspace/start",
        {
          method: "POST",
          headers: {
            Origin: "https://trial.test",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            operation: "restart",
            runtimeId: "confirmed-generation",
            ...confirmation,
          }),
        },
      ),
    );
    assert.equal(response.status, 409);
    assert.equal(calls.mock.callCount(), 0);
    assert.match(
      (await response.json()).message,
      /files written while it was starting will be lost/i,
    );
  }
  const confirmed = await routes.fetch(
    new globalThis.Request("https://trial.test/api/computers/workspace/start", {
      method: "POST",
      headers: {
        Origin: "https://trial.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operation: "restart",
        runtimeId: "confirmed-generation",
        confirmUnsavedFileLoss: true,
      }),
    }),
  );
  assert.equal(confirmed.status, 200);
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(calls.mock.calls[0].arguments[1], {
    operation: "restart",
    computerId: "workspace",
    runtimeId: "confirmed-generation",
    confirmUnsavedFileLoss: true,
  });
  const givingUp = await routes.fetch(
    new globalThis.Request("https://trial.test/api/computers/workspace/start", {
      method: "POST",
      headers: {
        Origin: "https://trial.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operation: "restart",
        runtimeId: "confirmed-generation",
        confirmUnsavedFileLoss: true,
        withoutSaving: true,
      }),
    }),
  );
  assert.equal(givingUp.status, 200);
  assert.equal(calls.mock.calls[1].arguments[1].withoutSaving, true);
  const losing = await routes.fetch(
    new globalThis.Request("https://trial.test/api/computers/workspace/start", {
      method: "POST",
      headers: {
        Origin: "https://trial.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operation: "restart",
        runtimeId: "confirmed-generation",
        confirmUnsavedFileLoss: true,
        losingFiles: "list-one",
      }),
    }),
  );
  assert.equal(losing.status, 200);
  assert.equal(calls.mock.calls[2].arguments[1].losingFiles, "list-one");

  // An answered Stop loses files too, so another site can never send one.
  const stop = (query, origin) =>
    routes.fetch(
      new globalThis.Request(
        `https://trial.test/api/computers/workspace/stop${query}`,
        { method: "POST", headers: origin === null ? {} : { Origin: origin } },
      ),
    );
  const answered = "?runtimeId=one&losingFiles=list-one&losingOthers=true";
  for (const origin of [null, "https://elsewhere.test"])
    assert.equal((await stop(answered, origin)).status, 403);
  assert.equal(calls.mock.callCount(), 3);
  await stop(answered, "https://trial.test");
  assert.deepEqual(calls.mock.calls[3].arguments[1], {
    operation: "stop",
    computerId: "workspace",
    agreed: { runtimeId: "one", losingFiles: "list-one", losingOthers: true },
  });
  // Half an answer is none: Stop asks again.
  await stop("?losingFiles=list-one&losingOthers=true", "https://trial.test");
  assert.equal(calls.mock.calls[4].arguments[1].agreed, undefined);
});

test("the real Oyster state route matches a detail query and serves a runtime state", async () => {
  const { routes } = await trial();
  const response = await routes.fetch(
    new globalThis.Request(
      "https://trial.test/api/computers/workspace/state?reason=true",
    ),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { state: "running" });
});

/** Serve the real owner routes and run `oyster stop-computers` against them. */
async function stopEverything(routes) {
  const server = createServer(async (request, response) => {
    const answer = await routes.fetch(
      new globalThis.Request(`https://trial.test${request.url}`, {
        method: request.method,
      }),
    );
    response.writeHead(answer.status, { "Content-Type": "application/json" });
    response.end(await answer.text());
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const saved = { ...process.env };
  process.env.OYSTER_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.OYSTER_OWNER_KEY = "fixture";
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => {
    text += chunk;
  });
  try {
    await stopComputers(
      [],
      new Cli({ brand: "fungi", output, interactive: false }),
    );
    return { text };
  } catch (cause) {
    return { text, failure: cause.message };
  } finally {
    process.env = saved;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

test("stop-computers saves and stops the configured Computer and every created one that runs", async () => {
  const states = new Map();
  const stopped = [];
  const { fleet, routes } = await trial(undefined, undefined, {
    states,
    stop: (id) => {
      stopped.push(id);
      states.set(id, "sleeping");
      return { state: "sleeping" };
    },
  });
  const [running, asleep] = await Promise.all(
    ["running", "asleep"].map((name) =>
      fleet({ operation: "create", request: { name, requestId: name } }),
    ),
  );
  states.set(asleep.computerId, "sleeping");
  const first = await stopEverything(routes);
  assert.equal(first.failure, undefined);
  assert.deepEqual(stopped.sort(), ["workspace", running.computerId].sort());
  assert.match(
    first.text,
    /Saved and stopped 2 Computers\. You can deploy now/u,
  );
  assert.match((await stopEverything(routes)).text, /No Computer is running/u);
  assert.equal(stopped.length, 2);
});

test("stop-computers fails while a Computer still holds unsaved work, and says which", async () => {
  const { routes } = await trial(undefined, undefined, {
    states: new Map(),
    stop: () => ({ error: "save_failed", message: "Its disk is full" }),
  });
  const { failure, text } = await stopEverything(routes);
  assert.match(failure, /don't deploy yet\. workspace: Its disk is full/u);
  assert.doesNotMatch(text, /You can deploy/u);
});
