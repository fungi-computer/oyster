import { admittedBackgroundOrigins } from "../src/internal/background-origins.js";
import { memoryOwnerSessions } from "./owner-sessions.fixture.js";
import { deriveDeclaredOperations } from "../src/apps/operations.js";
import { invocationCallerContext } from "../src/invocation.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readAppFailure } from "@fungi.computer/agar";
import type { AppInstanceErrorCode } from "../src/index.js";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import {
  createInstallationOperations,
  installationOperationsPort,
  installationOperationSchema,
  installationCommandIds,
} from "../src/installation-operations.js";
import { executeInstallation } from "../src/installation-execution.js";
import { observeInstallation } from "../src/installation-client.js";
import { defaultTenant } from "../src/tenant.js";
import * as hostModule from "@fungi.computer/oyster/host";
import { deliverBackground } from "../src/internal/delivery.js";
import {
  backgroundWakeSchema,
  backgroundOriginKey,
  admitClaimedOrigin,
} from "@fungi.computer/puffball/background-replay";
import * as Effect from "effect/Effect";
import * as z from "zod";
import { createOysterRootData } from "../src/root-data.js";
import * as Schema from "effect/Schema";
import type { AppMethodReply } from "@fungi.computer/agar/backend";
import {
  createAppBuild,
  appDeclarationSchema,
  type AppDeclaration,
  type AppUiBuild,
  type AppBackendBuild,
} from "@fungi.computer/puffball/app";
import { parseArtifactRef } from "@fungi.computer/puffball";
import { sha256DigestSchema } from "@fungi.computer/puffball/effect";
import {
  createOyster,
  installOrSelect,
  type OysterHost,
  type InstanceResult,
} from "../src/host.js";
import type { TenantPrincipal } from "@fungi.computer/oyster/tenant";
import {
  parseRelease,
  sha256,
  verifyRelease,
} from "@fungi.computer/oyster/host";
import { fileCapabilities } from "../src/files.js";
import { settingsCapability } from "../src/settings-rail/index.js";
import * as offered from "../src/settings-rail/offered.js";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { cloudflareAccess } from "../src/tenancy/cloudflare-access.js";
import { createTenancy } from "../src/tenancy/index.js";
import { memoryRegistry } from "../src/tenancy/registry.js";
import { hosts } from "../src/tenancy/resolve.js";
import { installationSchema } from "@fungi.computer/nacre/app-permissions";
import {
  appPermissionPageSchema,
  appPermissionsWireSchema,
  pendingCapabilities,
} from "@fungi.computer/nacre/app-permissions";
import type { AppToolPolicy } from "../src/apps/tools.js";
import type { InvocationFacts } from "../src/invocation.js";
import type { UiBootCheckOutcome } from "../src/boot-gate.js";
import { ownerKeyCookieName, ownerOrKeyAuth } from "../src/auth.js";
import { createBuildJobLog } from "../src/build/job-log.js";
import { parse } from "hono/utils/cookie";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const database of databases.splice(0).reverse()) database.close();
});

/** The real Cloudflare Access sign-in, over keys made here, for the one owner. */
async function accessSignIn() {
  const teamDomain = "team.cloudflareaccess.com";
  const audience = "a".repeat(64);
  const provider = `https://${teamDomain}`;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const keys = [
    { ...(await exportJWK(publicKey)), kid: "current", alg: "RS256" },
  ];
  const registry = memoryRegistry();
  const tenant = await registry.create({
    handle: "aa",
    origin: "https://oyster.test",
    // The fixture asks at localhost and Oyster asks itself at its own address.
    domains: ["oyster.test", "localhost"],
    owner: { provider, subject: "access-owner" },
  });
  const tenancy = createTenancy({
    registry,
    resolve: hosts(registry),
    auth: [
      cloudflareAccess({
        teamDomain,
        audience,
        fetch: () => Promise.resolve(Response.json({ keys })),
      }),
      {
        id: "terminal",
        authenticate: () => Promise.resolve({ kind: "refused", status: 401 }),
      },
    ],
  });
  const authenticate: OysterHost["auth"]["authenticate"] = (request) =>
    tenancy.authenticate(request, tenant);
  const assertion = await new SignJWT({ type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: "current" })
    .setIssuer(provider)
    .setAudience([audience])
    .setSubject("access-owner")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
  return { authenticate, assertion };
}

