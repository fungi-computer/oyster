import { spawnSync } from "node:child_process";
import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
const { Request } = globalThis;
import assert from "node:assert/strict";
import { valid, satisfies } from "semver";
import { ownerKeyAuth, ownerKeyCookieName } from "@fungi.computer/oyster/auth";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createAppStorage } from "@fungi.computer/oyster/app-storage";
import { AppInstanceError, createAppInstance } from "@fungi.computer/oyster";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import {
  createInvocationGate,
  invocationFacts,
} from "@fungi.computer/oyster/invocation";
import { createOyster } from "@fungi.computer/oyster/host";
import { capabilityDescriptorSchema } from "@fungi.computer/nacre/app-permissions";
import * as Schema from "effect/Schema";
import {
  normalizeAppPublisherRecipe,
  AppPublisherError,
} from "@fungi.computer/oyster/build-contract";
import { createLocalArtifactWriter } from "@fungi.computer/oyster/build";
import {
  ComputerTerminalHost,
  computerSlots,
} from "@fungi.computer/oyster/computer";

assert.equal(ownerKeyCookieName, "oyster_session");
// This consumer signs in by Bearer only; it opens no browser session.
const bearerOnlySessions = {
  open: () => Promise.resolve(),
  owner: () => Promise.resolve(null),
  revoke: () => Promise.resolve(),
  revokeOwner: () => Promise.resolve(),
};
const ownerAuth = ownerKeyAuth(
  "stranger-owner-key-1234567890",
  "stored-member",
  bearerOnlySessions,
);
assert.deepEqual(
  await ownerAuth.authenticate(
    new Request("https://owner.example.test/", {
      headers: { Authorization: "Bearer stranger-owner-key-1234567890" },
    }),
  ),
  {
    kind: "admitted",
    principal: {
      actor: { kind: "member", memberId: "stored-member" },
      role: "owner",
    },
  },
);
assert.deepEqual(
  await ownerAuth.authenticate(new Request("https://owner.example.test/")),
  { kind: "refused", status: 401 },
);

assert.equal(computerSlots.terminal.id, "computer.terminal");
const terminalClocks = new Map();
const queuedTerminalClocks = [];
let terminalClockId = 0;
let terminalPermissionChecks = 0;
const terminalHost = new ComputerTerminalHost({
  terminalUrl: "https://oyster.invalid/terminal",
  computerId: "workspace",
  hostWindow: {
    setTimeout: (callback, delayMs) => {
      // Admission has a deadline; a refused request has no reconnect timer.
      assert.equal(
        delayMs,
        90_000,
        "a refused terminal must not schedule a retry",
      );
      const id = ++terminalClockId;
      terminalClocks.set(id, callback);
      queuedTerminalClocks.push(callback);
      return id;
    },
    clearTimeout: (id) => {
      assert.ok(
        terminalClocks.delete(id),
        "the refused terminal must cancel its connection deadline",
      );
    },
  },
  ensureAccess: async () => {
    terminalPermissionChecks += 1;
    throw new Error("permission refused");
  },
  connect: () => assert.fail("a refused terminal must not connect"),
  mountSignal: undefined,
});
try {
  await assert.rejects(
    terminalHost.open({ cols: 80, rows: 24 }),
    /permission refused/u,
  );
  assert.equal(terminalPermissionChecks, 1);
  assert.equal(terminalClocks.size, 0, "a refusal must leave no pending clock");
  // Even a deadline already queued before cancellation cannot reopen admission.
  for (const callback of queuedTerminalClocks) callback();
  await Promise.resolve();
  assert.equal(
    terminalPermissionChecks,
    1,
    "a refused terminal must not ask for permission again",
  );
  assert.equal(terminalClocks.size, 0, "a refusal must leave no pending clock");
} finally {
  terminalHost[Symbol.dispose]();
}

