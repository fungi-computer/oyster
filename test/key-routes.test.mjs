// The owner-only /api/keys routes: name grammar, visitor refusal, the
// never-reused id, and the owner-only guard, all over the real OysterKeys
// Durable Object class (no fake stub reimplementing its methods) -- a real
// node:sqlite database stands in for the DO's own SQLite.
/* global Request, setTimeout */
import { memoryOwnerSessions } from "./memory-owner-sessions.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";
import { createOyster } from "../dist/host.js";
import { fromNodeSqlite } from "@fungi.computer/ear-tag/keys/node";
import { oysterKeyVocabulary } from "../dist/keys.js";
import {
  keyComputer,
  keyAppAccess,
  reachesComputer,
} from "../dist/authorization.js";
import { computerHost } from "./computer-host.fixture.mjs";
import { backgroundOriginKey } from "@fungi.computer/puffball/background-replay";

// workers-git.js imports `cloudflare:workers` at module scope for its
// DurableObject base classes; this redirects it to the same plain-JS stand-in
// every other node:test file here uses, for the one import that needs it.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: new URL("../dist/testing/workers-runtime.js", import.meta.url)
          .href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { OysterKeys, gitAdminRoutes } = await import("../dist/workers-git.js");
const { tenantScope, defaultTenant } = await import("../dist/tenant.js");
const { standaloneComputerSelection } =
  await import("../dist/standalone/computer-fleet.js");
hooks.deregister();
const { ownerOrKeyAuth } = await import("../dist/auth.js");

/** A `KEYS` Durable Object namespace stand-in: one real `OysterKeys` instance per test, over real node:sqlite. */
function keysNamespace() {
  const database = new DatabaseSync(":memory:");
  let counter = 0;
  const ctx = {
    id: { name: "keys" },
    storage: {
      sql: fromNodeSqlite(database),
      // The real DO's own transactionSync is synchronous; OysterKeys wraps
      // it in Promise.resolve itself, so this must not return a Promise.
      transactionSync: (body) => {
        const name = `key_routes_test_${String(counter++)}`;
        database.exec(`SAVEPOINT ${name}`);
        try {
          const value = body();
          database.exec(`RELEASE ${name}`);
          return value;
        } catch (error) {
          database.exec(`ROLLBACK TO ${name}`);
          database.exec(`RELEASE ${name}`);
          throw error;
        }
      },
    },
  };
  const stub = new OysterKeys(ctx, {});
  return { getByName: () => stub, database };
}

function appFor(principal) {
  return async () => {
    const host = await computerHost(principal, "fixed-computer");
    const scope = tenantScope(defaultTenant, "https://oyster.example");
    const env = { KEYS: keysNamespace() };
    return createOyster({ ...host, ownerRoutes: gitAdminRoutes(env, scope) });
  };
}

const owner = { actor: { kind: "member", memberId: "owner" }, role: "owner" };
const ownerApp = appFor(owner);
const allAppsGrant = [{ capability: "apps.use", targets: { kind: "all" } }];

test("issues a key and lists it back", async () => {
  const app = await ownerApp();
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "morel", grants: allAppsGrant }),
  });
  assert.equal(issued.status, 201);
  const body = await issued.json();
  assert.equal(body.key.name, "morel");
  assert.equal(body.key.keyId, "morel");
  assert.ok(body.plaintext.length > 0);
  const listed = await (await app.request("/api/keys")).json();
  assert.deepEqual(
    listed.keys.map((key) => key.name),
    ["morel"],
  );
});

test("an owner mints and verifies an enrollment-only Oyster key without App or Computer authority", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const app = createOyster({
    ...(await computerHost(owner, "fixed-computer")),
    ownerRoutes: gitAdminRoutes({ KEYS: keys }, scope),
  });
  const grants = [{ capability: "machine.enroll", targets: { kind: "all" } }];
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "device-join", grants }),
  });
  assert.equal(issued.status, 201);
  const { plaintext, key } = await issued.json();
  assert.ok(plaintext.startsWith("oyk_"));
  assert.deepEqual(key.grants, grants);
  const store = keys.getByName(scope.durableName("keys"));
  const verified = await store.verify(plaintext);
  assert.equal(verified.kind, "ok");
  assert.deepEqual(verified.value.scope.grants, grants);
  assert.equal(
    oysterKeyVocabulary.grantsAllow(
      verified.value.scope.grants,
      "machine.enroll",
    ),
    true,
  );
  const live = await store.live(key.keyId);
  assert.ok(live);
  assert.equal(keyAppAccess(live, "notes"), null);
  assert.equal(keyComputer(live, "fixed-computer"), false);
});