/** HTTP/domain proof with the real retained owner and executor, not a native alarm proof. */
async function fixture(
  withMethods = false,
  withSync = false,
  twoOrigins = false,
  ungrantedOrigin = false,
  ownerAccess: "team.shell" | "team.settings" | null = null,
  legacyRoot = false,
) {
  const ui = new TextEncoder().encode("<!doctype html><title>Notes</title>");
  const uiRef = parseArtifactRef("artifact:notes-ui");
  const rootRef = parseArtifactRef("artifact:notes-root");
  const baseDeclaration = Schema.decodeUnknownSync(appDeclarationSchema)({
    capabilities: [
      "computer.readFile",
      ...(ungrantedOrigin ? ["computer.writeFile"] : []),
      ...(ownerAccess === null ? [] : [ownerAccess]),
    ],
    handlers: [],
    roles:
      ownerAccess === null
        ? []
        : [ownerAccess === "team.shell" ? "shell" : "settings"],
    commands: [],
    gills: [],
  });
  let declaration = withMethods
    ? Schema.decodeUnknownSync(appDeclarationSchema)({
        ...baseDeclaration,
        backend: {
          bindings: [
            {
              name: "COMPUTER",
              operations: ungrantedOrigin ? ["read", "write"] : ["read"],
            },
          ],
        },
        api: {
          methods: {
            read: {
              description: "Read",
              effect: "read",
              requires: ["computer.readFile"],
              input: { type: "object" },
              output: { type: "object" },
            },
            write: {
              description: "Write",
              effect: "write",
              requires: ["computer.readFile"],
              input: { type: "object" },
              output: { type: "object" },
            },
            external: {
              description: "External",
              effect: "external",
              requires: [],
              input: { type: "object" },
              output: { type: "object" },
            },
          },
        },
      })
    : baseDeclaration;
  if (twoOrigins) {
    if (declaration.api === undefined) throw new Error("Origin API missing");
    declaration = Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      api: {
        ...declaration.api,
        methods: {
          ...declaration.api.methods,
          otherWrite: {
            ...declaration.api.methods.write,
            description: "Other queued origin",
            requires: ungrantedOrigin
              ? ["computer.writeFile"]
              : ["computer.readFile"],
          },
        },
      },
    });
  }
  if (withSync) {
    declaration = Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      backend: { ...declaration.backend, sync: { method: "continueWrite" } },
      api: {
        methods: {
          ...declaration.api?.methods,
          continueWrite: {
            description: "Continue queued writes",
            effect: "write",
            requires: ungrantedOrigin
              ? ["computer.readFile", "computer.writeFile"]
              : ["computer.readFile"],
            input: { type: "object" },
            output: {
              type: "object",
              properties: { more: { type: "boolean" } },
              required: ["more"],
              additionalProperties: false,
            },
          },
        },
      },
    });
  }
  const uiBuild: AppUiBuild = {
    artifactRef: uiRef,
    digest: Schema.decodeUnknownSync(sha256DigestSchema)(await sha256(ui)),
    version: "1",
    byteLength: ui.byteLength,
    mediaType: "text/html; charset=utf-8",
  };
  const backendRef = parseArtifactRef("artifact:notes-backend");
  const backendBytes = new TextEncoder().encode(
    JSON.stringify({
      runtime: { kind: "durable-facet", stateSchema: 1 },
      compatibilityDate: "2026-09-04",
      exportName: "Notes",
      code: "export class Notes {}",
    }),
  );
  const backendBuild: AppBackendBuild | null = withMethods
    ? {
        artifactRef: backendRef,
        digest: Schema.decodeUnknownSync(sha256DigestSchema)(
          await sha256(backendBytes),
        ),
        version: "1",
        byteLength: backendBytes.byteLength,
        mediaType: "application/vnd.fungi.app-backend+json",
      }
    : null;
  if (legacyRoot)
    declaration = Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      gills: [{ view: "rows", id: "inbox", title: "Inbox", source: "read" }],
    });
  const build = createAppBuild(uiBuild, backendBuild, declaration);
  // A root published before Gill views existed named none: its bytes are the
  // immutable, digest-addressed record, so the view is stripped from them.
  const written = JSON.stringify(
    legacyRoot && build.declaration?.gills !== undefined
      ? {
          ...build,
          declaration: {
            ...build.declaration,
            gills: build.declaration.gills.flatMap((gill) =>
              gill.view === "rows"
                ? [{ id: gill.id, title: gill.title, source: gill.source }]
                : [],
            ),
          },
        }
      : build,
  );
  const root = new TextEncoder().encode(written);
  const release = parseRelease({
    appId: "app_notes",
    releaseId: "rel_notes",
    artifact: {
      artifactRef: rootRef,
      artifactDigest: await sha256(root),
      provenance: {
        sourceRevision: `git:${"a".repeat(40)}`,
        sourceTreeDigest: `sha256:${"b".repeat(64)}`,
        buildRecipeDigest: `sha256:${"c".repeat(64)}`,
      },
    },
  });
  const artifacts = new Map<string, Uint8Array>([
    [uiRef, ui],
    [rootRef, root],
    [backendRef, backendBytes],
  ]);
  type Record = NonNullable<
    Awaited<ReturnType<OysterHost["installations"]["get"]>>
  >;
  const records = new Map<string, Record>();
  const calls: InvocationFacts[] = [];
  const capabilities = fileCapabilities({
    stat: () => Promise.resolve(null),
    list: () => Promise.resolve(null),
    read: () => Promise.resolve(new TextEncoder().encode("fixture note")),
    readStream: () =>
      Promise.resolve({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("fixture note"));
            controller.close();
          },
        }),
        total: 12,
        length: 12,
      }),
    write: () => Promise.reject(new Error("Read-only fixture")),
    create: () => Promise.reject(new Error("Read-only fixture")),
    delete: () => Promise.reject(new Error("Read-only fixture")),
    mkdir: () => Promise.reject(new Error("Read-only fixture")),
    replace: () => Promise.reject(new Error("Read-only fixture")),
  });
  // Null is an anonymous request: authentication refuses it with 401.
  let principal: TenantPrincipal | null = {
    actor: { kind: "member", memberId: "owner" },
    role: "owner",
  };
  let signIn: OysterHost["auth"]["authenticate"] | undefined;
  let toolPolicy: AppToolPolicy | null = null;
  let toolPolicyCalls = 0;
  let resolvedPrincipal: TenantPrincipal | null = principal;
  const refusals: InvocationFacts[] = [];
  let resolutionCalls = 0;
  let callRefusal: AppInstanceErrorCode | null = null;
  const bootUiCalls: string[] = [];
  const bootUiWaits: (number | undefined)[] = [];
  const preparationChecks: ("defer-first-run" | undefined)[] = [];
  let bootUiHandler: () => Promise<UiBootCheckOutcome> = () =>
    Promise.resolve({ kind: "passed" });
  const host: OysterHost = {
    tenantId: defaultTenant,
    homeInstallationId: "configured-home",
    bootUi: (_release, openWithinMs) => {
      bootUiCalls.push("check");
      bootUiWaits.push(openWithinMs);
      return bootUiHandler();
    },
    appToolPolicy: () => {
      toolPolicyCalls += 1;
      return toolPolicy;
    },
    // A key's App access is its own Ear Tag grants, not this policy; mirror
    // the same fixture-wide `toolPolicy` into one key's live grants so
    // `it.each(toolPrincipals)` drives both actor kinds from one setter.
    keys: {
      live: (keyId) => {
        toolPolicyCalls += 1;
        return Promise.resolve(
          keyId !== "key" || toolPolicy === null
            ? null
            : {
                keyId,
                owner: toolPolicy.grantedBy,
                grantVersion: 1,
                grants: [
                  {
                    capability:
                      toolPolicy.level === "write" ? "apps.use" : "apps.read",
                    targets: { kind: "all" },
                  },
                ],
              },
        );
      },
    },
    auth: {
      resolve: (actor) => {
        resolutionCalls += 1;
        return Promise.resolve(
          actor.kind === "member" ? resolvedPrincipal : null,
        );
      },
      authenticate: (request) =>
        signIn?.(request) ??
        Promise.resolve(
          principal === null
            ? { kind: "refused", status: 401 }
            : { kind: "admitted", principal },
        ),
    },
    artifacts: {
      get: (ref) => Promise.resolve(artifacts.get(ref) ?? null),
      put: (ref, bytes) => {
        artifacts.set(ref, bytes);
        return Promise.resolve();
      },
    },
    installations: {
      generation: () => Promise.resolve("fixture-generation"),
      list: () => Promise.resolve([...records.values()]),
      get: (id) => Promise.resolve(records.get(id) ?? null),
      compareAndPut: (record, expectedAuthorityVersion, expectedGeneration) => {
        if (expectedGeneration !== "fixture-generation")
          return Promise.resolve({ ok: false, code: "stale_authority" });
        if (
          (records.get(record.installationId)?.authority.authorityVersion ??
            0) !== expectedAuthorityVersion
        )
          return Promise.resolve({ ok: false, code: "stale_authority" });
        records.set(record.installationId, record);
        return Promise.resolve({ ok: true });
      },
    },
    instances: {
      get: () => {
        if (!withMethods)
          throw new Error("A UI-only Release must not execute a backend");
        return {
          regionConnect: () =>
            Promise.reject(new Error("No Region in this fixture")),
          prepare: (_state, _release, uiCheck) => {
            preparationChecks.push(uiCheck);
            return Promise.resolve({
              ok: true,
              value:
                uiCheck === "defer-first-run"
                  ? {
                      kind: "not_checked" as const,
                      code: "boot_deferred" as const,
                    }
                  : { kind: "passed" as const },
            });
          },
          apply: (state) =>
            Promise.resolve({
              ok: true,
              value: {
                ...state,
                stateSchema: 1,
                desiredStatus: state.status,
                status: "active",
              },
            }),
          call: (facts): Promise<InstanceResult<AppMethodReply>> => {
            calls.push(facts);
            if (callRefusal !== null)
              return Promise.resolve({ ok: false, code: callRefusal });
            const value: Schema.Json = withSync ? { more: false } : {};
            return Promise.resolve({ ok: true, value: { kind: "ok", value } });
          },
          syncRefused: (facts) => {
            refusals.push(facts);
            return Promise.resolve();
          },
          gill: () => Promise.reject(new Error("Unexpected Gill read")),
          fetch: () => Promise.reject(new Error("Unexpected backend fetch")),
          onGitPush: () => Promise.reject(new Error("Unexpected Git push")),
          authorizeGitPush: () =>
            Promise.reject(new Error("Unexpected Git policy")),
        };
      },
    },
    capabilities,
  };
  const originKey = await backgroundOriginKey(
    "fixture-background-origin-secret",
  );
  Object.assign(host, {
    backgroundOriginKey: () => Promise.resolve(originKey),
  });
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  if (ownerAccess === "team.settings") {
    const root = createOysterRootData({
      installations: host.installations,
      artifacts: host.artifacts,
      resolveRelease: (value) => verifyRelease(host.artifacts, value),
      sql: fromNodeSqlite(database).sql,
      commit: (body) => Effect.sync(body),
    });
    Object.assign(host, {
      capabilities: [
        ...capabilities,
        settingsCapability(() => Promise.resolve(app)),
      ],
      workbench: { directory: root.directory.bind(root) },
    });
  }
  let requestedWakes = 0;
  const selectionAdmissions = new Map<
    string,
    {
      admitted(): void;
      acknowledged: Promise<undefined>;
    }
  >();
  const runtime = await createInstallationOperations({
    owner: fromNodeSqlite(database),
    registryName: "registry",
    generation: () => "fixture-generation",
    get: (id) => records.get(id) ?? null,
    compareAndPut: (record, expected, generation) =>
      host.installations.compareAndPut(record, expected, generation),
    execute: (command) => executeInstallation(host, command),
    scheduleWake: () => {
      requestedWakes++;
      return Promise.resolve();
    },
  });
  const operations = installationOperationsPort(
    async (request) => {
      const reply = await runtime.dispatch(request);
      if (request.action === "admit") {
        const barrier = selectionAdmissions.get(request.input.requestId);
        if (barrier !== undefined) {
          barrier.admitted();
          await barrier.acknowledged;
        }
      }
      return reply;
    },
    { tenantId: defaultTenant, origin: "https://oyster.test" },
  );
  Object.assign(host.installations, { operations });
  const app = createOyster(host);
  const tickRequestedWake = async () => {
    expect(requestedWakes).toBeGreaterThan(0);
    requestedWakes = 0;
    // Explicit maintained owner execution, never a status-triggered tick or
    // a test scheduler pretending to be a durable platform alarm.
    await runtime.tick();
  };
  async function completePost(
    installationId = "notes",
    candidate = release,
    firstRunUiCheck = false,
    addBack = false,
  ) {
    requestedWakes = 0;
    const requestId = installationCommandIds.request.generate();
    const response = await app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": requestId,
      },
      body: JSON.stringify({
        installationId,
        release: candidate,
        firstRunUiCheck,
        ...(addBack && { addBack }),
      }),
    });
    expect(response.status).toBe(202);
    const initial = installationOperationSchema.parse(await response.json());
    expect(initial).toMatchObject({
      state: "pending",
      requestId,
      requestedInstallationId: installationId,
    });
    await tickRequestedWake();
    return observeInstallation({
      initial,
      requestId,
      signal: new AbortController().signal,
      read: async () => {
        const status = await app.request(
          `/api/installations/${installationId}/status?requestId=${requestId}`,
        );
        expect(status.status).toBe(200);
        return installationOperationSchema.parse(await status.json());
      },
    });
  }
  async function install(
    installationId = "notes",
    candidate = release,
    firstRunUiCheck = false,
  ) {
    const result = await completePost(
      installationId,
      candidate,
      firstRunUiCheck,
    );
    expect(result.state).toBe("succeeded");
    if (result.state !== "succeeded" || result.installation === null)
      throw new Error("Exact installation did not apply");
    return result.installation;
  }
  /** The Workflow node's host entry, run through the same explicit owner tick. */
  async function workflowSelect(candidate: typeof release) {
    requestedWakes = 0;
    const requestId = installationCommandIds.request.generate();
    const admitted = Promise.withResolvers<undefined>();
    const acknowledged = Promise.withResolvers<undefined>();
    selectionAdmissions.set(requestId, {
      admitted: () => {
        admitted.resolve(undefined);
      },
      acknowledged: acknowledged.promise,
    });
    const response = installOrSelect(
      host,
      "notes",
      candidate,
      { actor: { kind: "member", memberId: "owner" }, role: "owner" },
      "install-or-select",
      "workflow",
      requestId,
    );
    try {
      await admitted.promise;
      await tickRequestedWake();
    } finally {
      acknowledged.resolve(undefined);
      selectionAdmissions.delete(requestId);
    }
    return response;
  }
  /** Run the durable owner until a request that waits for it has answered. */
  async function settle(pending: Promise<Response>) {
    requestedWakes = 0;
    const unanswered = Symbol("unanswered");
    for (;;) {
      const response = await Promise.race([
        pending,
        new Promise<typeof unanswered>((resolve) => {
          setTimeout(() => {
            resolve(unanswered);
          }, 1);
        }),
      ]);
      if (response !== unanswered) return response;
      if (requestedWakes > 0) await tickRequestedWake();
    }
  }
  async function select(candidate: typeof release) {
    requestedWakes = 0;
    const requestId = installationCommandIds.request.generate();
    const admitted = Promise.withResolvers<undefined>();
    const acknowledged = Promise.withResolvers<undefined>();
    selectionAdmissions.set(requestId, {
      admitted: () => {
        admitted.resolve(undefined);
      },
      acknowledged: acknowledged.promise,
    });
    const response = app.request("/api/installations/notes/release", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": requestId,
      },
      body: JSON.stringify(candidate),
    });
    try {
      // Hold only the RPC acknowledgement so the explicit owner execution can
      // finish before PUT's first observation. No fake completion response.
      await admitted.promise;
      await tickRequestedWake();
    } finally {
      acknowledged.resolve(undefined);
      selectionAdmissions.delete(requestId);
    }
    return response;
  }
  async function upgradedRelease(
    withOpenMethod = false,
    capabilities?: AppDeclaration["capabilities"],
  ) {
    const upgradedDeclaration: typeof declaration = withOpenMethod
      ? Schema.decodeUnknownSync(appDeclarationSchema)({
          ...declaration,
          capabilities: [...declaration.capabilities, "apps.open"],
          api: {
            methods: {
              ...declaration.api?.methods,
              open: {
                description: "Open an App",
                effect: "write",
                requires: ["apps.open"],
                input: { type: "object" },
                output: { type: "object" },
              },
            },
          },
        })
      : {
          ...declaration,
          displayName: "Field Notes",
          capabilities: capabilities ?? [
            "computer.readFile",
            "computer.writeFile",
          ],
        };
    const upgradedBuild = createAppBuild(
      uiBuild,
      withOpenMethod ? backendBuild : null,
      upgradedDeclaration,
    );
    const bytes = new TextEncoder().encode(JSON.stringify(upgradedBuild));
    const ref = parseArtifactRef("artifact:notes-upgraded-root");
    artifacts.set(ref, bytes);
    return parseRelease({
      ...release,
      releaseId: "rel_notesupgraded",
      artifact: {
        ...release.artifact,
        artifactRef: ref,
        artifactDigest: await sha256(bytes),
      },
    });
  }
  async function replaceOrigin(name: string) {
    if (declaration.api === undefined) throw new Error("Origin API missing");
    const method = declaration.api.methods[name];
    if (method === undefined) throw new Error("Origin method missing");
    const changed = Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      api: {
        ...declaration.api,
        methods: {
          ...declaration.api.methods,
          [name]: { ...method, effect: "read" },
        },
      },
    });
    const changedBuild = createAppBuild(uiBuild, backendBuild, changed);
    const bytes = new TextEncoder().encode(JSON.stringify(changedBuild));
    const ref = parseArtifactRef("artifact:notes-origin-replacement");
    artifacts.set(ref, bytes);
    const next = parseRelease({
      ...release,
      releaseId: "rel_originreplacement",
      artifact: {
        ...release.artifact,
        artifactRef: ref,
        artifactDigest: await sha256(bytes),
      },
    });
    const response = await select(next);
    expect(response.status).toBe(200);
  }
  async function approveReadOnly() {
    const current = records.get("notes");
    if (current === undefined) throw new Error("Installation missing");
    const changes = current.authority.approvedGrants
      .filter((grant) => grant.capability !== "computer.readFile")
      .map(({ capability }) => ({ capability, grant: null }));
    const response = await app.request("/api/installations/notes/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeGeneration: "fixture-generation",
        authorityVersion: current.authority.authorityVersion,
        artifactDigest: current.release.artifact.artifactDigest,
        declaredOperationsDigest: await liveOperationsDigest(app, "notes"),
        command: {
          kind: "change-grants",
          changes,
        },
      }),
    });
    expect(response.status).toBe(200);
    return installationSchema.parse(await response.json());
  }
  return {
    app,
    host,
    database,
    bootUiCalls,
    bootUiWaits,
    preparationChecks,
    setBootUi: (handler: typeof bootUiHandler) => {
      bootUiHandler = handler;
    },
    originKey,
    replaceOrigin,
    approveReadOnly,
    refusals,
    resolutionCalls: () => resolutionCalls,
    refuseCalls: (code: AppInstanceErrorCode | null) => {
      callRefusal = code;
    },
    toolPolicyCalls: () => toolPolicyCalls,
    setResolvedPrincipal: (value: TenantPrincipal | null) => {
      resolvedPrincipal = value;
    },
    records,
    install,
    completePost,
    select,
    settle,
    workflowSelect,
    upgradedRelease,
    release,
    calls,
    setPrincipal: (value: TenantPrincipal | null) => {
      principal = value;
    },
    /** Sign every request in with this, in place of the fixture's person. */
    setSignIn: (value: OysterHost["auth"]["authenticate"]) => {
      signIn = value;
    },
    setToolPolicy: (value: AppToolPolicy | null) => {
      toolPolicy = value;
    },
  };
}

