import { memoryRegistrySessions } from "../memory-owner-sessions.mjs";
import assert from "node:assert/strict";
import console from "node:console";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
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
const { StandaloneTenants, standaloneTenancy, standaloneTenancyForRequest } =
  await import("../../src/standalone/tenancy.ts");
const { createOysterGitWorker } = await import("../../src/workers-git.ts");
const standaloneWorker = await import("../../src/standalone/worker.ts");
const { AgentDirectory } = await import("../../src/standalone/agents.ts");
const { decodeDoorFailure } = await import("../../src/door-errors.ts");
const { admittedRegistry, durableObjectRegistry } =
  await import("@fungi.computer/oyster/tenancy/cloudflare");
hooks.deregister();

function fixture() {
  const database = new DatabaseSync(":memory:");
  const storage = fromNodeSqlite(database);
  let pending = Promise.resolve();
  const failures = [];
  storage.sql.exec(
    "CREATE TABLE fixture_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  const state = {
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
    blockConcurrencyWhile: (work) => {
      const result = pending.then(work);
      pending = result.catch((cause) => {
        failures.push(cause);
      });
      return result;
    },
  };
  return {
    owner: new StandaloneTenants(state),
    reopen: () => new StandaloneTenants(state),
    close: (expectedFailures = []) => {
      database.close();
      assert.equal(failures.length, expectedFailures.length);
      for (const [index, expected] of expectedFailures.entries()) {
        const cause = failures[index];
        assert.ok(cause instanceof Error);
        assert.match(cause.message, expected);
      }
    },
  };
}

function tenantStub(owner, onSeed) {
  return {
    seed: (seed) => {
      onSeed?.();
      return owner.seed(seed);
    },
    get: owner.get.bind(owner),
    byHandle: owner.byHandle.bind(owner),
    byDomain: owner.byDomain.bind(owner),
    status: owner.status.bind(owner),
    memberById: owner.memberById.bind(owner),
    membershipOf: owner.membershipOf.bind(owner),
    admission: owner.admission.bind(owner),
  };
}

const input = {
  origin: "https://bonsai.test",
  owner: { provider: "standalone-owner", subject: "configured-owner" },
};

test("a mismatched first request cannot seed, and the corrected origin can admit", async () => {
  const probe = fixture();
  let seedCalls = 0;
  const env = {
    OYSTER_ORIGIN: "https://oyster.shiit.app",
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-origin-owner-key-24-characters",
    TENANTS: {
      getByName: () =>
        tenantStub(probe.owner, () => {
          seedCalls += 1;
        }),
    },
    KEYS: { getByName: () => assert.fail("No credential lookup expected") },
  };
  const requestOrigin = "https://renamed-preview.levi-fe0.workers.dev";
  const request = new globalThis.Request(`${requestOrigin}/`);
  try {
    const worker = createOysterGitWorker({
      admit: async (_workerEnv, incoming) => {
        await standaloneTenancyForRequest(env, incoming);
        return null;
      },
      hostFor: () => assert.fail("A refused request must not select a host"),
    });
    const refused = await worker.fetch(request, env, {});
    assert.equal(refused.status, 404);
    assert.deepEqual(await refused.json(), {
      kind: "refused",
      code: "origin_mismatch",
      configuredOrigin: env.OYSTER_ORIGIN,
      requestOrigin,
      message: `Request origin ${requestOrigin} does not match configured OYSTER_ORIGIN ${env.OYSTER_ORIGIN}. Set OYSTER_ORIGIN to this Worker's URL.`,
    });
    assert.equal(seedCalls, 0);

    const corrected = {
      ...env,
      OYSTER_ORIGIN: requestOrigin,
    };
    const tenancy = await standaloneTenancyForRequest(corrected, request);
    assert.equal(seedCalls, 1);
    assert.ok(await tenancy.oyster.resolve(request));
  } finally {
    probe.close();
  }
});

test("another loopback name on the same port redirects to the canonical origin; anything else still refuses", async () => {
  const env = {
    OYSTER_ORIGIN: "http://127.0.0.1:8787",
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-origin-owner-key-24-characters",
    TENANTS: { getByName: () => assert.fail("No registry read expected") },
    KEYS: { getByName: () => assert.fail("No credential lookup expected") },
  };
  const refusal = (url) =>
    standaloneTenancyForRequest(env, new globalThis.Request(url)).then(
      () => assert.fail("The request must not be admitted"),
      (cause) => cause.getResponse(),
    );
  const alias = await refusal("http://localhost:8787/apps/x/?a=1");
  assert.equal(alias.status, 307);
  assert.equal(
    alias.headers.get("Location"),
    "http://127.0.0.1:8787/apps/x/?a=1",
  );
  for (const url of [
    "http://localhost:9999/login",
    "http://192.168.1.5:8787/login",
    "https://localhost:8787/login",
  ]) {
    const refused = await refusal(url);
    assert.equal(refused.status, 404, url);
    assert.equal((await refused.json()).code, "origin_mismatch");
  }
});