test("keeps a key's name as typed, with an id Bonsai can never take for an Agent's", async () => {
  const app = await ownerApp();
  const issue = async (name) => {
    const response = await app.request("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, grants: allAppsGrant }),
    });
    return { status: response.status, body: await response.json() };
  };
  for (const [name, keyId] of [
    ["walk key", "walk-key"],
    ["Zoë's Laptop", "zoe-s-laptop"],
    ["agent_abc123", "agent-abc123"],
    ["my--laptop", "my--laptop"],
  ]) {
    const { status, body } = await issue(name);
    assert.equal(status, 201, name);
    assert.equal(body.key.name, name);
    assert.equal(body.key.keyId, keyId);
  }
  assert.equal((await issue("walk key")).status, 409);

  // Names the id's letters can't tell apart are still two names.
  const long = "The laptop in the workshop behind the greenhouse, ";
  const ids = [];
  for (const name of [
    "Москва 2",
    "Киев 2",
    "🍄",
    `${long}left`,
    `${long}right`,
  ]) {
    const { status, body } = await issue(name);
    assert.equal(status, 201, name);
    assert.equal(body.key.name, name);
    assert.match(body.key.keyId, /^[a-z0-9][a-z0-9-]{0,39}$/u);
    ids.push(body.key.keyId);
  }
  assert.equal(new Set(ids).size, ids.length);
  assert.equal((await issue("🍄")).status, 409);
  assert.equal((await issue("  ")).status, 400);
});

test("never reuses a name, even one a revoked key held", async () => {
  const app = await ownerApp();
  const first = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "chanterelle", grants: allAppsGrant }),
  });
  assert.equal(first.status, 201);
  const duplicateWhileLive = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "chanterelle", grants: allAppsGrant }),
  });
  assert.equal(duplicateWhileLive.status, 409);
  assert.equal(
    (await duplicateWhileLive.json()).message,
    "A key already has or had that name. Choose another.",
  );
  const { key } = await first.json();
  const revoked = await app.request("/api/keys/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyId: key.keyId, requestId: "req-revoke-1" }),
  });
  assert.equal(revoked.status, 200);
  const duplicateAfterRevoke = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "chanterelle", grants: allAppsGrant }),
  });
  assert.equal(duplicateAfterRevoke.status, 409);
});

test("owner-only: a non-owner member is refused every /api/keys route", async () => {
  const member = {
    actor: { kind: "member", memberId: "not-the-owner" },
    role: "member",
  };
  const app = await appFor(member)();
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "morel", grants: allAppsGrant }),
  });
  assert.equal(issued.status, 403);
  assert.equal((await app.request("/api/keys")).status, 403);
  const revoked = await app.request("/api/keys/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyId: "morel", requestId: "req-non-owner" }),
  });
  assert.equal(revoked.status, 403);
});

const ownerKeySecret = "fixture-owner-key-at-least-24-characters"; //gitleaks:allow

test("a revoked key is refused 401 on its very next authenticated request", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const routes = gitAdminRoutes({ KEYS: keys }, scope);
  const app = createOyster({
    ...(await computerHost(owner, "fixed-computer")),
    ownerRoutes: routes,
  });
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "enoki", grants: allAppsGrant }),
  });
  assert.equal(issued.status, 201);
  const { plaintext } = await issued.json();
  const auth = ownerOrKeyAuth(
    ownerKeySecret,
    "owner",
    memoryOwnerSessions(),
    () => keys.getByName(scope.durableName("keys")),
  );
  const request = () =>
    new Request("https://oyster.example/apps/notes/", {
      headers: { Authorization: `Bearer ${plaintext}` },
    });
  assert.deepEqual(await auth.authenticate(request()), {
    kind: "admitted",
    principal: { actor: { kind: "team-key", keyId: "enoki" } },
  });
  const revoke = await app.request("/api/keys/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyId: "enoki", requestId: "req-revoke-401" }),
  });
  assert.equal(revoke.status, 200);
  assert.deepEqual(await auth.authenticate(request()), {
    kind: "refused",
    status: 401,
  });
});