it("reserves build-log artifact refs from owner uploads without blocking opaque App refs", async () => {
  const { app, host } = await fixture();
  const logRef = parseArtifactRef(`artifact:build-log-build_${"a".repeat(32)}`);
  const log = await createBuildJobLog();
  log.append(new TextEncoder().encode("actual build output\n"));
  const stored = new TextEncoder().encode(JSON.stringify(log.finish()));
  await host.artifacts.put(logRef, stored);

  const upload = async (ref: string, bytes: Uint8Array) =>
    app.request(
      `/api/artifacts/${encodeURIComponent(ref)}?digest=${encodeURIComponent(await sha256(bytes))}`,
      { method: "PUT", body: bytes },
    );
  const fabricated = new TextEncoder().encode(
    JSON.stringify({
      encoding: "base64url",
      output: "ZmFicmljYXRlZA",
      truncated: null,
    }),
  );
  const refused = await upload(logRef, fabricated);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({
    error: "build_job_log_ref_reserved",
  });
  expect(await host.artifacts.get(logRef)).toEqual(stored);

  const uiRef = parseArtifactRef("artifact:ui");
  const ui = new TextEncoder().encode("<h1>App UI</h1>");
  expect((await upload(uiRef, ui)).status).toBe(204);
  expect(await host.artifacts.get(uiRef)).toEqual(ui);
});

it("installs and resolves a stored Release root written before Gill views existed", async () => {
  const f = await fixture(true, false, false, false, null, true);
  const rootBytes = await f.host.artifacts.get(f.release.artifact.artifactRef);
  if (rootBytes === null) throw new Error("Seeded root missing");
  const stored = new TextDecoder().decode(rootBytes);
  expect(stored).toContain('"gills":[{"id":"inbox"');
  expect(stored).not.toContain('"view"');
  // Decoding names the view; the stored bytes keep their digest.
  const resolved = await hostModule.resolveBackend(f.host.artifacts, f.release);
  expect(resolved?.declaration?.gills).toEqual([
    { id: "inbox", view: "rows", title: "Inbox", source: "read" },
  ]);
  expect(await sha256(rootBytes)).toBe(f.release.artifact.artifactDigest);
  const verified = await hostModule.verifyRelease(f.host.artifacts, f.release);
  expect(verified.declaration?.gills?.[0]).toMatchObject({ view: "rows" });
  // The whole install path admits the same root.
  const record = await f.install();
  expect(record.release.artifact.artifactDigest).toBe(
    f.release.artifact.artifactDigest,
  );
});

it("records the owner's explicit operation approval at the installation HTTP boundary", async () => {
  const { install } = await fixture();
  const record = await install();
  expect(installationSchema.safeParse(record).success).toBe(true);
  expect(record.authority).toMatchObject({
    approval: {
      by: { kind: "member", memberId: "owner" },
      authorityVersion: 1,
    },
    approvedGrants: [
      {
        capability: "computer.readFile",
        operations: ["route:computer.readFile:open"],
        resources: "tenant-scope",
      },
    ],
  });
});

it("previews what a fresh install asks for without installing anything", async () => {
  const { app, release } = await fixture();
  const preview = (body: Schema.Json) =>
    app.request("/api/installations/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const response = await preview({ release });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    name: release.appId,
    capabilities: ["computer.readFile"],
    builtInAccess: null,
    update: null,
  });
  expect((await preview({})).status).toBe(400);
  expect(await (await app.request("/api/installations")).json()).toEqual([]);
});

it("previews an update as keeping its grants, naming what newly waits for approval", async () => {
  const f = await fixture();
  await f.install();
  const response = await f.app.request("/api/installations/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      release: await f.upgradedRelease(),
      installationId: "notes",
    }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    // The name its owner knows, not the App id.
    name: "Field Notes",
    update: { installationId: "notes", needsApproval: ["computer.writeFile"] },
  });
});

