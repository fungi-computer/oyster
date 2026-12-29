import type { AppFailureReason } from "@fungi.computer/agar/failure";
import {
  backgroundSyncRefusalSchema,
  type BackgroundSyncRefusal,
} from "@fungi.computer/puffball/background-replay";
import {
  appGitPushFactSchema,
  gitPushQuestionSchema,
  gitRepositoryQuestionSchema,
  type GitRepositoryQuestion,
  gitPushVerdictSchema,
  type AppGitPushFact,
  type GitPushQuestion,
  type GitPushVerdict,
} from "@fungi.computer/agar/git";
import * as Semaphore from "effect/Semaphore";
import { instanceIdSchema } from "@fungi.computer/nacre/app-permissions";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { releaseIdSchema, appIdSchema } from "@fungi.computer/puffball/effect";
import {
  appRegionEventSchema,
  appRegionReplySchema,
  type AppRegionEvent,
  type AppRegionReply,
  type DurableBackend,
} from "@fungi.computer/puffball/backend";
import type { Release, Sha256Digest } from "@fungi.computer/puffball";
import type { AppMethodReply } from "@fungi.computer/agar/backend";
import { appFacetRequest, appFacetResponse } from "./backend-request.js";
import { appApiSchema } from "@fungi.computer/puffball/app";
import type { AppApi } from "@fungi.computer/puffball";
import type { InvocationFrame } from "./invocation.js";
import type { Installation } from "@fungi.computer/nacre/app-permissions";
import {
  bootFailureSchema,
  BootGateError,
  type UiBootCheckOutcome,
} from "./boot-gate.js";
/** Runtime validator for report-only installation UI-check outcomes. */
export { uiBootCheckOutcomeSchema } from "./boot-gate.js";
/** A report-only UI-check result stored with an installation operation. */
export type { UiBootCheckOutcome } from "./boot-gate.js";
import {
  gillCallSchema,
  gillReplySchema,
  type GillCall,
  type GillReply,
} from "@fungi.computer/gills";

export {
  agentAvatarProjectionSchema,
  agentAvatarSchema,
  avatarFromProjection,
  createAgentAvatarStore,
  type AgentAvatarStore,
} from "./agent-avatars.js";

/**
 * The owner that issues authority for an Instance: an `installation` of an App
 * or a `deployment`. Owner identity never changes for the life of an Instance.
 */
export const ownerSchema = Schema.Struct({
  kind: Schema.Literals(["installation", "deployment"]),
  id: Schema.NonEmptyString,
});
/**
 * An owner-issued selection: which Instance, owner, App and Release a request
 * runs against, at a positive authority version.
 */
export const selectionSchema = Schema.Struct({
  instanceId: instanceIdSchema,
  owner: ownerSchema,
  appId: appIdSchema,
  releaseId: releaseIdSchema,
  authorityVersion: Schema.Number.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThan(0)),
  ),
});
/** A complete owner-issued state: a selection plus `enabled`, `disabled` or `deleted`. */
export const ownerStateSchema = Schema.Struct({
  ...selectionSchema.fields,
  status: Schema.Literals(["enabled", "disabled", "deleted"]),
});
/** A decoded {@link ownerStateSchema} value, the input to `apply`. */
export type OwnerState = Schema.Schema.Type<typeof ownerStateSchema>;
/**
 * The persisted Instance record: the last applied selection, its state-schema
 * version, the owner's desired status and the runtime's own status.
 */
export const instanceSchema = Schema.Struct({
  ...selectionSchema.fields,
  stateSchema: Schema.NullOr(Schema.Number),
  desiredStatus: ownerStateSchema.fields.status,
  status: Schema.Literals(["active", "disabled", "deleting", "deleted"]),
});
/** A decoded {@link selectionSchema} value, the authority for `fetch` and `call`. */
export type Selection = Schema.Schema.Type<typeof selectionSchema>;