test("an admitted call stamps the key's last-used time; a refused one does not", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const app = createOyster({
    ...(await computerHost(owner, "fixed-computer")),
    ownerRoutes: gitAdminRoutes({ KEYS: keys }, scope),
  });
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "porcini", grants: allAppsGrant }),
  });
  assert.equal(issued.status, 201);
  const { plaintext } = await issued.json();
  const store = keys.getByName(scope.durableName("keys"));
  const lastUsedAt = async () => {
    const listed = await store.list("owner");
    assert.equal(listed.kind, "ok");
    return listed.value.find((key) => key.keyId === "porcini").lastUsedAt;
  };
  const auth = ownerOrKeyAuth(
    ownerKeySecret,
    "owner",
    memoryOwnerSessions(),
    () => store,
  );
  const call = (secret) =>
    auth.authenticate(
      new Request("https://oyster.example/apps/notes/", {
        headers: { Authorization: `Bearer ${secret}` },
      }),
    );
  assert.equal(await lastUsedAt(), null);
  assert.equal((await call("oyk_not-a-real-key-000000000000")).kind, "refused");
  assert.equal(await lastUsedAt(), null);
  const before = Date.now();
  assert.equal((await call(plaintext)).kind, "admitted");
  const stamped = await lastUsedAt();
  assert.ok(stamped >= before);
  // The owner key is not a named key: it never stamps one.
  assert.equal((await call(ownerKeySecret)).kind, "admitted");
  assert.equal(await lastUsedAt(), stamped);
});

test("a key stored before last-used tracking loads with no last use", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const app = createOyster({
    ...(await computerHost(owner, "fixed-computer")),
    ownerRoutes: gitAdminRoutes({ KEYS: keys }, scope),
  });
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "shiitake", grants: allAppsGrant }),
  });
  assert.equal(issued.status, 201);
  // A row exactly as an earlier release stored it: last_used_at never set.
  keys.database
    .prepare(
      `INSERT INTO ear_tag_oyk_keys (key_id,owner,digest,name,grants,grant_version,expires_at,revoked_at,rate_limit,last_used_at,created_at,updated_at)
       SELECT 'old-key',owner,'old-digest','old-key',grants,grant_version,NULL,NULL,NULL,NULL,created_at,updated_at FROM ear_tag_oyk_keys WHERE key_id='shiitake'`,
    )
    .run();
  const listed = await keys.getByName(scope.durableName("keys")).list("owner");
  assert.equal(listed.kind, "ok");
  const old = listed.value.find((key) => key.keyId === "old-key");
  assert.equal(old.lastUsedAt, null);
  assert.equal(old.name, "old-key");
});

test("an expired key is refused 401 on its very next authenticated request", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const routes = gitAdminRoutes({ KEYS: keys }, scope);
  const app = createOyster({
    ...(await computerHost(owner, "fixed-computer")),
    ownerRoutes: routes,
  });
  const issued = await app.request("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "sunchoke",
      grants: allAppsGrant,
      // Wide enough that the first request is admitted on a loaded gate host.
      expiresAt: Date.now() + 1_000,
    }),
  });
  assert.equal(issued.status, 201);
  const { plaintext } = await issued.json();
  const auth = ownerOrKeyAuth(
    ownerKeySecret,
    "owner",
    memoryOwnerSessions(),
    () => keys.getByName(scope.durableName("keys")),
  );
  const request = () =>
    new Request("https://oyster.example/apps/notes/", {
      headers: { Authorization: `Bearer ${plaintext}` },
    });
  assert.deepEqual(await auth.authenticate(request()), {
    kind: "admitted",
    principal: { actor: { kind: "team-key", keyId: "sunchoke" } },
  });
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  assert.deepEqual(await auth.authenticate(request()), {
    kind: "refused",
    status: 401,
  });
});