it("removes an App with its data and approvals kept, and adds the same one back", async () => {
  const f = await fixture();
  await f.install();
  const before = f.records.get("notes");
  const put = (status: string) =>
    f.app.request("/api/installations/notes/status", {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
  expect((await put("deleted")).status).toBe(400);
  expect((await put("disabled")).status).toBe(200);
  // Asked twice, it is still one removal.
  expect((await put("disabled")).status).toBe(200);
  const removed = f.records.get("notes");
  expect(removed).toMatchObject({
    status: "disabled",
    instanceId: before?.instanceId,
    authority: { authorityVersion: 2 },
  });
  expect((await put("enabled")).status).toBe(200);
  expect(f.records.get("notes")).toMatchObject({
    status: "enabled",
    instanceId: before?.instanceId,
    authority: {
      approvedGrants: before?.authority.approvedGrants,
    },
  });
});

it("keeps the App that is the desktop until another one is chosen", async () => {
  const f = await fixture(false, false, false, false, "team.shell");
  const installed = await f.install();
  const approved = await f.app.request("/api/installations/notes/grants", {
    method: "PUT",
    body: JSON.stringify({
      storeGeneration: "fixture-generation",
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
      declaredOperationsDigest: await liveOperationsDigest(f.app, "notes"),
      command: {
        kind: "change-grants",
        changes: [
          {
            capability: "team.shell",
            grant: { operations: [], resources: "tenant-scope" },
          },
        ],
      },
    }),
  });
  expect(approved.status).toBe(200);
  const { sql } = fromNodeSqlite(f.database);
  const root = createOysterRootData({
    installations: f.host.installations,
    artifacts: f.host.artifacts,
    sql,
    commit: (body) => Effect.sync(body),
    resolveRelease: (release) =>
      hostModule.verifyRelease(f.host.artifacts, release),
  });
  Object.assign(f.host, { workbench: { directory: () => root.directory() } });
  const response = await f.app.request("/api/installations/notes/status", {
    method: "PUT",
    body: JSON.stringify({ status: "disabled" }),
  });
  expect(response.status).toBe(409);
  expect(await response.text()).toContain(
    "This App is your desktop. Choose another desktop first.",
  );
  expect(f.records.get("notes")?.status).toBe("enabled");
});

it("lists a removed App with what it may do again until it is back", async () => {
  const f = await fixture();
  await f.install();
  const removed = async () =>
    z
      .object({ apps: z.array(z.json()) })
      .parse(await (await f.app.request("/api/installations/removed")).json())
      .apps;
  const switchTo = (status: "enabled" | "disabled") =>
    f.app.request("/api/installations/notes/status", {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
  expect(await removed()).toEqual([]);
  expect((await switchTo("disabled")).status).toBe(200);
  expect(await removed()).toEqual([
    {
      installationId: "notes",
      name: "notes",
      icon: null,
      approved: f.records
        .get("notes")
        ?.authority.approvedGrants.map(({ capability }) => capability),
    },
  ]);
  expect((await switchTo("enabled")).status).toBe(200);
  expect(await removed()).toEqual([]);
});

it("brings a removed App back when its owner installs it, and leaves it off for a starter set", async () => {
  const f = await fixture();
  await f.install();
  const instanceId = f.records.get("notes")?.instanceId;
  await f.app.request("/api/installations/notes/status", {
    method: "PUT",
    body: JSON.stringify({ status: "disabled" }),
  });
  await f.completePost("notes", f.release);
  expect(f.records.get("notes")?.status).toBe("disabled");
  await f.completePost("notes", f.release, false, true);
  expect(f.records.get("notes")).toMatchObject({
    status: "enabled",
    instanceId,
  });
});

it("previews an install over a deleted installation as a fresh install", async () => {
  const f = await fixture();
  await f.install();
  expect(
    (await f.app.request("/api/installations/notes", { method: "DELETE" }))
      .status,
  ).toBe(204);
  const response = await f.app.request("/api/installations/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ release: f.release, installationId: "notes" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ update: null });
});

it("refuses a preview of a Release whose artifact digest does not match", async () => {
  const { app, release } = await fixture();
  const response = await app.request("/api/installations/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      release: {
        ...release,
        artifact: {
          ...release.artifact,
          artifactDigest: `sha256:${"0".repeat(64)}`,
        },
      },
    }),
  });
  expect(response.status).toBe(422);
});

it("ordinary destinations, including the Tourtois name, require pinned owner approval", async () => {
  const { app, release, records, install, completePost } = await fixture(
    false,
    false,
    false,
    false,
    "team.shell",
  );
  for (const installationId of ["third-party", "tourtois"]) {
    const installed = await install(installationId, release);
    expect(
      installed.authority.approvedGrants.map((grant) => grant.capability),
    ).not.toContain("team.shell");
  }
  const path = "/api/installations/tourtois/grants";
  const projection = Schema.decodeUnknownSync(
    Schema.Struct({
      artifactDigest: sha256DigestSchema,
      permissions: Schema.Unknown,
    }),
  )(
    await (
      await app.request(path, { headers: { Accept: "application/json" } })
    ).json(),
  );
  const permissions = appPermissionsWireSchema.parse(projection.permissions);
  const approved = await app.request(path, {
    method: "PUT",
    body: JSON.stringify({
      storeGeneration: "fixture-generation",
      authorityVersion: permissions.authority.authorityVersion,
      artifactDigest: projection.artifactDigest,
      declaredOperationsDigest: await liveOperationsDigest(app, "tourtois"),
      command: {
        kind: "change-grants",
        changes: permissions.declaredOperations.capabilities
          .map(({ capability, operations }) => ({
            capability,
            operations,
            resources: "tenant-scope",
          }))
          .map(({ capability, ...grant }) => ({ capability, grant })),
      },
    }),
  });
  expect(approved.status).toBe(200);
  const current = installationSchema.parse(await approved.json());
  expect(
    current.authority.approvedGrants.map((grant) => grant.capability),
  ).toContain("team.shell");
  const withdrawn = await app.request(path, {
    method: "PUT",
    body: JSON.stringify({
      storeGeneration: "fixture-generation",
      authorityVersion: current.authority.authorityVersion,
      artifactDigest: current.release.artifact.artifactDigest,
      declaredOperationsDigest: await liveOperationsDigest(app, "tourtois"),
      command: {
        kind: "change-grants",
        changes: [{ capability: "team.shell", grant: null }],
      },
    }),
  });
  expect(withdrawn.status).toBe(200);
  const repeated = await completePost("tourtois", release);
  expect(repeated).toMatchObject({
    state: "succeeded",
    creation: "replacement",
  });
  expect(
    records
      .get("tourtois")
      ?.authority.approvedGrants.map((grant) => grant.capability),
  ).toEqual(["computer.readFile"]);
  expect(
    (await app.request("/api/installations/tourtois", { method: "DELETE" }))
      .status,
  ).toBe(204);
  // A deleted installation id is retired: it is never installed again.
  const recreated = await completePost("tourtois", release);
  expect(recreated).toMatchObject({ state: "succeeded", creation: "reminted" });
  if (recreated.state !== "succeeded" || recreated.installation === null)
    throw new Error("Exact remint did not apply");
  const fresh = recreated.installation;
  expect(fresh.installationId).toMatch(/^tourtois-[a-z0-9]{21}$/u);
  expect(
    fresh.authority.approvedGrants.map((row) => row.capability),
  ).not.toContain("team.shell");
  expect(records.get("tourtois")?.status).toBe("deleted");
  expect(
    records
      .get("tourtois")
      ?.authority.approvedGrants.map((grant) => grant.capability),
  ).toEqual([]);
});
it("refuses the next capability request after the host narrows approval", async () => {
  const { app, records, install } = await fixture();
  const record = await install();
  const request = () =>
    app.request("/files/content?path=/note.txt", {
      headers: { "X-Oyster-Installation": "notes" },
    });
  const before = await request();
  expect(before.status).toBe(200);
  expect(await before.text()).toBe("fixture note");
  // The host commits its authoritative narrowed record and increments its version.
  // No provider/Instance is mocked into a completed operation.
  const narrowed = {
    ...record,
    authority: {
      ...record.authority,
      authorityVersion: record.authority.authorityVersion + 1,
      approvedGrants: [],
      approval: null,
    },
  };
  records.set("notes", narrowed);
  expect((await request()).status).toBe(403);
});

it("keeps the running Release and its approvals while an upgrade waits, and clears them on deletion", async () => {
  const { app, records, install, upgradedRelease, select } = await fixture();
  const initial = await install();
  const upgraded = await select(await upgradedRelease());
  expect(upgraded.status).toBe(409);
  expect(await upgraded.json()).toMatchObject({ error: "needs_consent" });
  const record = records.get("notes");
  expect(record).toEqual(initial);
  expect(record?.authority).toMatchObject({
    authorityVersion: 1,
    approvedGrants: [
      {
        capability: "computer.readFile",
        operations: ["route:computer.readFile:open"],
        resources: "tenant-scope",
      },
    ],
  });
  expect(record?.authority.approval).toEqual(initial.authority.approval);
  const write = await app.request("/files/content?path=/note.txt", {
    method: "PUT",
    headers: { "X-Oyster-Installation": "notes" },
    body: "unapproved write",
  });
  expect(write.status).toBe(403);
  const deleted = await app.request("/api/installations/notes", {
    method: "DELETE",
  });
  expect(deleted.status).toBe(204);
  expect(records.get("notes")).toMatchObject({
    status: "deleted",
    authority: {
      authorityVersion: 2,
      approvedGrants: [],
      approval: null,
    },
  });
});

it("refuses a tenant separator in an installation name before committing", async () => {
  const { app, records, release } = await fixture();
  const response = await app.request("/api/installations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ installationId: "notes--other", release }),
  });
  expect(response.status).toBe(400);
  expect(records.size).toBe(0);
});

it("refuses external and unapproved required methods before Instance dispatch", async () => {
  const { app, records, install, calls } = await fixture(true);
  const initial = await install();
  const call = (name: string) =>
    app.request(`/apps/notes/methods/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  expect((await call("read")).status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.grants).toEqual([
    { binding: "COMPUTER", operations: ["read"] },
  ]);
  const external = await call("external");
  expect(external.status).toBe(403);
  expect(await external.json()).toEqual({ error: "approval_required" });
  expect(calls).toHaveLength(1);
  records.set("notes", {
    ...initial,
    authority: {
      ...initial.authority,
      authorityVersion: 2,
      approvedGrants: [],
      approval: null,
    },
  });
  const narrowed = await call("read");
  expect(narrowed.status).toBe(403);
  expect(await narrowed.json()).toEqual({ error: "requires_not_granted" });
  expect(calls).toHaveLength(1);
});

it("method input, headers and query fields cannot replace the host's tenant scope", async () => {
  const f = await fixture(true);
  await f.install();
  const response = await f.app.request(
    "/apps/notes/methods/read?tenant=foreign&teamId=team_foreign",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agar-Tenant": "foreign",
        "X-Agar-Team-Id": "team_foreign",
      },
      body: JSON.stringify({
        scope: { kind: "team", teamId: "team_foreign" },
        context: { scope: { kind: "standalone", tenant: "foreign" } },
      }),
    },
  );
  expect(response.status).toBe(200);
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]?.subject).toMatchObject({
    kind: "call",
    context: {
      scope: { kind: "standalone", tenant: "default" },
      actor: { kind: "member", memberId: "owner" },
    },
  });
});

it("refuses an anonymous read before any dispatch or tool policy", async () => {
  const f = await fixture(true);
  await f.install();
  f.setPrincipal(null);
  const response = await f.app.request("/apps/notes/methods/read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(response.status).toBe(401);
  expect(f.calls).toHaveLength(0);
  expect(f.toolPolicyCalls()).toBe(0);
});

const toolPrincipals: { name: string; principal: TenantPrincipal }[] = [
  { name: "key", principal: { actor: { kind: "team-key", keyId: "key" } } },
  { name: "Agent", principal: { actor: { kind: "agent", agentId: "agent" } } },
];
it.each(toolPrincipals)(
  "refuses an install preview from a $name, as it refuses the install",
  async ({ principal }) => {
    const f = await fixture();
    f.setPrincipal(principal);
    const response = await f.app.request("/api/installations/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ release: f.release }),
    });
    expect(response.status).toBeGreaterThanOrEqual(401);
    expect(response.status).toBeLessThan(500);
  },
);

it("only the owner cookie opens a browser page; a named-key session cookie admits nobody", async () => {
  const f = await fixture();
  await f.install("notes");
  const ownerKey = "fixture-cookie-owner-key-24-characters"; //gitleaks:allow
  const keys = {
    live: () => Promise.reject(new Error("No key lookup expected")),
    verify: () => Promise.reject(new Error("No bearer secret expected")),
    touch: () => Promise.reject(new Error("No key use expected")),
  };
  const app = createOyster({
    ...f.host,
    keys,
    auth: ownerOrKeyAuth(ownerKey, "owner", memoryOwnerSessions(), () => keys),
  });
  const keySession = { Cookie: "oyster_key_session=opaque-browser-session" };
  expect(
    (await app.request("/apps/notes/", { headers: keySession })).status,
  ).toBe(401);
  const page = await app.request("/apps/notes/", {
    headers: { ...keySession, Accept: "text/html" },
  });
  expect(page.status).toBe(302);
  expect(page.headers.get("Location")).toBe("/login");

  const login = await app.request("/login", {
    method: "POST",
    body: new URLSearchParams({ key: ownerKey }),
  });
  expect(login.status).toBe(303);
  const ownerValue = parse(login.headers.get("Set-Cookie") ?? "")[
    ownerKeyCookieName
  ];
  expect(ownerValue).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  if (ownerValue === undefined) throw new Error("Expected the owner cookie");
  const ownerBrowser = { Cookie: `${ownerKeyCookieName}=${ownerValue}` };
  expect(
    (await app.request("/apps/notes/", { headers: ownerBrowser })).status,
  ).toBe(200);
  expect(
    (await app.request("/api/installations", { headers: ownerBrowser })).status,
  ).toBe(200);
});

it.each(toolPrincipals)(
  "uses attested $name tool policy instead of inferred write authority over HTTP",
  async ({ principal }) => {
    const f = await fixture(true);
    await f.install();
    f.setPrincipal(principal);
    const call = (name: string) =>
      f.app.request(`/apps/notes/methods/${name}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    expect((await call("write")).status).toBe(403);
    expect(f.calls).toHaveLength(0);
    f.setToolPolicy({
      level: "read",
      revision: "key-policy-1",
      grantedBy: "fixture-owner",
    });
    expect((await call("read")).status).toBe(200);
    expect((await call("write")).status).toBe(403);
    expect(f.calls).toHaveLength(1);
    f.setToolPolicy({
      level: "write",
      revision: "key-policy-2",
      grantedBy: "fixture-owner",
    });
    expect((await call("write")).status).toBe(200);
    expect(f.calls).toHaveLength(2);
    f.setPrincipal(null);
    expect((await call("write")).status).toBe(401);
    expect(f.calls).toHaveLength(2);
  },
);

it("re-admits a retained member continuation through the live gate, without observed revision pins", async () => {
  const f = await fixture(true, true);
  const installed = await f.install();
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId: "owner" },
    lane: "member:owner",
    originMethod: "write",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  f.records.set(installed.installationId, {
    ...installed,
    authority: {
      ...installed.authority,
      authorityVersion: installed.authority.authorityVersion + 1,
    },
  });
  const resolutionsBeforeDelivery = f.resolutionCalls();
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "accepted",
    more: false,
  });
  expect(f.resolutionCalls()).toBe(resolutionsBeforeDelivery + 1);
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]).toMatchObject({
    selection: { authorityVersion: installed.authority.authorityVersion + 1 },
    subject: {
      kind: "call",
      context: { actor: { kind: "member", memberId: "owner" }, role: "owner" },
      method: { name: "continueWrite", effect: "write" },
      replay: {
        lane: "member:owner",
        epoch: 1,
        admitted: ["write", "continueWrite"],
      },
    },
    grants: [
      { binding: "COMPUTER", operations: ["read"] },
      { binding: "BACKGROUND", operations: ["admit"] },
    ],
  });
  expect(
    f.calls[0]?.subject.kind === "call" &&
      f.calls[0].subject.context.backgroundLane,
  ).toBeUndefined();
});