/** The one thing that repairs a changed address, and never deleting data. */
const originMessage = (configured) =>
  `This Oyster's data belongs to ${input.origin}, but OYSTER_ORIGIN is ${configured}. Nothing was changed or deleted. Set OYSTER_ORIGIN back to ${input.origin} and deploy again; everything is still there. An Oyster cannot move to another address yet.`;

test("putting the old address or owner name back opens the same Oyster again", async () => {
  const probe = fixture();
  try {
    const first = await probe.owner.seed(input);
    for (const changed of [
      { ...input, origin: "https://moved.test" },
      { ...input, owner: { ...input.owner, subject: "renamed" } },
    ]) {
      assert.equal((await probe.owner.seed(changed)).kind, "refused");
      assert.deepEqual(await probe.owner.seed(input), first);
    }
    const renamed = await standaloneWorker.default.fetch(
      new globalThis.Request(`${input.origin}/`),
      {
        OYSTER_ORIGIN: input.origin,
        OYSTER_OWNER_NAME: "renamed",
        OYSTER_OWNER_KEY: "standalone-renamed-owner-key-24-characters",
        TENANTS: { getByName: () => probe.owner },
      },
      {},
    );
    assert.equal(renamed.status, 409);
    const { message, recovery } = await renamed.json();
    assert.equal(recovery, "restore_owner_name");
    assert.match(message, /Set OYSTER_OWNER_NAME back/u);
    assert.doesNotMatch(message, /reset|delete this/u);
  } finally {
    probe.close();
  }
});

test("a changed seed returns a typed refusal with the existing-data recovery", async () => {
  const probe = fixture();
  await probe.owner.seed(input);
  try {
    const configured = {
      ...input,
      origin: "https://renamed-preview.test",
    };
    const result = await probe.owner.seed(configured);
    assert.deepEqual(result, {
      kind: "refused",
      code: "seed_configuration_changed",
      seededOrigin: input.origin,
      configuredOrigin: configured.origin,
      recovery: "restore_origin",
    });

    const changedEnv = {
      OYSTER_ORIGIN: configured.origin,
      OYSTER_OWNER_NAME: input.owner.subject,
      OYSTER_OWNER_KEY: "standalone-changed-owner-key-24-characters",
      TENANTS: { getByName: () => probe.owner },
      KEYS: { getByName: () => assert.fail("No credential lookup expected") },
    };
    const refused = await standaloneWorker.default.fetch(
      new globalThis.Request(`${configured.origin}/`),
      changedEnv,
      {},
    );
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), {
      kind: "refused",
      code: "seed_configuration_changed",
      seededOrigin: input.origin,
      configuredOrigin: configured.origin,
      recovery: "restore_origin",
      message: originMessage(configured.origin),
    });
  } finally {
    probe.close();
  }
});

test("concurrent seed refusals give each real Worker request a readable response", async () => {
  const probe = fixture();
  await probe.owner.seed(input);
  const origin = "https://renamed-preview.test";
  const env = {
    OYSTER_ORIGIN: origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-concurrent-owner-key-24-characters",
    TENANTS: { getByName: () => probe.owner },
    KEYS: { getByName: () => assert.fail("No credential lookup expected") },
  };
  try {
    const responses = await Promise.all(
      ["/", "/mcp"].map((path) =>
        standaloneWorker.default.fetch(
          new globalThis.Request(`${origin}${path}`),
          env,
          {},
        ),
      ),
    );
    assert.deepEqual(
      responses.map((response) => response.status),
      [409, 409],
    );
    const [firstBody, secondBody] = await Promise.all(
      responses.map((response) => response.text()),
    );
    assert.equal(firstBody, secondBody);
    assert.deepEqual(JSON.parse(firstBody), {
      kind: "refused",
      code: "seed_configuration_changed",
      seededOrigin: input.origin,
      configuredOrigin: origin,
      recovery: "restore_origin",
      message: originMessage(origin),
    });
  } finally {
    probe.close();
  }
});

test("mesh connect preserves the typed seed refusal as readable recovery JSON", async () => {
  const probe = fixture();
  await probe.owner.seed(input);
  const origin = "https://renamed-preview.test";
  const env = {
    OYSTER_ORIGIN: origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-mesh-owner-key-24-characters", //gitleaks:allow
    TENANTS: { getByName: () => probe.owner },
  };
  try {
    const response = await standaloneWorker.default.fetch(
      new globalThis.Request(
        `${origin}/api/teams/agents/local/mesh/example/connect`,
      ),
      env,
      {},
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      kind: "refused",
      code: "seed_configuration_changed",
      seededOrigin: input.origin,
      configuredOrigin: origin,
      recovery: "restore_origin",
      message: originMessage(origin),
    });
  } finally {
    probe.close();
  }
});