assert.deepEqual(
  Schema.decodeUnknownSync(capabilityDescriptorSchema)({
    id: "agent.send",
    version: 1,
    base: "/agents/",
    methods: {
      open: { kind: "transport", method: "ANY", path: ":agentId/sessions" },
    },
  }).methods.open,
  { kind: "transport", method: "ANY", path: ":agentId/sessions" },
);

const instanceId = instanceIds.instance.generate();
let stored = null;
const instance = createAppInstance({
  instanceId,
  read: () => Effect.succeed(stored),
  write: (value) =>
    Effect.sync(() => {
      stored = value;
    }),
  resolve: () => Effect.fail(new Error("No Releases in this consumer")),
  boot: () => Effect.void,
  abort: () => Effect.void,
  purge: () => Effect.void,
  connect: () => Effect.fail(new Error("No backend in this consumer")),
});
const selection = {
  instanceId,
  owner: { kind: "installation", id: "installation_stranger" },
  appId: "app_stranger",
  releaseId: "rel_stranger",
  authorityVersion: 2,
};
const state = { ...selection, status: "disabled" };

await Effect.runPromise(instance.prepare(state));
assert.equal(stored, null);
const receipt = await Effect.runPromise(instance.apply(state));
assert.equal(receipt.status, "disabled");
assert.deepEqual(await Effect.runPromise(instance.apply(state)), receipt);

const stale = await Effect.runPromise(
  Effect.result(instance.apply({ ...state, authorityVersion: 1 })),
);
assert.equal(stale._tag, "Failure");
assert.ok(stale.failure instanceof AppInstanceError);
assert.equal(stale.failure.code, "stale_authority");

const gate = createInvocationGate({
  abortGuest: () => Promise.resolve(),
  close: () => Promise.resolve(),
});
const authority = {
  instanceId,
  selection,
  artifactDigest: `sha256:${"a".repeat(64)}`,
  grants: [],
  ancestry: [],
};
const deadlineAt = Date.now() + 60_000;
const callFacts = invocationFacts.fromCaller(
  authority,
  {
    scope: { kind: "standalone", tenant: "default" },
    computerId: null,
    actor: { kind: "member", memberId: "member_stranger" },
  },
  { deadlineAt, grantExpiresAt: deadlineAt },
);
const inactive = await gate.run(callFacts, undefined, (frame) =>
  Effect.runPromise(
    Effect.result(
      instance.fetch(frame, new globalThis.Request("https://app.test/")),
    ),
  ),
);
assert.equal(inactive._tag, "Failure");
assert.ok(inactive.failure instanceof AppInstanceError);
assert.equal(inactive.failure.code, "instance_inactive");

// Standalone hosts submit best-effort push facts to the same selected runtime.
// A retained fact is unchanged on lifecycle redelivery; inactive admission
// refuses it instead of falling back to an HTTP facet route.
const pushFact = {
  repository: "notes",
  writer: {
    kind: "actor",
    actor: { kind: "member", memberId: "member_stranger" },
  },
  updates: [
    { ref: "refs/heads/main", before: "0".repeat(40), after: "a".repeat(40) },
  ],
  eventId: "push_stranger",
};
for (let attempt = 0; attempt < 2; attempt++) {
  const refused = await gate.run(
    {
      ...authority,
      subject: {
        kind: "lifecycle",
        name: "onGitPush",
        eventId: pushFact.eventId,
      },
      deadlineAt,
    },
    undefined,
    (frame) =>
      Effect.runPromise(Effect.result(instance.onGitPush(frame, pushFact))),
  );
  assert.equal(refused._tag, "Failure");
  assert.equal(refused.failure.code, "instance_inactive");
  assert.equal(pushFact.eventId, "push_stranger");
}

// The public client entries load in a plain process without Worker globals or
// any private workspace dependency. DOM work begins only when invoked.
const pageModule = await import("@fungi.computer/oyster/page");
assert.ok(pageModule.mountOysterPage);
await import("@fungi.computer/oyster/root-data");