it("a removed member receives zero-grant syncRefused without a continuation call", async () => {
  const f = await fixture(true, true);
  const installed = await f.install();
  f.setResolvedPrincipal(null);
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId: "owner" },
    lane: "member:owner",
    originMethod: "write",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "accepted",
    more: false,
  });
  expect(f.calls).toEqual([]);
  expect(f.refusals).toHaveLength(1);
  expect(f.refusals[0]).toMatchObject({
    subject: {
      kind: "lifecycle",
      name: "syncRefused",
      memberId: "owner",
      code: "access_changed",
    },
    grants: [],
  });
});

it("a disabled installation dead-letters its wake without executing the erased facet", async () => {
  const f = await fixture(true, true);
  const installed = await f.install();
  f.records.set(installed.installationId, { ...installed, status: "disabled" });
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId: "owner" },
    lane: "member:owner",
    originMethod: "write",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "refused",
    more: false,
  });
  expect(f.calls).toEqual([]);
  expect(f.refusals).toEqual([]);
});

it("fits a valid long member lane into the maintained call idempotency key", async () => {
  const f = await fixture(true, true);
  const installed = await f.install();
  const memberId = "m".repeat(180);
  f.setResolvedPrincipal({
    actor: { kind: "member", memberId },
    role: "member",
  });
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId },
    lane: `member:${memberId}`,
    originMethod: "write",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "accepted",
    more: false,
  });
  const subject = f.calls[0]?.subject;
  expect(subject?.kind).toBe("call");
  if (subject?.kind !== "call") throw new Error("Missing replay call");
  expect(subject.context.idempotencyKey?.length).toBeLessThanOrEqual(128);
});