/** The admitted selection for an installation's Instance. */
export function selectionOf(installation: Installation): Selection {
  if (installation.instanceId === null)
    throw new Error("Installation has no Instance");
  return {
    instanceId: installation.instanceId,
    owner: { kind: "installation", id: installation.installationId },
    appId: installation.release.appId,
    releaseId: installation.release.releaseId,
    authorityVersion: installation.authority.authorityVersion,
  };
}
/** A decoded {@link instanceSchema} record, as returned by `apply` and `inspect`. */
export type Instance = Schema.Schema.Type<typeof instanceSchema>;
/** A resolved, verified durable backend: its Release, artifact digest and code. */
export type Backend = Readonly<{
  release: Release;
  digest: Sha256Digest;
  backend: DurableBackend;
}>;
/** The runtime owns the bounded rejection grammar, including across RPC. */
export const appInstanceErrorCodeSchema = Schema.Literals([
  "invalid_owner_state",
  "invalid_invocation_facts",
  "revoked",
  "wrong_computer",
  "disabled",
  "binding_not_granted",
  "binding_unavailable",
  "git_unavailable",
  "push_deferred",
  "preempted",
  "expired",
  "reentrant",
  "instance_identity_mismatch",
  "instance_owner_mismatch",
  "conflicting_owner_state",
  "stale_authority",
  "instance_deleted",
  "release_app_mismatch",
  "state_schema_migration_unsupported",
  "instance_inactive",
  "instance_authority_version_mismatch",
  "release_no_longer_matches_instance",
  "instance_release_mismatch",
  "installation_tenant_mismatch",
  ...bootFailureSchema.options,
]);
/** One of the bounded {@link appInstanceErrorCodeSchema} rejection codes. */
export type AppInstanceErrorCode = typeof appInstanceErrorCodeSchema.Type;

const APP_INSTANCE_ERROR_MESSAGES = {
  backend_load_failed: new BootGateError("backend_load_failed").message,
  backend_construction_failed: new BootGateError("backend_construction_failed")
    .message,
  ui_mount_failed: new BootGateError("ui_mount_failed").message,
  boot_runner_unavailable: new BootGateError("boot_runner_unavailable").message,
  boot_browser_binding_missing: new BootGateError(
    "boot_browser_binding_missing",
  ).message,
  boot_clone_unavailable: new BootGateError("boot_clone_unavailable").message,
  boot_timeout: new BootGateError("boot_timeout").message,
  boot_cleanup_failed: new BootGateError("boot_cleanup_failed").message,
  boot_browser_account_full: new BootGateError("boot_browser_account_full")
    .message,
  boot_browser_capacity_full: new BootGateError("boot_browser_capacity_full")
    .message,
  invalid_owner_state: "Invalid owner state",
  invalid_invocation_facts: "Invalid invocation facts",
  revoked: "Invocation authority revoked",
  wrong_computer: "This key does not grant access to this Computer.",
  disabled: "App disabled",
  binding_not_granted: "Binding operation not granted",
  binding_unavailable: "Binding operation unavailable on this host",
  git_unavailable: "Git storage cannot be reached",
  push_deferred: "The App asks for this push again later",
  preempted: "A save went first; this background step runs again shortly",
  expired: "Invocation deadline exceeded",
  reentrant: "Invocation would re-enter an active Instance",
  instance_identity_mismatch: "Instance identity mismatch",
  instance_owner_mismatch: "Instance owner mismatch",
  conflicting_owner_state: "Conflicting owner state",
  stale_authority: "Stale authority",
  instance_deleted: "Instance deleted",
  release_app_mismatch: "Release belongs to another App",
  state_schema_migration_unsupported: "State schema migration not supported",
  instance_inactive: "Instance inactive",
  instance_authority_version_mismatch: "Instance authority version mismatch",
  release_no_longer_matches_instance: "Release no longer matches Instance",
  instance_release_mismatch: "Instance release mismatch",
  installation_tenant_mismatch: "Installation tenant mismatch",
} satisfies Record<AppInstanceErrorCode, string>;

// Runtime codes retain their distinct public cause before any transport adapter.
const instanceFailureReasons = {
  invalid_owner_state: "internal",
  invalid_invocation_facts: "invalid_argument",
  revoked: "permission_changed",
  wrong_computer: "capability_denied",
  disabled: "disabled",
  binding_not_granted: "binding_not_granted",
  binding_unavailable: "binding_unavailable",
  git_unavailable: "git_unavailable",
  push_deferred: "conflict",
  preempted: "conflict",
  expired: "timed_out",
  reentrant: "conflict",
  instance_identity_mismatch: "permission_changed",
  instance_owner_mismatch: "permission_changed",
  conflicting_owner_state: "conflict",
  stale_authority: "permission_changed",
  instance_deleted: "not_found",
  release_app_mismatch: "invalid_argument",
  state_schema_migration_unsupported: "app_configuration_failed",
  instance_inactive: "disabled",
  instance_authority_version_mismatch: "permission_changed",
  release_no_longer_matches_instance: "selection_changed",
  instance_release_mismatch: "selection_changed",
  installation_tenant_mismatch: "wrong_team",
  backend_load_failed: "app_configuration_failed",
  backend_construction_failed: "app_configuration_failed",
  ui_mount_failed: "app_configuration_failed",
  boot_runner_unavailable: "unavailable",
  boot_browser_binding_missing: "app_configuration_failed",
  boot_clone_unavailable: "unavailable",
  boot_timeout: "timed_out",
  boot_cleanup_failed: "internal",
  boot_browser_account_full: "capacity",
  boot_browser_capacity_full: "capacity",
} as const satisfies Record<AppInstanceErrorCode, AppFailureReason>;