test("a key limited to one Computer stays on it after the owner switches Computers; all keys follow, revoke stops it", async () => {
  const keys = keysNamespace();
  const scope = tenantScope(defaultTenant, "https://oyster.example");
  const app = createOyster({
    ...(await computerHost(owner, "main")),
    ownerRoutes: gitAdminRoutes({ KEYS: keys }, scope),
  });
  const issue = async (name, computer) => {
    const response = await app.request("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        grants: [
          ...allAppsGrant,
          { capability: "computer.use", targets: computer },
        ],
      }),
    });
    assert.equal(response.status, 201);
    const { plaintext, key } = await response.json();
    assert.deepEqual(key.grants[1].targets, computer);
    return plaintext;
  };
  const spare = await issue("composer", { kind: "selected", ids: ["spare"] });
  const every = await issue("everywhere", { kind: "all" });
  const store = () => keys.getByName(scope.durableName("keys"));
  const auth = ownerOrKeyAuth(
    ownerKeySecret,
    "owner",
    memoryOwnerSessions(),
    store,
  );
  const keysLive = (keyId) => store().live(keyId);
  // The owner's fleet: the canonical owner holds these three Computers.
  const owned = new Set(["main", "spare", "other"]);
  let selected = "main";
  const registry = {
    selectedComputer: async () => selected,
    computerFleet: async (memberId, request) =>
      memberId === "owner" && owned.has(request.computerId)
        ? { computerId: request.computerId }
        : null,
  };
  const select = (secret, query = "") =>
    standaloneComputerSelection(registry, keysLive, {
      auth,
      request: new Request(`https://oyster.example/apps/notes/${query}`, {
        headers: { Authorization: `Bearer ${secret}` },
      }),
    });
  assert.equal(await select(spare), "spare");
  assert.equal(await select(every), "main");
  assert.equal(await select(ownerKeySecret), "main");
  // The owner switches Computers in the UI: only the limited key stays put.
  selected = "other";
  assert.equal(await select(spare), "spare");
  assert.equal(await select(every), "other");
  assert.equal(await select(ownerKeySecret), "other");
  // Naming its own Computer is fine; naming another is refused, and an
  // all-Computers key still may not name one (only the owner does).
  assert.equal(await select(spare, "?computerId=spare"), "spare");
  await assert.rejects(select(spare, "?computerId=main"), { status: 403 });
  await assert.rejects(select(every, "?computerId=spare"), { status: 403 });
  assert.equal(await select(ownerKeySecret, "?computerId=spare"), "spare");
  // Its Computer leaves the fleet: the key is refused, never moved.
  owned.delete("spare");
  await assert.rejects(select(spare), { status: 404 });
  owned.add("spare");
  const live = await keysLive("composer");
  const authority = { kind: "key", key: live };
  assert.equal(reachesComputer(authority, "spare"), true);
  assert.equal(reachesComputer(authority, "other"), false);
  // Revoked: the next call authenticates as no one and reaches no Computer.
  const revoke = await app.request("/api/keys/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyId: "composer", requestId: "req-revoke-spare" }),
  });
  assert.equal(revoke.status, 200);
  assert.equal(await keysLive("composer"), null);
  assert.deepEqual(
    await auth.authenticate(
      new Request("https://oyster.example/apps/notes/", {
        headers: { Authorization: `Bearer ${spare}` },
      }),
    ),
    { kind: "refused", status: 401 },
  );
  assert.equal(reachesComputer({ kind: "key", key: null }, "spare"), false);
});