it("lets the direct owner take an update that asks for more, and no App or other site answer for them", async () => {
  const { app, records, install, upgradedRelease, select, settle } =
    await fixture();
  const running = await install();
  expect((await select(await upgradedRelease())).status).toBe(409);
  const page = appPermissionPageSchema.parse(
    await (
      await app.request("/api/installations/notes/grants", {
        headers: { Accept: "application/json" },
      })
    ).json(),
  );
  expect(page.update).toMatchObject({
    state: "waiting",
    releaseId: "rel_notesupgraded",
  });
  const answer = (headers: Record<string, string> = {}, body?: string) =>
    Promise.resolve(
      app.request("/api/installations/notes/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body:
          body ??
          JSON.stringify({
            storeGeneration: page.storeGeneration,
            authorityVersion: page.permissions.authority.authorityVersion,
            decision: "accept",
            releaseId: page.update?.releaseId,
            state: page.update?.state,
            declaredOperationsDigest: page.update?.declaredOperationsDigest,
            asksDigest: page.update?.asksDigest,
          }),
      }),
    );
  expect((await answer({ "X-Oyster-Installation": "notes" })).status).toBe(403);
  expect((await answer({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  expect((await answer({}, "{")).status).toBe(400);
  expect(records.get("notes")).toEqual(running);
  const accepted = await settle(answer());
  expect(accepted.status).toBe(200);
  const current = records.get("notes");
  expect(current?.release.releaseId).toBe("rel_notesupgraded");
  expect(current?.instanceId).toBe(running.instanceId);
  expect(current?.authority.authorityVersion).toBe(2);
  expect(
    current?.authority.approvedGrants.map((grant) => grant.capability),
  ).toEqual(["computer.readFile", "computer.writeFile"]);
  expect(current?.authority.approval?.by).toEqual({
    kind: "member",
    memberId: "owner",
  });
  // The same answer again is stale: it was for a version that is gone.
  expect((await answer()).status).toBe(409);
});

it.each([
  {
    name: "member",
    principal: {
      actor: { kind: "member", memberId: "reader" },
      role: "member",
    },
  },
  {
    name: "Agent",
    principal: { actor: { kind: "agent", agentId: "agent_one" } },
  },
  { name: "key", principal: { actor: { kind: "team-key", keyId: "key" } } },
  { name: "anonymous request", principal: null },
] satisfies { name: string; principal: TenantPrincipal | null }[])(
  "refuses $name grant approval before changing installation authority",
  async ({ principal }) => {
    const { app, install, setPrincipal, records } = await fixture();
    const initial = await install();
    const displayed = await liveOperationsDigest(app, "notes");
    setPrincipal(principal);
    const response = await app.request("/api/installations/notes/grants", {
      method: "PUT",
      body: JSON.stringify({
        storeGeneration: "fixture-generation",
        authorityVersion: initial.authority.authorityVersion,
        artifactDigest: initial.release.artifact.artifactDigest,
        declaredOperationsDigest: displayed,
        command: {
          kind: "change-grants",
          changes: [
            { capability: "computer.readFile", grant: null },
            { capability: "computer.writeFile", grant: null },
          ],
        },
      }),
    });
    expect(response.status).toBe(principal === null ? 401 : 403);
    expect(records.get("notes")).toEqual(initial);
  },
);
it("refuses App-origin approval even with the owner's browser principal", async () => {
  const { app, install, records } = await fixture();
  const initial = await install();
  const response = await app.request("/api/installations/notes/grants", {
    method: "PUT",
    headers: { "X-Oyster-Installation": "notes" },
    body: JSON.stringify({
      storeGeneration: "fixture-generation",
      authorityVersion: initial.authority.authorityVersion,
      artifactDigest: initial.release.artifact.artifactDigest,
      declaredOperationsDigest: await liveOperationsDigest(app, "notes"),
      command: {
        kind: "change-grants",
        changes: [
          { capability: "computer.readFile", grant: null },
          { capability: "computer.writeFile", grant: null },
        ],
      },
    }),
  });
  expect(response.status).toBe(403);
  expect(records.get("notes")).toEqual(initial);
});
it("refuses stale versions and Release digests without restoring withdrawn approvals", async () => {
  const { app, install, records } = await fixture();
  const initial = await install();
  for (const patch of [
    { authorityVersion: initial.authority.authorityVersion + 1 },
    { artifactDigest: `sha256:${"f".repeat(64)}` },
  ]) {
    const response = await app.request("/api/installations/notes/grants", {
      method: "PUT",
      body: JSON.stringify({
        storeGeneration: "fixture-generation",
        authorityVersion: initial.authority.authorityVersion,
        artifactDigest: initial.release.artifact.artifactDigest,
        declaredOperationsDigest: await liveOperationsDigest(app, "notes"),
        command: {
          kind: "change-grants",
          changes: [
            { capability: "computer.readFile", grant: null },
            { capability: "computer.writeFile", grant: null },
          ],
        },
        ...patch,
      }),
    });
    expect(response.status).toBe(409);
    expect(records.get("notes")).toEqual(initial);
  }
});
it("refuses malformed approval commands and unknown installations", async () => {
  const { app, install, records } = await fixture();
  const initial = await install();
  const valid = {
    storeGeneration: "fixture-generation",
    authorityVersion: initial.authority.authorityVersion,
    artifactDigest: initial.release.artifact.artifactDigest,
    declaredOperationsDigest: await liveOperationsDigest(app, "notes"),
    command: {
      kind: "change-grants",
      changes: [
        { capability: "computer.readFile", grant: null },
        { capability: "computer.writeFile", grant: null },
      ],
    },
  };
  for (const body of [
    "{",
    JSON.stringify({ ...valid, authorityVersion: 0 }),
    JSON.stringify({ ...valid, extra: true }),
    JSON.stringify({
      ...valid,
      command: { kind: "set-status", status: "deleted" },
    }),
  ]) {
    expect(
      (
        await app.request("/api/installations/notes/grants", {
          method: "PUT",
          body,
        })
      ).status,
    ).toBe(400);
    expect(records.get("notes")).toEqual(initial);
  }
  expect(
    (
      await app.request("/api/installations/missing/grants", {
        method: "PUT",
        body: JSON.stringify(valid),
      })
    ).status,
  ).toBe(404);
});
it("cannot approve a capability outside the verified Release declaration", async () => {
  const { app, install, records } = await fixture();
  const initial = await install();
  const response = await app.request("/api/installations/notes/grants", {
    method: "PUT",
    body: JSON.stringify({
      storeGeneration: "fixture-generation",
      authorityVersion: initial.authority.authorityVersion,
      artifactDigest: initial.release.artifact.artifactDigest,
      declaredOperationsDigest: await liveOperationsDigest(app, "notes"),
      command: {
        kind: "change-grants",
        changes: [
          {
            capability: "computer.writeFile",
            grant: { operations: [], resources: "tenant-scope" },
          },
        ],
      },
    }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "not_declared" });
  expect(records.get("notes")).toEqual(initial);
});

it("caps approval bodies before decoding or committing", async () => {
  const { app, install, records } = await fixture();
  const before = await install();
  const response = await app.request("/api/installations/notes/grants", {
    method: "PUT",
    body: " ".repeat(65537),
  });
  expect(response.status).toBe(413);
  expect(records.get("notes")).toEqual(before);
});
it.each(toolPrincipals)(
  "keeps the consent page owner-only for $name, including path variants",
  async ({ principal }) => {
    const { app, install, setPrincipal } = await fixture();
    await install();
    setPrincipal(principal);
    for (const path of [
      "notes",
      "notes%2Fgrants",
      "notes/../notes",
      "Notes",
      "notes/",
    ]) {
      const response = await app.request(`/api/installations/${path}/grants`, {
        method: "PUT",
        body: "{}",
      });
      expect([403, 404]).toContain(response.status);
    }
    expect((await app.request("/api/installations/notes/grants")).status).toBe(
      403,
    );
  },
);
it("owner consent page rejects App headers and missing/deleted records", async () => {
  const { app, install, records } = await fixture();
  const installed = await install();
  expect(
    (
      await app.request("/api/installations/notes/grants", {
        headers: { "X-Oyster-Installation": "notes" },
      })
    ).status,
  ).toBe(403);
  expect((await app.request("/api/installations/missing/grants")).status).toBe(
    404,
  );
  records.set("notes", { ...installed, status: "deleted" });
  expect((await app.request("/api/installations/notes/grants")).status).toBe(
    404,
  );
});

it.each([
  {
    name: "member",
    principal: {
      actor: { kind: "member", memberId: "reader" },
      role: "member",
    },
  },
  { name: "anonymous request", principal: null },
] satisfies { name: string; principal: TenantPrincipal | null }[])(
  "refuses the consent page to $name",
  async ({ principal }) => {
    const { app, install, setPrincipal } = await fixture();
    await install();
    setPrincipal(principal);
    expect((await app.request("/api/installations/notes/grants")).status).toBe(
      principal === null ? 401 : 403,
    );
  },
);
it("labels the consent with the host's installation identity and default scope", async () => {
  const { app, install } = await fixture();
  await install();
  const page = await app.request("/api/installations/notes/grants");
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain('"installationId":"notes"');
  expect(html).toContain('"appId":"app_notes"');
  expect(html).toContain('"resources":"tenant-scope"');
  expect(html).toContain('"declaredOperations"');
});

it("seals the admitted named write origin before member dispatch", async () => {
  const f = await fixture(true, true);
  await f.install();
  const response = await f.app.request("/apps/notes/methods/write", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(response.status).toBe(200);
  const facts = f.calls[0];
  if (facts?.subject.kind !== "call")
    throw new Error("Expected named member call");
  const context = facts.subject.context;
  if (context.backgroundLane === undefined)
    throw new Error("Expected sealed member lane");
  expect(context.backgroundOrigin?.method).toBe("write");
  expect(
    await admitClaimedOrigin(
      f.originKey,
      {
        instanceId: facts.instanceId,
        lane: context.backgroundLane,
        admitted: ["write"],
      },
      context.backgroundOrigin,
    ),
  ).toEqual({ kind: "admitted" });
  expect(facts.grants.some((grant) => grant.binding === "BACKGROUND")).toBe(
    false,
  );
});

it("refuses an eligible named member write when no origin key is configured", async () => {
  const f = await fixture(true, true);
  await f.install();
  const host = { ...f.host };
  delete host.backgroundOriginKey;
  const app = createOyster(host);
  const read = await app.request("/apps/notes/methods/read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(read.status).toBe(200);
  const write = await app.request("/apps/notes/methods/write", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(write.status).toBe(500);
  expect(f.calls).toHaveLength(1);
});

it("fresh replay excludes a former write origin while retaining another origin", async () => {
  const f = await fixture(true, true, true);
  const installed = await f.install();
  for (const name of ["write", "otherWrite"]) {
    const response = await f.app.request(`/apps/notes/methods/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
  }
  const origins = f.calls.map((facts) =>
    facts.subject.kind === "call"
      ? facts.subject.context.backgroundOrigin
      : undefined,
  );
  await f.replaceOrigin("otherWrite");
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId: "owner" },
    lane: "member:owner",
    originMethod: "otherWrite",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "accepted",
    more: false,
  });
  const replay = f.calls[2];
  if (replay?.subject.kind !== "call" || replay.subject.replay === undefined)
    throw new Error("Expected replay");
  expect(replay.subject.replay.admitted).toEqual(["write", "continueWrite"]);
  const claims = {
    instanceId: replay.instanceId,
    lane: wake.lane,
    admitted: replay.subject.replay.admitted,
  };
  expect(await admitClaimedOrigin(f.originKey, claims, origins[0])).toEqual({
    kind: "admitted",
  });
  expect(await admitClaimedOrigin(f.originKey, claims, origins[1])).toEqual({
    kind: "refused",
    code: "access_changed",
  });
});

it("the exact host filter excludes an unapproved write origin on a valid nonsync App", async () => {
  const f = await fixture(true, false, true, true);
  await f.install();
  for (const name of ["write", "otherWrite"])
    expect(
      (
        await f.app.request(`/apps/notes/methods/${name}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(200);
  const origins = f.calls.map((facts) =>
    facts.subject.kind === "call"
      ? facts.subject.context.backgroundOrigin
      : undefined,
  );
  const installation = await f.approveReadOnly();
  const release = await hostModule.verifyRelease(
    f.host.artifacts,
    installation.release,
  );
  if (release.declaration === null) throw new Error("Declaration missing");
  const authenticated = await f.host.auth.authenticate(
    new Request("https://host.invalid"),
  );
  if (authenticated.kind !== "admitted") throw new Error("Member missing");
  const caller = invocationCallerContext(
    authenticated.principal,
    null,
    defaultTenant,
  );
  const admitted = admittedBackgroundOrigins({
    installation: {
      ...installation,
      artifactDigest: installation.release.artifact.artifactDigest,
    },
    declaration: release.declaration,
    declaredOperations: await deriveDeclaredOperations(
      installation.release,
      release.declaration,
      f.host.capabilities ?? [],
    ),
    api: release.api,
    principal: { actor: caller.actor, role: caller.role ?? null },
    access: null,
  });
  expect(admitted).toEqual(["write"]);
  if (installation.instanceId === null) throw new Error("Instance missing");
  const claims = {
    instanceId: installation.instanceId,
    lane: "member:owner",
    admitted,
  };
  expect(await admitClaimedOrigin(f.originKey, claims, origins[0])).toEqual({
    kind: "admitted",
  });
  expect(await admitClaimedOrigin(f.originKey, claims, origins[1])).toEqual({
    kind: "refused",
    code: "access_changed",
  });
});

it("replays an approved origin without requiring another queued write's capability", async () => {
  const f = await fixture(true, true, true, true);
  const installed = await f.install();
  await f.approveReadOnly();
  const wake = backgroundWakeSchema.parse({
    installationId: installed.installationId,
    actor: { kind: "member", memberId: "owner" },
    lane: "member:owner",
    originMethod: "otherWrite",
    epoch: 1,
    observed: {
      authorityVersion: installed.authority.authorityVersion,
      artifactDigest: installed.release.artifact.artifactDigest,
    },
  });
  expect(await deliverBackground(f.host, wake)).toEqual({
    status: "accepted",
    more: false,
  });
  expect(f.refusals).toEqual([]);
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]).toMatchObject({
    subject: {
      method: { name: "continueWrite", effect: "write" },
      replay: { admitted: ["write"] },
    },
    grants: [
      { binding: "COMPUTER", operations: ["read"] },
      { binding: "BACKGROUND", operations: ["admit"] },
    ],
  });
  // Ordinary calls still require every capability; only a host replay may
  // claim a freshly admitted origin before using its approved binding ceiling.
  expect(
    (
      await f.app.request("/apps/notes/methods/continueWrite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
  ).toBe(403);
});

it(
  "a second POST switches an already-live installation onto a new Release " +
    "instead of refusing it (install and select share one path)",
  async () => {
    const { install, records, upgradedRelease, completePost } = await fixture();
    const first = await install();
    const upgraded = await upgradedRelease(false, ["computer.readFile"]);
    const response = await completePost("notes", upgraded);
    expect(response).toMatchObject({
      state: "succeeded",
      creation: "replacement",
    });
    const next = records.get("notes");
    expect(next?.release.releaseId).toBe(upgraded.releaseId);
    expect(next?.instanceId).toBe(first.instanceId);
    expect(next?.authority.authorityVersion).toBe(
      first.authority.authorityVersion + 1,
    );
  },
);

it("refuses installing or switching a Release for a different App at the same installation id", async () => {
  const { install, release, select } = await fixture();
  await install();
  const foreign = parseRelease({
    ...release,
    appId: "app_other",
    releaseId: "rel_other",
  });
  const response = await select(foreign);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "release_app_mismatch" });
});

it("refuses a non-owner member's install, typed", async () => {
  const { app, release, records, setPrincipal } = await fixture();
  setPrincipal({ actor: { kind: "member", memberId: "ren" }, role: "member" });
  const response = await app.request("/api/installations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ installationId: "notes", release }),
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: "Owner only",
  });
  expect(records.get("notes")).toBeUndefined();
});

it("HTTP methods requiring apps.open need stored approval and refuse again after revocation", async () => {
  const f = await fixture(true);
  await f.install();
  const selected = await f.select(await f.upgradedRelease(true));
  expect(selected.status).toBe(200);
  const call = () =>
    f.app.request("/apps/notes/methods/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  const unapproved = await call();
  expect(unapproved.status).toBe(403);
  expect(await unapproved.json()).toEqual({ error: "requires_not_granted" });
  expect(f.calls).toHaveLength(0);
  const save = async (approve: boolean) => {
    const current = f.records.get("notes");
    if (current === undefined) throw new Error("Missing current installation");
    const response = await f.app.request("/api/installations/notes/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeGeneration: "fixture-generation",
        authorityVersion: current.authority.authorityVersion,
        artifactDigest: current.release.artifact.artifactDigest,
        declaredOperationsDigest: await liveOperationsDigest(f.app, "notes"),
        command: {
          kind: "change-grants",
          changes: [
            {
              capability: "apps.open",
              grant: approve
                ? {
                    operations: ["route:app.methods:open"],
                    resources: "tenant-scope",
                  }
                : null,
            },
          ],
        },
      }),
    });
    expect(response.status).toBe(200);
  };
  await save(true);
  expect((await call()).status).toBe(200);
  expect(f.calls).toHaveLength(1);
  await save(false);
  const revoked = await call();
  expect(revoked.status).toBe(403);
  expect(await revoked.json()).toEqual({ error: "requires_not_granted" });
  expect(f.calls).toHaveLength(1);
});

it.each(["{", "not JSON", "null", "[]"])(
  "refuses malformed permission PUT body %s without changing authority",
  async (body) => {
    const f = await fixture();
    const initial = await f.install();
    const response = await f.app.request("/api/installations/notes/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid approval" });
    expect(f.records.get("notes")).toEqual(initial);
    expect(f.calls).toHaveLength(0);
  },
);

it.each([
  { name: "same approved permissions", capabilities: ["computer.readFile"] },
  { name: "a subset of approved permissions", capabilities: [] },
] satisfies { name: string; capabilities: AppDeclaration["capabilities"] }[])(
  "Workflow installation selects a successful Release with $name",
  async ({ capabilities }) => {
    const f = await fixture();
    const before = await f.install();
    const candidate = await f.upgradedRelease(false, capabilities);
    const response = await f.workflowSelect(candidate);
    expect(response.status).toBe(200);
    const after = f.records.get("notes");
    expect(after?.release).toEqual(candidate);
    expect(after?.instanceId).toBe(before.instanceId);
    expect(
      after?.authority.approvedGrants.every((grant) =>
        before.authority.approvedGrants.some(
          (approved) =>
            approved.capability === grant.capability &&
            grant.operations.every((operation) =>
              approved.operations.includes(operation),
            ),
        ),
      ),
    ).toBe(true);
  },
);

it("Workflow installation returns typed needs_consent and keeps the old Release running", async () => {
  const f = await fixture();
  const before = await f.install();
  const candidate = await f.upgradedRelease();
  const response = await f.workflowSelect(candidate);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "needs_consent" });
  expect(f.records.get("notes")).toEqual(before);
});

it("Workflow first install with permission requirements needs consent without creating an installation", async () => {
  const f = await fixture();
  const response = await f.workflowSelect(f.release);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "needs_consent" });
  expect(f.records.size).toBe(0);
});