// The packed storage owner runs without a Hub or Worker global. Lifecycle
// writes share the team layer and invalidate a live member subscription.
const storageDatabase = new DatabaseSync(":memory:");
const storage = createAppStorage({
  sql: {
    exec: (statement, ...bindings) => {
      const rows = storageDatabase.prepare(statement).all(...bindings);
      return { toArray: () => rows };
    },
  },
  commit: (body) =>
    Effect.try({
      try: () => {
        storageDatabase.exec("BEGIN");
        try {
          const value = body();
          storageDatabase.exec("COMMIT");
          return value;
        } catch (cause) {
          storageDatabase.exec("ROLLBACK");
          throw cause;
        }
      },
      catch: (cause) =>
        cause instanceof Error
          ? cause
          : new Error("Storage commit failed", { cause }),
    }),
});
const storageAdmission = {
  address: "installation_stranger",
  appId: "app_stranger",
  keys: [{ key: "document", scopes: ["team", "member"], maxBytes: 1024 }],
  assertCurrent: () => undefined,
};
const lifecycleStorage = storage.openInstallation(() =>
  Effect.succeed(storageAdmission),
);
const memberStorage = storage.open(() =>
  Effect.succeed({
    ...storageAdmission,
    memberId: "member_stranger",
    membershipVersion: 1,
    isOwner: false,
  }),
);
const storageEvents = Stream.toReadableStream(
  memberStorage.events("document"),
).getReader();
try {
  assert.deepEqual(await storageEvents.read(), { done: false, value: null });
  const { revision } = await Effect.runPromise(
    lifecycleStorage.write({
      key: "document",
      scope: "team",
      basedOn: null,
      value: { changed: true },
    }),
  );
  assert.deepEqual(await storageEvents.read(), {
    done: false,
    value: { appId: "app_stranger", key: "document", scope: "team", revision },
  });
  assert.deepEqual(
    (await Effect.runPromise(memberStorage.read("document"))).value,
    { changed: true },
  );
  const refused = await Effect.runPromise(
    Effect.flip(
      lifecycleStorage.write({
        key: "document",
        scope: "member",
        basedOn: null,
        value: {},
      }),
    ),
  );
  assert.equal(refused.code, "owner_required");
} finally {
  await storageEvents.cancel();
  storageDatabase.close();
}

const normalized = normalizeAppPublisherRecipe({
  appId: "app_stranger",
  recipe: {
    kind: "bundled-html",
    entry: "bundle/index.html",
    assetBase: "./",
    backend: null,
    maxOutputBytes: 4096,
    assets: {
      maxManifestBytes: 4096,
      maxObjects: 4,
      maxObjectBytes: 4096,
      maxTotalBytes: 4096,
    },
  },
});
assert.equal(normalized.recipe.format, "assets");
assert.match(normalized.buildRecipeDigest, /^sha256:[a-f0-9]{64}$/);
assert.ok(
  createLocalArtifactWriter(
    "/tmp/oyster-stranger-artifacts",
    normalized.recipe.assets,
  ),
);

assert.throws(
  () =>
    normalizeAppPublisherRecipe({
      appId: "app_stranger",
      recipe: {
        entry: "../outside.js",
        backend: null,
        maxOutputBytes: 4096,
      },
    }),
  (error) =>
    error instanceof AppPublisherError &&
    error._tag === "AppPublisherError" &&
    error.stage === "configuration",
);

const {
  defaultTenant,
  tenantScope,
  singleTenant,
  implicitTenancy,
  tenantIdSchema,
} = await import("@fungi.computer/oyster/tenant");
const legacyScope = tenantScope(defaultTenant, "https://oyster.example");
assert.equal(legacyScope.durableName("registry"), "registry");
assert.equal(legacyScope.repositoryPrefix("bonsai"), "bonsai--");
const shopScope = tenantScope(
  Schema.decodeUnknownSync(tenantIdSchema)("shop-one"),
  "https://shop-one.oyster.example",
);
assert.equal(shopScope.repositoryPrefix("bonsai"), "t.shop-one--bonsai--");
assert.equal(
  await singleTenant("https://oyster.example").resolve(
    new Request("https://unknown.example"),
  ),
  null,
);
const tenantAuth = {
  authenticate: () => Promise.resolve({ kind: "refused", status: 403 }),
};
const tenancy = implicitTenancy("https://oyster.example", tenantAuth);
const selected = await tenancy.resolve(
  new Request("https://oyster.example/apps/notes"),
);
assert.equal(selected.auth, tenantAuth);
assert.equal(selected.scope.tenantId, defaultTenant);
assert.equal(selected.scope.workspacePrefix, "workspace/");
assert.equal(
  await tenancy.resolve(new Request("https://unknown.example")),
  null,
);