test("preview-only requests reach the fence before invalid owner scope construction", async () => {
  const previewOrigin = "https://oyster-preview.test";
  const response = await standaloneWorker.default.fetch(
    new globalThis.Request(`${previewOrigin}/login`),
    {
      OYSTER_ORIGIN: "not an origin",
      OYSTER_PREVIEW_ORIGIN: previewOrigin,
    },
    {},
  );
  assert.equal(response.status, 404);
});

test("preview-only requests fence webhook paths before tenancy seeding", async () => {
  const probe = fixture();
  await probe.owner.seed(input);
  let seedCalls = 0;
  const origin = "https://oyster-preview.test";
  const env = {
    OYSTER_ORIGIN: origin,
    OYSTER_PREVIEW_ORIGIN: origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-webhook-owner-key-24-characters",
    TENANTS: {
      getByName: () =>
        tenantStub(probe.owner, () => {
          seedCalls += 1;
        }),
    },
  };
  try {
    const response = await standaloneWorker.default.fetch(
      new globalThis.Request(
        `${origin}/api/installations/example/workflows/webhooks/binding`,
      ),
      env,
      {},
    );
    assert.equal(response.status, 404);
    assert.equal(seedCalls, 0);
  } finally {
    probe.close();
  }
});

test("a configured custom domain and local-dev origin both admit their own requests", async () => {
  for (const origin of ["https://oyster.shiit.app", "https://localhost:8797"]) {
    const probe = fixture();
    const env = {
      OYSTER_ORIGIN: origin,
      OYSTER_OWNER_NAME: input.owner.subject,
      OYSTER_OWNER_KEY: "standalone-legit-origin-owner-key",
      TENANTS: { getByName: () => probe.owner },
      KEYS: { getByName: () => assert.fail("No credential lookup expected") },
    };
    try {
      const request = new globalThis.Request(`${origin}/`);
      const tenancy = await standaloneTenancyForRequest(env, request);
      assert.ok(await tenancy.oyster.resolve(request));
    } finally {
      probe.close();
    }
  }
});

test("a transient seed RPC failure can retry the same environment against the real registry", async () => {
  const probe = fixture();
  const failure = new Error("Transient registry transport failure");
  let interrupted = true;
  const env = {
    OYSTER_ORIGIN: input.origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-retry-owner-key-24-characters",
    TENANTS: {
      getByName: () => {
        if (interrupted) {
          interrupted = false;
          return { seed: () => Promise.reject(failure) };
        }
        return probe.owner;
      },
    },
    KEYS: { getByName: () => assert.fail("No credential lookup expected") },
  };
  try {
    await assert.rejects(standaloneTenancy(env), (cause) => cause === failure);
    const composed = await standaloneTenancy(env);
    const owner = await composed.owner();
    assert.ok(owner);
    assert.notEqual(owner.actor.memberId, input.owner.subject);
    assert.ok(owner.membershipVersion > 0);
    assert.equal(await standaloneTenancy(env), composed);
  } finally {
    probe.close();
  }
});

test("Agent approval retries a failed seed composition without caching its rejection", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const probe = fixture();
  const database = new DatabaseSync(":memory:");
  const failure = new Error("Transient Agent registry transport failure");
  let interrupted = true;
  try {
    await probe.owner.seed(input);
    const stored = await probe.owner.membershipOf("default", input.owner);
    assert.ok(stored);
    const principal = {
      actor: { kind: "member", memberId: stored.memberId },
      role: "owner",
    };
    const env = {
      OYSTER_ORIGIN: input.origin,
      OYSTER_OWNER_NAME: input.owner.subject,
      OYSTER_OWNER_KEY: "agent-retry-owner-key-24-characters",
      TENANTS: {
        getByName: () => {
          if (interrupted) {
            interrupted = false;
            return { seed: () => Promise.reject(failure) };
          }
          return probe.owner;
        },
      },
      KEYS: { getByName: () => assert.fail("No credential lookup expected") },
    };
    const directory = new AgentDirectory(
      { storage: fromNodeSqlite(database) },
      env,
    );
    const created = directory.create(
      "Seed retry",
      "request_seed_retry",
      principal,
      "owner-direct",
    );
    const approve = () =>
      directory.approveAppToolPolicy(
        created.agentId,
        principal,
        "read",
        created.policyRevision,
        "owner-direct",
        "default",
      );
    await assert.rejects(approve(), (cause) => {
      const refusal = decodeDoorFailure(cause);
      assert.equal(refusal?.code, "unavailable");
      assert.equal(refusal?.stage, "agents.directory.approveAppToolPolicy");
      assert.equal(logged.mock.callCount(), 1);
      const report = JSON.parse(logged.mock.calls[0].arguments[0]);
      assert.equal(report.ref, refusal.ref);
      assert.equal(report.cause.name, failure.name);
      return true;
    });
    const policy = await approve();
    assert.equal(policy.grantedBy, stored.memberId);
    assert.deepEqual(
      await directory.appToolPolicy(
        { kind: "agent", agentId: created.agentId },
        "default",
      ),
      policy,
    );
  } finally {
    database.close();
    probe.close();
  }
});