/** Stable runtime failure identity; message remains presentation only. */
export class AppInstanceError extends Error {
  override readonly name = "AppInstanceError";
  /** The shared failure cause, independent of Error subclass identity across RPC. */
  readonly reason: AppFailureReason;
  constructor(
    readonly code: AppInstanceErrorCode,
    options?: ErrorOptions,
  ) {
    super(APP_INSTANCE_ERROR_MESSAGES[code], options);
    this.reason = instanceFailureReasons[code];
  }
}

/** Supervisor schema checks do not open guest authority; execution carries a frame. */
export type BackendResolution<Host> =
  | Readonly<{ kind: "metadata" }>
  | Readonly<{ kind: "invocation"; frame: InvocationFrame<Host> }>;

/** Host storage, verified artifact resolution, and frame-bound execution ports. */
export type InstancePorts<Host> = Readonly<{
  /** The stable ID every owner state and selection must name. */
  instanceId: string;
  /** Read the persisted Instance record, or `null` before the first apply. */
  read: () => Effect.Effect<Instance | null, Error>;
  /** Persist the Instance record. */
  write: (instance: Instance) => Effect.Effect<void, Error>;
  /** Resolve a Release ID to its verified durable backend. */
  resolve: (
    release: Selection["releaseId"],
    scope: BackendResolution<Host>,
  ) => Effect.Effect<Backend, Error>;
  /**
   * Host-owned backend construction gate plus UI-check report. Backend
   * construction errors block selection; the returned UI outcome is advisory.
   * `null` means this executor deliberately did not run a UI check. The prior
   * schema comes from this operation's persisted read, not the candidate.
   * Prepare asks for the UI check (`"run"`); apply proves construction again
   * but `"reuse"`s prepare's recorded result and never opens a browser.
   * UI artifacts are verified during preparation, not re-read on apply-only
   * lifecycle changes; Releases and their artifacts are content-addressed.
   */
  boot: (
    backend: Backend,
    priorStateSchema: Instance["stateSchema"],
    uiCheck: "run" | "reuse",
  ) => Effect.Effect<UiBootCheckOutcome | null, Error>;
  /** Abort in-flight work after fencing its authority and invalidate connections. */
  abort: (reason: AppInstanceError) => Effect.Effect<void, Error>;
  /** Delete the backend's own state. */
  purge: () => Effect.Effect<void, Error>;
  /**
   * Acquire a connection to the backend under admission. A later `abort` must
   * invalidate connections acquired before it.
   */
  connect: (
    backend: Backend,
    frame: InvocationFrame<Host>,
  ) => Effect.Effect<AppBackendConnection, Error>;
}>;
/** A Region event as a supervisor hands it to the runtime; a connect carries no caller of its own. */
export type AppRegionHostEvent =
  | Readonly<{ kind: "connect"; connection: string }>
  | Exclude<AppRegionEvent, { kind: "connect" }>;
