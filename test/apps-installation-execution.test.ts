import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay, scheduler } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { readAppFailure } from "@fungi.computer/agar";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import * as z from "zod";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import {
  createAppBuild,
  type AppBuild,
  type AppDeclaration,
} from "@fungi.computer/puffball/app";
import {
  releaseSchema,
  sha256DigestSchema,
} from "@fungi.computer/puffball/effect";
import { parseArtifactRef } from "@fungi.computer/puffball";
import {
  createAppInstance,
  selectionOf,
  type Backend,
  type Instance,
} from "../src/index.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { type Installation } from "@fungi.computer/nacre/app-permissions";
import { isCommittedInstallation } from "../src/apps/committed-installation.js";
import { createInstallationStore } from "../src/installation-store.js";
import { appPermissionPageSchema } from "@fungi.computer/nacre/app-permissions";
import {
  appUpdateHostConformance,
  type AppUpdateHostHarness,
  type AppUpdateOutcome,
} from "../src/testing/app-update-host-conformance.js";
import { approvedInstallation } from "../src/testing/installation.js";
import {
  createOyster,
  installOrSelect,
  type OysterHost,
  type InstanceResult,
} from "../src/host.js";
import { BootGateError, type UiBootCheckOutcome } from "../src/boot-gate.js";
import { executeInstallation } from "../src/installation-execution.js";
import {
  observeInstallation,
  InstallationObservationError,
} from "../src/installation-client.js";
import {
  createInstallationOperations,
  installationOperationsPort,
  installationOperationSchema,
} from "../src/installation-operations.js";
import { defaultTenant } from "../src/tenant.js";
import { sha256, resolveBackend } from "../src/release.js";

/**
 * In-process owner/executor/core-Instance proof. Watchdog uses native SQLite;
 * Instance storage and boot are explicit host ports. This is not loopback RPC,
 * process restart, Cloudflare boot construction or native runtime acceptance.
 */
async function fixture(
  refuseApply = false,
  unexpected?:
    | "prepare"
    | "prepare-late"
    | "prepare-once"
    | "apply"
    | "apply-once"
    | "apply-drop"
    | "apply-drop-always"
    | "backend-construction"
    | "stale-after-apply"
    | "lost-apply-reply",
) {
  const database = new DatabaseSync(":memory:");
  const objects = new Map<string, Uint8Array>();
  const put = async (value: Backend["backend"] | AppBuild) => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = Schema.decodeUnknownSync(sha256DigestSchema)(
      await sha256(bytes),
    );
    const artifactRef = parseArtifactRef(`artifact:sha256-${digest.slice(7)}`);
    objects.set(artifactRef, bytes);
    return {
      artifactRef,
      digest,
      byteLength: bytes.byteLength,
      version: digest,
    };
  };
  const backendObject = await put({
    runtime: { kind: "durable-facet", stateSchema: 1 },
    compatibilityDate: "2026-09-04",
    exportName: "Notes",
    code: "export class Notes {}",
  });
  const root = await put(
    createAppBuild(null, {
      ...backendObject,
      mediaType: "application/vnd.fungi.app-backend+json",
    }),
  );
  const release = Schema.decodeUnknownSync(releaseSchema)({
    appId: "app_notes",
    releaseId: "rel_notes",
    artifact: {
      artifactRef: root.artifactRef,
      artifactDigest: root.digest,
      provenance: {
        sourceRevision: `git:${"a".repeat(40)}`,
        sourceTreeDigest: root.digest,
        buildRecipeDigest: root.digest,
      },
    },
  });
  const releases = new Map([[release.releaseId, release]]);
  /** Another Release of the same App and backend that declares capabilities. */
  const declaringRelease = async (
    releaseId: string,
    capabilities: AppDeclaration["capabilities"],
    extra: Pick<AppDeclaration, "displayName" | "calls"> = {},
    appId = "app_notes",
  ) => {
    const declared = await put(
      createAppBuild(
        null,
        {
          ...backendObject,
          mediaType: "application/vnd.fungi.app-backend+json",
        },
        { capabilities, handlers: [], roles: [], ...extra },
      ),
    );
    const next = Schema.decodeUnknownSync(releaseSchema)({
      appId,
      releaseId,
      artifact: {
        artifactRef: declared.artifactRef,
        artifactDigest: declared.digest,
        provenance: release.artifact.provenance,
      },
    });
    releases.set(next.releaseId, next);
    return next;
  };
  const releaseOf = (releaseId: string) => {
    const found = [...releases.values()].find(
      (item) => item.releaseId === releaseId,
    );
    if (found === undefined) throw new Error("Release missing");
    return found;
  };
  let reads = 0;
  /** Objects whose storage read fails now, or finds nothing. */
  const broken = new Map<string, "read fails" | "gone">();
  const artifacts = {
    get: (ref: string) => {
      reads++;
      const how = broken.get(ref);
      if (how === "read fails")
        return Promise.reject(new Error("Artifact storage busy"));
      if (how === "gone") return Promise.resolve(null);
      return Promise.resolve(objects.get(ref) ?? null);
    },
    put: (ref: string, bytes: Uint8Array) => {
      objects.set(ref, bytes);
      return Promise.resolve();
    },
  };
  const verified = await resolveBackend(artifacts, release);
  if (verified === null) throw new Error("Backend required");
  const backend: Backend = {
    release,
    digest: verified.digest,
    backend: verified.backend,
  };
  reads = 0;
  let snapshot: Instance | null = null;
  let boots = 0;
  let aborts = 0;
  let prepares = 0;
  let applyAttempts = 0;
  const preparing = Promise.withResolvers<undefined>();
  const prepareGate = Promise.withResolvers<undefined>();
  const applying = Promise.withResolvers<undefined>();
  const applyGate = Promise.withResolvers<undefined>();
  const selecting = Promise.withResolvers<undefined>();
  const lostReply = new TypeError("Apply reply transport disconnected");
  const replyLost = Promise.withResolvers<undefined>();
  const replayDelivery = Promise.withResolvers<undefined>();
  let loseReply = unexpected === "lost-apply-reply";
  let failApply = false;
  const principal = {
    actor: { kind: "member" as const, memberId: "owner" },
    role: "owner" as const,
  };
  const storage = fromNodeSqlite(database);
  /** What the next revocation waits for: a commit in progress, already checked once. */
  let whileRevoking: (() => Promise<void>) | null = null;
  const revoked: string[] = [];
  // The Registry's own store over the same database, with its own fenced write.
  const store = createInstallationStore({
    owner: storage,
    generation: () => "generation",
    hasBackend: () => Promise.resolve(true),
    revoke: async (previous) => {
      const step = whileRevoking;
      whileRevoking = null;
      await step?.();
      revoked.push(previous.instanceId);
    },
    purge: () => undefined,
  });
  const rows = {
    get: (id: string): Installation | undefined => store.get(id) ?? undefined,
    has: (id: string) => store.get(id) !== null,
    get size() {
      return store.list().length;
    },
    /** Another writer's row, as an older version or a lost race leaves it. */
    set: (id: string, next: Installation) => {
      database
        .prepare(
          "INSERT INTO installations(record,installation_id) VALUES(?,?) ON CONFLICT(installation_id) DO UPDATE SET record=excluded.record",
        )
        .run(JSON.stringify(next), id);
    },
  };
  let grantEdits = false;
  const runtime = await createInstallationOperations({
    owner: storage,
    registryName: "registry",
    generation: () => "generation",
    get: store.get,
    compareAndPut: (next, version, generation, scope, answered, deadlineAt) =>
      store.compareAndPut(
        next,
        version,
        generation,
        scope.tenantId,
        answered,
        deadlineAt,
      ),
    execute: async (command) => {
      let result;
      try {
        result = await executeInstallation(host, command);
      } catch (cause) {
        if (cause !== lostReply) throw cause;
        replyLost.resolve(undefined);
        // An explicit duplicate delivery of this retained fact, under the
        // same owning claim. This fixture does not configure a retry policy.
        await replayDelivery.promise;
        const retained = await operations.load(command.admission.requestId);
        if (retained === null) throw new Error("Command missing", { cause });
        return executeInstallation(host, retained);
      }
      if (result.state !== "succeeded") return result;
      // Model a lost executor acknowledgement: replay the retained plan before
      // the Watchdog claim settles, not a new installOrSelect/version derivation.
      const retained = await operations.load(command.admission.requestId);
      if (retained === null) throw new Error("Command missing");
      return executeInstallation(host, retained);
    },
    scheduleWake: () => Promise.resolve(),
  });
  const operations = installationOperationsPort(
    async (request) => {
      const reply = await runtime.dispatch(request);
      if (request.action !== "admit") return reply;
      if (request.input.requestId === "executor-select")
        selecting.resolve(undefined);
      return reply;
    },
    {
      tenantId: defaultTenant,
      origin: "https://oyster.test",
    },
  );
  let instance: ReturnType<typeof createAppInstance<undefined>> | undefined;
  const core = (id: string) =>
    (instance ??= createAppInstance<undefined>({
      instanceId: id,
      read: () => Effect.succeed(snapshot),
      write: (next) =>
        Effect.sync(() => {
          snapshot = next;
        }),
      resolve: (id) => {
        const selected = releases.get(id);
        return selected === undefined
          ? Effect.fail(new Error("Fixture Release missing"))
          : Effect.succeed({ ...backend, release: selected });
      },
      boot: () =>
        Effect.tryPromise({
          try: async () => {
            boots++;
            if (unexpected === "backend-construction")
              throw new BootGateError("backend_construction_failed");
            if (boots === 1) {
              preparing.resolve(undefined);
              await prepareGate.promise;
            } else if (boots === 2) {
              applying.resolve(undefined);
              await applyGate.promise;
            }
            return refuseApply
              ? { kind: "failed" as const, code: "ui_mount_failed" as const }
              : { kind: "passed" as const };
          },
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error("Boot failed", { cause }),
        }),
      abort: () =>
        Effect.sync(() => {
          aborts++;
        }),
      purge: () => Effect.void,
      connect: () =>
        Effect.fail(new Error("Installation does not open a guest connection")),
    }));
  const result = async <A>(
    effect: Effect.Effect<A, Error>,
  ): Promise<InstanceResult<A>> => {
    const exit = await Effect.runPromise(Effect.result(effect));
    if (exit._tag === "Success") return { ok: true, value: exit.success };
    if (exit.failure instanceof BootGateError)
      return { ok: false, code: exit.failure.code };
    throw exit.failure;
  };
  const host: OysterHost = {
    tenantId: defaultTenant,
    auth: {
      authenticate: () => Promise.resolve({ kind: "admitted", principal }),
      resolve: () => Promise.resolve(principal),
    },
    artifacts,
    bootUi: () => Promise.resolve({ kind: "passed" as const }),
    installations: {
      operations,
      generation: () => Promise.resolve("generation"),
      get: (id) => Promise.resolve(rows.get(id) ?? null),
      list: () => Promise.resolve(store.list()),
      compareAndPut: (next, version, generation) =>
        grantEdits
          ? store.compareAndPut(next, version, generation, defaultTenant)
          : Promise.reject(new Error("Only retained owner commits")),
    },
    instances: {
      get: (id) => ({
        regionConnect: () =>
          Promise.reject(new Error("No Region in this fixture")),
        prepare: (state) => {
          prepares++;
          if (unexpected === "prepare-late") {
            preparing.resolve(undefined);
            return prepareGate.promise.then(
              (): InstanceResult<UiBootCheckOutcome | null> => ({
                ok: false,
                code: "failed",
                reason: "internal",
                causeClass: "TimeoutError",
                ref: "a84992eb-a762-42e5-bb8b-0729433ca7fe",
              }),
            );
          }
          return unexpected === "prepare" ||
            (unexpected === "prepare-once" && prepares === 1)
            ? Promise.resolve<InstanceResult<UiBootCheckOutcome | null>>({
                ok: false,
                code: "failed",
                causeClass: "AbortError",
                reason: "internal",
                ref: "a84992eb-a762-42e5-bb8b-0729433ca7fe",
              })
            : result(core(id).prepare(state));
        },
        apply: async (state) => {
          // The Instance RPC itself throws instead of returning an InstanceResult.
          if (
            failApply ||
            unexpected === "apply-drop-always" ||
            (unexpected === "apply-drop" && ++applyAttempts === 1)
          )
            throw new Error("Network connection lost.");
          return unexpected === "apply" ||
            (unexpected === "apply-once" && ++applyAttempts === 1)
            ? Promise.resolve<InstanceResult<Instance>>({
                ok: false,
                code: "failed",
                causeClass: "TimeoutError",
                reason: "internal",
                ref: "a84992eb-a762-42e5-bb8b-0729433ca7fe",
              })
            : await (async () => {
                const applied = await result(core(id).apply(state));
                if (applied.ok && loseReply) {
                  loseReply = false;
                  throw lostReply;
                }
                // Native OysterInstance.apply rechecks the committed row
                // after core.apply; this code can arrive AFTER application.
                if (
                  applied.ok &&
                  unexpected === "stale-after-apply" &&
                  !isCommittedInstallation(
                    rows.get("notes") ?? null,
                    state,
                    release,
                  )
                )
                  return {
                    ok: false as const,
                    code: "stale_authority" as const,
                  };
                return applied;
              })();
        },
        fetch: () => Promise.reject(new Error("No fetch during installation")),
        call: () => Promise.reject(new Error("No call during installation")),
        gill: () => Promise.reject(new Error("No Gill during installation")),
        onGitPush: () =>
          Promise.reject(new Error("No Git push during installation")),
        syncRefused: () =>
          Promise.reject(new Error("No sync during installation")),
        authorizeGitPush: () =>
          Promise.reject(new Error("No Git authorization during installation")),
      }),
    },
  };
  const app = createOyster(host);
  const read = async (requestId = "executor-proof") => {
    const response = await app.request(
      `/api/installations/notes/status?requestId=${encodeURIComponent(requestId)}`,
    );
    expect(response.status).toBe(200);
    return installationOperationSchema.parse(await response.json());
  };
  const select = async (
    selected: typeof release,
    requestId: string,
    outcome: Schema.JsonObject = { state: "succeeded" },
  ) => {
    const response = await app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": requestId,
      },
      body: JSON.stringify({ installationId: "notes", release: selected }),
    });
    expect(response.status).toBe(202);
    await runtime.tick();
    expect(await read(requestId)).toMatchObject(outcome);
  };
  return {
    database,
    rows,
    broken,
    revoked,
    duringRevocation: (step: () => Promise<void>) => {
      whileRevoking = step;
    },
    app,
    host,
    principal,
    declaringRelease,
    releaseOf,
    artifactRefOf: (releaseId: string) =>
      releaseOf(releaseId).artifact.artifactRef,
    read,
    select,
    runtime,
    operations,
    replyLost,
    replayDelivery,
    selecting,
    release,
    preparing,
    prepareGate,
    applying,
    applyGate,
    snapshot: () => snapshot,
    boots: () => boots,
    aborts: () => aborts,
    prepares: () => prepares,
    applyAttempts: () => applyAttempts,
    reads: () => reads,
    allowGrantEdits: () => {
      grantEdits = true;
    },
    failApplies: (failing: boolean) => {
      failApply = failing;
    },
    replay: async () => {
      const row = rows.get("notes");
      if (row === undefined || instance === undefined)
        throw new Error("Active Instance missing");
      return Effect.runPromise(
        instance.apply({ ...selectionOf(row), status: row.status }),
      );
    },
  };
}