test("cold seeding refuses a deleted tenant instead of reviving its owner", async () => {
  const probe = fixture();
  try {
    const tenant = await probe.owner.seed(input);
    const membership = await probe.owner.membershipOf(tenant.id, input.owner);
    assert.ok(membership);
    assert.notEqual(membership.memberId, input.owner.subject);
    assert.ok(membership.membershipVersion > 0);
    assert.deepEqual(await probe.owner.seed(input), tenant);
    assert.deepEqual(
      await probe.owner.memberById(tenant.id, membership.memberId),
      membership,
    );
    await probe.owner.delete(tenant.id);
    const cold = probe.reopen();
    await assert.rejects(cold.seed(input), /missing|removed|deleted/u);
    assert.equal(await cold.get(tenant.id), null);
    assert.equal(await cold.memberById(tenant.id, membership.memberId), null);
  } finally {
    probe.close([/missing/u]);
  }
});

test("cold seed refuses missing authority after interrupted registry creation", async () => {
  const probe = fixture();
  try {
    const conflict = await probe.owner.create({
      handle: "conflicting",
      origin: input.origin,
      domains: ["bonsai.test"],
      owner: { provider: "other-owner", subject: "domain-owner" },
    });
    await assert.rejects(probe.owner.seed(input), /UNIQUE constraint/u);
    assert.equal(await probe.owner.get("default"), null);
    assert.equal(await probe.owner.membershipOf("default", input.owner), null);
    await probe.owner.delete(conflict.id);
    const cold = probe.reopen();
    await assert.rejects(cold.seed(input), /missing/u);
    assert.equal(await cold.get("default"), null);
    assert.equal(await cold.membershipOf("default", input.owner), null);
  } finally {
    probe.close([/UNIQUE constraint/u, /missing/u]);
  }
});

test("concurrent and cold seed reuse preserves the registry-owned membership revision", async () => {
  const probe = fixture();
  try {
    const [first, second] = await Promise.all([
      probe.owner.seed(input),
      probe.owner.seed(input),
    ]);
    assert.deepEqual(first, second);
    const original = await probe.owner.membershipOf(first.id, input.owner);
    const cold = probe.reopen();
    assert.deepEqual(await cold.seed(input), first);
    assert.deepEqual(await cold.membershipOf(first.id, input.owner), original);
    assert.deepEqual(
      await cold.seed({
        ...input,
        owner: { ...input.owner, subject: "different-owner" },
      }),
      {
        kind: "refused",
        code: "seed_configuration_changed",
        seededOrigin: input.origin,
        configuredOrigin: input.origin,
        recovery: "restore_owner_name",
      },
    );
    assert.deepEqual(
      await cold.seed({ ...input, origin: "https://different.test" }),
      {
        kind: "refused",
        code: "seed_configuration_changed",
        seededOrigin: input.origin,
        configuredOrigin: "https://different.test",
        recovery: "restore_origin",
      },
    );
    assert.deepEqual(await cold.membershipOf(first.id, input.owner), original);
  } finally {
    probe.close();
  }
});

test("cold seed refuses suspended or deleting authority without repairing it", async () => {
  for (const status of ["suspended", "deleting"]) {
    const probe = fixture();
    try {
      const tenant = await probe.owner.seed(input);
      await probe.owner.setStatus(tenant.id, status);
      const cold = probe.reopen();
      await assert.rejects(cold.seed(input), /configured owner/u);
      assert.equal(await cold.status(tenant.id), status);
    } finally {
      probe.close([/configured owner/u]);
    }
  }
});