for (const status of [404, 429]) {
  const app = createOyster({
    tenantId: "default",
    bootUi: () => Promise.resolve({ kind: "passed" }),
    auth: {
      authenticate: async () => ({ kind: "refused", status, retryAfter: 9 }),
    },
    artifacts: { get: async () => null },
    installations: { get: async () => null, list: async () => [] },
    instances: {
      get: () => {
        throw new Error("Refused request reached an Instance");
      },
    },
  });
  const response = await app.request("/", { headers: { Accept: "text/html" } });
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Retry-After"), "9");
  assert.equal(response.headers.get("Location"), null);
}

const { appToolPolicySchema } = await import("@fungi.computer/oyster/apps");
assert.deepEqual(
  Schema.decodeUnknownSync(appToolPolicySchema)({
    level: "read",
    revision: "approved-1",
    grantedBy: "authenticated-member",
  }),
  { level: "read", revision: "approved-1", grantedBy: "authenticated-member" },
);
assert.throws(() =>
  Schema.decodeUnknownSync(appToolPolicySchema)({
    level: "read",
    revision: "old-policy",
  }),
);

// Tenancy: resolve provisioned tenants, verify identities, apply membership.
{
  const { createTenancy } = await import("@fungi.computer/oyster/tenancy");
  const { subdomain, path } =
    await import("@fungi.computer/oyster/tenancy/resolve");
  const { memoryRegistry } =
    await import("@fungi.computer/oyster/tenancy/registry");
  const registry = memoryRegistry();
  const identity = { provider: "fixture", subject: "owner" };
  const tenancy = createTenancy({
    resolve: subdomain("example.test"),
    registry,
    auth: [
      {
        id: "identity",
        authenticate: () => Promise.resolve({ kind: "identity", identity }),
      },
    ],
  });
  const tenant = await tenancy.create({
    handle: "alpha",
    origin: "https://alpha.example.test",
    domains: ["alpha.example.test"],
    owner: identity,
  });
  const request = new globalThis.Request(tenant.origin);
  assert.equal((await tenancy.resolve(request))?.id, tenant.id);
  assert.deepEqual(await tenancy.authenticate(request, tenant), {
    kind: "admitted",
    tenant,
    principal: {
      actor: { kind: "member", memberId: tenant.owners[0] },
      role: "owner",
    },
  });
  assert.equal(path("/t/:tenant").kind, "path");
  const { ownerKey } = await import("@fungi.computer/oyster/tenancy/owner-key");
  const { auth0 } = await import("@fungi.computer/oyster/tenancy/auth0");
  const ownerSecret = "packed-owner-secret-at-least-24-characters";
  const ownerAdapter = ownerKey({
    registry,
    sessions: () => bearerOnlySessions,
    keys: {
      get: () =>
        Promise.resolve({ key: ownerSecret, memberId: tenant.owners[0] }),
    },
  });
  assert.deepEqual(
    await ownerAdapter.authenticate(
      new globalThis.Request(tenant.origin, {
        headers: { Authorization: `Bearer ${ownerSecret}` },
      }),
      tenant,
    ),
    {
      kind: "principal",
      principal: {
        actor: { kind: "member", memberId: tenant.owners[0] },
        role: "owner",
      },
    },
  );
  const auth0Adapter = auth0({
    domain: "identity.example.test",
    clientId: "application",
    audience: "https://api.example.test",
  });
  assert.deepEqual(await auth0Adapter.authenticate(request, tenant), {
    kind: "pass",
  });
  const oyster = tenancy.oyster();
  const scoped = await oyster.resolve(request);
  assert.equal(scoped.scope.origin, tenant.origin);
  assert.deepEqual(await scoped.auth.authenticate(request), {
    kind: "admitted",
    principal: {
      actor: { kind: "member", memberId: tenant.owners[0] },
      role: "owner",
    },
  });
  assert.equal(
    await oyster.resolve(
      new globalThis.Request("https://unknown.example.test"),
    ),
    null,
  );
  assert.equal(
    "oyster" in
      createTenancy({ registry, resolve: path("/t/:tenant"), auth: [] }),
    false,
  );

  const { coldTenantDirectory } =
    await import("@fungi.computer/oyster/tenancy/cold-directory");
  const { tenantScope } = await import("@fungi.computer/oyster/tenant");
  const coldSelected = await coldTenantDirectory(registry).resolve(
    tenantScope(tenant.id, tenant.origin),
  );
  assert.ok(coldSelected);
  assert.deepEqual(
    await coldSelected.auth.resolve({
      kind: "member",
      memberId: tenant.owners[0],
    }),
    {
      actor: { kind: "member", memberId: tenant.owners[0] },
      role: "owner",
      membershipVersion: (
        await registry.memberById(tenant.id, tenant.owners[0])
      ).membershipVersion,
    },
  );
  assert.equal(
    await coldSelected.auth.resolve({
      kind: "team-key",
      keyId: tenant.owners[0],
    }),
    null,
  );
  assert.deepEqual(await coldSelected.auth.authenticate(request), {
    kind: "refused",
    status: 401,
  });
  await registry.setStatus(tenant.id, "suspended");
  assert.equal(
    await coldSelected.auth.resolve({
      kind: "member",
      memberId: tenant.owners[0],
    }),
    null,
  );

  await registry.setStatus(tenant.id, "active");

  await tenancy.delete(tenant.id);
  assert.deepEqual(await scoped.auth.authenticate(request), {
    kind: "refused",
    status: 404,
  });
  assert.equal(await tenancy.resolve(request), null);

  assert.equal(
    await coldSelected.auth.resolve({
      kind: "member",
      memberId: tenant.owners[0],
    }),
    null,
  );
}