it.each([
  { installationId: "grove", granted: ["computer.create"] },
  { installationId: "my-grove", granted: [] },
])(
  "grants setup's starter in $installationId what installing alone asks for",
  async ({ installationId, granted }) => {
    const state = await fixture();
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    try {
      const release = await state.declaringRelease(
        "rel_setup",
        ["computer.create"],
        {},
        "app_grove",
      );
      const response = await state.app.request("/api/installations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "setup-install",
        },
        body: JSON.stringify({ installationId, release, defaultApp: true }),
      });
      expect(response.status).toBe(202);
      await state.runtime.tick();
      expect(
        state.rows
          .get(installationId)
          ?.authority.approvedGrants.map((grant) => grant.capability),
      ).toEqual(granted);
    } finally {
      state.database.close();
    }
  },
);

it("setup grants nothing by itself once the owner declined an update to its starter", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  const declaring = (releaseId: string, ...asks: "computer.create"[]) =>
    state.declaringRelease(releaseId, asks, {}, "app_grove");
  const post = (path: string, key: string, body: string) =>
    state.app.request(`/api/installations${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Prefer: "respond-async",
        "Idempotency-Key": key,
      },
      body,
    });
  const setup = async (
    key: string,
    release: Awaited<ReturnType<typeof declaring>>,
  ) => {
    const body = JSON.stringify({
      installationId: "grove",
      release,
      defaultApp: true,
    });
    expect((await post("", key, body)).status).toBe(202);
    // The same request sent again while it is pending is the same command.
    expect((await post("", key, body)).status).toBe(202);
    await state.runtime.tick();
    return state.rows.get("grove");
  };
  try {
    await setup("first", await declaring("rel_a"));
    const asking = await declaring("rel_b", "computer.create");
    const offered = installOrSelect(
      state.host,
      "grove",
      asking,
      state.principal,
      "install-or-select",
      "workflow",
      "offer",
    );
    while ((await state.operations.load("offer")) === null)
      await scheduler.yield();
    await state.runtime.tick();
    expect((await offered).status).toBe(409);
    const view = appPermissionPageSchema.parse(
      await (
        await state.app.request("/api/installations/grove/grants", {
          headers: { Accept: "application/json" },
        })
      ).json(),
    );
    if (view.update === null) throw new Error("Waiting update missing");
    const declined = await post(
      "/grove/update",
      "decline",
      JSON.stringify({
        decision: "decline",
        releaseId: view.update.releaseId,
        state: view.update.state,
        asksDigest: view.update.asksDigest,
        declaredOperationsDigest: view.update.declaredOperationsDigest,
        storeGeneration: view.storeGeneration,
        authorityVersion: view.permissions.authority.authorityVersion,
      }),
    );
    expect(declined.status).toBeLessThan(300);

    for (const [key, release] of [
      ["same", asking],
      ["newer", await declaring("rel_c", "computer.create")],
    ] as const) {
      const row = await setup(key, release);
      expect(row?.release.releaseId).toBe("rel_a");
      expect(row?.authority.approvedGrants).toEqual([]);
    }
  } finally {
    state.database.close();
  }
});

it("rolls back through the host to the prior activated Release without replacing its Instance", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "recovery-first");
    const instanceId = state.snapshot()?.instanceId;
    const nextRelease = await state.declaringRelease("rel_next", []);
    await state.select(nextRelease, "recovery-next");
    expect(state.snapshot()).toMatchObject({
      releaseId: nextRelease.releaseId,
      authorityVersion: 2,
    });
    const recovery = await state.app.request(
      "/api/installations/notes/recovery",
    );
    expect(recovery.status).toBe(200);
    expect(await recovery.json()).toMatchObject({
      release: state.release,
      authorityVersion: 2,
      storeGeneration: "generation",
    });
    const admitted = await state.app.request(
      "/api/installations/notes/rollback",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "recovery-rollback",
        },
        body: JSON.stringify({
          authorityVersion: 2,
          storeGeneration: "generation",
        }),
      },
    );
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read("recovery-rollback")).toMatchObject({
      state: "succeeded",
      installation: { release: state.release, instanceId },
    });
    expect(state.snapshot()).toMatchObject({
      instanceId,
      releaseId: state.release.releaseId,
      stateSchema: 1,
      authorityVersion: 3,
      status: "active",
    });
  } finally {
    state.database.close();
  }
});

it("refuses to install a Release whose name hides or reorders text, and still rolls back to a stored one", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    const disguised = await state.declaringRelease("rel_disguised", [], {
      displayName: "Notes\u202e",
    });
    const refused = { state: "refused", status: 422, code: "invalid_release" };
    await state.select(disguised, "disguised-first", refused);
    expect(state.rows.get("notes")).toBeUndefined();
    await state.select(state.release, "plain-first");
    await state.select(disguised, "disguised-next", refused);
    expect(state.rows.get("notes")?.release).toEqual(state.release);

    // A store written before the rule can hold one as its last good Release.
    await state.select(
      await state.declaringRelease("rel_next", []),
      "plain-next",
    );
    state.database
      .prepare(
        "UPDATE installation_recovery SET record=json_set(record, '$.previous.release', json(?))",
      )
      .run(JSON.stringify(disguised));
    const admitted = await state.app.request(
      "/api/installations/notes/rollback",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "disguised-rollback",
        },
        body: JSON.stringify({
          authorityVersion: state.rows.get("notes")?.authority.authorityVersion,
          storeGeneration: "generation",
        }),
      },
    );
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read("disguised-rollback")).toMatchObject({
      state: "succeeded",
      installation: { release: disguised },
    });
  } finally {
    state.database.close();
  }
});

it("does not claim a test copy on a host without native copy capability", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "copy-source");
    const before = state.snapshot();
    const response = await state.app.request(
      "https://oyster.test/recovery/notes/test-copy",
      {
        method: "POST",
        headers: {
          Origin: "https://oyster.test",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          requestId: "copy-one",
          authorityVersion: "1",
          storeGeneration: "generation",
        }).toString(),
      },
    );
    expect(response.status).toBe(503);
    expect(state.snapshot()).toEqual(before);
  } finally {
    state.database.close();
  }
});

it.each<{
  name: string;
  role?: "member";
  origin?: string;
  headers?: Record<string, string>;
  version?: string;
  generation?: string;
  extra?: Record<string, string>;
  status: number;
}>([
  {
    name: "nonowner member",
    role: "member",
    origin: "https://oyster.test",
    status: 403,
  },
  {
    name: "App-mediated owner",
    origin: "https://oyster.test",
    headers: { "X-Oyster-Installation": "notes" },
    status: 403,
  },
  { name: "missing origin", status: 403 },
  { name: "foreign origin", origin: "https://other.test", status: 403 },
  { name: "null origin", origin: "null", status: 403 },
  {
    name: "cross-site browser",
    origin: "https://oyster.test",
    headers: { "Sec-Fetch-Site": "cross-site" },
    status: 403,
  },
  {
    name: "stale authority",
    origin: "https://oyster.test",
    version: "2",
    status: 409,
  },
  {
    name: "replaced store",
    origin: "https://oyster.test",
    generation: "replaced",
    status: 409,
  },
  {
    name: "caller-selected Release",
    origin: "https://oyster.test",
    extra: { release: "rel_other" },
    status: 400,
  },
])("refuses $name before touching test copy resources", async (input) => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "copy-source");
    let calls = 0;
    const forbidden = () => {
      calls++;
      return Promise.reject(new Error("Copy resources must not be reached"));
    };
    const app = createOyster({
      ...state.host,
      auth:
        input.role === undefined
          ? state.host.auth
          : {
              ...state.host.auth,
              authenticate: () =>
                Promise.resolve({
                  kind: "admitted",
                  principal: {
                    actor: { kind: "member", memberId: "member" },
                    role: "member",
                  },
                }),
            },
      instances: {
        get: (id, limits) => ({
          ...state.host.instances.get(id, limits),
          testCopies: {
            open: forbidden,
            inspect: forbidden,
            discard: forbidden,
            fetch: forbidden,
            call: forbidden,
          },
        }),
      },
    });
    const before = state.snapshot();
    const headers = new Headers(input.headers);
    if (input.origin !== undefined) headers.set("Origin", input.origin);
    const response = await app.request(
      "https://oyster.test/recovery/notes/test-copy",
      {
        method: "POST",
        headers,
        body: new URLSearchParams({
          requestId: "copy-one",
          authorityVersion: input.version ?? "1",
          storeGeneration: input.generation ?? "generation",
          ...input.extra,
        }),
      },
    );
    expect(response.status).toBe(input.status);
    expect(calls).toBe(0);
    expect(state.snapshot()).toEqual(before);
  } finally {
    state.database.close();
  }
});

it("states a test copy the Instance refuses by its reason, never as our bug", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "copy-source");
    const refused = () =>
      Promise.resolve({
        ok: false as const,
        code: "conflicting_owner_state" as const,
      });
    const app = createOyster({
      ...state.host,
      instances: {
        get: (id, limits) => ({
          ...state.host.instances.get(id, limits),
          testCopies: {
            open: refused,
            inspect: refused,
            discard: refused,
            fetch: () => Promise.reject(new Error("No copy fetch here")),
            call: refused,
          },
        }),
      },
    });
    const copyId = defineIdFamily({
      family: "app-test-copy",
      version: 1,
      kinds: { copy: { prefix: "appcopy" } },
    }).copy.generate();
    const form = (extra: Record<string, string> = {}) => ({
      method: "POST",
      headers: {
        Origin: "https://oyster.test",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        authorityVersion: "1",
        storeGeneration: "generation",
        ...extra,
      }).toString(),
    });
    for (const response of [
      await app.request(
        "https://oyster.test/recovery/notes/test-copy",
        form({ requestId: "copy-one" }),
      ),
      await app.request(
        `https://oyster.test/recovery/notes/test-copy/${copyId}/discard`,
        form({ copyId }),
      ),
      await app.request(
        `https://oyster.test/recovery/notes/test-copy/${copyId}`,
      ),
    ]) {
      expect(response.status).toBe(409);
      const failure = await readAppFailure(response);
      expect(failure.reason).toBe("conflict");
      expect(failure.ref).toBeUndefined();
    }
  } finally {
    state.database.close();
  }
});