test("HTTP and root readers share the stored canonical owner and live membership version", async () => {
  const sessionRegistry = memoryRegistrySessions();
  const probe = fixture();
  const expectedFailures = [];
  const credential = "standalone-test-owner-key-24-characters"; //gitleaks:allow
  // ownerOrKeyAuth requires a verified key's own stored owner to match the
  // live canonical registry member id (stored.memberId below), not the
  // configured OYSTER_OWNER_NAME label; set once that id is known.
  let keyOwner;
  const env = {
    OYSTER_ORIGIN: input.origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: credential,
    TENANTS: {
      getByName: (name) => {
        assert.equal(name, "registry");
        return probe.owner;
      },
    },
    REGISTRY: { getByName: () => sessionRegistry },
    KEYS: {
      getByName: () => ({
        live: async (keyId) =>
          keyId === "named-key"
            ? { keyId, owner: keyOwner, grantVersion: 1, grants: [] }
            : null,
        touch: async () => ({ kind: "ok", value: undefined }),
        verify: async () => ({
          kind: "ok",
          value: {
            keyId: "named-key",
            owner: keyOwner,
            name: "named-key",
            scope: { grants: [] },
            grantVersion: 1,
            expiresAt: null,
          },
        }),
      }),
    },
  };
  try {
    const shared = await standaloneTenancy(env);
    const stored = await probe.owner.membershipOf("default", input.owner);
    keyOwner = stored.memberId;
    const owner = await shared.owner();
    assert.deepEqual(owner, {
      actor: { kind: "member", memberId: stored.memberId },
      role: "owner",
      membershipVersion: stored.membershipVersion,
    });
    assert.equal(
      await shared.tenancy.memberById(shared.tenantId, input.owner.subject),
      null,
    );
    const request = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Authorization: `Bearer ${credential}` },
    });
    const selected = await shared.oyster.resolve(request);
    assert.ok(selected);
    assert.deepEqual(await selected.auth.authenticate(request), {
      kind: "admitted",
      principal: { actor: owner.actor, role: "owner", soleMember: true },
    });
    // The registry holds only the creation-time owner, so the host attests
    // that owner as the tenant's only member on every admission path.
    assert.deepEqual(await selected.auth.resolve(owner.actor), {
      ...owner,
      soleMember: true,
    });
    assert.equal(
      await shared.oyster.resolve(
        new globalThis.Request("https://different.test"),
      ),
      null,
    );
    const login = await selected.auth.login(
      new globalThis.Request(`${input.origin}/login`, {
        method: "POST",
        body: new globalThis.URLSearchParams({ key: credential }),
      }),
    );
    assert.equal(login.status, 303);
    const sessionCookie = login.headers
      .getSetCookie()
      .find((value) => value.startsWith("oyster_session="));
    assert.ok(sessionCookie, "owner sign-in sets a browser session");
    const signedIn = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Cookie: sessionCookie.split(";")[0] },
    });
    assert.equal((await selected.auth.authenticate(signedIn)).kind, "admitted");
    const logout = await selected.auth.logout(
      new globalThis.Request(`${input.origin}/logout`, {
        method: "POST",
        headers: {
          Cookie: sessionCookie.split(";")[0],
          Origin: input.origin,
        },
      }),
    );
    assert.equal(logout.status, 303);
    assert.equal((await selected.auth.authenticate(signedIn)).kind, "refused");
    const ownerCookies = [];
    for (let browser = 0; browser < 2; browser += 1) {
      const response = await selected.auth.login(
        new globalThis.Request(`${input.origin}/login`, {
          method: "POST",
          body: new globalThis.URLSearchParams({ key: credential }),
        }),
      );
      assert.equal(response.status, 303);
      ownerCookies.push(
        response.headers
          .getSetCookie()
          .find((value) => value.startsWith("oyster_session="))
          ?.split(";")[0],
      );
    }
    const ended = await selected.auth.logoutEverywhere(
      new globalThis.Request(`${input.origin}/logout/everywhere`, {
        method: "POST",
        headers: { Cookie: ownerCookies[0], Origin: input.origin },
      }),
    );
    assert.equal(ended.status, 303);
    for (const cookie of ownerCookies)
      assert.equal(
        (
          await selected.auth.authenticate(
            new globalThis.Request(`${input.origin}/api/apps`, {
              headers: { Cookie: cookie },
            }),
          )
        ).kind,
        "refused",
      );
    const namedKey = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Authorization: "Bearer named-key-fixture" },
    });
    // A named key is never a member, so it never carries the sole-member fact.
    assert.deepEqual(await selected.auth.authenticate(namedKey), {
      kind: "admitted",
      principal: { actor: { kind: "team-key", keyId: "named-key" } },
    });
    // A named key signs in only by header: a browser cookie naming one
    // admits nobody, even where the environment still carries the retired
    // OYSTER_KEY_SESSIONS resolver.
    const browser = new globalThis.Request(`${input.origin}/apps/notes/`, {
      headers: { Cookie: "oyster_key_session=host-owned-session" },
    });
    const retired = await standaloneTenancy({
      ...env,
      OYSTER_KEY_SESSIONS: {
        resolve: async (value) =>
          value === "host-owned-session" ? { keyId: "named-key" } : null,
      },
    });
    for (const tenancy of [shared, retired])
      assert.deepEqual(
        await (
          await tenancy.oyster.resolve(browser)
        ).auth.authenticate(browser),
        { kind: "refused", status: 401 },
      );
    await probe.owner.setStatus(shared.tenantId, "suspended");
    assert.equal(await shared.owner(), null);
    assert.equal(await selected.auth.resolve(owner.actor), null);
    // Each request is its own entry and reads current authority once.
    const next = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Authorization: `Bearer ${credential}` },
    });
    assert.deepEqual(await selected.auth.authenticate(next), {
      kind: "refused",
      status: 403,
    });
    assert.deepEqual(
      await selected.auth.authenticate(new globalThis.Request(browser)),
      { kind: "refused", status: 403 },
    );
    await probe.owner.delete(shared.tenantId);
    assert.equal(await shared.owner(), null);
    assert.equal(
      await shared.tenancy.memberById(shared.tenantId, stored.memberId),
      null,
    );
    await assert.rejects(
      standaloneTenancy({
        ...env,
        TENANTS: { getByName: () => probe.reopen() },
      }),
      /missing/u,
    );
    expectedFailures.push(/missing/u);
  } finally {
    probe.close(expectedFailures);
  }
});