import { decodeMachineAgentHome } from "@fungi.computer/oyster/machine-link";
assert.deepEqual(decodeMachineAgentHome({ kind: "hosted" }), {
  kind: "hosted",
});
assert.deepEqual(
  decodeMachineAgentHome({ kind: "machine", deviceId: "device-one" }),
  { kind: "machine", deviceId: "device-one" },
);
assert.throws(
  () =>
    decodeMachineAgentHome({
      kind: "machine",
      deviceId: "device-one",
      memberId: "member-one",
    }),
  Schema.isSchemaError,
);

// The prepared artifact owns its runtime resources and dependency metadata.
// Agar's authoring package metadata is no longer an installed SDK contract.
const packageMetadataPath = findPackageJSON(
  "@fungi.computer/oyster",
  import.meta.url,
);
assert.ok(packageMetadataPath);
const packageMetadata = JSON.parse(await readFile(packageMetadataPath, "utf8"));
assert.equal(packageMetadata.dependencies["@opentui/keymap"], undefined);

// The host executes the Computer's bin directly. A synthetic bundler entry must
// preserve its shebang, and its complete lazy-provider graph must load first.
const computer = spawnSync("./node_modules/.bin/fungi-local-computer", [], {
  encoding: "utf8",
  timeout: 30_000,
});
assert.equal(computer.error, undefined);
assert.equal(computer.status, 1);
assert.equal(computer.stdout, '{"kind":"no_runtime","reason":"runtime"}\n');