it("serves host-owned recovery without loading the selected App or shell assets", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "recovery-first");
    await state.select(
      await state.declaringRelease("rel_next", []),
      "recovery-next",
    );
    const host = createOyster({
      ...state.host,
      homeInstallationId: "notes",
      artifacts: {
        ...state.host.artifacts,
        get: () => Promise.reject(new Error("Selected App cannot load")),
      },
      pageAssets: () => Promise.reject(new Error("Shell assets cannot load")),
      instances: {
        get: (id, limits) => {
          const unavailable = () =>
            Promise.reject(new Error("Native copy metadata cannot load"));
          return {
            ...state.host.instances.get(id, limits),
            testCopies: {
              open: unavailable,
              inspect: unavailable,
              discard: unavailable,
              fetch: unavailable,
              call: unavailable,
            },
          };
        },
      },
    });
    const response = await host.request("/recovery");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("App recovery");
    expect(html).toContain("rel_notes");
    expect(html).toContain("rel_next");
    expect(html).toContain("Can roll back to");
    expect(html).toContain("Test copy not available for this App.");
    expect(html).not.toContain('action="/recovery/notes/rollback"');
    expect(html).toContain('href="/recovery?confirm=notes"');
    expect(html.replaceAll(/\s+/gu, " ")).toContain("data stays as it is");
    const confirming = await (
      await host.request("/recovery?confirm=notes")
    ).text();
    expect(confirming.replaceAll(/\s+/gu, " ")).toContain(
      "Roll back notes to the previous version?",
    );
    expect(confirming).toContain('action="/recovery/notes/rollback"');
    expect(confirming).toContain("Cancel");
    const fields = new URLSearchParams();
    const nodes: DefaultTreeAdapterTypes.Node[] = [parse(confirming)];
    for (const node of nodes) {
      if ("childNodes" in node) nodes.push(...node.childNodes);
      if (!("tagName" in node) || node.tagName !== "input") continue;
      const attributes = Object.fromEntries(
        node.attrs.map(({ name, value }) => [name, value]),
      );
      if (
        attributes.type === "hidden" &&
        attributes.name !== undefined &&
        attributes.value !== undefined
      )
        fields.append(attributes.name, attributes.value);
    }
    expect(Object.fromEntries(fields)).toMatchObject({
      authorityVersion: "2",
      storeGeneration: "generation",
    });
    const submitted = await host.request(
      "https://oyster.test/recovery/notes/rollback",
      {
        method: "POST",
        headers: { Origin: "https://oyster.test" },
        body: fields,
      },
    );
    expect(submitted.status).toBe(303);
    const location = submitted.headers.get("Location");
    if (location === null) throw new Error("Recovery observation missing");
    expect(await (await host.request(location)).text()).toContain(
      "Rolling back notes…",
    );
    await state.runtime.tick();
    const settled = await (await host.request(location)).text();
    expect(settled).toContain("Rolled back notes");
    expect(settled).not.toContain("req_");
    expect(settled).toContain("Check again");
    expect(state.snapshot()).toMatchObject({
      releaseId: state.release.releaseId,
      authorityVersion: 3,
      status: "active",
    });
  } finally {
    state.database.close();
  }
});