/** Record each registry RPC an entry makes, against the real registry owner. */
function counted(owner, calls) {
  const record =
    (name, run) =>
    (...args) => {
      calls.push(name);
      return run(...args);
    };
  return {
    seed: record("seed", (input) => owner.seed(input)),
    admission: record("admission", (host, identity) =>
      owner.admission(host, identity),
    ),
    get: record("get", (id) => owner.get(id)),
    byHandle: record("byHandle", (handle) => owner.byHandle(handle)),
    byDomain: record("byDomain", (host) => owner.byDomain(host)),
    status: record("status", (id) => owner.status(id)),
    membershipOf: record("membershipOf", (id, identity) =>
      owner.membershipOf(id, identity),
    ),
    memberById: record("memberById", (id, memberId) =>
      owner.memberById(id, memberId),
    ),
  };
}

function countedEnv(probe, calls, credential) {
  return {
    OYSTER_ORIGIN: input.origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: credential,
    TENANTS: { getByName: () => counted(probe.owner, calls) },
    KEYS: { getByName: () => assert.fail("No named-key lookup expected") },
  };
}

test("one request admits with exactly one TENANTS read, reused by its authentication", async () => {
  const probe = fixture();
  const calls = [];
  const credential = "standalone-count-owner-key-24-characters"; //gitleaks:allow
  try {
    const shared = await standaloneTenancy(
      countedEnv(probe, calls, credential),
    );
    const owner = await shared.owner();
    assert.ok(owner);
    calls.length = 0;
    const request = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Authorization: `Bearer ${credential}` },
    });
    const selected = await shared.oyster.resolve(request);
    assert.ok(selected);
    assert.deepEqual(await selected.auth.authenticate(request), {
      kind: "admitted",
      principal: { actor: owner.actor, role: "owner", soleMember: true },
    });
    assert.deepEqual(await selected.auth.authenticate(request), {
      kind: "admitted",
      principal: { actor: owner.actor, role: "owner", soleMember: true },
    });
    assert.deepEqual(calls, ["admission"]);
    calls.length = 0;
    assert.deepEqual(await shared.owner(), owner);
    assert.deepEqual(calls, ["admission"]);
    calls.length = 0;
    assert.deepEqual(
      await shared.tenancy.memberById(shared.tenantId, owner.actor.memberId),
      owner,
    );
    assert.deepEqual(calls, ["admission"]);
    calls.length = 0;
    assert.equal(
      await shared.oyster.resolve(new globalThis.Request("https://other.test")),
      null,
    );
    assert.deepEqual(calls, []);
  } finally {
    probe.close();
  }
});

test("revoked membership refuses the next request though an earlier one was admitted", async () => {
  const probe = fixture();
  const calls = [];
  const credential = "standalone-revoke-owner-key-24-characters"; //gitleaks:allow
  try {
    const shared = await standaloneTenancy(
      countedEnv(probe, calls, credential),
    );
    const owner = await shared.owner();
    assert.ok(owner);
    const admit = () =>
      new globalThis.Request(`${input.origin}/api/apps`, {
        headers: { Authorization: `Bearer ${credential}` },
      });
    const first = admit();
    const selected = await shared.oyster.resolve(first);
    assert.ok(selected);
    assert.equal((await selected.auth.authenticate(first)).kind, "admitted");
    await probe.owner.delete(shared.tenantId);
    const next = admit();
    assert.equal(await shared.oyster.resolve(next), null);
    assert.deepEqual(await selected.auth.authenticate(next), {
      kind: "refused",
      status: 404,
    });
    assert.equal(await selected.auth.resolve(owner.actor), null);
    assert.equal(await shared.owner(), null);
    assert.equal(
      await shared.tenancy.memberById(shared.tenantId, owner.actor.memberId),
      null,
    );
  } finally {
    probe.close();
  }
});