/** One admitted connection to a running App backend. */
export type AppBackendConnection = Readonly<{
  /** Ask the App about repository reach under this admitted connection. */
  authorizeGitRepository?: (
    question: GitRepositoryQuestion,
  ) => Effect.Effect<boolean, Error>;
  /** Ask the App to admit a whole push under this connection. */
  authorizeGitPush?: (
    question: GitPushQuestion,
  ) => Effect.Effect<GitPushVerdict, Error>;
  /** Handle an accepted Git push under the same selected Instance authority. */
  onGitPush?: (fact: AppGitPushFact) => Effect.Effect<void, Error>;
  /** Settle the refused member lane, without binding authority. */
  syncRefused?: (refusal: BackgroundSyncRefusal) => Effect.Effect<void, Error>;
  /** Deliver one supervisor Region event; the App answers with a bounded reply. */
  region?: (event: AppRegionEvent) => Effect.Effect<AppRegionReply, Error>;
  /** Send an HTTP request to the backend. */
  fetch: (request: Request) => Effect.Effect<Response, Error>;
  /** Invoke a declared backend method under the connection's immutable frame;
   * the App's typed refusal is a reply, not a failure. */
  call: (
    name: string,
    input: Schema.Json,
  ) => Effect.Effect<AppMethodReply, Error>;
  /** Invoke the generated Gill entry under the connection's immutable frame. */
  gill: (cargo: Schema.Json) => Effect.Effect<Schema.Json, Error>;
}>;
const failure = (code: AppInstanceErrorCode) =>
  Effect.fail(new AppInstanceError(code));
const sameOwner = (a: Selection, b: Selection) =>
  a.instanceId === b.instanceId &&
  a.owner.kind === b.owner.kind &&
  a.owner.id === b.owner.id &&
  a.appId === b.appId;

/** The lifecycle and admission operations of one App Instance. */
export type AppInstance<Host> = Readonly<{
  /**
   * Apply a complete owner state. Exact retries return the recorded result;
   * changed input at the same version conflicts and older versions are stale.
   */
  apply: (input: OwnerState) => Effect.Effect<Instance, Error>;
  /** Run the same lifecycle and boot checks without writing, aborting or purging. */
  prepare: (
    input: OwnerState,
  ) => Effect.Effect<UiBootCheckOutcome | null, Error>;
  /** Admit the frame's selection and forward an HTTP request to the active backend. */
  fetch: (
    frame: InvocationFrame<Host>,
    request: Request,
  ) => Effect.Effect<Response, Error>;
  /** Admit the frame and invoke a method declared by the Release's App API. */
  call: (
    frame: InvocationFrame<Host>,
    api: AppApi,
    name: string,
    input: Schema.Json,
  ) => Effect.Effect<AppMethodReply, Error>;
  /** Invoke a Gill's generated entry under its declared source read's frame. */
  gill: (
    frame: InvocationFrame<Host>,
    api: AppApi,
    source: string,
    input: GillCall,
  ) => Effect.Effect<GillReply, Error>;
  /** Admit repository reach through the same frame-bound connection. */
  authorizeGitRepository: (
    frame: InvocationFrame<Host>,
    question: GitRepositoryQuestion,
  ) => Effect.Effect<boolean, Error>;
  /** Admit a whole push through the same frame-bound connection. */
  authorizeGitPush: (
    frame: InvocationFrame<Host>,
    question: GitPushQuestion,
  ) => Effect.Effect<GitPushVerdict, Error>;
  /** Deliver a host-admitted Git push under exact live Instance selection. */
  onGitPush: (
    frame: InvocationFrame<Host>,
    fact: AppGitPushFact,
  ) => Effect.Effect<void, Error>;
  /** Deliver a zero-grant refusal to an active, freshly selected backend. */
  syncRefused: (
    frame: InvocationFrame<Host>,
    refusal: BackgroundSyncRefusal,
  ) => Effect.Effect<void, Error>;
  /**
   * Deliver a supervisor Region event under exact live Instance selection. A
   * connect's caller is the frame's own host-attested context, never an input.
   */
  region: (
    frame: InvocationFrame<Host>,
    event: AppRegionHostEvent,
  ) => Effect.Effect<AppRegionReply, Error>;
  /** Read the current Instance record, resuming an interrupted purge. */
  inspect: () => Effect.Effect<Instance | null, Error>;
}>;

/** A sync method's reply once its member has no background work left. */
const isJobDone = Schema.is(Schema.Struct({ more: Schema.Literal(false) }));

/**
 * Create the resource-local lifecycle for one App Instance over host ports.
 * This is not admission: the host must obtain real authority from its owner
 * before calling `apply`, `fetch` or `call`.
 */