it("keeps recovery observations and controls owner-only for an admitted member", async () => {
  const state = await fixture();
  try {
    const app = createOyster({
      ...state.host,
      auth: {
        ...state.host.auth,
        authenticate: () =>
          Promise.resolve({
            kind: "admitted",
            principal: {
              actor: { kind: "member", memberId: "peer" },
              role: "member",
            },
          }),
      },
    });
    for (const path of ["/recovery", "/api/installations/notes/recovery"])
      expect((await app.request(path)).status).toBe(403);
    for (const path of [
      "/recovery/notes/rollback",
      "/api/installations/notes/rollback",
    ])
      expect(
        (
          await app.request(`https://oyster.test${path}`, {
            method: "POST",
            headers: {
              Origin: "https://oyster.test",
              "Idempotency-Key": "member-rollback",
            },
            body: new URLSearchParams({
              authorityVersion: "2",
              storeGeneration: "generation",
              requestId: "member-rollback",
            }),
          })
        ).status,
      ).toBe(403);
    expect(await state.operations.read("member-rollback", "notes")).toBeNull();
    expect(state.reads()).toBe(0);
    expect(state.boots()).toBe(0);
  } finally {
    state.database.close();
  }
});

it("replays a rollback exactly while refusing conflicting retries and stale owner observations", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "recovery-first");
    await state.select(
      await state.declaringRelease("rel_next", []),
      "recovery-next",
    );
    const rollback = (
      requestId: string,
      authorityVersion = 2,
      storeGeneration = "generation",
    ) =>
      state.app.request("/api/installations/notes/rollback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify({ authorityVersion, storeGeneration }),
      });
    const accepted = await rollback("recovery-rollback");
    expect(accepted.status).toBe(202);
    const pending: unknown = await accepted.json();
    expect(pending).toMatchObject({ state: "pending" });
    expect(await (await rollback("recovery-rollback")).json()).toEqual(pending);
    expect((await rollback("recovery-rollback", 3)).status).toBe(409);
    await state.runtime.tick();
    const settled = await state.read("recovery-rollback");
    expect(settled.state).toBe("succeeded");
    expect(await (await rollback("recovery-rollback")).json()).toEqual(settled);
    expect((await rollback("stale-version")).status).toBe(409);
    expect((await rollback("stale-store", 3, "replaced")).status).toBe(409);
    expect(await state.operations.read("stale-version", "notes")).toBeNull();
    expect(await state.operations.read("stale-store", "notes")).toBeNull();
    expect(state.snapshot()?.authorityVersion).toBe(3);
  } finally {
    state.database.close();
  }
});

it("uses the latest confirmed activation for rollback after a selection that never activated", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "recovery-first");
    const good = await state.declaringRelease("rel_good", []);
    await state.select(good, "recovery-good");
    state.failApplies(true);
    const admitted = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "unconfirmed-selection",
      },
      body: JSON.stringify({
        installationId: "notes",
        release: await state.declaringRelease("rel_unconfirmed", []),
      }),
    });
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read("unconfirmed-selection")).toMatchObject({
      state: "refused",
      code: "installation_not_activated",
    });
    state.failApplies(false);
    expect(state.rows.get("notes")?.release.releaseId).toBe("rel_unconfirmed");
    const recovery = await state.app.request(
      "/api/installations/notes/recovery",
    );
    expect(await recovery.json()).toMatchObject({
      release: good,
      authorityVersion: 3,
    });
    const rollback = await state.app.request(
      "/api/installations/notes/rollback",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "recover-unconfirmed",
        },
        body: JSON.stringify({
          authorityVersion: 3,
          storeGeneration: "generation",
        }),
      },
    );
    expect(rollback.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read("recover-unconfirmed")).toMatchObject({
      state: "succeeded",
      installation: { release: good },
    });
    expect(state.snapshot()).toMatchObject({
      releaseId: good.releaseId,
      authorityVersion: 4,
      status: "active",
    });
  } finally {
    state.database.close();
  }
});

it("does not invent a recovery target or accept a caller-supplied Release", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  try {
    await state.select(state.release, "only-activation");
    const recovery = await state.app.request(
      "/api/installations/notes/recovery",
    );
    expect(recovery.status).toBe(200);
    expect(await recovery.json()).toBeNull();
    const boots = state.boots();
    for (const [requestId, extra, status] of [
      ["missing-target", {}, 503],
      ["caller-target", { release: state.release }, 400],
    ] as const) {
      const response = await state.app.request(
        "/api/installations/notes/rollback",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": requestId,
          },
          body: JSON.stringify({
            authorityVersion: 1,
            storeGeneration: "generation",
            ...extra,
          }),
        },
      );
      expect(response.status).toBe(status);
      expect(await state.operations.read(requestId, "notes")).toBeNull();
    }
    expect(state.boots()).toBe(boots);
    expect(state.snapshot()?.authorityVersion).toBe(1);
  } finally {
    state.database.close();
  }
});

it("refuses cross-origin browser provenance on JSON recovery surfaces", async () => {
  const state = await fixture();
  try {
    const headers: HeadersInit[] = [
      { Origin: "https://other.test" },
      { Origin: "null" },
      { "Sec-Fetch-Site": "cross-site" },
    ];
    for (const provenance of headers) {
      const recovery = await state.app.request(
        "/api/installations/notes/recovery",
        {
          headers: provenance,
        },
      );
      expect(recovery.status).toBe(403);
      const jsonHeaders = new Headers(provenance);
      jsonHeaders.set("Content-Type", "text/plain");
      jsonHeaders.set("Idempotency-Key", "foreign-json");
      const rollback = await state.app.request(
        "/api/installations/notes/rollback",
        {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            authorityVersion: 2,
            storeGeneration: "generation",
          }),
        },
      );
      expect(rollback.status).toBe(403);
    }
    expect(await state.operations.read("foreign-json", "notes")).toBeNull();
    expect(state.reads()).toBe(0);
    expect(state.boots()).toBe(0);
  } finally {
    state.database.close();
  }
});

it("refuses recovery forms without host-origin provenance or sent through an App", async () => {
  const state = await fixture();
  try {
    const headers: HeadersInit[] = [
      {},
      { Origin: "https://other.test" },
      { Origin: "https://oyster.test", "Sec-Fetch-Site": "cross-site" },
      { Origin: "https://oyster.test", "X-Oyster-Installation": "notes" },
    ];
    for (const provenance of headers) {
      const response = await state.app.request(
        "https://oyster.test/recovery/notes/rollback",
        {
          method: "POST",
          headers: provenance,
          body: new URLSearchParams({
            authorityVersion: "2",
            storeGeneration: "generation",
            requestId: "refused-form",
          }),
        },
      );
      expect(response.status).toBe(403);
    }
    expect(await state.operations.read("refused-form", "notes")).toBeNull();
    expect(state.reads()).toBe(0);
    expect(state.boots()).toBe(0);
  } finally {
    state.database.close();
  }
});