test("a stale membership version never survives into a later entry", async () => {
  const probe = fixture();
  const calls = [];
  const credential = "standalone-stale-owner-key-24-characters"; //gitleaks:allow
  try {
    const shared = await standaloneTenancy(
      countedEnv(probe, calls, credential),
    );
    const before = await shared.owner();
    assert.ok(before);
    await probe.owner.setStatus(shared.tenantId, "suspended");
    const suspended = new globalThis.Request(`${input.origin}/api/apps`, {
      headers: { Authorization: `Bearer ${credential}` },
    });
    const selected = await shared.oyster.resolve(suspended);
    assert.ok(selected);
    assert.deepEqual(await selected.auth.authenticate(suspended), {
      kind: "refused",
      status: 403,
    });
    await probe.owner.setStatus(shared.tenantId, "active");
    const after = await shared.owner();
    assert.ok(after);
    assert.equal(after.actor.memberId, before.actor.memberId);
    assert.ok(after.membershipVersion > before.membershipVersion);
    assert.deepEqual(
      await shared.tenancy.memberById(shared.tenantId, after.actor.memberId),
      after,
    );
  } finally {
    probe.close();
  }
});

test("one atomic admission answers only its own tenant, identity and member", async () => {
  const probe = fixture();
  try {
    const tenant = await probe.owner.seed(input);
    const registry = durableObjectRegistry(
      { getByName: () => probe.owner },
      { readonly: true },
    );
    assert.equal(await registry.admission("other.test", input.owner), null);
    const stranger = await registry.admission("bonsai.test", {
      provider: "standalone-owner",
      subject: "someone-else",
    });
    assert.ok(stranger);
    assert.equal(stranger.membership, null);
    const admission = await registry.admission("bonsai.test", input.owner);
    assert.ok(admission?.membership);
    assert.deepEqual(admission.tenant, tenant);
    const view = admittedRegistry(admission);
    const { memberId } = admission.membership;
    assert.deepEqual(await view.byDomain("bonsai.test"), tenant);
    assert.equal(await view.byDomain("other.test"), null);
    assert.equal(await view.get("other"), null);
    assert.equal(await view.status("other"), null);
    assert.equal(
      await view.membershipOf(tenant.id, { ...input.owner, subject: "other" }),
      null,
    );
    assert.equal(await view.memberById(tenant.id, "tenant_member_other"), null);
    assert.equal(await view.memberById("other", memberId), null);
    assert.deepEqual(
      await view.memberById(tenant.id, memberId),
      admission.membership,
    );
    // The admitted view never reads again: later changes reach the next entry.
    await probe.owner.setStatus(tenant.id, "suspended");
    assert.equal(await view.status(tenant.id), "active");
    assert.equal(
      (await registry.admission("bonsai.test", input.owner))?.tenant.status,
      "suspended",
    );
  } finally {
    probe.close();
  }
});

const accessTeam = "team.cloudflareaccess.com";
const accessIssuer = `https://${accessTeam}`;
const accessAud = "f".repeat(64);

async function accessFixture() {
  const pair = await generateKeyPair("RS256");
  const jwks = {
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }],
  };
  const assertion = (sub, claims = {}) =>
    new SignJWT({ type: "app", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(accessIssuer)
      .setAudience([accessAud])
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(pair.privateKey);
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new globalThis.Request(input, init).url;
    assert.equal(url, `${accessIssuer}/cdn-cgi/access/certs`);
    return globalThis.Response.json(jwks);
  };
  return { assertion, restore: () => (globalThis.fetch = real) };
}

function accessEnv(probe, overrides = {}) {
  return {
    OYSTER_ORIGIN: input.origin,
    OYSTER_OWNER_NAME: input.owner.subject,
    OYSTER_OWNER_KEY: "standalone-access-owner-key-".padEnd(40, "k"),
    OYSTER_ACCESS_TEAM_DOMAIN: accessTeam,
    OYSTER_ACCESS_AUD: accessAud,
    OYSTER_ACCESS_OWNER_SUBJECT: "access-owner",
    TENANTS: { getByName: () => probe.owner },
    KEYS: { getByName: () => ({ verify: async () => ({ kind: "missing" }) }) },
    ...overrides,
  };
}

async function accessOutcome(shared, headers) {
  const request = new globalThis.Request(`${input.origin}/api/apps`, {
    headers,
  });
  const selected = await shared.oyster.resolve(request);
  assert.ok(selected);
  return selected.auth.authenticate(request);
}