export function createAppInstance<Host>(
  ports: InstancePorts<Host>,
): AppInstance<Host> {
  const lock = Semaphore.makeUnsafe(1);
  const read = Effect.gen(function* () {
    const current = yield* ports.read();
    if (current?.status === "deleting") {
      yield* ports.purge();
      const deleted = { ...current, status: "deleted" as const };
      yield* ports.write(deleted);
      return deleted;
    }
    return current;
  });
  type Transition =
    | Readonly<{ kind: "unchanged"; receipt: Instance }>
    | Readonly<{
        kind: "apply";
        desired: OwnerState;
        stateSchema: number | null;
        bootCheck: UiBootCheckOutcome | null;
      }>;
  const preflight = (
    input: OwnerState,
    readCurrent: Effect.Effect<Instance | null, Error>,
    uiCheck: "run" | "reuse",
  ): Effect.Effect<Transition, Error> =>
    Effect.gen(function* () {
      const desired = yield* Schema.decodeUnknownEffect(ownerStateSchema)(
        input,
      ).pipe(
        Effect.mapError(() => new AppInstanceError("invalid_owner_state")),
      );
      if (desired.instanceId !== ports.instanceId)
        return yield* failure("instance_identity_mismatch");
      const current = yield* readCurrent;
      // An Installation may select its owner's fork or reset its source.
      // Its address stays fixed; invocation admission still matches App identity.
      if (
        current &&
        !sameOwner(current, desired) &&
        !(
          current.instanceId === desired.instanceId &&
          current.owner.kind === "installation" &&
          desired.owner.kind === "installation" &&
          current.owner.id === desired.owner.id
        )
      )
        return yield* failure("instance_owner_mismatch");
      const retry =
        current !== null &&
        current.authorityVersion === desired.authorityVersion;
      if (
        retry &&
        (current.appId !== desired.appId ||
          current.releaseId !== desired.releaseId ||
          current.desiredStatus !== desired.status)
      )
        return yield* failure("conflicting_owner_state");
      if (current && desired.authorityVersion < current.authorityVersion)
        return yield* failure("stale_authority");
      if (current?.status === "deleted" || current?.status === "deleting") {
        if (retry && desired.status === "deleted")
          return { kind: "unchanged", receipt: current };
        return yield* failure("instance_deleted");
      }
      if (retry && current.status === "active")
        return { kind: "unchanged", receipt: current };
      let stateSchema = current?.stateSchema ?? null;
      let bootCheck: UiBootCheckOutcome | null = null;
      if (desired.status === "enabled") {
        const resolved = yield* ports.resolve(desired.releaseId, {
          kind: "metadata",
        });
        if (resolved.release.appId !== desired.appId)
          return yield* failure("release_app_mismatch");
        if (
          stateSchema !== null &&
          stateSchema !== resolved.backend.runtime.stateSchema
        )
          return yield* failure("state_schema_migration_unsupported");
        stateSchema = resolved.backend.runtime.stateSchema;
        bootCheck = yield* ports.boot(
          resolved,
          current?.stateSchema ?? null,
          uiCheck,
        );
      }
      return { kind: "apply", desired, stateSchema, bootCheck };
    });
  const prepare = (input: OwnerState) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        // The one UI check for this selection; apply reuses its result.
        const transition = yield* preflight(input, ports.read(), "run");
        return transition.kind === "apply" ? transition.bootCheck : null;
      }),
    );
  const apply = (input: OwnerState) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const transition = yield* preflight(input, read, "reuse");
        if (transition.kind === "unchanged") return transition.receipt;
        const { desired, stateSchema } = transition;
        const next = {
          ...desired,
          desiredStatus: desired.status,
          stateSchema,
          status:
            desired.status === "deleted"
              ? ("deleting" as const)
              : ("disabled" as const),
        };
        // Persist the exact owner fact before stopping runtime; no resource-issued version.
        yield* ports.write(next);
        yield* ports.abort(
          new AppInstanceError(
            desired.status === "disabled" ? "disabled" : "revoked",
          ),
        );
        if (desired.status === "deleted") yield* ports.purge();
        const receipt = {
          ...next,
          status:
            desired.status === "enabled"
              ? ("active" as const)
              : desired.status === "deleted"
                ? ("deleted" as const)
                : ("disabled" as const),
        };
        yield* ports.write(receipt);
        return receipt;
      }),
    );
  const connect = (frame: InvocationFrame<Host>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        yield* Effect.try({
          try: () => {
            frame.signal.throwIfAborted();
          },
          catch: () => new AppInstanceError("revoked"),
        });
        if (frame.facts.deadlineAt <= Date.now())
          return yield* failure("expired");
        const authority = frame.facts.selection;
        if (frame.facts.instanceId !== ports.instanceId)
          return yield* failure("instance_identity_mismatch");
        const current = yield* read;
        if (current?.status !== "active")
          return yield* failure("instance_inactive");
        if (!sameOwner(current, authority))
          return yield* failure("instance_owner_mismatch");
        if (current.authorityVersion !== authority.authorityVersion)
          return yield* failure("instance_authority_version_mismatch");
        const scope: BackendResolution<Host> = { kind: "invocation", frame };
        const storedBackend = yield* ports.resolve(current.releaseId, scope);
        if (
          storedBackend.release.appId !== current.appId ||
          storedBackend.backend.runtime.stateSchema !== current.stateSchema
        )
          return yield* failure("release_no_longer_matches_instance");
        const backend =
          authority.releaseId === current.releaseId
            ? storedBackend
            : yield* ports.resolve(authority.releaseId, scope);
        if (
          backend.release.appId !== authority.appId ||
          backend.backend.runtime.stateSchema !== current.stateSchema
        )
          return yield* failure("release_no_longer_matches_instance");
        if (backend.digest !== storedBackend.digest)
          return yield* failure("instance_release_mismatch");
        if (backend.digest !== frame.facts.artifactDigest)
          return yield* failure("instance_release_mismatch");
        yield* Effect.try({
          try: () => {
            frame.signal.throwIfAborted();
          },
          catch: () => new AppInstanceError("revoked"),
        });
        if (frame.facts.deadlineAt <= Date.now())
          return yield* failure("expired");
        return yield* ports.connect(backend, frame);
      }),
    );
  const fetch = (frame: InvocationFrame<Host>, request: Request) =>
    connect(frame).pipe(
      Effect.flatMap((connection) =>
        connection
          .fetch(appFacetRequest(request))
          .pipe(Effect.map(appFacetResponse)),
      ),
    );
  const call = (
    frame: InvocationFrame<Host>,
    api: AppApi,
    name: string,
    input: Schema.Json,
  ) =>
    frame.facts.subject.kind !== "call"
      ? failure("invalid_invocation_facts")
      : Schema.decodeUnknownEffect(appApiSchema)(api).pipe(
          Effect.mapError(
            (cause) => new Error("App method declaration invalid", { cause }),
          ),
          Effect.flatMap((declaration) => {
            if (!Object.hasOwn(declaration.methods, name))
              return Effect.fail(new Error("App method not declared"));
            const subject = frame.facts.subject;
            if (
              subject.kind !== "call" ||
              (subject.method !== undefined &&
                (subject.method.name !== name ||
                  subject.method.effect !== declaration.methods[name]?.effect))
            )
              return failure("invalid_invocation_facts");
            return connect(frame).pipe(
              Effect.flatMap((connection) => connection.call(name, input)),
              Effect.tap((reply) =>
                Effect.sync(() => {
                  if (
                    subject.replay !== undefined &&
                    reply.kind === "ok" &&
                    isJobDone(reply.value)
                  )
                    frame.endBackgroundJob();
                }),
              ),
            );
          }),
          Effect.mapError((cause) =>
            cause instanceof Error
              ? cause
              : new Error("App method context invalid", { cause }),
          ),
        );
  const gill = (
    frame: InvocationFrame<Host>,
    api: AppApi,
    source: string,
    input: GillCall,
  ) =>
    Effect.gen(function* () {
      if (frame.facts.subject.kind !== "call")
        return yield* failure("invalid_invocation_facts");
      const declaration = yield* Schema.decodeUnknownEffect(appApiSchema)(api);
      if (
        !Object.hasOwn(declaration.methods, source) ||
        declaration.methods[source]?.effect !== "read"
      )
        return yield* Effect.fail(
          new Error("Gill source must be a declared read method"),
        );
      const selected = yield* Schema.decodeUnknownEffect(gillCallSchema)(
        input,
        { onExcessProperty: "error" },
      );
      const cargo = yield* Schema.decodeUnknownEffect(Schema.Json)(selected);
      const connection = yield* connect(frame);
      const result = yield* connection.gill(cargo);
      return yield* Schema.decodeUnknownEffect(gillReplySchema)(result, {
        onExcessProperty: "error",
      });
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof Error
          ? cause
          : new Error("App Gill context invalid", { cause }),
      ),
    );
  const authorizeGitRepository = (
    frame: InvocationFrame<Host>,
    raw: GitRepositoryQuestion,
  ) =>
    Effect.try({
      try: () => gitRepositoryQuestionSchema.parse(raw),
      catch: (cause) => new Error("Git repository question invalid", { cause }),
    }).pipe(
      Effect.flatMap((question) =>
        connect(frame).pipe(
          Effect.flatMap((connection) =>
            connection.authorizeGitRepository === undefined
              ? Effect.succeed(false)
              : connection.authorizeGitRepository(question),
          ),
        ),
      ),
    );
  const authorizeGitPush = (
    frame: InvocationFrame<Host>,
    raw: GitPushQuestion,
  ) =>
    Effect.try({
      try: () => gitPushQuestionSchema.parse(raw),
      catch: (cause) => new Error("Git push question invalid", { cause }),
    }).pipe(
      Effect.flatMap((question) =>
        connect(frame).pipe(
          Effect.flatMap((connection) =>
            connection.authorizeGitPush === undefined
              ? Effect.fail(new Error("App Git push authorizer unavailable"))
              : connection.authorizeGitPush(question),
          ),
        ),
      ),
      Effect.flatMap((verdict) =>
        Effect.try({
          try: () => gitPushVerdictSchema.parse(verdict),
          catch: (cause) => new Error("Git push verdict invalid", { cause }),
        }),
      ),
    );
  const onGitPush = (frame: InvocationFrame<Host>, raw: AppGitPushFact) =>
    Effect.try({
      try: () => appGitPushFactSchema.parse(raw),
      catch: (cause) => new Error("Git push fact invalid", { cause }),
    }).pipe(
      Effect.flatMap((fact) =>
        frame.facts.subject.kind !== "lifecycle" ||
        frame.facts.subject.name !== "onGitPush" ||
        frame.facts.subject.eventId !== fact.eventId
          ? failure("invalid_invocation_facts")
          : connect(frame).pipe(
              Effect.flatMap((connection) =>
                connection.onGitPush === undefined
                  ? Effect.fail(new Error("App Git push handler unavailable"))
                  : connection.onGitPush(fact),
              ),
            ),
      ),
    );
  const syncRefused = (
    frame: InvocationFrame<Host>,
    raw: BackgroundSyncRefusal,
  ) =>
    Effect.try({
      try: () => backgroundSyncRefusalSchema.parse(raw),
      catch: (cause) => new Error("Background refusal invalid", { cause }),
    }).pipe(
      Effect.flatMap((refusal) => {
        const subject = frame.facts.subject;
        if (
          subject.kind !== "lifecycle" ||
          subject.name !== "syncRefused" ||
          frame.facts.grants.length !== 0 ||
          subject.memberId !== refusal.memberId ||
          subject.code !== refusal.code
        )
          return failure("invalid_invocation_facts");
        return connect(frame).pipe(
          Effect.flatMap((connection) =>
            connection.syncRefused === undefined
              ? Effect.fail(
                  new Error("App background refusal handler unavailable"),
                )
              : connection.syncRefused(refusal),
          ),
        );
      }),
    );
  const region = (frame: InvocationFrame<Host>, raw: AppRegionHostEvent) => {
    const subject = frame.facts.subject;
    if (
      subject.kind !== "lifecycle" ||
      subject.name !== "onRegion" ||
      subject.event !== raw.kind ||
      frame.facts.grants.length !== 0
    )
      return failure("invalid_invocation_facts");
    return Effect.try({
      try: () =>
        appRegionEventSchema.parse(
          raw.kind === "connect" ? { ...raw, caller: subject.context } : raw,
        ),
      catch: (cause) => new Error("Region event invalid", { cause }),
    }).pipe(
      Effect.flatMap((event) =>
        connect(frame).pipe(
          Effect.flatMap((connection) =>
            connection.region === undefined
              ? Effect.fail(new Error("App Region handler unavailable"))
              : connection.region(event),
          ),
          Effect.flatMap((reply) =>
            Effect.try({
              try: () => appRegionReplySchema.parse(reply),
              catch: (cause) => new Error("Region reply invalid", { cause }),
            }),
          ),
        ),
      ),
    );
  };
  return {
    syncRefused,
    region,
    prepare,
    apply,
    fetch,
    call,
    gill,
    authorizeGitRepository,
    authorizeGitPush,
    onGitPush,
    inspect: () => lock.withPermits(1)(read),
  };
}

export { appFacetRequest, appFacetResponse } from "./backend-request.js";

/** Shared Discord setup grammar; credentials are sealed by the hosting owner. */
export { createDiscordInputSchema } from "./channels/discord-binding.js";