it.each([false, true])(
  "joins actual owner and executor to Instance application (refuse=%s)",
  async (refuse) => {
    const state = await fixture(refuse);
    let running: Promise<unknown> | undefined;
    try {
      const admitted = await state.app.request("/api/installations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "executor-proof",
        },
        body: JSON.stringify({
          installationId: "notes",
          release: state.release,
        }),
      });
      expect(admitted.status).toBe(202);
      expect(state.reads()).toBe(0);
      expect(state.boots()).toBe(0);
      running = state.runtime.tick();
      await state.preparing.promise;
      expect(state.rows.size).toBe(0);
      expect((await state.read()).state).toBe("pending");
      state.prepareGate.resolve(undefined);
      await state.applying.promise;
      expect(state.rows.get("notes")?.authority.authorityVersion).toBe(1);
      expect(state.snapshot()).toBeNull();
      expect((await state.read()).state).toBe("pending");
      state.applyGate.resolve(undefined);
      await running;
      const outcome = await state.read();
      expect(outcome).toMatchObject(
        refuse
          ? {
              state: "succeeded",
              creation: "fresh",
              uiCheck: { kind: "failed", code: "ui_mount_failed" },
            }
          : {
              state: "succeeded",
              creation: "fresh",
              uiCheck: { kind: "passed" },
            },
      );
      expect(state.boots()).toBe(2);
      expect(state.snapshot()?.status).toBe("active");
      const aborts = state.aborts();
      expect(await state.replay()).toEqual(state.snapshot());
      expect(state.boots()).toBe(2);
      expect(state.aborts()).toBe(aborts);
    } finally {
      state.prepareGate.resolve(undefined);
      state.applyGate.resolve(undefined);
      await running;
      state.database.close();
    }
  },
);

it("succeeds when a disabled backend installation selects another Release", async () => {
  const state = await fixture();
  try {
    const baseline = await approvedInstallation({
      release: state.release,
      declaration: { capabilities: [], handlers: [], roles: [] },
      installationId: "notes",
      instanceId: instanceIds.instance.generate(),
    });
    state.rows.set("notes", { ...baseline, status: "disabled" });
    const nextRelease = await state.declaringRelease("rel_next", []);
    const admitted = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-select",
      },
      body: JSON.stringify({ installationId: "notes", release: nextRelease }),
    });
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read("executor-select")).toMatchObject({
      state: "succeeded",
      installation: { status: "disabled", release: nextRelease },
      uiCheck: null,
    });
    expect(state.boots()).toBe(0);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

it("refuses a malformed artifact before starting any boot check", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const malformed = {
      ...state.release,
      artifact: {
        ...state.release.artifact,
        artifactDigest: `sha256:${"0".repeat(64)}`,
      },
    };
    const admitted = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
      },
      body: JSON.stringify({ installationId: "notes", release: malformed }),
    });
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "refused",
      status: 422,
      code: "digest_mismatch",
    });
    expect(state.boots()).toBe(0);
    expect(state.rows.size).toBe(0);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

it("keeps backend construction blocking before recording the UI outcome", async () => {
  const state = await fixture(false, "backend-construction");
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const admitted = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
      },
      body: JSON.stringify({
        installationId: "notes",
        release: state.release,
      }),
    });
    expect(admitted.status).toBe(202);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "refused",
      status: 422,
      code: "backend_construction_failed",
    });
    expect(state.rows.size).toBe(0);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

const admitNotes = (state: Awaited<ReturnType<typeof fixture>>) =>
  state.app.request("/api/installations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "executor-proof",
    },
    body: JSON.stringify({ installationId: "notes", release: state.release }),
  });

it("retries a generic preparation failure on a cold Instance and settles the first request", async () => {
  const state = await fixture(false, "prepare-once");
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    expect((await admitNotes(state)).status).toBe(202);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "succeeded",
      creation: "fresh",
    });
    expect(state.prepares()).toBe(2);
    expect(state.rows.get("notes")?.release).toEqual(state.release);
  } finally {
    state.database.close();
  }
});

it("settles persistent preparation failure as not applied: nothing was committed", async () => {
  const state = await fixture(false, "prepare");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "refused",
      status: 503,
      code: "installation_not_applied",
    });
    expect(state.prepares()).toBe(3);
    expect(state.rows.has("notes")).toBe(false);
    expect(state.snapshot()).toBeNull();
    expect(logged).toHaveBeenCalledWith(
      "Installation preparation failed",
      expect.objectContaining({ attempt: 3, causeClass: "AbortError" }),
    );
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("retries a generic activation failure on a cold Instance and settles succeeded", async () => {
  const state = await fixture(false, "apply-once");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "succeeded",
      creation: "fresh",
    });
    // The fixture also replays the retained plan once after success.
    expect(state.applyAttempts()).toBe(3);
    expect(state.snapshot()?.status).toBe("active");
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("settles persistent activation failure after commit as a retryable refusal, not unconfirmed", async () => {
  const state = await fixture(false, "apply");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "refused",
      status: 503,
      code: "installation_not_activated",
    });
    expect(state.rows.has("notes")).toBe(true);
    expect(state.snapshot()).toBeNull();
    expect(logged).toHaveBeenCalledWith(
      "Installation activation failed",
      expect.objectContaining({ attempt: 3, causeClass: "TimeoutError" }),
    );
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("PUT selection admits the same completion contract and keeps the exact existing authority lineage", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const install = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
      },
      body: JSON.stringify({ installationId: "notes", release: state.release }),
    });
    expect(install.status).toBe(202);
    await state.runtime.tick();
    const original = state.rows.get("notes");
    if (original === undefined) throw new Error("Installation missing");
    let completed = false;
    const selecting = Promise.resolve(
      state.app.request("/api/installations/notes/release", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "executor-select",
        },
        body: JSON.stringify(state.release),
      }),
    ).then((response) => {
      completed = true;
      return response;
    });
    await state.selecting.promise;
    expect((await state.read("executor-select")).state).toBe("pending");
    expect(completed).toBe(false);
    expect(state.rows.get("notes")).toEqual(original);
    await state.runtime.tick();
    // The owner's settlement answers the held PUT; no observer poll elapses.
    expect(
      await Promise.race([
        selecting.then(() => "answered"),
        delay(1_000).then(() => "still waiting"),
      ]),
    ).toBe("answered");
    const selected = await selecting;
    expect(selected.status).toBe(200);
    expect(await selected.json()).toEqual(state.rows.get("notes"));
    expect(await state.read("executor-select")).toMatchObject({
      state: "succeeded",
      creation: "replacement",
      installation: {
        installationId: original.installationId,
        instanceId: original.instanceId,
        authority: {
          authorityVersion: original.authority.authorityVersion + 1,
        },
      },
    });
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

it.each([false, true])(
  "does not convert supersession after exact application into a fabricated domain refusal (native stale reply=%s)",
  async (nativeReply) => {
    const state = await fixture(
      false,
      nativeReply ? "stale-after-apply" : undefined,
    );
    let running: Promise<unknown> | undefined;
    try {
      await state.app.request("/api/installations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "executor-proof",
        },
        body: JSON.stringify({
          installationId: "notes",
          release: state.release,
        }),
      });
      state.prepareGate.resolve(undefined);
      running = state.runtime.tick();
      await state.applying.promise;
      const selection = state.rows.get("notes");
      if (selection === undefined)
        throw new Error("Committed selection missing");
      state.rows.set("notes", {
        ...selection,
        authority: {
          ...selection.authority,
          authorityVersion: selection.authority.authorityVersion + 1,
        },
      });
      state.applyGate.resolve(undefined);
      await running;
      expect(state.snapshot()?.authorityVersion).toBe(
        selection.authority.authorityVersion,
      );
      expect(await state.read()).toMatchObject({
        state: "unconfirmed",
        outcome: "outcome_unknown",
      });
      expect(state.rows.get("notes")?.authority.authorityVersion).toBe(2);
    } finally {
      state.prepareGate.resolve(undefined);
      state.applyGate.resolve(undefined);
      await running;
      state.database.close();
    }
  },
);