test("opt-in Cloudflare Access admits only the Access subject bound to the existing owner", async () => {
  const probe = fixture();
  const { assertion, restore } = await accessFixture();
  try {
    const env = accessEnv(probe);
    const shared = await standaloneTenancy(env);
    const owner = await shared.owner();
    assert.ok(owner);
    const bound = {
      "Cf-Access-Jwt-Assertion": await assertion("access-owner"),
    };
    assert.deepEqual(await accessOutcome(shared, bound), {
      kind: "admitted",
      principal: { actor: owner.actor, role: "owner", soleMember: true },
    });
    // The binding is the owner's existing member, not a new one.
    assert.deepEqual(
      await probe.owner.membershipOf(shared.tenantId, {
        provider: accessIssuer,
        subject: "access-owner",
      }),
      await probe.owner.membershipOf(shared.tenantId, input.owner),
    );
    // A valid Access user nobody bound is refused and not created.
    assert.deepEqual(
      await accessOutcome(shared, {
        "Cf-Access-Jwt-Assertion": await assertion("stranger"),
      }),
      { kind: "refused", status: 403 },
    );
    assert.equal(
      await probe.owner.membershipOf(shared.tenantId, {
        provider: accessIssuer,
        subject: "stranger",
      }),
      null,
    );
    // A service token never becomes the owner.
    assert.deepEqual(
      await accessOutcome(shared, {
        "Cf-Access-Jwt-Assertion": await assertion("", {
          common_name: "client.access",
        }),
      }),
      { kind: "refused", status: 401 },
    );
    // A wrong explicit key is refused by the key path even beside a valid assertion.
    assert.deepEqual(
      await accessOutcome(shared, {
        ...bound,
        Authorization: "Bearer not-the-owner-key-not-the-owner-key",
      }),
      { kind: "refused", status: 401 },
    );
    // The owner key still wins when both are presented.
    assert.equal(
      (
        await accessOutcome(shared, {
          ...bound,
          Authorization: `Bearer ${env.OYSTER_OWNER_KEY}`,
        })
      ).kind,
      "admitted",
    );
    // Re-pointing the configured subject replaces the binding.
    const moved = await standaloneTenancy(
      accessEnv(probe, { OYSTER_ACCESS_OWNER_SUBJECT: "access-owner-2" }),
    );
    assert.deepEqual(await accessOutcome(moved, bound), {
      kind: "refused",
      status: 403,
    });
    assert.equal(
      (
        await accessOutcome(moved, {
          "Cf-Access-Jwt-Assertion": await assertion("access-owner-2"),
        })
      ).kind,
      "admitted",
    );
    // A stale alias an old isolate re-bound is never admitted by a newer one.
    await probe.owner.bindIdentities(
      "default",
      owner.actor.memberId,
      accessIssuer,
      ["access-owner", "access-owner-2"],
    );
    assert.deepEqual(await accessOutcome(moved, bound), {
      kind: "refused",
      status: 403,
    });
    // With no subject configured, no one is bound.
    const none = await standaloneTenancy(
      accessEnv(probe, { OYSTER_ACCESS_OWNER_SUBJECT: "" }),
    );
    assert.deepEqual(
      await accessOutcome(none, {
        "Cf-Access-Jwt-Assertion": await assertion("access-owner-2"),
      }),
      { kind: "refused", status: 403 },
    );
  } finally {
    restore();
    probe.close();
  }
});

test("Cloudflare Access is off unless configured, and half a configuration is refused", async () => {
  const probe = fixture();
  const { assertion, restore } = await accessFixture();
  try {
    const off = await standaloneTenancy(
      accessEnv(probe, {
        OYSTER_ACCESS_TEAM_DOMAIN: undefined,
        OYSTER_ACCESS_AUD: undefined,
      }),
    );
    assert.deepEqual(
      await accessOutcome(off, {
        "Cf-Access-Jwt-Assertion": await assertion("access-owner"),
      }),
      { kind: "refused", status: 401 },
    );
    await assert.rejects(
      standaloneTenancy(accessEnv(probe, { OYSTER_ACCESS_AUD: undefined })),
      /together, or neither/,
    );
  } finally {
    restore();
    probe.close();
  }
});

test("binding an identity never creates a member and never steals another's identity", async () => {
  const probe = fixture();
  try {
    const tenant = await probe.owner.seed(input);
    const [ownerId] = tenant.owners;
    await assert.rejects(
      probe.owner.bindIdentities("default", "no-such-member", "issuer", ["s"]),
      /Member does not exist/,
    );
    assert.equal(
      await probe.owner.membershipOf("default", {
        provider: "issuer",
        subject: "s",
      }),
      null,
    );
    // The owner's primary identity cannot be rebound elsewhere or removed.
    await probe.owner.bindIdentities(
      "default",
      ownerId,
      input.owner.provider,
      [],
    );
    assert.equal(
      (await probe.owner.membershipOf("default", input.owner))?.memberId,
      ownerId,
    );
    await probe.owner.bindIdentities("default", ownerId, "issuer", ["a", "b"]);
    await probe.owner.bindIdentities("default", ownerId, "issuer", ["b"]);
    assert.equal(
      await probe.owner.membershipOf("default", {
        provider: "issuer",
        subject: "a",
      }),
      null,
    );
    assert.equal(
      (
        await probe.owner.membershipOf("default", {
          provider: "issuer",
          subject: "b",
        })
      )?.memberId,
      ownerId,
    );
  } finally {
    probe.close();
  }
});

test("Cloudflare Access refuses to start on a workers.dev origin", async () => {
  const probe = fixture();
  try {
    await assert.rejects(
      standaloneTenancy(
        accessEnv(probe, { OYSTER_ORIGIN: "https://oyster.me.workers.dev" }),
      ),
      /workers\.dev/,
    );
  } finally {
    probe.close();
  }
});