test("issued repository grants become host caller facts without granting App reach", async () => {
  const keys = keysNamespace();
  try {
    const scope = tenantScope(defaultTenant, "https://oyster.example");
    const app = createOyster({
      ...(await computerHost(owner, "fixed-computer")),
      ownerRoutes: gitAdminRoutes({ KEYS: keys }, scope),
    });
    const targets = { kind: "selected", ids: ["bonsai/guestbook"] };
    const issued = await app.request("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "repo-key",
        grants: [{ capability: "repos.use", targets }],
      }),
    });
    assert.equal(issued.status, 201);
    const { plaintext } = await issued.json();
    const auth = ownerOrKeyAuth(
      ownerKeySecret,
      "owner",
      memoryOwnerSessions(),
      () => keys.getByName(scope.durableName("keys")),
    );
    const request = () =>
      new Request("https://oyster.example/mcp", {
        headers: { Authorization: `Bearer ${plaintext}` },
      });
    const authenticated = await auth.authenticate(request());
    assert.equal(authenticated.kind, "admitted");
    assert.deepEqual(authenticated.principal.repositoryScope, targets);
    const { invocationCallerContext } = await import("../dist/invocation.js");
    assert.deepEqual(
      invocationCallerContext(authenticated.principal, null, defaultTenant)
        .repositoryScope,
      targets,
    );
    const live = await keys
      .getByName(scope.durableName("keys"))
      .live("repo-key");
    assert.equal(keyAppAccess(live, "bonsai"), null);
    await keys
      .getByName(scope.durableName("keys"))
      .revoke("owner", "revoke-repo-key", "repo-key");
    assert.equal((await auth.authenticate(request())).kind, "refused");
  } finally {
    keys.database.close();
  }
});

/** What makes a Release able to reach repositories, whatever its App id. */
const holdsRepositories = {
  capabilities: ["git.repository"],
  backend: { bindings: [{ name: "GIT", operations: ["read"] }] },
};