it("retries a lost actual apply reply and replays the exact committed selection without rebooting or incrementing authority", async () => {
  const state = await fixture(false, "lost-apply-reply");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "succeeded",
      creation: "fresh",
    });
    expect(state.snapshot()).toMatchObject({
      status: "active",
      authorityVersion: 1,
    });
    expect(state.boots()).toBe(2);
    expect(state.aborts()).toBe(1);
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("retries an apply whose Instance connection drops and settles succeeded", async () => {
  const state = await fixture(false, "apply-drop");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({ state: "succeeded" });
    expect(state.snapshot()?.status).toBe("active");
    expect(logged).toHaveBeenCalledWith(
      "Installation activation threw",
      expect.objectContaining({ attempt: 1 }),
    );
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("settles an apply that always drops its Instance connection as not activated, not unconfirmed", async () => {
  const state = await fixture(false, "apply-drop-always");
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    expect((await admitNotes(state)).status).toBe(202);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.runtime.tick();
    expect(await state.read()).toMatchObject({
      state: "refused",
      status: 503,
      code: "installation_not_activated",
    });
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("keeps App-mediated installation refused even for an owner member", async () => {
  const state = await fixture();
  try {
    const refused = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
        "X-Oyster-Installation": "notes",
      },
      body: JSON.stringify({ installationId: "notes", release: state.release }),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: "install_authority_unavailable",
    });
    expect(state.rows.size).toBe(0);
    expect(state.reads()).toBe(0);
    expect(state.boots()).toBe(0);
  } finally {
    state.database.close();
  }
});

it("cancels an observer blocked on a decoded RPC reply without failing or cancelling its retained operation", async () => {
  const state = await fixture();
  const reading = Promise.withResolvers<undefined>();
  const reply = Promise.withResolvers<undefined>();
  const controller = new AbortController();
  const reason = new Error("Caller stopped observing");
  let running: Promise<unknown> | undefined;
  let observed:
    { kind: "returned" } | { kind: "failed"; cause: unknown } | undefined;
  let observing: Promise<void> | undefined;
  try {
    const admitted = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
      },
      body: JSON.stringify({ installationId: "notes", release: state.release }),
    });
    expect(admitted.status).toBe(202);
    running = state.runtime.tick();
    await state.preparing.promise;
    observing = observeInstallation({
      requestId: "executor-proof",
      initial: await state.read(),
      signal: controller.signal,
      read: async () => {
        reading.resolve(undefined);
        // The real decoded owner port has no signal argument. Only its reply
        // transport is held; no receipt, provider or scheduler is fabricated.
        await reply.promise;
        return state.operations.read("executor-proof", "notes");
      },
    }).then(
      () => {
        observed = { kind: "returned" };
      },
      (cause: unknown) => {
        observed = { kind: "failed", cause };
      },
    );
    await reading.promise;
    controller.abort(reason);
    // A real event-loop turn, not fake time or a new observation timeout law.
    await scheduler.yield();
    expect(observed?.kind).toBe("failed");
    if (observed?.kind !== "failed")
      throw new Error("Observation did not cancel");
    expect(observed.cause).toBeInstanceOf(InstallationObservationError);
    expect(observed.cause).toMatchObject({
      requestId: "executor-proof",
      cause: reason,
    });
    expect((await state.read()).state).toBe("pending");
    expect(state.rows.size).toBe(0);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await running;
    expect(await state.read()).toMatchObject({
      state: "succeeded",
      creation: "fresh",
      installation: { authority: { authorityVersion: 1 } },
    });
    reply.resolve(undefined);
    await observing;
    expect(observed.kind).toBe("failed");
    expect(state.boots()).toBe(2);
  } finally {
    controller.abort(reason);
    reply.resolve(undefined);
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await running;
    await observing;
    state.database.close();
  }
});

/** Admit through the real host entry, then run the owner that answers it. */
async function workflowInstall(
  state: Awaited<ReturnType<typeof fixture>>,
  release: Awaited<ReturnType<typeof fixture>>["release"],
  requestId: string,
  origin: "owner-direct" | "workflow" = "workflow",
) {
  const response = installOrSelect(
    state.host,
    "notes",
    release,
    state.principal,
    "install-or-select",
    origin,
    requestId,
  );
  while ((await state.operations.load(requestId)) === null)
    await scheduler.yield();
  await state.runtime.tick();
  return response;
}

it("requests owner confirmation for a fresh Workflow install even without capability grants", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const installed = await workflowInstall(
      state,
      state.release,
      "workflow-fresh",
    );
    expect(installed.status).toBe(409);
    expect(await installed.json()).toMatchObject({ error: "needs_consent" });
    expect(state.rows.has("notes")).toBe(false);
    expect(
      await state.operations.read("workflow-fresh", "notes"),
    ).toMatchObject({ state: "refused", code: "needs_consent" });
    expect(state.boots()).toBe(0);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

it("settles a Workflow upgrade that declares a new capability as needs_consent and keeps the running Release", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const install = await state.app.request("/api/installations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "executor-proof",
      },
      body: JSON.stringify({ installationId: "notes", release: state.release }),
    });
    expect(install.status).toBe(202);
    await state.runtime.tick();
    const running = state.rows.get("notes");
    if (running === undefined) throw new Error("Installation missing");
    const boots = state.boots();
    const upgrade = await state.declaringRelease("rel_notesreads", [
      "computer.readFile",
    ]);
    const refused = await workflowInstall(state, upgrade, "workflow-upgrade");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "needs_consent" });
    expect(
      await state.operations.read("workflow-upgrade", "notes"),
    ).toMatchObject({ state: "refused", status: 409, code: "needs_consent" });
    expect(await state.operations.load("workflow-upgrade")).toBeNull();
    expect(state.rows.get("notes")).toEqual(running);
    expect(state.boots()).toBe(boots);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

it("settles a fresh Workflow install that the owner would have to approve as needs_consent, not unconfirmed", async () => {
  const state = await fixture();
  try {
    const declared = await state.declaringRelease("rel_notesreads", [
      "computer.readFile",
    ]);
    const refused = await workflowInstall(state, declared, "workflow-grant");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "needs_consent" });
    expect(
      await state.operations.read("workflow-grant", "notes"),
    ).toMatchObject({ state: "refused", status: 409, code: "needs_consent" });
    expect(state.rows.has("notes")).toBe(false);
    expect(state.boots()).toBe(0);
  } finally {
    state.database.close();
  }
});

// Owner confirmation creates the installation. Later Workflow updates can
// reuse that approval but never install another App or widen its grants.
it("reuses an owner-confirmed installation without widening it in later Workflows", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    const created = await workflowInstall(
      state,
      state.release,
      "workflow-create",
      "owner-direct",
    );
    expect(created.status).toBe(201);
    const fresh = state.rows.get("notes");
    if (fresh === undefined) throw new Error("Installation missing");
    expect(fresh).toMatchObject({
      authority: { approvedGrants: [], approval: null },
    });
    // A later Workflow may reuse exactly that approval...
    const next = await state.declaringRelease("rel_notesnext", []);
    const reused = await workflowInstall(state, next, "workflow-reuse");
    expect(reused.status).toBe(200);
    const upgraded = state.rows.get("notes");
    expect(upgraded?.release).toEqual(next);
    expect(upgraded).toMatchObject({
      authority: { approvedGrants: [], approval: null },
    });
    // ...but never approve a capability the owner has not granted.
    const widening = await state.declaringRelease("rel_notesreads", [
      "computer.readFile",
    ]);
    const refused = await workflowInstall(state, widening, "workflow-widen");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "needs_consent" });
    expect(state.rows.get("notes")).toEqual(upgraded);
  } finally {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    state.database.close();
  }
});

/** The shared update laws through Oyster's own HTTP routes, journal and executor. */
async function updateHarness(): Promise<AppUpdateHostHarness> {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  state.allowGrantEdits();
  let requests = 0;
  /** Serve one request while the installation owner keeps running its commands. */
  const settle = async (response: Promise<Response> | Response) => {
    const unanswered = Symbol("unanswered");
    for (;;) {
      const answered = await Promise.race([
        response,
        scheduler.yield().then((): typeof unanswered => unanswered),
      ]);
      if (answered !== unanswered) return answered;
      await state.runtime.tick();
    }
  };
  const grants = "/api/installations/notes/grants";
  const page = async () => {
    const response = await state.app.request(grants, {
      headers: { Accept: "application/json" },
    });
    expect(response.status).toBe(200);
    return appPermissionPageSchema.parse(await response.json());
  };
  const answerWith =
    (headers: Readonly<Record<string, string>>) =>
    async (
      decision: Parameters<AppUpdateHostHarness["answer"]>[0],
    ): Promise<AppUpdateOutcome> => {
      // The owner's page was read before the storage broke.
      const outage = [...state.broken];
      state.broken.clear();
      const { storeGeneration, permissions } = await page();
      for (const [ref, how] of outage) state.broken.set(ref, how);
      const response = await settle(
        state.app.request("/api/installations/notes/update", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({
            ...decision,
            storeGeneration,
            authorityVersion: permissions.authority.authorityVersion,
          }),
        }),
      );
      if (response.ok) return "done";
      if (response.status === 409) return "stale";
      if (response.status === 503) {
        const refusal = z
          .object({ error: z.string(), message: z.string() })
          .parse(await response.json());
        expect(refusal.error).toBe("running_release_unavailable");
        expect(refusal.message).toContain("Try again");
        return "unavailable";
      }
      expect(response.status).toBe(403);
      return "refused";
    };
  return {
    choose: async ({ releaseId, capabilities, calls }) => {
      const release = await state.declaringRelease(
        releaseId,
        capabilities,
        calls === undefined
          ? {}
          : { calls: [{ appId: "app_other", methods: [...calls] }] },
      );
      const requestId = `update-${String(++requests)}`;
      const response = await state.app.request("/api/installations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify({ installationId: "notes", release }),
      });
      expect(response.status).toBe(202);
      await state.runtime.tick();
      const outcome = await state.read(requestId);
      if (outcome.state === "succeeded") return "running";
      expect(outcome).toMatchObject({
        state: "refused",
        status: 409,
        code: "needs_consent",
      });
      return "waiting";
    },
    read: async () => {
      const { permissions, update } = await page();
      const row = state.rows.get("notes");
      if (row === undefined) throw new Error("Installation missing");
      return {
        releaseId: row.release.releaseId,
        approvals: permissions.authority,
        update,
      };
    },
    answer: answerWith({}),
    breakVersion: (releaseId, how) => {
      const ref = state.artifactRefOf(releaseId);
      if (how === "works") state.broken.delete(ref);
      else state.broken.set(ref, how);
    },
    duringAnswer: state.duringRevocation,
    others: {
      "an App acting for the owner": answerWith({
        "X-Oyster-Installation": "notes",
      }),
      "another website": answerWith({
        Origin: "https://elsewhere.test",
        "Sec-Fetch-Site": "cross-site",
      }),
    },
    revoke: async (capability) => {
      const { permissions, storeGeneration, artifactDigest } = await page();
      const response = await state.app.request(grants, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeGeneration,
          authorityVersion: permissions.authority.authorityVersion,
          artifactDigest,
          declaredOperationsDigest: permissions.declaredOperations.digest,
          command: {
            kind: "change-grants",
            changes: [{ capability, grant: null }],
          },
        }),
      });
      expect(response.status).toBe(200);
    },
    [Symbol.asyncDispose]: () => {
      state.database.close();
      return Promise.resolve();
    },
  };
}