// Optional SDK peers remain separate from the dependencies fetched by the
// bundled CLI.
const optionalPeers = Object.keys(packageMetadata.peerDependenciesMeta);
assert.deepEqual(
  optionalPeers.filter((name) => name in packageMetadata.dependencies),
  [],
  "an optional peer must not also be installed with `npx oyster try`",
);
for (const name of optionalPeers) {
  const spec = packageMetadata.peerDependencies[name];
  const installed = Schema.decodeUnknownSync(
    Schema.Struct({ version: Schema.String }),
  )(
    JSON.parse(
      await readFile(
        new URL(`./node_modules/${name}/package.json`, import.meta.url),
        "utf8",
      ),
    ),
  );
  // Exactness is the publication's choice, not another package-name policy.
  if (valid(spec) === spec) assert.equal(installed.version, spec);
  else
    assert.ok(
      satisfies(installed.version, spec),
      `${name} must satisfy ${spec}`,
    );
  assert.equal(packageMetadata.peerDependenciesMeta[name].optional, true);
}
assert.equal(packageMetadata.peerDependenciesMeta.openai, undefined);
assert.equal(
  packageMetadata.peerDependenciesMeta["@anthropic-ai/sdk"],
  undefined,
);

// The original-byte owner is usable without importing the Worker route graph.
const { originalFileResponse } =
  await import("@fungi.computer/oyster/files/response");
const original = originalFileResponse(new globalThis.Blob(["hello"]).stream(), {
  contentType: "text/html",
  length: 5,
  range: { offset: 1, total: 10 },
});
assert.equal(original.status, 206);
assert.equal(original.headers.get("Content-Range"), "bytes 1-5/10");
assert.equal(original.headers.get("Content-Security-Policy"), "sandbox");
assert.equal(original.headers.get("X-Content-Type-Options"), "nosniff");
assert.equal(await original.text(), "hello");

const { createMemberUiConnection } =
  await import("@fungi.computer/oyster/member-ui");
const { Knapsack } = await import("@fungi.computer/knapsack");
const memberUi = createMemberUiConnection({
  id: "consumer-member-ui",
  create: Knapsack.ui,
  hasSession: () => Promise.resolve(true),
  isChannelSession: () => true,
});
try {
  const outside = await memberUi.fetch(
    new Request("https://owner/browser/sessions/outside/browser/events"),
  );
  assert.equal(outside.status, 404);
} finally {
  await memberUi.close();
}

// With the README's peers installed, no public entry misses a package.
for (const entry of Object.keys(packageMetadata.exports))
  await import(`@fungi.computer/oyster${entry.slice(1)}`).catch((cause) => {
    // Worker entries load only in workerd, which supplies this scheme.
    if (cause.code !== "ERR_UNSUPPORTED_ESM_URL_SCHEME")
      throw new Error(`${entry} does not load`, { cause });
  });

// celld is a Linux host. The proof itself stays in the repository, beside the
// pinned celld; `pnpm run stranger` names the package that owns both.
if (process.platform === "linux") {
  assert.ok(process.env.npm_package_json, "run this through `pnpm stranger`");
  const { proveCelldStart } = await import(
    new URL(
      "./test/stranger/celld-runtime.mjs",
      pathToFileURL(process.env.npm_package_json),
    ).href
  );
  await proveCelldStart(import.meta.dirname);
}

import {
  DiscordBotError,
  discoverDiscordBot,
  verifyDiscordBotChannel,
} from "@fungi.computer/oyster/channels/discord-bot";
const noDiscordFetch = () => {
  throw new Error("Invalid bot input must not call Discord");
};
await assert.rejects(discoverDiscordBot(noDiscordFetch, { botToken: "" }), {
  code: "invalid_token",
});
await assert.rejects(
  verifyDiscordBotChannel(noDiscordFetch, {
    botToken: "",
    guildId: "2345678901234567890",
    channelId: "3456789012345678901",
  }),
  { code: "invalid_token" },
);
assert.equal(new DiscordBotError("invalid_token").code, "invalid_token");