test("a Release holding repositories without scoped-key support refuses scoped keys before App code, whatever its id", async () => {
  const { oysterAppMethods, appSurfaceCache } = await import("../dist/mcp.js");
  const { invokeModuleOperation } =
    await import("@fungi.computer/mycelium/remote");
  const cause =
    "This App's release doesn't support scoped keys yet; update the App or use an unscoped key.";
  for (const [appId, method] of ["app_bonsai", "app_myfork"].flatMap((appId) =>
    [
      "context",
      "changes.list",
      "changes.get",
      "checks.request",
      "checks.report",
    ].map((method) => [appId, method]),
  )) {
    for (const supported of [false, true]) {
      for (const actor of ["scoped-key", "unscoped-key", "owner", "member"]) {
        const isKey = actor.endsWith("key");
        const principal = isKey
          ? { actor: { kind: "team-key", keyId: "composer" } }
          : { actor: { kind: "member", memberId: actor }, role: actor };
        const declaration = {
          ...holdsRepositories,
          api: {
            methods: {
              [method]: {
                description: "Observe admission before older App execution",
                input: { type: "object" },
                output: { type: "object" },
                effect: method.startsWith("checks.") ? "write" : "read",
                requires: [],
              },
            },
          },
        };
        if (supported) declaration.repositoryScopedKeys = true;
        const source = await computerHost(principal, null, declaration);
        const installed = await source.installations.get("context-probe");
        const installation = {
          ...installed,
          release: { ...installed.release, appId },
        };
        const grants = [
          {
            capability: "apps.use",
            targets: { kind: "selected", ids: ["context-probe"] },
          },
        ];
        if (actor === "scoped-key")
          grants.push({
            capability: "repos.use",
            targets: { kind: "selected", ids: ["context-probe/pond"] },
          });
        let calls = 0;
        const host = {
          ...source,
          backgroundOriginKey: () =>
            backgroundOriginKey("repository-scope-test-origin"),
          keys: {
            live: async () => ({
              keyId: "composer",
              owner: "owner",
              grantVersion: 1,
              grants,
            }),
          },
          installations: {
            ...source.installations,
            get: async () => installation,
            list: async () => [installation],
          },
          instances: {
            get: (...args) => {
              const instance = source.instances.get(...args);
              return {
                ...instance,
                call: (...callArgs) => {
                  calls++;
                  if (actor === "scoped-key") {
                    // Over HTTP and MCP the App is handed the key's one
                    // repository to enforce.
                    const { context } = callArgs[0].subject;
                    assert.deepEqual(context.repositoryScope, {
                      kind: "selected",
                      ids: ["context-probe/pond"],
                    });
                    assert.equal(
                      context.repositoryInstallationId,
                      "context-probe",
                    );
                  }
                  return instance.call(...callArgs);
                },
              };
            },
          },
        };
        const app = createOyster(host);
        const response = await app.request(
          `/apps/context-probe/methods/${method}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          },
        );
        if (!supported && actor === "scoped-key") {
          assert.equal(response.status, 403, `${appId} refuses`);
          assert.deepEqual(await response.json(), {
            error: "repository_scope_unsupported",
            message: cause,
          });
          assert.equal(
            calls,
            0,
            "an older Release never receives the scoped caller",
          );
        } else {
          assert.equal(
            response.status,
            200,
            `${appId} ${actor}, support=${supported}`,
          );
          assert.equal(calls, 1);
        }
        const access = isKey
          ? {
              kind: "key",
              keyId: "composer",
              byInstallation: new Map([
                [
                  "context-probe",
                  keyAppAccess(
                    await host.keys.live("composer"),
                    "context-probe",
                  ),
                ],
              ]),
            }
          : null;
        const methods = await oysterAppMethods(
          host,
          principal,
          access,
          appSurfaceCache(host),
        );
        const acquired = await methods.acquire({
          signal: new globalThis.AbortController().signal,
        });
        try {
          const [module] = acquired.snapshot.modules;
          assert.ok(module);
          const invoke = () =>
            invokeModuleOperation(
              module,
              method,
              {},
              {
                executionId: "older-release-proof",
                toolCallId: actor,
                signal: new globalThis.AbortController().signal,
              },
            );
          if (!supported && actor === "scoped-key") {
            await assert.rejects(invoke(), { message: cause });
            assert.equal(
              calls,
              0,
              "MCP also refuses before older App execution",
            );
          } else {
            const result = await invoke();
            if (method.startsWith("checks.")) {
              // This fixture has no approval queue. Supported writes reach that
              // ordinary boundary; older scoped writes must fail before it.
              assert.deepEqual(result, {
                kind: "refused",
                reason: "not-granted",
              });
              assert.equal(calls, 1);
            } else {
              assert.equal(calls, 2);
            }
          }
        } finally {
          await acquired.release();
        }
      }
    }
  }
});

test("a newly narrowed key gets the named older-Release refusal during direct admission", async () => {
  const principal = { actor: { kind: "team-key", keyId: "composer" } };
  const source = await computerHost(principal, null, {
    ...holdsRepositories,
    api: {
      methods: {
        context: {
          description: "Older caller decoder",
          input: { type: "object" },
          output: { type: "object" },
          effect: "read",
          requires: [],
        },
      },
    },
  });
  const installed = await source.installations.get("context-probe");
  const installation = {
    ...installed,
    release: { ...installed.release, appId: "app_bonsai" },
  };
  let reads = 0;
  const host = {
    ...source,
    keys: {
      live: async () => ({
        keyId: "composer",
        owner: "owner",
        grantVersion: 1,
        grants: [
          {
            capability: "apps.use",
            targets: { kind: "selected", ids: ["context-probe"] },
          },
          // The owner adds a repository restriction after route and metadata
          // admission. The last live-key read must still protect the old decoder.
          ...(++reads >= 2
            ? [
                {
                  capability: "repos.use",
                  targets: { kind: "selected", ids: ["context-probe/pond"] },
                },
              ]
            : []),
        ],
      }),
    },
    installations: {
      ...source.installations,
      get: async () => installation,
      list: async () => [installation],
    },
    instances: {
      get: () => {
        throw new Error("An older App must not execute for this scoped key");
      },
    },
  };
  const response = await createOyster(host).request(
    "/apps/context-probe/methods/context",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: "repository_scope_unsupported",
    message:
      "This App's release doesn't support scoped keys yet; update the App or use an unscoped key.",
  });
});

test("an App that holds no repository still takes a scoped key without the flag", async () => {
  const principal = { actor: { kind: "team-key", keyId: "composer" } };
  const source = await computerHost(principal, null);
  const response = await createOyster({
    ...source,
    keys: {
      live: async () => ({
        keyId: "composer",
        owner: "owner",
        grantVersion: 1,
        grants: [
          {
            capability: "apps.use",
            targets: { kind: "selected", ids: ["context-probe"] },
          },
          {
            capability: "repos.use",
            targets: { kind: "selected", ids: ["bonsai/pond"] },
          },
        ],
      }),
    },
  }).request("/apps/context-probe/methods/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 200);
});