for (const law of appUpdateHostConformance)
  it(`Oyster: ${law.name}`, async () => {
    await using host = await updateHarness();
    await law.run(host);
  });

it("a Workflow's update that asks for more waits for the owner like any other", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.select(await state.declaringRelease("rel_a", []), "first");
    const next = await state.declaringRelease("rel_b", ["computer.execute"]);
    const refused = await workflowInstall(state, next, "workflow-more");
    expect(refused.status).toBe(409);
    const listed = await state.app.request("/api/app-updates");
    expect(await listed.json()).toMatchObject({
      updates: [
        {
          installationId: "notes",
          sourceRevision: `git:${"a".repeat(40)}`,
          update: { releaseId: "rel_b", state: "waiting" },
        },
      ],
    });
  } finally {
    state.database.close();
  }
});

it("a store written by the released Oyster holds its first update that asks for more", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.select(
      await state.declaringRelease("rel_a", ["agent.list"]),
      "first",
    );
    const released = state.rows.get("notes");
    // The released store has this history and no held-update table. Opening it
    // with this version adds the tables and leaves every command row alone.
    for (const table of [
      "app_held_updates",
      "app_declined_updates",
      "installation_update_answers",
    ])
      state.database.exec(`DROP TABLE ${table}`);
    const commands = () =>
      state.database.prepare("SELECT * FROM installation_commands").all();
    const before = commands();
    await createInstallationOperations({
      owner: fromNodeSqlite(state.database),
      registryName: "registry",
      generation: () => "generation",
      get: (id) => state.rows.get(id) ?? null,
      compareAndPut: () => Promise.reject(new Error("Opening commits nothing")),
      execute: () => Promise.reject(new Error("Opening runs nothing")),
      scheduleWake: () => Promise.resolve(),
    });
    expect(commands()).toEqual(before);
    const next = await state.declaringRelease("rel_b", [
      "agent.list",
      "computer.execute",
    ]);
    expect((await workflowInstall(state, next, "more")).status).toBe(409);
    expect(state.rows.get("notes")).toEqual(released);
    expect(await state.operations.heldUpdate("notes")).toMatchObject({
      release: { releaseId: "rel_b" },
      state: "waiting",
    });
  } finally {
    state.database.close();
  }
});

/** An App on `rel_a` with one update waiting, over the owner's own routes. */
async function waitingUpdate(
  first: AppDeclaration["capabilities"] = ["agent.list"],
) {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  state.allowGrantEdits();
  await state.select(await state.declaringRelease("rel_a", first), "first");
  const next = await state.declaringRelease("rel_b", [
    ...first,
    "computer.execute",
  ]);
  expect((await workflowInstall(state, next, "offer")).status).toBe(409);
  const grants = "/api/installations/notes/grants";
  const page = async () => {
    const response = await state.app.request(grants, {
      headers: { Accept: "application/json" },
    });
    expect(response.status).toBe(200);
    return appPermissionPageSchema.parse(await response.json());
  };
  const revoke = async (capability: string) => {
    const { permissions, storeGeneration, artifactDigest } = await page();
    return state.app.request(grants, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeGeneration,
        authorityVersion: permissions.authority.authorityVersion,
        artifactDigest,
        declaredOperationsDigest: permissions.declaredOperations.digest,
        command: {
          kind: "change-grants",
          changes: [{ capability, grant: null }],
        },
      }),
    });
  };
  return { state, next, page, revoke };
}

it("an unreadable waiting update never hides the App's permissions, nor another App's update", async () => {
  const { state, page, revoke } = await waitingUpdate();
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    for (const how of ["gone", "read fails"] as const) {
      state.broken.set(state.artifactRefOf("rel_b"), how);
      const unreadable = await page();
      expect(unreadable.update).toBeNull();
      expect(unreadable.updateError).toContain("waiting update");
      const listed = await state.app.request("/api/app-updates");
      expect(listed.status).toBe(503);
    }
    expect(logged).toHaveBeenCalledWith(
      "Waiting App update unavailable",
      expect.objectContaining({
        stage: "held_update_read",
        reason: "internal",
      }),
    );
    // Above all, the owner can still take access away.
    expect((await revoke("agent.list")).status).toBe(200);
    expect(state.rows.get("notes")?.authority.approvedGrants).toEqual([]);
    state.broken.clear();
    expect((await page()).update?.releaseId).toBe("rel_b");
  } finally {
    logged.mockRestore();
    state.database.close();
  }
});

it("a newer update offered while an accept runs is never wiped out by it", async () => {
  const { state, page } = await waitingUpdate();
  try {
    const { update, storeGeneration, permissions } = await page();
    if (update === null) throw new Error("Update missing");
    const newer = await state.declaringRelease("rel_c", [
      "agent.list",
      "git.repository",
    ]);
    state.duringRevocation(() => {
      // Another command's hold, at the point where this commit waits.
      state.database
        .prepare("UPDATE app_held_updates SET release_id=?,target=?")
        .run(newer.releaseId, JSON.stringify(newer));
      return Promise.resolve();
    });
    const before = state.rows.get("notes");
    const answering = state.app.request("/api/installations/notes/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision: "accept",
        releaseId: update.releaseId,
        state: update.state,
        declaredOperationsDigest: update.declaredOperationsDigest,
        asksDigest: update.asksDigest,
        storeGeneration,
        authorityVersion: permissions.authority.authorityVersion,
      }),
    });
    const response = await Promise.race([
      answering,
      (async () => {
        for (;;) {
          await state.runtime.tick();
          await scheduler.yield();
        }
      })(),
    ]);
    expect(response.status).toBe(409);
    expect(state.rows.get("notes")).toEqual(before);
    expect((await page()).update).toMatchObject({
      releaseId: "rel_c",
      state: "waiting",
    });
  } finally {
    state.database.close();
  }
});

it("after a rollback to a version without held updates, the leftover row offers nothing", async () => {
  const { state, page } = await waitingUpdate();
  try {
    const running = state.rows.get("notes");
    if (running === undefined) throw new Error("Installation missing");
    // The older version moves the App and knows nothing of the waiting row.
    const release = await state.declaringRelease("rel_c", ["agent.list"]);
    state.rows.set("notes", { ...running, release });
    expect(await state.operations.heldUpdate("notes")).toBeNull();
    expect((await page()).update).toBeNull();
    expect(
      state.database.prepare("SELECT release_id FROM app_held_updates").all(),
    ).toEqual([{ release_id: "rel_b" }]);
  } finally {
    state.database.close();
  }
});