it("Workflow first install without permission requirements needs consent without creating an installation", async () => {
  const f = await fixture();
  const candidate = await f.upgradedRelease(false, []);
  const response = await f.workflowSelect(candidate);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "needs_consent" });
  expect(f.records.size).toBe(0);
});

it("owner-direct first install without permission requirements creates the installation without grants", async () => {
  const f = await fixture();
  const candidate = await f.upgradedRelease(false, []);
  const installed = await f.install("notes", candidate);
  expect(installed.release).toEqual(candidate);
  expect(installed.authority.approvedGrants).toEqual([]);
});

/** The declared-operations digest the owner's permissions page displays now. */
async function liveOperationsDigest(
  app: {
    request: (path: string, init?: RequestInit) => Response | Promise<Response>;
  },
  installationId: string,
) {
  const page = Schema.decodeUnknownSync(
    Schema.Struct({ permissions: Schema.Unknown }),
  )(
    await (
      await app.request(`/api/installations/${installationId}/grants`, {
        headers: { Accept: "application/json" },
      })
    ).json(),
  );
  return appPermissionsWireSchema.parse(page.permissions).declaredOperations
    .digest;
}

it("refuses a permissions save made against a host snapshot that changed after the page loaded, and accepts it after a reload", async () => {
  const f = await fixture();
  const initial = await f.install();
  const displayed = await liveOperationsDigest(f.app, "notes");
  // The host upgrades and now declares one more read route for the same App.
  const upgraded = createOyster({
    ...f.host,
    capabilities: (f.host.capabilities ?? []).map((capability) =>
      capability.id === "computer.readFile"
        ? {
            ...capability,
            methods: {
              ...capability.methods,
              stat: { kind: "read", method: "GET", path: "stat" },
            },
          }
        : capability,
    ),
  });
  const save = async (digest: string) =>
    upgraded.request("/api/installations/notes/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeGeneration: "fixture-generation",
        authorityVersion: initial.authority.authorityVersion,
        artifactDigest: initial.release.artifact.artifactDigest,
        declaredOperationsDigest: digest,
        command: {
          kind: "change-grants",
          changes: [{ capability: "computer.readFile", grant: null }],
        },
      }),
    });
  const reloaded = await liveOperationsDigest(upgraded, "notes");
  expect(reloaded).not.toBe(displayed);
  expect((await save(displayed)).status).toBe(409);
  expect(f.records.get("notes")).toEqual(initial);
  expect((await save(reloaded)).status).toBe(200);
});

it("lists an operation whose host descriptor changed as needing approval", async () => {
  const f = await fixture();
  await f.install();
  const upgraded = createOyster({
    ...f.host,
    capabilities: (f.host.capabilities ?? []).map((capability) =>
      capability.id === "computer.readFile"
        ? {
            ...capability,
            methods: Object.fromEntries(
              Object.entries(capability.methods).map(([name, method]) => [
                name,
                { ...method, path: `${method.path}-v2` },
              ]),
            ),
          }
        : capability,
    ),
  });
  const read = async (app: typeof f.app) => {
    const projection = Schema.decodeUnknownSync(
      Schema.Struct({ permissions: Schema.Unknown }),
    )(
      await (
        await app.request("/api/installations/notes/grants", {
          headers: { Accept: "application/json" },
        })
      ).json(),
    );
    return appPermissionsWireSchema.parse(projection.permissions);
  };
  const before = await read(f.app);
  const after = await read(upgraded);
  const operations = (wire: typeof before) =>
    wire.authority.approvedGrants.find(
      (grant) => grant.capability === "computer.readFile",
    )?.operations ?? [];
  expect(
    pendingCapabilities(
      before.authority,
      {
        capabilities: ["computer.readFile"],
      },
      before.declaredOperations,
    ),
  ).toEqual([]);
  // The changed route drops from the approvals the page shows.
  expect(operations(before)).toContain("route:computer.readFile:open");
  expect(operations(after)).not.toContain("route:computer.readFile:open");
  expect(after.declaredOperations.capabilities[0]?.operations).toContain(
    "route:computer.readFile:open",
  );
  expect(
    pendingCapabilities(
      after.authority,
      { capabilities: ["computer.readFile"] },
      after.declaredOperations,
    ),
  ).toEqual(["computer.readFile"]);
});

it("states an Instance's refusal of a method call by its reason, never as our bug", async () => {
  const f = await fixture(true);
  await f.install();
  const call = () =>
    f.app.request("/apps/notes/methods/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  for (const [code, reason, status] of [
    ["reentrant", "conflict", 409],
    ["instance_release_mismatch", "selection_changed", 409],
    ["instance_deleted", "not_found", 404],
  ] as const) {
    f.refuseCalls(code);
    const response = await call();
    expect(response.status).toBe(status);
    const failure = await readAppFailure(response);
    expect(failure.reason).toBe(reason);
    expect(failure.ref).toBeUndefined();
  }
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  f.refuseCalls("invalid_owner_state");
  const response = await call();
  expect(response.status).toBe(500);
  const failure = await readAppFailure(response);
  expect(failure.reason).toBe("internal");
  expect(JSON.stringify(logged.mock.calls)).toContain(String(failure.ref));
  logged.mockRestore();
});

describe("POST /api/installations/:id/ui-check", () => {
  /** A trial host whose Hello install left its check owed. */
  async function trialHello() {
    const f = await fixture();
    Object.assign(f.host, { trialLaunchId: "launch-1" });
    const hello = parseRelease({
      ...f.release,
      appId: "app_hello",
      releaseId: "rel_hello",
    });
    await f.install("hello", hello, true);
    f.bootUiCalls.length = 0;
    const recorded = () => {
      const row = f.database
        .prepare(
          "SELECT record FROM installation_recovery WHERE installation_id='hello'",
        )
        .get();
      return row === undefined
        ? ""
        : Schema.decodeUnknownSync(Schema.Struct({ record: Schema.String }))(
            row,
          ).record;
    };
    const check = (id = "hello") =>
      f.app.request(`/api/installations/${id}/ui-check`, { method: "POST" });
    return { ...f, recorded, check };
  }

  it("waits for the browser download only in the background check, never in an install", async () => {
    const f = await trialHello();
    f.bootUiWaits.length = 0;
    await f.install("other", f.release);
    await f.check();
    // An install has its own deadline; the background check stays shorter than
    // its five-minute claim.
    expect(f.bootUiWaits).toEqual([undefined, 240_000]);
  });

  it("runs the owed check once and records its verdict where every reader sees it", async () => {
    const f = await trialHello();
    expect(f.recorded()).toContain("boot_deferred");
    const first = await f.check();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ kind: "passed" });
    expect(f.recorded()).not.toContain("boot_deferred");
    expect(f.recorded()).toContain('"kind":"passed"');
    expect(f.bootUiCalls).toEqual(["check"]);
    expect(await (await f.check()).json()).toEqual({ kind: "passed" });
    expect(f.bootUiCalls).toEqual(["check"]);
  });

  it.each(["failed", "passed"] as const)(
    "preserves failure precedence after a %s browser check",
    async (verdict) => {
      const f = await trialHello();
      f.setBootUi(() => {
        f.database.exec(`CREATE TRIGGER refuse_ui_check_settlement
          BEFORE UPDATE ON installation_recovery BEGIN
            SELECT RAISE(FAIL, 'settlement storage unavailable');
          END`);
        return verdict === "failed"
          ? Promise.reject(new Error("the original browser failure"))
          : Promise.resolve({ kind: "passed" });
      });
      const logged = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const response = await f.check();
        if (verdict === "failed") {
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({
            kind: "failed",
            code: "ui_check_failed",
            cause: "the original browser failure",
          });
        } else {
          // A successful browser run cannot fabricate a durable settlement.
          expect(response.status).toBe(500);
        }
        expect(f.recorded()).toContain("boot_deferred");
        expect(logged).toHaveBeenCalled();
      } finally {
        logged.mockRestore();
      }
    },
  );

  it.each(["\n", "\u200b\u200d\ufeff"])(
    "records a fixed failed verdict for an empty sanitized cause (%j)",
    async (message) => {
      const f = await trialHello();
      f.setBootUi(() => Promise.reject(new Error(message)));
      const response = await f.check();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        kind: "failed",
        code: "ui_check_failed",
        cause: "the browser check stopped unexpectedly",
      });
      expect(f.recorded()).not.toContain("boot_deferred");
      expect(f.recorded()).toContain("the browser check stopped unexpectedly");
    },
  );

  it.each([
    "boot_runner_unavailable",
    "boot_browser_binding_missing",
    "boot_timeout",
    "boot_browser_capacity_full",
    "boot_browser_account_full",
  ] as const)(
    "keeps an inconclusive %s check owed and releases its claim",
    async (code) => {
      const f = await trialHello();
      f.setBootUi(() => Promise.resolve({ kind: "not_checked", code }));
      const before = f.recorded();
      expect(await (await f.check()).json()).toEqual({
        kind: "not_checked",
        code,
      });
      expect(f.recorded()).toBe(before);
      expect(f.recorded()).toContain("boot_deferred");
      f.setBootUi(() => Promise.resolve({ kind: "passed" }));
      expect(await (await f.check()).json()).toEqual({ kind: "passed" });
      expect(f.bootUiCalls).toEqual(["check", "check"]);
    },
  );

  it("returns the eventual verdict to the next try after a live claim finishes", async () => {
    const f = await trialHello();
    const pending = Promise.withResolvers<UiBootCheckOutcome>();
    f.setBootUi(() => pending.promise);
    const priorTry = f.check();
    await expect.poll(() => f.bootUiCalls.length).toBe(1);
    expect((await f.check()).status).toBe(409);
    const verdict = { kind: "failed", code: "ui_mount_failed" } as const;
    pending.resolve(verdict);
    await priorTry;
    const settledRecord = f.recorded();
    const resumed = await f.check();
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual(verdict);
    expect(f.recorded()).toBe(settledRecord);
    expect(f.bootUiCalls).toEqual(["check"]);
  });

  it("blocks later Releases on a trial host even when first-run intent is repeated", async () => {
    const f = await trialHello();
    const waiting = Promise.withResolvers<UiBootCheckOutcome>();
    f.setBootUi(() => waiting.promise);
    const later = f.install(
      "hello",
      parseRelease({
        ...f.release,
        appId: "app_hello",
        releaseId: "rel_later",
      }),
      true,
    );
    await expect.poll(() => f.bootUiCalls.length).toBe(1);
    let completed = false;
    void later.then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    waiting.resolve({ kind: "passed" });
    await later;
    expect(await (await f.check()).json()).toEqual({ kind: "passed" });
  });

  it("defers the first Tourtois screen check through backend preparation and checks later Releases normally", async () => {
    const f = await fixture(true);
    Object.assign(f.host, { trialLaunchId: "launch-1" });
    const tourtois = parseRelease({
      ...f.release,
      appId: "app_tourtois",
      releaseId: "rel_tourtois",
    });
    await f.install("tourtois", tourtois, true);
    expect(f.preparationChecks).toEqual(["defer-first-run"]);
    await f.install(
      "tourtois",
      parseRelease({ ...tourtois, releaseId: "rel_later" }),
      true,
    );
    expect(f.preparationChecks).toEqual(["defer-first-run", undefined]);
  });

  it("checks a locally packed App claiming app_hello without first-run intent", async () => {
    const f = await fixture();
    Object.assign(f.host, { trialLaunchId: "launch-1" });
    await f.install(
      "hello",
      parseRelease({ ...f.release, appId: "app_hello" }),
    );
    expect(f.bootUiCalls).toEqual(["check"]);
  });

  it("answers an unknown installation with 404 and runs nothing", async () => {
    const f = await trialHello();
    expect((await f.check("nobody")).status).toBe(404);
    expect(f.bootUiCalls).toEqual([]);
  });

  it("refuses an installation whose check is not owed, so it cannot be re-run", async () => {
    const f = await fixture();
    Object.assign(f.host, { trialLaunchId: "launch-1" });
    await f.install();
    f.bootUiCalls.length = 0;
    const response = await f.app.request("/api/installations/notes/ui-check", {
      method: "POST",
    });
    expect(response.status).toBe(404);
    expect(f.bootUiCalls).toEqual([]);
  });

  it("does not exist on a host that is not an oyster try trial", async () => {
    const f = await fixture();
    await f.install(
      "hello",
      parseRelease({
        ...f.release,
        appId: "app_hello",
        releaseId: "rel_hello",
      }),
    );
    f.bootUiCalls.length = 0;
    const response = await f.app.request("/api/installations/hello/ui-check", {
      method: "POST",
    });
    expect(response.status).toBe(404);
    expect(f.bootUiCalls).toEqual([]);
  });

  it("refuses a non-owner member and an anonymous caller before any check", async () => {
    const f = await trialHello();
    f.setPrincipal({
      actor: { kind: "member", memberId: "ren" },
      role: "member",
    });
    expect((await f.check()).status).toBe(403);
    f.setPrincipal(null);
    expect((await f.check()).status).toBe(401);
    expect(f.bootUiCalls).toEqual([]);
    expect(f.recorded()).toContain("boot_deferred");
  });

  it("records a thrown check with its cause and releases its claim", async () => {
    const f = await trialHello();
    const release = Promise.withResolvers<UiBootCheckOutcome>();
    f.setBootUi(() => release.promise);
    const running = f.check();
    await expect.poll(() => f.bootUiCalls.length).toBe(1);
    expect((await f.check()).status).toBe(409);
    expect(f.bootUiCalls).toEqual(["check"]);
    release.reject(new Error("browser closed"));
    const response = await running;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: "failed",
      code: "ui_check_failed",
      cause: "browser closed",
    });
    expect(f.recorded()).not.toContain("boot_deferred");
    expect(f.recorded()).toContain("browser closed");
    expect(await (await f.check()).json()).toEqual({
      kind: "failed",
      code: "ui_check_failed",
      cause: "browser closed",
    });
  });
});