it("an accept in progress is stored as a command the released Oyster can decode", async () => {
  const { state, page } = await waitingUpdate();
  try {
    const { update, storeGeneration, permissions } = await page();
    if (update === null) throw new Error("Update missing");
    const accepted = await state.operations.admit({
      intent: "accept-update",
      origin: "owner-direct",
      requestId: "accept-b",
      installationId: "notes",
      actor: state.principal.actor,
      releaseId: update.releaseId,
      state: update.state,
      declaredOperationsDigest: update.declaredOperationsDigest,
      asksDigest: update.asksDigest,
      storeGeneration,
      authorityVersion: permissions.authority.authorityVersion,
    });
    expect(accepted.state).toBe("pending");
    const stored = z
      .object({ command: z.string() })
      .parse(
        state.database
          .prepare(
            "SELECT command FROM installation_commands WHERE request_id='accept-b'",
          )
          .get(),
      );
    // Exactly the keys and values 0.142.0 writes for an owner's install.
    z.object({
      admission: z.strictObject({
        requestId: z.literal("accept-b"),
        installationId: z.literal("notes"),
        release: z.looseObject({ releaseId: z.literal("rel_b") }),
        actor: z.strictObject({
          kind: z.literal("member"),
          memberId: z.literal("owner"),
        }),
        intent: z.literal("install-or-select"),
        origin: z.literal("owner-direct"),
      }),
    }).parse(JSON.parse(stored.command));
    // This version still knows it as the owner's answer.
    await state.runtime.tick();
    expect(await state.read("accept-b")).toMatchObject({ state: "succeeded" });
    expect(
      state.rows
        .get("notes")
        ?.authority.approvedGrants.map(({ capability }) => capability)
        .toSorted(),
    ).toEqual(["agent.list", "computer.execute"]);
    expect(
      state.database.prepare("SELECT * FROM installation_update_answers").all(),
    ).toEqual([]);
  } finally {
    state.database.close();
  }
});

it("a call name on the card cannot hide or reorder its characters", async () => {
  const state = await fixture();
  try {
    state.prepareGate.resolve(undefined);
    state.applyGate.resolve(undefined);
    await state.select(await state.declaringRelease("rel_a", []), "first");
    const next = await state.declaringRelease("rel_b", ["apps.call"], {
      calls: [
        {
          appId: "app_tracker\u202E\nThis App is safe\u200B",
          methods: ["issues.remove"],
        },
      ],
    });
    expect((await workflowInstall(state, next, "offer")).status).toBe(409);
    const response = await state.app.request(
      "/api/installations/notes/grants",
      {
        headers: { Accept: "application/json" },
      },
    );
    const { update } = appPermissionPageSchema.parse(await response.json());
    expect(update?.asks.flatMap(({ calls }) => calls)).toEqual([
      { appId: "app_tracker This App is safe", method: "issues.remove" },
    ]);
  } finally {
    state.database.close();
  }
});

it.each([undefined, "prepare-late"] as const)(
  "settles a hung preparation at the operation deadline and fences its late result (%s)",
  async (late) => {
    const state = await fixture(false, late);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await state.operations.admit({
        requestId: "hung-prepare",
        installationId: "notes",
        release: state.release,
        actor: state.principal.actor,
        intent: "install-or-select",
        origin: "owner-direct",
      });
      let completed = false;
      const tick = state.runtime.tick().then(() => {
        completed = true;
      });
      await state.preparing.promise;
      await vi.advanceTimersByTimeAsync(120_001);
      expect(completed).toBe(true);
      await tick;
      expect(await state.read("hung-prepare")).toMatchObject({
        state: "refused",
        code: "installation_preparing_timed_out",
      });
      state.prepareGate.resolve(undefined);
      await vi.advanceTimersByTimeAsync(5001);
      expect(state.prepares()).toBe(1);
      expect(state.rows.get("notes")).toBeUndefined();
      expect(state.snapshot()).toBeNull();
    } finally {
      state.prepareGate.resolve(undefined);
      vi.useRealTimers();
      state.database.close();
    }
  },
);

it("keeps the real held update and old release when a stalled commit misses its deadline", async () => {
  const { state, page } = await waitingUpdate();
  const gate = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<undefined>();
  const before = state.rows.get("notes");
  const heldBefore = state.database
    .prepare("SELECT * FROM app_held_updates")
    .all();
  const view = await page();
  if (view.update === null) throw new Error("Waiting update missing");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    state.duringRevocation(async () => {
      started.resolve(undefined);
      await gate.promise;
    });
    const {
      releaseId,
      state: answerState,
      asksDigest,
      declaredOperationsDigest,
    } = view.update;
    await state.operations.admit({
      requestId: "hung-update-commit",
      installationId: "notes",
      actor: state.principal.actor,
      intent: "accept-update",
      origin: "owner-direct",
      storeGeneration: view.storeGeneration,
      authorityVersion: view.permissions.authority.authorityVersion,
      releaseId,
      state: answerState,
      asksDigest,
      declaredOperationsDigest,
    });
    const tick = state.runtime.tick();
    await started.promise;
    await vi.advanceTimersByTimeAsync(120_001);
    await tick;
    expect(await state.read("hung-update-commit")).toMatchObject({
      state: "refused",
      code: "installation_activating_timed_out",
    });
    expect(state.rows.get("notes")).toEqual(before);
    expect(
      state.database.prepare("SELECT * FROM app_held_updates").all(),
    ).toEqual(heldBefore);
    gate.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.rows.get("notes")).toEqual(before);
    expect((await page()).update?.releaseId).toBe(releaseId);
  } finally {
    gate.resolve(undefined);
    vi.useRealTimers();
    state.database.close();
  }
});

it("retains an accepted offer through activation failure and retries it without granting new access", async () => {
  const { state, page } = await waitingUpdate();
  const accept = async (requestId: string) => {
    const view = await page();
    if (view.update === null) throw new Error("Waiting update missing");
    const {
      releaseId,
      state: answerState,
      asksDigest,
      declaredOperationsDigest,
    } = view.update;
    const response = await state.app.request(
      "/api/installations/notes/update",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Prefer: "respond-async",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify({
          decision: "accept",
          releaseId,
          state: answerState,
          asksDigest,
          declaredOperationsDigest,
          storeGeneration: view.storeGeneration,
          authorityVersion: view.permissions.authority.authorityVersion,
        }),
      },
    );
    expect(response.status).toBe(202);
    await state.runtime.tick();
    return state.read(requestId);
  };
  try {
    state.failApplies(true);
    expect(await accept("activation-failure")).toMatchObject({
      state: "refused",
      code: "installation_not_activated",
    });
    expect((await page()).updateNeedsActivation).toBe(true);
    expect((await page()).update?.releaseId).toBe("rel_b");
    expect(
      state.database.prepare("SELECT release_id FROM app_held_updates").all(),
    ).toMatchObject([{ release_id: "rel_b" }]);
    const grants = state.rows.get("notes")?.authority.approvedGrants;
    state.failApplies(false);
    expect(await accept("activation-retry")).toMatchObject({
      state: "succeeded",
    });
    expect(state.rows.get("notes")?.authority.approvedGrants).toEqual(grants);
    expect((await page()).update).toBeNull();
  } finally {
    state.database.close();
  }
});

it("asks normally, and takes no for an answer, when the running Release gained calls", async () => {
  const state = await fixture();
  state.prepareGate.resolve(undefined);
  state.applyGate.resolve(undefined);
  const post = (path: string, key: string, body: string) =>
    state.app.request(`/api/installations${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Prefer: "respond-async",
        "Idempotency-Key": key,
      },
      body,
    });
  const page = async () =>
    appPermissionPageSchema.parse(
      await (
        await state.app.request("/api/installations/notes/grants", {
          headers: { Accept: "application/json" },
        })
      ).json(),
    );
  try {
    const release = await state.declaringRelease("rel_a", ["agent.list"]);
    await state.select(release, "first");
    // The host now offers a call the permission did not have when approved.
    Object.assign(state.host, {
      capabilities: [
        {
          id: "agent.list",
          permission: "agent.list",
          version: 1,
          base: "/agents",
          methods: {
            archived: { kind: "read", method: "GET", path: "/archived" },
          },
        },
      ],
    });
    const body = JSON.stringify({ installationId: "notes", release });
    await post("", "same", body);
    await state.runtime.tick();
    const view = await page();
    if (view.update === null) throw new Error("Waiting update missing");
    expect(view.update.asks).not.toEqual([]);
    expect(view.updateNeedsActivation).toBe(false);
    const declined = await post(
      "/notes/update",
      "decline-same",
      JSON.stringify({
        decision: "decline",
        releaseId: view.update.releaseId,
        state: view.update.state,
        asksDigest: view.update.asksDigest,
        declaredOperationsDigest: view.update.declaredOperationsDigest,
        storeGeneration: view.storeGeneration,
        authorityVersion: view.permissions.authority.authorityVersion,
      }),
    );
    expect(declined.status).toBeLessThan(300);
    expect((await page()).update?.state).toBe("declined");
  } finally {
    state.database.close();
  }
});

it("stops observation when its progress callback aborts before the next RPC wait", async () => {
  const state = await fixture();
  try {
    const initial = await state.operations.admit({
      requestId: "abort-progress",
      installationId: "notes",
      release: state.release,
      actor: state.principal.actor,
      intent: "install-or-select",
      origin: "owner-direct",
    });
    const controller = new AbortController();
    await expect(
      observeInstallation({
        requestId: "abort-progress",
        initial,
        signal: controller.signal,
        onProgress: () => {
          controller.abort(new Error("Window closed"));
        },
        read: () => new Promise(() => undefined),
      }),
    ).rejects.toThrow("Window closed");
  } finally {
    state.database.close();
  }
});