describe("Settings answered to an App", () => {
  /** An Oyster with a Settings App its owner has not allowed yet. */
  async function settingsFixture(given?: Awaited<ReturnType<typeof fixture>>) {
    const f =
      given ?? (await fixture(false, false, false, false, "team.settings"));
    await f.install("settings");
    await f.install("notes");
    const page = async (id: string) =>
      appPermissionPageSchema.parse(
        await (
          await f.app.request(`/api/installations/${id}/grants`, {
            headers: { Accept: "application/json" },
          })
        ).json(),
      );
    const pins = async (id: string) => {
      const { storeGeneration, artifactDigest, permissions } = await page(id);
      return {
        storeGeneration,
        artifactDigest,
        authorityVersion: permissions.authority.authorityVersion,
        declaredOperationsDigest: permissions.declaredOperations.digest,
      };
    };
    const settingsGrant = async (id: string) => {
      const { permissions } = await page(id);
      const declared = permissions.declaredOperations.capabilities.find(
        ({ capability }) => capability === "team.settings",
      );
      if (declared === undefined) throw new Error("Settings is not declared");
      return {
        capability: "team.settings",
        grant: { operations: declared.operations, resources: "tenant-scope" },
      } as const;
    };
    const perform = async (
      action: string,
      input: Schema.Json = {},
      headers: Record<string, string> = {},
    ) => {
      const response = await f.app.request("/settings/perform", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Oyster-Installation": "settings",
          ...headers,
        },
        body: JSON.stringify({ action, input }),
      });
      return { status: response.status, body: await response.json() };
    };
    const allow = async () => {
      const response = await f.app.request(
        "/api/installations/settings/grants",
        {
          method: "PUT",
          body: JSON.stringify({
            ...(await pins("settings")),
            command: {
              kind: "change-grants",
              changes: [await settingsGrant("settings")],
            },
          }),
        },
      );
      expect(response.status).toBe(200);
    };
    const granted = (id: string) =>
      f.records
        .get(id)
        ?.authority.approvedGrants.map(({ capability }) => capability);
    return {
      pins,
      perform,
      allow,
      granted,
      settingsGrant,
      setSignIn: f.setSignIn,
    };
  }

  it("answers an owner who signs in with nothing but Cloudflare Access", async () => {
    const { perform, allow, pins, granted, setSignIn } =
      await settingsFixture();
    await allow();
    const notes = await pins("notes");
    const access = await accessSignIn();
    setSignIn(access.authenticate);
    const headers = { "Cf-Access-Jwt-Assertion": access.assertion };
    expect((await perform("settings.describe")).status).toBe(401);
    const listed = await perform("apps.list", {}, headers);
    expect(listed).toMatchObject({ status: 200, body: { ok: true } });
    expect(listed).toHaveProperty("body.output.apps", expect.any(Array));
    // No listed action, read or change, meets a signed-out Oyster inside.
    for (const name of offered.answers.keys())
      expect(await perform(name, {}, headers), name).not.toMatchObject({
        body: { status: 401 },
      });
    expect(
      await perform(
        "apps.save-permissions",
        {
          appKey: "installation:notes",
          pins: notes,
          changes: [{ capability: "computer.readFile", grant: null }],
        },
        headers,
      ),
    ).toMatchObject({ body: { ok: true, output: { result: "accepted" } } });
    expect(granted("notes")).not.toContain("computer.readFile");
  });

  it("lists a removed App for adding back, and never lets Settings itself go", async () => {
    const f = await fixture(false, false, false, false, "team.settings");
    const { perform, allow } = await settingsFixture(f);
    await allow();
    const remove = (id: string) =>
      f.app.request(`/api/installations/${id}/status`, {
        method: "PUT",
        body: JSON.stringify({ status: "disabled" }),
      });
    const refused = await remove("settings");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: "This App shows your Oyster's settings, so it can't be removed.",
    });
    expect(f.records.get("settings")?.status).toBe("enabled");
    expect((await remove("notes")).status).toBe(200);
    expect(await perform("apps.list-removed")).toMatchObject({
      body: {
        ok: true,
        output: {
          apps: [
            {
              appKey: "installation:notes",
              name: "notes",
              icon: null,
              stoppingPayment: false,
            },
          ],
        },
      },
    });
  });

  it("keeps a Cloudflare Access owner signed in on the shared live stream", async () => {
    const f = await fixture();
    const access = await accessSignIn();
    f.setSignIn(access.authenticate);
    const watch = encodeURIComponent(
      JSON.stringify({ url: "/files/changes/events", installation: "notes" }),
    );
    const response = await f.app.request(
      `/api/workbench/stream-mux?watch=${watch}`,
      { headers: { "Cf-Access-Jwt-Assertion": access.assertion } },
      {},
      {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        props: {},
      },
    );
    const text = await response.text();
    // Signed in: what refuses is the App's own permission, not a 401.
    expect(text).toContain('"status":403');
    expect(text).toContain("Capability permission denied");
  });

  it("answers nothing until the owner allows it, then only what it lists", async () => {
    const { perform, allow } = await settingsFixture();
    expect((await perform("settings.describe")).status).toBe(403);
    await allow();
    const described = await perform("settings.describe");
    expect(described).toMatchObject({
      status: 200,
      body: {
        ok: true,
        output: { identity: { name: "Oyster", scope: "oyster", role: null } },
      },
    });
    expect(described).toHaveProperty(
      "body.output.actions",
      expect.arrayContaining([
        "apps.list",
        "computers.list",
        "channels.list",
        "vault.read",
        "keys.list",
      ]),
    );
    expect(await perform("team.close")).toMatchObject({
      body: { ok: false, status: 404 },
    });
    // What takes a value or gives more access is asked, never just done.
    expect(await perform("vault.add-secret")).toMatchObject({
      body: { ok: false, status: 404 },
    });
  });

  it("changes another App's ordinary permission through the owner's own route", async () => {
    const { perform, allow, pins, granted } = await settingsFixture();
    await allow();
    expect(await perform("apps.list")).toMatchObject({
      body: { ok: true, changed: false },
    });
    expect(granted("notes")).toContain("computer.readFile");
    const input = {
      appKey: "installation:notes",
      pins: await pins("notes"),
      changes: [{ capability: "computer.readFile", grant: null }],
    };
    expect(await perform("apps.save-permissions", input)).toMatchObject({
      body: { ok: true, changed: true, output: { result: "accepted" } },
    });
    expect(granted("notes")).not.toContain("computer.readFile");
    // The page it was read from is out of date now.
    expect(await perform("apps.save-permissions", input)).toMatchObject({
      body: { ok: true, output: { result: "stale" } },
    });
  });

  it("leaves its own access, and Settings access of any App, to Oyster's window", async () => {
    const { perform, allow, pins, granted, settingsGrant } =
      await settingsFixture();
    await allow();
    expect(
      await perform("apps.save-permissions", {
        appKey: "installation:settings",
        pins: await pins("settings"),
        changes: [{ capability: "computer.readFile", grant: null }],
      }),
    ).toMatchObject({ body: { ok: false, status: 403, code: "own-access" } });
    expect(granted("settings")).toContain("computer.readFile");
    expect(
      await perform("apps.save-permissions", {
        appKey: "installation:notes",
        pins: await pins("notes"),
        changes: [await settingsGrant("notes")],
      }),
    ).toMatchObject({
      body: { ok: false, status: 403, code: "host-approved" },
    });
    expect(granted("notes")).not.toContain("team.settings");
  });
});

it("drops what other owners keep for an uninstalled App, also on a repeat", async () => {
  const f = await fixture();
  await f.install();
  const removed: string[] = [];
  const app = createOyster({
    ...f.host,
    installationRemoved: (installationId) => {
      removed.push(installationId);
      return Promise.resolve();
    },
  });
  const uninstall = () =>
    app.request("/api/installations/notes", { method: "DELETE" });
  expect((await uninstall()).status).toBe(204);
  expect((await uninstall()).status).toBe(404);
  expect(removed).toEqual(["notes", "notes"]);
});
