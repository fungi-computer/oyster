export type { DiscordApprovalRateRefusal } from "./channels/discord-approval-rate.js";
export type {
  DiscordApprovalInput,
  DiscordApprovalResult,
} from "./channels/discord-approvals.js";
export type { DiscordButtonRow } from "./channels/discord-interactions.js";
import { withCallInputLimit } from "./instance-input-limit.js";
import type {
  DiscordApprovalHomePort,
  DiscordApprovalInput,
} from "./channels/discord-approvals.js";
import type { FilePreview } from "@fungi.computer/darkroom/file-preview";
import { serveRequest } from "./request-failure.js";
import { loadLazily } from "./lazy-import.js";
import { deriveDeclaredOperations } from "./apps/operations.js";
import type {
  Approvals,
  ApprovalListInput,
  ApprovalAnswerInput,
  AutoApproveInput,
} from "@fungi.computer/approvals";
import type {
  HostActor,
  AppMethodCallContext,
} from "@fungi.computer/puffball/app";
import { approvalCapability } from "./approval-capability.js";
import { createInstallationStoreGeneration } from "./installation-store-generation.js";
import {
  OysterApprovalHome,
  type OysterApprovalCall,
} from "./approval-home.js";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  FrameFailureError,
  createFrameFailureSlot,
  createFrameRefusalSlot,
  recordedFrameFailure,
  type FrameRefusalSlot,
  bindingApprovalFailure,
  decodeBindingReply,
  type FrameFailureSlot,
} from "./frame-failure.js";
import {
  bootCapabilityGrantSchema,
  bootCapabilityLeaseSchema,
  reportBootPage,
  validateCapabilityAssetSet,
  type BootCapabilityGrant,
  type BootCapabilityLease,
  type BootCapabilityStore,
} from "./boot-capability.js";
import { serveBootCapability } from "./boot-capability-route.js";
import { type Installation } from "@fungi.computer/nacre/app-permissions";
import { isCommittedInstallation } from "./apps/committed-installation.js";
import {
  BOOT_DEADLINE_MS,
  BOOT_TRANSPORT_GRACE_MS,
  readBootUi,
  uiBootCheckOutcomeSchema,
  type UiBootCheckOutcome,
} from "./boot-gate.js";
import { BOOT_CHECK_VERSION } from "./browser/boot-version.js";
import { bindingSessions, type BrowserBinding } from "./browser/sessions.js";
import { registryInstallations } from "./internal/registry-installations.js";
import { createInstallationStore } from "./installation-store.js";
import { installationsFromOlderOyster } from "./older-oyster-store.js";
import { refuseOlderOysterStore } from "./older-oyster-store-refusal.js";
import {
  createInstallationOperations,
  type InstallationOperationRequest,
  type InstallationOperationReply,
} from "./installation-operations.js";
import { installationWorkerEntrypoint } from "./installation-execution.js";
export { installationWorkerEntrypoint };
import { appBackendBindingOperation } from "@fungi.computer/puffball/app";
import {
  admits,
  approvedBindingGrants,
  computerTarget,
  scopedBindings,
} from "./apps/gate.js";
import { appMethodReplySchema } from "@fungi.computer/agar/backend";
import type { StorageWatch } from "./storage-watch-wire.js";
import { storageWatchStream } from "./storage-watch-stream.js";
import {
  nativeGitFrameMethods,
  nativeGitMethodNameSchema,
} from "@fungi.computer/agar/git-rpc";
import {
  backgroundOriginKey,
  actorLane,
  mayDefer,
  type BackgroundSyncRefusal,
} from "@fungi.computer/puffball/background-replay";
import {
  emptyAppDeclaration,
  appBackendBindingKinds,
} from "@fungi.computer/puffball/app";
import {
  defaultTenant,
  tenantIdSchema,
  tenantScope,
  type TenantScope,
  type TenantId,
} from "./tenant.js";

import {
  decodeGillReply,
  type GillCall,
  type GillReply,
} from "@fungi.computer/gills";
import { causeClass } from "./cause-class.js";
import { ownerKeyAuth } from "./auth.js";
import { ownerSessionStore, type OwnerSessions } from "./owner-sessions.js";
import type {
  AppGitPushFact,
  GitBinding,
  GitPushQuestion,
  GitRepositoryQuestion,
  GitPushVerdict,
} from "@fungi.computer/agar/git";
import {
  createOysterMcpOwner,
  remoteOysterMcp,
  type OysterMcpOwner,
} from "./mcp-owner.js";
export {
  createOysterMcpOwner,
  OysterMcpOwner,
  type OysterMcpOwnerEnv,
  type OysterMcpTenantPin,
} from "./mcp-owner.js";
import { guestLimits, type GuestLimits } from "./guest-policy.js";
import { r2FileSource } from "./r2-files.js";

import { fileCapabilities, type FileSource } from "./files.js";
import { DurableObject, type WorkerEntrypoint } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  parseReleaseId,
  parseSha256Digest,
  type Release,
} from "@fungi.computer/puffball";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import {
  AppInstanceError,
  type AppRegionHostEvent,
  type AppInstance,
  type Backend,
  type Instance,
  type OwnerState,
} from "./index.js";
import {
  cloudflareAppGuest,
  type CloudflareAppGuest,
  createCloudflareAppInstance,
  createCloudflareAppTestCopies,
  r2ArtifactStore,
  createCloudflareInvocationGate,
  edgeVerifiedObjectCache,
  decodeFrameBindingProps,
  captureFrameBindingReply,
  type FrameBindingReply,
  frameBindingEntrypoint,
  backgroundFrameMethods,
  type FrameBindingMethod,
  type FrameBindingProps,
} from "./cloudflare.js";
import type { AppTestCopy, AppTestCopyAuthority } from "./app-test-copies.js";
import { createDurableAppRegion, isAppRegionSocket } from "./app-region.js";
import {
  invocationFactsSchema,
  invocationCaller,
  invocationFacts as hostInvocationFacts,
  readRegionAdmission,
  regionAdmissionRequest,
  assertBackgroundBinding,
  admitBackgroundFrame,
  verifyBackgroundOrigin,
  type BackgroundFrameState,
  type InvocationFacts,
  type InvocationFrame,
  type InvocationGate,
} from "./invocation.js";
import { deliverBackground, deliverGitPush } from "./internal/delivery.js";
import { reportSlowInvocation } from "./internal/invocation-timing.js";
import { releaseCache } from "./internal/host-gate.js";
import { instanceRefusal } from "./instance-refusal.js";
import { instanceFailure } from "./instance-failure.js";
import type {
  createOyster,
  InstallationCommit,
  InstanceHandle,
  InstanceResult,
  OysterAuth,
  OysterHost,
  OysterJson,
} from "./host.js";
import { createGitPushJournal } from "./git-journal.js";
import {
  AppStorageError,
  type AppStorageResult,
  type AppStorageWrite,
  type AppStorageReset,
  type AppStorageClaim,
  type AppStorageClaimed,
  type ResolvedAppStorage,
} from "@fungi.computer/agar/storage";
import type { AppStorageAdmission } from "./app-storage.js";
import { storageFrameMethods } from "./storage-frame.js";
import { projectAppCatalog } from "@fungi.computer/nacre/app-directory";
import { catalogFrameMethods } from "./catalog-frame.js";
import {
  appStorageKeyNameSchema,
  appStorageWriteSchema,
  appStorageResetSchema,
} from "@fungi.computer/agar/storage";
import { createOysterRootData, type OysterRootDirectory } from "./root-data.js";
import { backendCache, storedRootHasBackend } from "./release.js";
import type { AppApi } from "@fungi.computer/puffball";
import type { AppDeclaration } from "@fungi.computer/puffball/app";
import {
  ensureAppSourceTables,
  createOysterAppSourceReceipts,
  createOysterAppRegistrations,
  createOysterArtifactsRepositoryMetadataStore,
} from "./app-sources.js";

export { r2ArtifactStore, r2FileSource, ownerKeyAuth };
export type { FrameFailure, FrameFailureSlot } from "./frame-failure.js";

/** Native values returned by the standalone Git, event and JSON binding owners. */
export type OysterBindingResult =
  Awaited<ReturnType<GitBinding[keyof GitBinding]>> | Schema.Json | undefined;

/** Verified backend custody is captured in the frame, never in a current-context field. */
export type OysterInvocationHost = BackgroundFrameState &
  Readonly<{
    /** This frame's guest binding packets and the wall time they waited. */
    bindingWaits: { count: number; ms: number };
    /** The reason this frame's own owner failed it, read when its guest call rejects. */
    failure: FrameFailureSlot;
    /** The exact connection refusal that escaped this invocation. */
    refusal: FrameRefusalSlot;
    artifact: Backend;
    declaration: AppDeclaration | null;
    /** The verified declared method; opaque backend and lifecycle frames have none. */
    method?: Readonly<{ name: string }>;
  }>;

/** Existing fleet directory owner records, resolved by the host rather than App input. */
export type OysterStorageAgentDirectory = Readonly<{
  /** Resolve the host-owned fleet directory by its existing durable name. */
  getByName(name: string): Readonly<{
    /** Return the recorded creator, or null when the Agent has no owner record. */
    readCreator(agentId: string): Promise<string | null>;
  }>;
}>;

/** Bindings a standalone Oyster Worker declares in its Wrangler config. */
export type OysterWorkerEnv = Readonly<{
  /** Host-configured installation preferred as the built-in shell. */
  OYSTER_HOME_INSTALLATION?: string;
  /** Cloudflare Browser Run binding for the UI boot check and the agent browser. */
  BROWSER?: BrowserBinding;
  /** Set only on an `oyster try` trial host; only its explicit first-run installation requests may defer checks. */
  OYSTER_TRIAL_LAUNCH_ID?: string;
  /** The owner's sign-in key, at least 24 characters (a secret). */
  OYSTER_OWNER_KEY: string;
  /** The single-tenant owner's identity, also recorded by the existing fleet creator. */
  OYSTER_OWNER_NAME?: string;
  /** Explicit approval identity chosen by the standalone owner; never inferred from a bot. */
  OYSTER_OWNER_DISCORD_ID?: string;
  /** Optional existing fleet owner; absence grants no Agent storage authority. */
  AGENT_DIRECTORY?: OysterStorageAgentDirectory;
  /** Canonical configured origin; requests cannot choose the owner tenant. */
  OYSTER_ORIGIN: string;
  /** One tenant-scoped MCP session owner. Required when serving /mcp. */
  MCP: DurableObjectNamespace<OysterMcpOwner>;

  /** Release artifacts, keyed by artifact reference. */
  RELEASES: R2Bucket;
  /** The installation registry. */
  REGISTRY: DurableObjectNamespace<OysterRegistry>;
  /** One Durable Object per App Instance. */
  INSTANCES: DurableObjectNamespace<OysterInstance>;
  /** Worker Loader that runs App backends. */
  LOADER: WorkerLoader;
}>;

/** Issuer-ahead clock allowance at issue only; resolution never adds skew. */
const BOOT_ISSUER_SKEW_MS = 2_000;

const bootCapabilityRows = z.array(
  z.strictObject({
    token_digest: z.string().regex(/^[0-9a-f]{64}$/),
    expires_at: z.number().int(),
    record: z.string().max(2_000_000),
  }),
);

const recordedBootOutcome = uiBootCheckOutcomeSchema.refine(
  (outcome) => outcome.kind !== "not_checked",
  "An inconclusive UI check is not a Release verdict",
);
const bootResultRow = z.strictObject({ record: z.string() });

const approvalHomePinRow = Schema.Struct({
  tenant_id: tenantIdSchema,
  origin: Schema.String,
});

/** Installation metadata and UI verdicts in one SQLite-backed Durable Object per tenant. */
export class OysterRegistry<
  Env extends OysterWorkerEnv = OysterWorkerEnv,
> extends DurableObject<Env> {
  readonly #installations: ReturnType<typeof createInstallationStore>;
  readonly #installationStore: ReturnType<
    typeof createInstallationStoreGeneration
  >;
  /** Decided once, before this version writes anything, and never revised. */
  readonly #installationsFromOlderOyster: boolean;
  #approval: OysterApprovalHome | undefined;
  readonly #installationOperations: ReturnType<
    typeof createInstallationOperations
  >;

  /** The plain root has the same single owner-key host as OysterInstance. */
  protected hostFor(scope: TenantScope): Promise<OysterHost> {
    return Promise.resolve(ownerKeyRootHost(this.env, { scope }));
  }

  #ownerSessions: OwnerSessions | undefined;
  /** This tenant's owner browser sessions; only the Worker's owner sign-in calls these. */
  private ownerSessions(): OwnerSessions {
    this.#ownerSessions ??= ownerSessionStore(this.ctx.storage.sql);
    return this.#ownerSessions;
  }
  /** Open an owner browser session from its digest; see `OwnerSessions.open`. */
  openOwnerSession(owner: string, digest: string, now: number) {
    return this.ownerSessions().open(owner, digest, now);
  }
  /** The owner a live session signs in, or null. */
  ownerSessionOwner(digest: string, now: number) {
    return this.ownerSessions().owner(digest, now);
  }
  /** Revoke one owner browser session. */
  revokeOwnerSession(digest: string) {
    return this.ownerSessions().revoke(digest);
  }
  /** Revoke every browser session for the admitted owner. */
  revokeOwnerSessions(owner: string) {
    return this.ownerSessions().revokeOwner(owner);
  }

  /** Trusted host RPC; an operation input cannot select actor, namespace or tenant. */
  approvalSubmit(
    pin: Readonly<{ tenantId: string; origin: string }>,
    call: OysterApprovalCall,
  ) {
    return this.approvalHome(pin).submit(call);
  }

  /** Cancellation has the same trusted host identity as submission, never App input. */
  approvalCancel(
    pin: Readonly<{ tenantId: string; origin: string }>,
    call: OysterApprovalCall,
  ) {
    return this.approvalHome(pin).cancel(call);
  }

  /** Hosts without Agent channels expose only their existing native approval surface. */
  protected discordApprovalPort?: (
    scope: TenantScope,
  ) => DiscordApprovalHomePort | undefined;

  /** Internal provider edge: the common owner still checks identity, provenance and live authority. */
  approvalDiscordAnswer(
    pin: Readonly<{ tenantId: string; origin: string }>,
    input: DiscordApprovalInput,
  ) {
    return this.approvalHome(pin).answerDiscord(input);
  }

  private approvalHome(pin: Readonly<{ tenantId: string; origin: string }>) {
    const scope = tenantScope(
      Schema.decodeUnknownSync(tenantIdSchema)(pin.tenantId),
      pin.origin,
    );
    if (this.ctx.id.name !== scope.durableName("registry"))
      throw new Error("Approval home namespace does not match tenant");
    this.ctx.storage.transactionSync(() => {
      const raw = this.ctx.storage.sql
        .exec("SELECT tenant_id, origin FROM oyster_approval_home WHERE id = 1")
        .toArray()[0];
      if (raw === undefined) {
        this.ctx.storage.sql.exec(
          "INSERT INTO oyster_approval_home (id, tenant_id, origin) VALUES (1, ?, ?)",
          scope.tenantId,
          scope.origin,
        );
        return;
      }
      const retained = Schema.decodeUnknownSync(approvalHomePinRow)(raw);
      if (
        retained.tenant_id !== scope.tenantId ||
        retained.origin !== scope.origin
      )
        throw new Error("Approval home cannot change tenant or origin");
    });
    this.#approval ??= new OysterApprovalHome({
      owner: {
        sql: this.ctx.storage.sql,
        transactionSync: (body) => this.ctx.storage.transactionSync(body),
      },
      scope,
      current: () => this.hostFor(scope),
      discord: this.discordApprovalPort?.(scope),
      commit: (write, nextWakeAt) =>
        this.ctx.storage.transaction(async (transaction) => {
          const result = await write();
          const at = nextWakeAt();
          const current = await transaction.getAlarm();
          if (at !== null && (current === null || current > at))
            await transaction.setAlarm(at);
          return result;
        }),
    });
    return this.#approval;
  }

  /** Expire approvals; no alarm may dispatch a waiting call's App write. */
  private async approvalAlarm(): Promise<void> {
    const raw = this.ctx.storage.sql
      .exec("SELECT tenant_id, origin FROM oyster_approval_home WHERE id = 1")
      .toArray()[0];
    if (raw === undefined) return;
    const pin = Schema.decodeUnknownSync(approvalHomePinRow)(raw);
    const at = await this.approvalHome({
      tenantId: pin.tenant_id,
      origin: pin.origin,
    }).reconcile();
    if (at !== null) {
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > at) await this.ctx.storage.setAlarm(at);
    }
  }

  /** Read a bounded page for the current member of the pinned native home. */
  approvalList(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: ApprovalListInput,
  ) {
    return this.approvalHome(pin).capability(actor).list(input);
  }
  /** Read one member-scoped view; the native home resolves membership again. */
  approvalGet(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: Readonly<{ recordId: string }>,
  ) {
    return this.approvalHome(pin).capability(actor).get(input);
  }
  /** Persist an eligible answer and attempt its native decision work once. */
  approvalAnswer(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: ApprovalAnswerInput,
  ) {
    return this.approvalHome(pin).capability(actor).answer(input);
  }
  /** Policy never grants operation authority; only the live Oyster owner may change it. */
  approvalSetAutoApprove(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: AutoApproveInput,
  ) {
    return this.approvalHome(pin).capability(actor).setAutoApprove(input);
  }
  /** One Agent's Full access, read for the live Oyster owner. */
  approvalGetFullAccess(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: Parameters<Approvals["getFullAccess"]>[0],
  ) {
    return this.approvalHome(pin).capability(actor).getFullAccess(input);
  }
  /** Only the live Oyster owner turns Full access on or off. */
  approvalSetFullAccess(
    pin: Readonly<{ tenantId: string; origin: string }>,
    actor: HostActor,
    input: Parameters<Approvals["setFullAccess"]>[0],
  ) {
    return this.approvalHome(pin).capability(actor).setFullAccess(input);
  }

  readonly #rootData: ReturnType<typeof createOysterRootData>;
  readonly #releases = releaseCache(r2ArtifactStore(this.env.RELEASES));
  /** Append-only App source seed receipts; a Git-capable subclass forks over these. */
  protected readonly appSourceReceipts: ReturnType<
    typeof createOysterAppSourceReceipts
  >;
  /** Team-owned fork registrations, one App publisher record per App. */
  protected readonly appRegistrations: ReturnType<
    typeof createOysterAppRegistrations
  >;
  /** Durable Artifacts repository provenance for this Oyster's own fork compositions. */
  protected readonly artifactsRepositories: ReturnType<
    typeof createOysterArtifactsRepositoryMetadataStore
  >;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#installationsFromOlderOyster = installationsFromOlderOyster(
      ctx.storage.sql,
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS oyster_approval_home (id INTEGER PRIMARY KEY CHECK (id = 1), tenant_id TEXT NOT NULL, origin TEXT NOT NULL) STRICT",
    );
    this.#installations = createInstallationStore({
      owner: ctx.storage,
      generation: () => this.generation(),
      hasBackend: (release) =>
        storedRootHasBackend(r2ArtifactStore(env.RELEASES), release),
      revoke: async (previous, tenantId) => {
        await env.INSTANCES.getByName(previous.instanceId).revoke(
          previous.installationId,
          undefined,
          tenantId,
        );
      },
      purge: (installationId) => {
        this.#rootData.storage.purgeInstallation(
          `installation:${installationId}`,
        );
      },
    });
    this.#installationStore = createInstallationStoreGeneration(ctx.storage);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS boot_capabilities (id TEXT PRIMARY KEY, token_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, record TEXT NOT NULL) STRICT",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS oyster_boot_results (origin TEXT NOT NULL, release_id TEXT NOT NULL, artifact_digest TEXT NOT NULL, check_version TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (origin, release_id, artifact_digest, check_version)) STRICT",
    );
    ensureAppSourceTables(ctx.storage.sql);
    this.#installationOperations = createInstallationOperations({
      owner: ctx.storage,
      registryName: ctx.id.name ?? "",
      generation: () => this.generation(),
      get: (installationId) => this.get(installationId),
      compareAndPut: (
        installation,
        version,
        generation,
        scope,
        answered,
        deadlineAt,
      ) =>
        this.#installations.compareAndPut(
          installation,
          version,
          generation,
          scope.tenantId,
          answered,
          deadlineAt,
        ),
      execute: (command) =>
        ctx.exports
          .OysterInstallationExecutor({
            props: {
              requestId: command.admission.requestId,
              scope: command.scope,
            },
          })
          .run(),
      scheduleWake: (at) =>
        ctx.storage.transaction(async (transaction) => {
          const current = await transaction.getAlarm();
          if (current === null || at < current) await transaction.setAlarm(at);
        }),
    });
    this.appSourceReceipts = createOysterAppSourceReceipts(ctx.storage.sql);
    this.appRegistrations = createOysterAppRegistrations(ctx.storage.sql);
    this.artifactsRepositories = createOysterArtifactsRepositoryMetadataStore(
      ctx.storage.sql,
    );
    const rootOptions: Parameters<typeof createOysterRootData>[0] = {
      artifacts: r2ArtifactStore(this.env.RELEASES),
      sql: ctx.storage.sql,
      commit: (body) =>
        Effect.try({
          try: () => ctx.storage.transactionSync(body),
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error("Registry commit failed", { cause }),
        }),
      installations: {
        list: () => Promise.resolve(this.list()),
      },
      resolveRelease: this.#releases,
    };
    if (env.OYSTER_HOME_INSTALLATION !== undefined)
      Object.assign(rootOptions, {
        homeInstallationId: env.OYSTER_HOME_INSTALLATION,
      });
    this.#rootData = ctx.storage.transactionSync(() =>
      createOysterRootData(rootOptions),
    );
  }
  /** The installation owner's RPC: admit, read, load, plan or commit one
   * retained command for the caller's tenant scope. */
  async installationOperation(
    input: InstallationOperationRequest,
  ): Promise<InstallationOperationReply> {
    return (await this.#installationOperations).dispatch(input);
  }
  /**
   * One Registry wake serves both owners: installation work, then the native
   * approval home. Each re-arms only an earlier wake, so neither postpones the
   * other, and one owner's failure never skips the other's quantum.
   */
  override async alarm(): Promise<void> {
    try {
      await (await this.#installationOperations).tick();
    } finally {
      await this.approvalAlarm();
    }
  }
  /** Current desktop metadata; roles are the ADR's derived default, never Hub's stored choice. */
  directory(): Promise<OysterRootDirectory> {
    return this.#rootData.directory();
  }
  /** Read one key for the authenticated root owner, under fresh App admission. */
  storageRead(
    installationId: string,
    ownerId: string,
    key: string,
  ): Promise<AppStorageResult<ResolvedAppStorage>> {
    return this.storageResult(
      this.storageView(installationId, () => Promise.resolve(ownerId)).read(
        key,
      ),
    );
  }
  /** Write one declared key for the authenticated root owner. */
  storageWrite(
    installationId: string,
    ownerId: string,
    input: AppStorageWrite,
  ): Promise<AppStorageResult<{ revision: number }>> {
    return this.storageResult(
      this.storageView(installationId, () => Promise.resolve(ownerId)).write(
        input,
      ),
    );
  }
  /** Reset one declared layer for the authenticated root owner. */
  storageReset(
    installationId: string,
    ownerId: string,
    input: AppStorageReset,
  ): Promise<AppStorageResult<{ revision: number }>> {
    return this.storageResult(
      this.storageView(installationId, () => Promise.resolve(ownerId)).reset(
        input,
      ),
    );
  }
  /** Claim one declared absent layer for the authenticated root owner, or read the layer already there. */
  storageClaim(
    installationId: string,
    ownerId: string,
    input: AppStorageClaim,
  ): Promise<AppStorageResult<AppStorageClaimed>> {
    return this.storageResult(
      this.storageView(installationId, () => Promise.resolve(ownerId)).claim(
        input,
      ),
    );
  }
  /** Storage for a live owner method frame; no guest-selected installation or member. */
  storageBackend(
    raw: InvocationFacts,
    method: string,
    args: readonly unknown[],
    tenantId: TenantId,
  ): Promise<OysterBindingResult> {
    const facts = Schema.decodeUnknownSync(invocationFactsSchema, {
      onExcessProperty: "error",
    })(raw);
    const tenant = Schema.decodeUnknownSync(tenantIdSchema)(tenantId);
    const view = this.storageView(
      facts.selection.owner.id,
      () => this.storageOwner(facts, tenant),
      facts,
    );
    switch (method) {
      case "read":
        return this.storageResult(
          view.read(
            Schema.decodeUnknownSync(Schema.Tuple([appStorageKeyNameSchema]), {
              onExcessProperty: "error",
            })(args)[0],
          ),
        );
      case "write":
        return this.storageResult(
          view.write(
            Schema.decodeUnknownSync(Schema.Tuple([appStorageWriteSchema]), {
              onExcessProperty: "error",
            })(args)[0],
          ),
        );
      case "reset":
        return this.storageResult(
          view.reset(
            Schema.decodeUnknownSync(Schema.Tuple([appStorageResetSchema]), {
              onExcessProperty: "error",
            })(args)[0],
          ),
        );
      default:
        return Promise.resolve({ kind: "rejected", code: "invalid" });
    }
  }
  /** Watch many storage keys as one stream, each under fresh owner admission. */
  storageWatch(
    ownerId: string,
    watches: readonly StorageWatch[],
  ): ReadableStream<Uint8Array> {
    return storageWatchStream(watches, async ([installationId, key]) => {
      const view = this.storageView(installationId, () =>
        Promise.resolve(ownerId),
      );
      const admitted = await this.storageResult(view.read(key));
      return admitted.kind === "rejected"
        ? admitted
        : { kind: "accepted", value: view.events(key) };
    });
  }
  private storageResult<A>(
    program: Effect.Effect<A, AppStorageError>,
  ): Promise<AppStorageResult<A>> {
    return Effect.runPromise(
      Effect.match(program, {
        onSuccess: (value) => ({ kind: "accepted" as const, value }),
        onFailure: (error) => error.rejection,
      }),
    );
  }
  private async storageOwner(
    facts: InvocationFacts,
    tenantId: TenantId,
  ): Promise<string | null> {
    const subject = facts.subject;
    if (subject.kind !== "call") return null;
    const { actor, role } = subject.context;
    if (actor.kind === "member")
      return role === "owner" ? actor.memberId : null;
    if (
      actor.kind !== "agent" ||
      tenantId !== defaultTenant ||
      this.env.AGENT_DIRECTORY === undefined
    )
      return null;
    const creator = await this.env.AGENT_DIRECTORY.getByName(
      "agents",
    ).readCreator(actor.agentId);
    return creator === null ? null : this.currentOwner(creator, tenantId);
  }
  /**
   * Resolve a stored creator against the live owner. The single-owner root's
   * owner is the identity its owner key admits; tenant roots override this
   * with their canonical membership.
   */
  protected currentOwner(
    memberId: string,
    tenantId: TenantId,
  ): Promise<string | null> {
    return Promise.resolve(
      tenantId === defaultTenant &&
        memberId === (this.env.OYSTER_OWNER_NAME ?? "owner")
        ? memberId
        : null,
    );
  }
  private storageView(
    installationId: string,
    owner: () => Promise<string | null>,
    expected?: InvocationFacts,
  ) {
    return this.#rootData.storage.open(() =>
      Effect.tryPromise({
        try: async (): Promise<AppStorageAdmission> => {
          const installation = this.get(installationId);
          if (
            installation?.status !== "enabled" ||
            (expected !== undefined &&
              (expected.selection.owner.kind !== "installation" ||
                installation.instanceId !== expected.instanceId ||
                installation.authority.authorityVersion !==
                  expected.selection.authorityVersion ||
                installation.release.releaseId !==
                  expected.selection.releaseId ||
                installation.release.appId !== expected.selection.appId))
          )
            throw new AppStorageError("unavailable");
          const resolved = await this.#releases(installation.release);
          if (
            expected !== undefined &&
            resolved.backend?.digest !== expected.artifactDigest
          )
            throw new AppStorageError("unavailable");
          const ownerId = await owner();
          if (ownerId === null) throw new AppStorageError("owner_required");
          const assertCurrent = () => {
            if (expected !== undefined && Date.now() >= expected.deadlineAt)
              throw new AppStorageError("unavailable");
            const current = this.get(installationId);
            if (
              current?.status !== "enabled" ||
              current.authority.authorityVersion !==
                installation.authority.authorityVersion ||
              current.release.releaseId !== installation.release.releaseId ||
              current.release.artifact.artifactDigest !==
                installation.release.artifact.artifactDigest
            )
              throw new AppStorageError("unavailable");
          };
          assertCurrent();
          return {
            address: `installation:${installationId}`,
            appId: installation.release.appId,
            memberId: ownerId,
            membershipVersion: 1,
            isOwner: true,
            keys: resolved.declaration?.storage ?? [],
            assertCurrent,
          };
        },
        catch: (cause) =>
          cause instanceof AppStorageError
            ? cause
            : new AppStorageError("unavailable", { cause }),
      }),
    );
  }
  /** Whether this registry's data was written by Oyster 0.2 or earlier; hosts refuse it. */
  storeFromOlderOyster(): boolean {
    return this.#installationsFromOlderOyster;
  }
  /** Every installation record. */
  list(): Installation[] {
    return this.#installations.list();
  }
  /** One installation record, or `null`. */
  get(installationId: string): Installation | null {
    return this.#installations.get(installationId);
  }
  /** Durable store identity, regenerated only when the store itself is replaced. */
  generation(): string {
    return this.#installationStore.generation();
  }
  /** Permanent audit fact for the owner Home's empty installation notice. */
  installationResetAt(): number | null {
    return this.#installationStore.resetAt();
  }
  /** Native RPC returns a closed result; callers never classify a transported Error. */
  compareAndPut(
    installation: Installation,
    expectedAuthorityVersion: number,
    expectedGeneration: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstallationCommit> {
    return this.#installations.compareAndPut(
      installation,
      expectedAuthorityVersion,
      expectedGeneration,
      tenantId,
    );
  }

  /** Trusted host verdicts, local to this tenant, origin, Release and check version. */
  bootUiResult(
    input: Readonly<{
      tenantId: string;
      origin: string;
      releaseId: string;
      artifactDigest: string;
      checkVersion: string;
    }> &
      (
        | Readonly<{ kind: "read" }>
        | Readonly<{
            kind: "record";
            outcome: Exclude<UiBootCheckOutcome, { kind: "not_checked" }>;
          }>
      ),
  ): UiBootCheckOutcome | null {
    const scope = tenantScope(
      Schema.decodeUnknownSync(tenantIdSchema)(input.tenantId),
      input.origin,
    );
    if (this.ctx.id.name !== scope.durableName("registry"))
      throw new Error("Boot result namespace does not match tenant");
    const releaseId = parseReleaseId(input.releaseId);
    const artifactDigest = parseSha256Digest(input.artifactDigest);
    const checkVersion = z.string().min(1).parse(input.checkVersion);
    if (input.kind === "record") {
      const outcome = recordedBootOutcome.parse(input.outcome);
      this.ctx.storage.sql.exec(
        "INSERT INTO oyster_boot_results (origin, release_id, artifact_digest, check_version, record) VALUES (?, ?, ?, ?, ?) ON CONFLICT (origin, release_id, artifact_digest, check_version) DO NOTHING",
        scope.origin,
        releaseId,
        artifactDigest,
        checkVersion,
        JSON.stringify(outcome),
      );
    }
    const row = this.ctx.storage.sql
      .exec(
        "SELECT record FROM oyster_boot_results WHERE origin = ? AND release_id = ? AND artifact_digest = ? AND check_version = ?",
        scope.origin,
        releaseId,
        artifactDigest,
        checkVersion,
      )
      .toArray()[0];
    return row === undefined
      ? null
      : recordedBootOutcome.parse(JSON.parse(bootResultRow.parse(row).record));
  }

  /** Issue, resolve, or revoke one bounded capability without storing its token. */
  bootCapability(
    input:
      | Readonly<{ kind: "issue"; grant: BootCapabilityGrant }>
      | Readonly<{ kind: "resolve"; tokenDigest: string; now: number }>
      | Readonly<{ kind: "revoke"; id: string }>,
  ): BootCapabilityLease | null | undefined {
    if (input.kind === "issue") {
      const { lease, tokenDigest } = bootCapabilityGrantSchema.parse(
        input.grant,
      );
      validateCapabilityAssetSet(lease);
      const now = Date.now();
      // The issuer can be at most 2 s ahead of this registry. Apply that
      // allowance only on issue: resolution still uses the stored absolute
      // expiry, and revocation still removes the token after the page check.
      // A lease can therefore live at most 14 s on this clock, not be renewed
      // or replayed once expired.
      if (
        lease.expiresAt <= now ||
        lease.expiresAt >
          now + BOOT_DEADLINE_MS + BOOT_TRANSPORT_GRACE_MS + BOOT_ISSUER_SKEW_MS
      )
        throw new Error("Boot capability lease is outside its deadline");
      this.ctx.storage.sql.exec(
        "DELETE FROM boot_capabilities WHERE expires_at <= ?",
        now,
      );
      const count = this.ctx.storage.sql
        .exec("SELECT id FROM boot_capabilities LIMIT 8")
        .toArray().length;
      if (count >= 8) throw new Error("Boot capability lease capacity reached");
      this.ctx.storage.sql.exec(
        "INSERT INTO boot_capabilities (id, token_digest, expires_at, record) VALUES(?,?,?,?)",
        lease.id,
        tokenDigest,
        lease.expiresAt,
        JSON.stringify(lease),
      );
      return undefined;
    }
    if (input.kind === "revoke") {
      const id = z.string().min(1).max(128).parse(input.id);
      this.ctx.storage.sql.exec(
        "DELETE FROM boot_capabilities WHERE id = ?",
        id,
      );
      return undefined;
    }
    const tokenDigest = z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(input.tokenDigest);
    const now = z.number().int().parse(input.now);
    const rows = bootCapabilityRows.parse(
      this.ctx.storage.sql
        .exec(
          "SELECT token_digest, expires_at, record FROM boot_capabilities LIMIT 8",
        )
        .toArray(),
    );
    const encoder = new TextEncoder();
    const candidate = encoder.encode(tokenDigest);
    let matched: BootCapabilityLease | null = null;
    for (const row of rows) {
      const digest = encoder.encode(row.token_digest);
      const equal =
        digest.byteLength === candidate.byteLength &&
        timingSafeEqual(candidate, digest);
      if (equal && row.expires_at > now)
        matched = bootCapabilityLeaseSchema.parse(JSON.parse(row.record));
    }
    return matched;
  }
}

/** HTTP adapters share the invocation owner's typed refusal semantics. */
const releaseRow = Schema.Struct({ release: Schema.String });

/**
 * Settle one Instance operation for its host. A failure is classified and
 * logged once by {@link instanceFailure}, beside the error object, because
 * only its closed reason and reference cross RPC.
 */
function result<T>(run: Effect.Effect<T, Error>): Promise<InstanceResult<T>> {
  return Effect.runPromise(
    Effect.match(run, {
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (error) => ({
        ok: false as const,
        ...instanceFailure(error, "instance_operation"),
      }),
    }),
  );
}

/** What a binding row may read from the Instance that owns the frame. */
export type OysterBindingContext<Env> = Readonly<{
  env: Env;
  /** The tenant this Instance's host pinned at its first apply. */
  scope(): TenantScope;
  /** The root host that readmits background work, or `null` where it is refused. */
  backgroundHost(): Promise<OysterHost | null>;
}>;

/**
 * One guest binding: the frame codecs both sides of the RPC share, and the
 * host owner that serves a decoded, granted packet under its captured frame.
 */
export type OysterBindingRow<Env> = Readonly<{
  methods: Readonly<Record<string, FrameBindingMethod<OysterBindingResult>>>;
  /** The Computer this row's methods act on, when that is not the caller's. */
  computerId?(context: OysterBindingContext<Env>): string;
  /**
   * Serve one decoded packet; the Instance has already admitted its frame and
   * grant. `admitted` is the installation that packet's one Registry read
   * re-admitted: its approved grants are the resource ceiling a row applies
   * to results no single `requestedResource` selects.
   */
  dispatch(
    context: OysterBindingContext<Env>,
    frame: InvocationFrame<OysterInvocationHost>,
    props: FrameBindingProps,
    method: string,
    args: readonly unknown[],
    admitted: Installation,
  ): Promise<OysterBindingResult>;
}>;

/**
 * The bindings an Instance serves, keyed by the closed App binding vocabulary;
 * a missing row is `binding_unavailable`.
 */
export type OysterBindingTable<Env> = Readonly<{
  APP_STORAGE?: OysterBindingRow<Env>;
  APPS?: OysterBindingRow<Env>;
  BACKGROUND?: OysterBindingRow<Env>;
  GIT?: OysterBindingRow<Env>;
  EVENTS?: OysterBindingRow<Env>;
  INBOX?: OysterBindingRow<Env>;
  AGENTS?: OysterBindingRow<Env>;
  COMPUTER?: OysterBindingRow<Env>;
  MEDIA?: OysterBindingRow<Env>;
  WORKFLOWS?: OysterBindingRow<Env>;
}>;

/**
 * The one guest binding entrypoint over `table`. Every binding in a frame is
 * this export with its own props; each packet returns to its originating
 * Instance, which serves it from the same table.
 */
export function oysterBindingEntrypoint<Env extends OysterWorkerEnv>(
  table: OysterBindingTable<Env>,
): typeof WorkerEntrypoint<Env, FrameBindingProps> {
  return frameBindingEntrypoint<Env, OysterBindingResult>(
    Object.fromEntries(
      Object.values(appBackendBindingKinds).flatMap(({ name }) => {
        const row = table[name];
        return row === undefined ? [] : [[name, row.methods]];
      }),
    ),
    (env, props, method, args) =>
      env.INSTANCES.getByName(props.instanceId).bindingCall(
        props,
        method,
        args,
      ),
  );
}

const registryOf = (context: OysterBindingContext<OysterWorkerEnv>) =>
  context.env.REGISTRY.getByName(context.scope().durableName("registry"));

/** The plain Oyster host's bindings: App storage, the read-only catalog and replay admission. */
export const oysterBindings: OysterBindingTable<OysterWorkerEnv> = {
  APP_STORAGE: {
    methods: storageFrameMethods.APP_STORAGE,
    dispatch: (context, frame, _props, method, args) =>
      registryOf(context).storageBackend(
        frame.facts,
        method,
        args,
        context.scope().tenantId,
      ),
  },
  APPS: {
    methods: catalogFrameMethods.APPS,
    async dispatch(context, frame, _props, _method, _args, installation) {
      const declaration = frame.host.declaration ?? emptyAppDeclaration;
      const approval = installation.authority.approval;
      if (approval === null) throw new AppInstanceError("binding_not_granted");
      // The frame already admits its caller; recheck the owner's current binding consent.
      if (
        admits(
          {
            principal: {
              actor: approval.by,
              role: null,
            },
            installation: {
              ...installation,
              artifactDigest: installation.release.artifact.artifactDigest,
            },
            declaration,
            declaredOperations: await deriveDeclaredOperations(
              installation.release,
              declaration,
              [],
            ),
            api: declaration.api ?? null,
            access: null,
          },
          { kind: "binding", binding: "APPS", operation: "catalog" },
        ).kind !== "admitted"
      )
        throw new AppInstanceError("binding_not_granted");
      const catalog = projectAppCatalog(await registryOf(context).directory());
      frame.signal.throwIfAborted();
      return catalog;
    },
  },
  BACKGROUND: {
    methods: backgroundFrameMethods.BACKGROUND,
    async dispatch(context, frame, _props, _method, [origin]) {
      const host = await context.backgroundHost();
      frame.signal.throwIfAborted();
      if (host?.backgroundOriginKey === undefined)
        return { kind: "refused", code: "access_changed" };
      const key = await host.backgroundOriginKey();
      frame.signal.throwIfAborted();
      const decision = await admitBackgroundFrame(
        verifyBackgroundOrigin(key),
        frame,
        origin,
      );
      frame.signal.throwIfAborted();
      return decision;
    },
  },
};

/** The plain Oyster Worker's guest binding entrypoint. */
export class OysterBinding extends oysterBindingEntrypoint(oysterBindings) {}

/** The Instance surface a host reaches, in-process or over its RPC stub. */
type InstanceTarget = Readonly<{
  openTestCopy(
    ...args: Parameters<OysterInstance["openTestCopy"]>
  ): Promise<InstanceResult<AppTestCopy>>;
  inspectTestCopy(
    ...args: Parameters<OysterInstance["inspectTestCopy"]>
  ): Promise<InstanceResult<AppTestCopy | null>>;
  discardTestCopy(
    ...args: Parameters<OysterInstance["discardTestCopy"]>
  ): Promise<InstanceResult<boolean>>;
  testCopyBackend(
    ...args: Parameters<OysterInstance["testCopyBackend"]>
  ): Promise<Response>;
  callTestCopy(
    ...args: Parameters<OysterInstance["callTestCopy"]>
  ): Promise<InstanceResult<unknown>>;
  prepare(
    ...args: Parameters<OysterInstance["prepare"]>
  ): Promise<
    InstanceResult<import("./boot-gate.js").UiBootCheckOutcome | null>
  >;
  apply(
    ...args: Parameters<OysterInstance["apply"]>
  ): Promise<InstanceResult<Instance>>;
  backend(...args: Parameters<OysterInstance["backend"]>): Promise<Response>;
  call(
    ...args: Parameters<OysterInstance["call"]>
  ): Promise<InstanceResult<unknown>>;
  gill(
    ...args: Parameters<OysterInstance["gill"]>
  ): Promise<InstanceResult<unknown>>;
  authorizeGitRepository(
    ...args: Parameters<OysterInstance["authorizeGitRepository"]>
  ): ReturnType<OysterInstance["authorizeGitRepository"]>;
  authorizeGitPush(
    ...args: Parameters<OysterInstance["authorizeGitPush"]>
  ): Promise<GitPushVerdict>;
  onGitPush(...args: Parameters<OysterInstance["onGitPush"]>): Promise<void>;
  syncRefused(
    ...args: Parameters<OysterInstance["syncRefused"]>
  ): Promise<void>;
  fetch(request: Request): Promise<Response>;
}>;

/** One host-facing handle over an Instance, pinned to `scope` and `budget`. */
function instanceHandle(
  target: InstanceTarget,
  scope: TenantScope,
  budget: GuestLimits | undefined,
): InstanceHandle {
  const { tenantId, origin } = scope;
  return withCallInputLimit({
    testCopies: {
      open: (authority, requestId) =>
        target.openTestCopy(authority, requestId, tenantId),
      inspect: (authority) => target.inspectTestCopy(authority, tenantId),
      discard: (authority, copyId) =>
        target.discardTestCopy(authority, copyId, tenantId),
      fetch: (authority, copyId, request) =>
        target.testCopyBackend(authority, copyId, request, budget, tenantId),
      call: async (authority, copyId, name, input, caller) => {
        const reply = await target.callTestCopy(
          authority,
          copyId,
          name,
          input,
          caller,
          budget,
          tenantId,
        );
        return reply.ok
          ? { ok: true, value: appMethodReplySchema.parse(reply.value) }
          : reply;
      },
    },
    prepare: (state, release, uiCheck) =>
      target.prepare(state, release, budget, { tenantId, origin }, uiCheck),
    apply: (state, release) =>
      target.apply(state, release, budget, { tenantId, origin }),
    fetch: (facts, request) => target.backend(facts, request, budget, tenantId),
    call: async (facts, api, name, input) => {
      const reply = await target.call(
        facts,
        api,
        name,
        input,
        budget,
        tenantId,
      );
      return reply.ok
        ? { ok: true, value: appMethodReplySchema.parse(reply.value) }
        : reply;
    },
    gill: async (facts, api, source, input) => {
      const reply = await target.gill(
        facts,
        api,
        source,
        input,
        budget,
        tenantId,
      );
      return reply.ok
        ? { ok: true, value: decodeGillReply(reply.value) }
        : reply;
    },
    authorizeGitRepository: (facts, question) =>
      target.authorizeGitRepository(facts, question, budget, tenantId),
    authorizeGitPush: (facts, question) =>
      target.authorizeGitPush(facts, question, budget, tenantId),
    onGitPush: (facts, fact) => target.onGitPush(facts, fact, budget, tenantId),
    syncRefused: (facts, refusal) =>
      target.syncRefused(facts, refusal, budget, tenantId),
    regionConnect: (facts, request) =>
      target.fetch(regionAdmissionRequest(request, facts, guestLimits(budget))),
  });
}

/** One Region event's frame lifetime; a wake or message is short work. */
const regionEventCeilingMs = 30_000;

/**
 * One App Instance: Oyster's lifecycle supervisor in this Durable Object's
 * SQLite and the App backend in its `app` facet.
 */
export class OysterInstance<
  Env extends OysterWorkerEnv = OysterWorkerEnv,
> extends DurableObject<Env> {
  declare protected ctx: DurableObjectState<Record<never, never>> &
    Readonly<{
      exports: Readonly<{
        /** The root's one guest binding entrypoint; every binding name maps to it. */
        OysterBinding(input: { props: FrameBindingProps }): object;
      }>;
    }>;
  /** The bindings this Instance serves; a root's Instance names its own table. */
  protected readonly bindings: OysterBindingTable<Env> = oysterBindings;
  /** Stable per Instance; binding rows read the env, pin and root host through it. */
  readonly #bindingContext: OysterBindingContext<Env>;
  private runtime: AppInstance<OysterInvocationHost>;
  private limits = guestLimits();
  private readonly frames: InvocationGate<OysterInvocationHost>;
  /** The one `app` facet guest every runtime and the invocation gate share. */
  private readonly guest: CloudflareAppGuest;
  private readonly testCopies: ReturnType<
    typeof createCloudflareAppTestCopies<DurableObjectClass>
  >;
  /** Content-addressed backends are verified once per Instance, not per call. */
  private readonly backends: ReturnType<typeof backendCache>;
  private readonly gitJournal: Promise<
    Awaited<ReturnType<typeof createGitPushJournal>>
  >;
  /** A `region` Release's sockets and wake, supervised natively here. */
  private readonly region: ReturnType<typeof createDurableAppRegion>;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS oyster_releases (release_id TEXT PRIMARY KEY, release TEXT NOT NULL) STRICT",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS oyster_owner (id INTEGER PRIMARY KEY CHECK (id = 1), installation_id TEXT NOT NULL) STRICT",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS oyster_tenant (id INTEGER PRIMARY KEY CHECK (id = 1), tenant_id TEXT NOT NULL, origin TEXT NOT NULL) STRICT",
    );
    this.#bindingContext = {
      env,
      scope: () => this.scope(),
      backgroundHost: () => this.backgroundHost(),
    };
    this.backends = backendCache(r2ArtifactStore(env.RELEASES));
    this.guest = cloudflareAppGuest(ctx.facets);
    this.runtime = this.createRuntime(this.limits);
    this.frames = createCloudflareInvocationGate(
      ctx,
      (frame) => this.closeBackground(frame),
      this.guest,
    );
    this.region = createDurableAppRegion(
      ctx,
      // A connect only ever runs in its admitting frame, never from here.
      (event) =>
        event.kind === "connect"
          ? Promise.reject(new AppInstanceError("invalid_invocation_facts"))
          : this.regionEvent(event),
      [
        {
          next: async () => {
            const due = (await this.gitJournal).nextWake();
            return due === null ? null : { owner: "app-git", due };
          },
          drain: async () => (await this.gitJournal).alarm(),
        },
        {
          next: async () => {
            const due = await Effect.runPromise(this.testCopies.nextWake());
            return due === null ? null : { owner: "app-test-copy", due };
          },
          drain: () => Effect.runPromise(this.testCopies.expire()),
        },
      ],
    );
    this.testCopies = createCloudflareAppTestCopies(ctx, env.LOADER, {
      limits: () => this.limits,
      source: () =>
        Effect.tryPromise({
          try: async () => {
            const instance = await Effect.runPromise(this.runtime.inspect());
            if (instance?.owner.id !== this.installationId()) return null;
            const store = registryInstallations(env, this.scope());
            const installation = await store.get(instance.owner.id);
            if (
              !isCommittedInstallation(
                installation,
                { ...instance, status: "enabled" },
                this.release(instance.releaseId),
              )
            )
              return null;
            return { instance, storeGeneration: await store.generation() };
          },
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error("Copy source unavailable"),
        }),
      resolve: (releaseId) =>
        Effect.tryPromise({
          try: async () => {
            const release = this.release(releaseId);
            const backend = await this.backends(release);
            if (backend === null) throw new Error("Release has no backend");
            return {
              release,
              ...backend,
              api: backend.declaration?.api ?? null,
            };
          },
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error("Copy Release unavailable"),
        }),
      wake: (at) =>
        Effect.tryPromise({
          try: () => this.scheduleWake(at),
          catch: (cause) =>
            cause instanceof Error ? cause : new Error("Copy wake unavailable"),
        }),
    });
    // Local delivery avoids calling this Instance's own RPC stub from its alarm.
    const instances = {
      get: (instanceId: string) => this.localInstance(instanceId),
    };
    this.gitJournal = ctx.blockConcurrencyWhile(() =>
      createGitPushJournal({
        owner: ctx.storage,
        deliver: async (installationId, fact) => {
          // Side by side, so neither one's failure holds back the other; a
          // rejection retries both.
          await Promise.all([
            this.acceptedGitPush?.(installationId, fact),
            deliverGitPush(
              {
                artifacts: r2ArtifactStore(env.RELEASES),
                installations: registryInstallations(env, this.scope()),
                guestLimits: this.limits,
                instances,
              },
              installationId,
              fact,
            ),
          ]);
        },
        deliverSync: async (wake) => {
          const host = await this.backgroundHost();
          if (host === null) return "refused";
          const result = await deliverBackground({ ...host, instances }, wake);
          if (result.more) {
            const { installationId, actor, lane, originMethod, observed } =
              wake;
            await (
              await this.gitJournal
            ).armSync({
              installationId,
              actor,
              lane,
              originMethod,
              observed,
            });
          }
          return {
            status: result.status,
            receipt: { lane: wake.lane, epoch: wake.epoch },
          };
        },
        scheduleWake: (at) => this.scheduleWake(at),
      }),
    );
  }
  /** Every wake owner shares the native alarm; none may postpone another. */
  private scheduleWake(at: number): Promise<void> {
    return this.region.scheduleWake(at);
  }
  /** Open only under the existing Instance serialization and pinned tenant. */
  openTestCopy(
    authority: AppTestCopyAuthority,
    requestId: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<AppTestCopy>> {
    this.requireTenant(tenantId);
    return this.frames.exclusive(() =>
      result(this.testCopies.open(authority, requestId)),
    );
  }
  /** Observation rechecks both applied selection and current registry incarnation. */
  inspectTestCopy(
    authority: AppTestCopyAuthority,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<AppTestCopy | null>> {
    this.requireTenant(tenantId);
    return this.frames.exclusive(() =>
      result(this.testCopies.inspect(authority)),
    );
  }
  /** A delayed discard cannot target a later sibling. */
  discardTestCopy(
    authority: AppTestCopyAuthority,
    copyId: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<boolean>> {
    this.requireTenant(tenantId);
    return this.frames.exclusive(() =>
      result(this.testCopies.discard(authority, copyId)),
    );
  }
  /** Uses the ordinary invocation facade, without live bindings or host context. */
  async testCopyBackend(
    authority: AppTestCopyAuthority,
    copyId: string,
    request: Request,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<Response> {
    this.requireTenant(tenantId);
    try {
      return await this.frames.exclusive(() => {
        this.runtimeFor(limits);
        return Effect.runPromise(
          this.testCopies.fetch(authority, copyId, request),
        );
      });
    } catch (cause) {
      return instanceRefusal(instanceFailure(cause, "test_copy_fetch"));
    }
  }
  /** Declared methods share copy isolation, never a live invocation frame or binding env. */
  callTestCopy(
    authority: AppTestCopyAuthority,
    copyId: string,
    name: string,
    input: Schema.Json,
    caller: AppMethodCallContext,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<unknown>> {
    this.requireTenant(tenantId);
    return this.frames.exclusive(() => {
      this.runtimeFor(limits);
      return result(
        this.testCopies.call(authority, copyId, name, input, caller),
      );
    });
  }
  /** The deployable root's host for one pinned tenant; this plain root is the single owner key. */
  protected hostFor(scope: TenantScope): Promise<OysterHost> {
    return Promise.resolve(ownerKeyRootHost(this.env, { scope }));
  }
  /** Reconstruct current host admission for each wake; non-default tenants get no wakes. */
  protected backgroundHost(): Promise<OysterHost | null> {
    if (!Schema.is(Schema.NonEmptyString)(this.env.OYSTER_OWNER_KEY))
      return Promise.resolve(null);
    const scope = this.scope();
    if (scope.tenantId !== defaultTenant) return Promise.resolve(null);
    return Promise.resolve(this.hostFor(scope));
  }
  private localInstance(instanceId: string): InstanceHandle {
    if (instanceId !== this.ctx.id.name)
      throw new AppInstanceError("instance_identity_mismatch");
    return instanceHandle(this, this.scope(), undefined);
  }
  private async closeBackground(
    frame: InvocationFrame<OysterInvocationHost>,
  ): Promise<void> {
    const { subject } = frame.facts;
    if (
      subject.kind !== "call" ||
      subject.replay !== undefined ||
      subject.method?.effect !== "write" ||
      subject.context.backgroundLane === undefined ||
      !mayDefer(subject.context, frame.facts.ancestry) ||
      frame.host.declaration?.backend?.sync === undefined
    )
      return;
    if (
      subject.context.actor.kind !== "member" ||
      subject.context.backgroundLane !== actorLane(subject.context.actor)
    )
      throw new AppInstanceError("invalid_invocation_facts");
    await (
      await this.gitJournal
    ).armSync({
      installationId: frame.facts.selection.owner.id,
      actor: subject.context.actor,
      lane: subject.context.backgroundLane,
      originMethod: subject.method.name,
      observed: {
        authorityVersion: frame.facts.selection.authorityVersion,
        artifactDigest: frame.facts.artifactDigest,
      },
    });
  }
  private createRuntime(
    limits: GuestLimits,
    candidate?: Release,
    bootScope?: TenantScope,
    uiCheck?: "defer-first-run",
  ): AppInstance<OysterInvocationHost> {
    return createCloudflareAppInstance<
      DurableObjectClass,
      OysterInvocationHost
    >(
      this.ctx,
      this.env.LOADER,
      (releaseId, scope) =>
        Effect.tryPromise({
          try: async () => {
            if (scope.kind === "invocation") return scope.frame.host.artifact;
            const release = candidate ?? this.release(releaseId);
            if (release.releaseId !== releaseId)
              throw new AppInstanceError("instance_release_mismatch");
            const resolved = await this.backends(release);
            if (resolved === null) throw new Error("Release has no backend");
            return { release, ...resolved };
          },
          catch: (cause) =>
            cause instanceof Error ? cause : new Error("Release unavailable"),
        }),
      (frame) => this.guestEnv(frame),
      (release) =>
        uiCheck === "defer-first-run"
          ? Promise.resolve({ kind: "not_checked", code: "boot_deferred" })
          : oysterBootUi(this.env, bootScope ?? this.scope())(release),
      limits,
      undefined,
      this.guest,
      (frame, cause) => frame.host.refusal.reported(cause) !== undefined,
    );
  }
  private runtimeFor(input?: GuestLimits): AppInstance<OysterInvocationHost> {
    const limits = guestLimits(input);
    if (
      limits.cpuMs !== this.limits.cpuMs ||
      limits.subRequests !== this.limits.subRequests
    ) {
      // Supervisor/frame admission owns the permit here. The previous frame's
      // facet is already aborted before a new budget can select its runtime.
      this.runtime = this.createRuntime(limits);
      this.limits = limits;
    }
    return this.runtime;
  }
  /** The tenant this Instance's host pinned at its first apply; never its guest frame. */
  protected scope(): TenantScope {
    const row = this.ctx.storage.sql
      .exec("SELECT tenant_id, origin FROM oyster_tenant WHERE id = 1")
      .toArray()[0];
    if (row === undefined)
      throw new AppInstanceError("installation_tenant_mismatch");
    const pin = Schema.decodeUnknownSync(
      Schema.Struct({ tenant_id: tenantIdSchema, origin: Schema.String }),
    )(row);
    return tenantScope(pin.tenant_id, pin.origin);
  }

  private requireTenant(tenantId: TenantId): void {
    if (this.scope().tenantId !== tenantId)
      throw new AppInstanceError("installation_tenant_mismatch");
  }

  /** The installation this Instance serves, once an owner state named it. */
  protected installationId(): string | null {
    const row = this.ctx.storage.sql
      .exec<{ installation_id: string }>(
        "SELECT installation_id FROM oyster_owner WHERE id = 1",
      )
      .toArray()[0];
    return row?.installation_id ?? null;
  }
  /** Every binding name is the one entrypoint, routed by props; authority is checked per packet. */
  private guestEnv(frame: InvocationFrame<OysterInvocationHost>): object {
    if (frame.facts.instanceId !== this.ctx.id.name)
      throw new AppInstanceError("instance_identity_mismatch");
    return Object.fromEntries(
      Object.values(appBackendBindingKinds).map(({ name: binding }) => [
        binding,
        this.ctx.exports.OysterBinding({
          props: {
            instanceId: frame.facts.instanceId,
            binding,
            frameId: frame.frameId,
          },
        }),
      ]),
    );
  }
  /** Resolve each guest packet against its immutable frame before any host effect. */
  async bindingCall(
    raw: FrameBindingProps,
    method: string,
    input: readonly unknown[],
  ): Promise<FrameBindingReply<OysterBindingResult>> {
    let ref: string | undefined;
    const reply = await captureFrameBindingReply(() =>
      this.executeBindingCall(raw, method, input, (reference) => {
        ref = reference;
      }),
    );
    return reply.kind === "local_refusal" && ref !== undefined
      ? { ...reply, ref }
      : reply;
  }

  private async executeBindingCall(
    raw: FrameBindingProps,
    method: string,
    input: readonly unknown[],
    remember: (reference: string) => void,
  ): Promise<OysterBindingResult> {
    const props = decodeFrameBindingProps(raw);
    // The packet's own frame: a closed or foreign frame id refuses.
    const frame = this.frames.active(props.frameId);
    if (props.instanceId !== frame.facts.instanceId)
      throw new AppInstanceError("revoked");
    const started = Date.now();
    try {
      return await this.dispatchBindingCall(frame, props, method, input);
    } catch (cause) {
      if (
        cause instanceof AppInstanceError &&
        cause.code === "binding_unavailable"
      ) {
        const failure = {
          reason: "not_offered",
          where: { binding: props.binding, method, path: "" },
        } as const;
        frame.host.failure.record(failure);
        remember(frame.host.refusal.record(failure));
      }
      const failure = bindingApprovalFailure(cause, {
        appName:
          frame.host.declaration?.displayName ??
          frame.host.artifact.release.appId,
        binding: props.binding,
        method,
        methodEffect:
          frame.host.method === undefined
            ? undefined
            : frame.host.declaration?.api?.methods[frame.host.method.name]
                ?.effect,
        input,
        descriptor: this.bindings[props.binding]?.methods[method],
        grantedOperations:
          frame.facts.grants.find((grant) => grant.binding === props.binding)
            ?.operations ?? [],
        declaration: frame.host.declaration ?? emptyAppDeclaration,
      });
      if (failure !== undefined) {
        frame.host.failure.record(failure);
        remember(frame.host.refusal.record(failure));
      }
      throw cause;
    } finally {
      frame.host.bindingWaits.count += 1;
      frame.host.bindingWaits.ms += Date.now() - started;
    }
  }

  private async dispatchBindingCall(
    frame: InvocationFrame<OysterInvocationHost>,
    props: FrameBindingProps,
    method: string,
    input: readonly unknown[],
  ): Promise<OysterBindingResult> {
    assertBackgroundBinding(frame, props.binding);
    // A guest packet is its own entry: exactly one registry read re-admits it.
    const current = await this.assertCurrent(frame);
    const row = this.bindings[props.binding];
    const descriptor = row?.methods[method];
    // Operations declared by the verified Release; absent bindings grant nothing.
    const granted =
      frame.facts.grants.find((grant) => grant.binding === props.binding)
        ?.operations ?? [];
    if (granted.length === 0) throw new AppInstanceError("binding_not_granted");
    if (row === undefined || descriptor === undefined) {
      const nativeGitMethod =
        props.binding === "GIT"
          ? nativeGitMethodNameSchema.safeParse(method)
          : null;
      const required = nativeGitMethod?.success
        ? nativeGitFrameMethods[nativeGitMethod.data].requiredOperations(input)
        : [method];
      if (!required.every((operation) => granted.includes(operation)))
        throw new AppInstanceError("binding_not_granted");
      throw new AppInstanceError("binding_unavailable");
    }
    const args = descriptor.decodeArgs(input);
    const required = descriptor.requiredOperations(args);
    if (!required.every((operation) => granted.includes(operation)))
      throw new AppInstanceError("binding_not_granted");
    // The call's own target, and the Computer it acts on: a permission limited
    // to other resources does not reach either.
    const { subject } = frame.facts;
    const targets: ReturnType<typeof computerTarget>[] = [
      descriptor.requestedResource?.(args) ?? "any",
      computerTarget(
        required.flatMap(
          (operation) =>
            appBackendBindingOperation(props.binding, operation)?.requires ??
            [],
        ),
        row.computerId?.(this.#bindingContext) ??
          (subject.kind === "call" ? subject.context.computerId : null),
      ),
    ];
    for (const target of targets) {
      if (target === "any") continue;
      const selected =
        approvedBindingGrants(
          current,
          frame.host.declaration ?? emptyAppDeclaration,
          target,
        ).find((grant) => grant.binding === props.binding)?.operations ?? [];
      if (!required.every((operation) => selected.includes(operation)))
        throw new AppInstanceError("binding_not_granted");
    }
    const result = await row.dispatch(
      this.#bindingContext,
      frame,
      props,
      method,
      args,
      current,
    );
    if (this.frames.active(props.frameId) !== frame)
      throw new AppInstanceError("revoked");
    assertBackgroundBinding(frame, props.binding);
    return decodeBindingReply(
      descriptor,
      { binding: props.binding, method },
      result,
      frame.host.failure,
      { frameId: frame.frameId },
    );
  }
  /** Last provider-accepted ref recorded by this installation's journal. */
  async gitTip(
    installationId: string,
    repository: string,
    ref: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<string | null> {
    this.requireTenant(tenantId);
    if (installationId !== this.installationId())
      throw new AppInstanceError("instance_owner_mismatch");
    return (await this.gitJournal).tip(installationId, repository, ref);
  }
  /** Join accepted fact identity and Carrier delivery in one local transaction. */
  async recordGitPush(
    installationId: string,
    fact: AppGitPushFact,
    tenantId: TenantId = defaultTenant,
  ): Promise<"recorded" | "duplicate"> {
    this.requireTenant(tenantId);
    if (installationId !== this.installationId())
      throw new AppInstanceError("instance_owner_mismatch");
    return (await this.gitJournal).accept(installationId, fact);
  }
  /**
   * What the host itself does about an accepted push, apart from delivering it
   * to the App. It runs inside the retained delivery, so a failure is retried.
   */
  protected acceptedGitPush?(
    installationId: string,
    fact: AppGitPushFact,
  ): Promise<void>;
  /** Carrier owns retries, dead letters and retained delivery receipts. */
  async alarm(): Promise<void> {
    await this.region.alarm();
  }
  /** Installation changes end guest work; a Workflow cancel targets only its run. */
  async revoke(
    installationId: string,
    runId?: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<void> {
    // CAS can complete without the first apply ever arriving. An unclaimed
    // Instance cannot admit work: withFrame requires both ownership pins.
    // There is nothing to revoke, and this must not invent a tenant/receipt.
    if (
      this.installationId() === null &&
      this.ctx.storage.sql
        .exec("SELECT id FROM oyster_tenant WHERE id = 1")
        .toArray().length === 0
    )
      return;
    this.requireTenant(tenantId);
    if (installationId !== this.installationId())
      throw new AppInstanceError("instance_owner_mismatch");
    await this.frames.revoke(
      new AppInstanceError("revoked"),
      runId === undefined ? undefined : { runId },
    );
    if (runId === undefined) {
      this.region.fence("Installation changed");
      await Effect.runPromise(this.testCopies.revoke());
    }
  }
  /** One registry read re-admits a guest binding packet against its frame. */
  private async assertCurrent(
    frame: InvocationFrame<OysterInvocationHost>,
  ): Promise<Installation> {
    frame.signal.throwIfAborted();
    const selected = frame.facts.selection;
    const current = await this.env.REGISTRY.getByName(
      this.scope().durableName("registry"),
    ).get(selected.owner.id);
    frame.signal.throwIfAborted();
    if (
      current === null ||
      "kind" in current ||
      current.status !== "enabled" ||
      current.instanceId !== selected.instanceId ||
      current.authority.authorityVersion !== selected.authorityVersion ||
      current.release.releaseId !== selected.releaseId ||
      current.release.artifact.artifactDigest !==
        frame.host.artifact.release.artifact.artifactDigest
    )
      throw new AppInstanceError("revoked");
    const approved = approvedBindingGrants(
      current,
      frame.host.declaration ?? emptyAppDeclaration,
    );
    if (
      frame.facts.grants.some(
        (grant) =>
          grant.binding !== "BACKGROUND" &&
          grant.operations.some(
            (operation) =>
              approved
                .find((currentGrant) => currentGrant.binding === grant.binding)
                ?.operations.includes(operation) !== true,
          ),
      )
    )
      throw new AppInstanceError("revoked");
    return current;
  }
  private async withFrame<A>(
    raw: InvocationFacts,
    limits: GuestLimits | undefined,
    work: (
      runtime: AppInstance<OysterInvocationHost>,
      frame: InvocationFrame<OysterInvocationHost>,
    ) => Promise<A>,
    tenantId: TenantId = defaultTenant,
    methodName?: string,
  ): Promise<A> {
    const entered = Date.now();
    this.requireTenant(tenantId);
    const facts = Schema.decodeUnknownSync(invocationFactsSchema, {
      onExcessProperty: "error",
    })(raw);
    const caller = invocationCaller(facts);
    if (
      caller !== undefined &&
      (caller.scope.kind !== "standalone" ||
        caller.scope.tenant !== this.scope().tenantId)
    )
      throw new AppInstanceError("installation_tenant_mismatch");
    if (
      facts.instanceId !== this.ctx.id.name ||
      facts.selection.owner.kind !== "installation" ||
      facts.selection.owner.id !== this.installationId()
    )
      throw new AppInstanceError("instance_identity_mismatch");
    const release = this.release(facts.selection.releaseId);
    const resolved = await this.backends(release);
    const verified = Date.now();
    if (resolved?.digest !== facts.artifactDigest)
      throw new AppInstanceError("invalid_invocation_facts");
    if (
      facts.subject.kind === "call" &&
      facts.subject.method !== undefined &&
      resolved.declaration?.api?.methods[facts.subject.method.name]?.effect !==
        facts.subject.method.effect
    )
      throw new AppInstanceError("invalid_invocation_facts");
    const bindings = resolved.declaration?.backend?.bindings ?? [];
    if (
      facts.grants.some((grant) => {
        if (grant.binding === "BACKGROUND") return false;
        const declared = bindings.find(
          (binding) => binding.name === grant.binding,
        );
        return (
          declared === undefined ||
          grant.operations.some(
            (operation) => !declared.operations.includes(operation),
          )
        );
      })
    )
      throw new AppInstanceError("invalid_invocation_facts");
    let scoped = facts;
    if (methodName !== undefined) {
      const api = resolved.declaration?.api;
      if (
        facts.subject.kind !== "call" ||
        !api ||
        !Object.hasOwn(api.methods, methodName)
      )
        throw new AppInstanceError("invalid_invocation_facts");
      const method = api.methods[methodName];
      if (method === undefined)
        throw new AppInstanceError("invalid_invocation_facts");
      scoped = {
        ...facts,
        grants: [
          ...scopedBindings(
            facts.grants.filter((grant) => grant.binding !== "BACKGROUND"),
            method,
          ),
          ...facts.grants.filter((grant) => grant.binding === "BACKGROUND"),
        ],
      };
    }
    let host: OysterInvocationHost = {
      bindingWaits: { count: 0, ms: 0 },
      failure: createFrameFailureSlot(),
      refusal: createFrameRefusalSlot(),
      artifact: { release, ...resolved },
      declaration: resolved.declaration,
      origin: "unchecked",
    };
    if (methodName !== undefined)
      host = { ...host, method: Object.freeze({ name: methodName }) };
    // Facts carry the authority admitted at the request's top. The Instance
    // checks them against the owner state the host applied to it, never by
    // calling back up to the registry.
    let admitted = verified;
    let frameRef = "";
    try {
      return await this.frames.run(scoped, host, async (frame) => {
        admitted = Date.now();
        frameRef = frame.frameId;
        const value = await work(this.runtimeFor(limits), frame);
        const failure = recordedFrameFailure(host, undefined);
        // A guest may catch an access refusal and answer with a generic HTTP failure.
        if (
          value instanceof Response &&
          !value.ok &&
          (failure?.reason === "approval_required" ||
            failure?.reason === "permission_changed" ||
            failure?.reason === "read_only")
        ) {
          await value.body?.cancel();
          throw new FrameFailureError(failure, frame.frameId, {});
        }
        return value;
      });
    } catch (cause) {
      const failure = recordedFrameFailure(host, cause);
      // A typed refusal already says why; only a generic rejection takes the
      // host's own recorded reason.
      if (
        failure === undefined ||
        (cause instanceof AppInstanceError &&
          failure.reason === "binding_reply_invalid")
      )
        throw cause;
      throw new FrameFailureError(failure, frameRef, { cause });
    } finally {
      reportSlowInvocation(methodName ?? facts.subject.kind, host, {
        entered,
        verified,
        admitted,
      });
    }
  }
  private release(releaseId: string): Release {
    const row = this.ctx.storage.sql
      .exec("SELECT release FROM oyster_releases WHERE release_id=?", releaseId)
      .toArray()[0];
    if (row === undefined) throw new Error("Release unknown to this Instance");
    return Schema.decodeUnknownSync(Schema.fromJsonString(releaseSchema))(
      Schema.decodeUnknownSync(releaseRow)(row).release,
    );
  }
  private rememberRelease(release: Release): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO oyster_releases(release_id, release) VALUES(?,?) ON CONFLICT(release_id) DO NOTHING",
      release.releaseId,
      Schema.encodeUnknownSync(Schema.fromJsonString(releaseSchema))(release),
    );
  }
  /** Reuse lifecycle preflight without changing the active runtime or its budgets. */
  async prepare(
    state: OwnerState,
    release: Release,
    limits?: GuestLimits,
    tenant?: Pick<TenantScope, "tenantId" | "origin">,
    uiCheck?: "defer-first-run",
  ): Promise<
    InstanceResult<import("./boot-gate.js").UiBootCheckOutcome | null>
  > {
    let bootScope: TenantScope | undefined;
    if (tenant !== undefined) {
      bootScope = tenantScope(
        Schema.decodeUnknownSync(tenantIdSchema)(tenant.tenantId),
        tenant.origin,
      );
      const stored = this.ctx.storage.sql
        .exec("SELECT tenant_id, origin FROM oyster_tenant WHERE id = 1")
        .toArray()[0];
      if (stored !== undefined) {
        const pin = this.scope();
        if (
          pin.tenantId !== bootScope.tenantId ||
          pin.origin !== bootScope.origin
        )
          throw new AppInstanceError("installation_tenant_mismatch");
        const owner = this.installationId();
        if (owner !== null && owner !== state.owner.id)
          throw new AppInstanceError("instance_owner_mismatch");
      } else if (this.installationId() !== null) {
        throw new AppInstanceError("installation_tenant_mismatch");
      }
    }
    return result(
      this.createRuntime(
        guestLimits(limits),
        release,
        bootScope,
        uiCheck,
      ).prepare(state),
    );
  }
  /** Activate the exact committed selection under the host's tenant pin. */
  async apply(
    state: OwnerState,
    release: Release,
    limits: GuestLimits | undefined,
    tenant: Pick<TenantScope, "tenantId" | "origin">,
  ): Promise<InstanceResult<Instance>> {
    const selected = tenantScope(
      Schema.decodeUnknownSync(tenantIdSchema)(tenant.tenantId),
      tenant.origin,
    );
    const checkTenant = () => {
      const stored = this.ctx.storage.sql
        .exec("SELECT tenant_id, origin FROM oyster_tenant WHERE id = 1")
        .toArray()[0];
      if (stored === undefined) {
        if (this.installationId() !== null)
          throw new AppInstanceError("installation_tenant_mismatch");
        return;
      }
      const pin = this.scope();
      if (pin.tenantId !== selected.tenantId || pin.origin !== selected.origin)
        throw new AppInstanceError("installation_tenant_mismatch");
      const owner = this.installationId();
      if (owner !== null && owner !== state.owner.id)
        throw new AppInstanceError("instance_owner_mismatch");
    };
    const committed = async () =>
      isCommittedInstallation(
        await this.env.REGISTRY.getByName(selected.durableName("registry")).get(
          state.owner.id,
        ),
        state,
        release,
      );
    checkTenant();
    if (!(await committed())) return { ok: false, code: "stale_authority" };
    await this.frames.revoke();
    return this.frames.exclusive(
      async (): Promise<InstanceResult<Instance>> => {
        checkTenant();
        if (!(await committed())) return { ok: false, code: "stale_authority" };
        try {
          await Effect.runPromise(this.testCopies.revoke());
        } catch (cause) {
          // A stuck test copy must not block the selection that retires it:
          // it stays closing and the alarm's expiry retries the purge.
          console.error("Oyster: test copy revoke failed during activation", {
            causeClass: causeClass(cause),
          });
        }
        // These pins attest the committed owner, not successful activation.
        // Persist before boot so a failed first activation can be retried or
        // revoked/deleted without ever claiming an active lifecycle receipt.
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            "INSERT INTO oyster_tenant (id, tenant_id, origin) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING",
            selected.tenantId,
            selected.origin,
          );
          this.ctx.storage.sql.exec(
            "INSERT INTO oyster_owner (id, installation_id) VALUES (1, ?) ON CONFLICT(id) DO NOTHING",
            state.owner.id,
          );
        });
        this.rememberRelease(release);
        const before = await Effect.runPromise(this.runtime.inspect());
        const applied = await result(this.runtimeFor(limits).apply(state));
        // A new selection, authority or status closes Region sockets and drops
        // the App's wake: every reconnect re-admits. App data stays.
        if (
          !applied.ok ||
          applied.value.status !== "active" ||
          before?.authorityVersion !== applied.value.authorityVersion ||
          before.releaseId !== applied.value.releaseId
        )
          this.region.fence("Installation changed");
        if (!(await committed())) return { ok: false, code: "stale_authority" };
        return applied;
      },
    );
  }
  /**
   * The Instance's private door for an admitted Region connect: only its own
   * host reaches this stub, carrying connect facts it has just attested.
   */
  override async fetch(request: Request): Promise<Response> {
    let admitted;
    try {
      admitted = readRegionAdmission(request);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (admitted === null) return new Response(null, { status: 426 });
    const { facts, limits } = admitted;
    try {
      return await this.withFrame(
        facts,
        guestLimits(limits),
        (runtime, frame) => {
          const caller = invocationCaller(frame.facts);
          if (
            caller === undefined ||
            frame.host.artifact.backend.runtime.kind !== "region"
          )
            throw new AppInstanceError("invalid_invocation_facts");
          return this.region.connect(caller, (event) =>
            Effect.runPromise(
              runtime.region(
                frame,
                event.kind === "connect"
                  ? { kind: "connect", connection: event.connection }
                  : event,
              ),
            ),
          );
        },
        this.scope().tenantId,
      );
    } catch (error) {
      return instanceRefusal(instanceFailure(error, "instance_execution"));
    }
  }
  /** Route a hibernated Region socket's frame to the supervisor. */
  override async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (isAppRegionSocket(this.ctx, socket))
      await this.region.message(socket, message);
  }
  /** Route a hibernated Region socket's close to the supervisor, which answers it. */
  override async webSocketClose(
    socket: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    if (isAppRegionSocket(this.ctx, socket))
      await this.region.close(socket, code, reason);
  }
  /**
   * A later Region event runs under the Instance's current authority: its
   * applied, active selection and verified bytes, with no caller or grants.
   */
  private async regionEvent(
    event: Exclude<AppRegionHostEvent, { kind: "connect" }>,
  ) {
    const instance = await Effect.runPromise(this.runtime.inspect());
    if (instance?.status !== "active") throw new AppInstanceError("disabled");
    const release = this.release(instance.releaseId);
    const resolved = await this.backends(release);
    if (resolved?.backend.runtime.kind !== "region")
      throw new AppInstanceError("invalid_invocation_facts");
    const deadlineAt = Date.now() + regionEventCeilingMs;
    const selection = {
      instanceId: instance.instanceId,
      owner: instance.owner,
      appId: instance.appId,
      releaseId: instance.releaseId,
      authorityVersion: instance.authorityVersion,
    };
    return this.withFrame(
      hostInvocationFacts.fromRegion(
        {
          instanceId: instance.instanceId,
          selection,
          artifactDigest: resolved.digest,
          ancestry: [],
        },
        event.kind,
        { deadlineAt, grantExpiresAt: deadlineAt },
      ),
      undefined,
      (runtime, frame) => Effect.runPromise(runtime.region(frame, event)),
      this.scope().tenantId,
    );
  }
  /** Forward an admitted HTTP request to the App backend. */
  async backend(
    facts: InvocationFacts,
    request: Request,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<Response> {
    try {
      return await this.withFrame(
        facts,
        limits,
        (runtime, frame) => Effect.runPromise(runtime.fetch(frame, request)),
        tenantId,
      );
    } catch (error) {
      return instanceRefusal(instanceFailure(error, "instance_execution"));
    }
  }
  /** Deliver a Git push through the same selected-Instance admission as methods. */
  onGitPush(
    facts: InvocationFacts,
    fact: AppGitPushFact,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<void> {
    return this.withFrame(
      facts,
      limits,
      (runtime, frame) => Effect.runPromise(runtime.onGitPush(frame, fact)),
      tenantId,
    );
  }
  /** Ask the App's declared authorizer through the same frame-bound connection. */
  authorizeGitRepository(
    facts: InvocationFacts,
    question: GitRepositoryQuestion,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<boolean> {
    return this.withFrame(
      facts,
      limits,
      (runtime, frame) =>
        Effect.runPromise(runtime.authorizeGitRepository(frame, question)),
      tenantId,
    );
  }
  /** Ask the App to admit a whole push through an authority-bound frame. */
  authorizeGitPush(
    facts: InvocationFacts,
    question: GitPushQuestion,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<GitPushVerdict> {
    return this.withFrame(
      facts,
      limits,
      (runtime, frame) =>
        Effect.runPromise(runtime.authorizeGitPush(frame, question)),
      tenantId,
    );
  }
  /** An available lane settles a refusal under an active frame with no binding grants. */
  syncRefused(
    facts: InvocationFacts,
    refusal: BackgroundSyncRefusal,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<void> {
    return this.withFrame(
      facts,
      limits,
      (runtime, frame) =>
        Effect.runPromise(runtime.syncRefused(frame, refusal)),
      tenantId,
    );
  }
  /** Invoke a Release-declared Gill in a fresh immutable frame. */
  gill(
    facts: InvocationFacts,
    _api: AppApi,
    source: string,
    input: GillCall,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<GillReply>> {
    return result(
      Effect.tryPromise({
        try: () =>
          this.withFrame(
            facts,
            limits,
            (runtime, frame) => {
              const api = frame.host.declaration?.api;
              if (!api || api.methods[source]?.effect !== "read")
                throw new AppInstanceError("invalid_invocation_facts");
              return Effect.runPromise(runtime.gill(frame, api, source, input));
            },
            tenantId,
            source,
          ),
        catch: (cause) =>
          cause instanceof Error
            ? cause
            : new Error("Gill invocation failed", { cause }),
      }),
    );
  }
  /** Invoke one declared App method; the value is its AppMethodReply wire,
   * which the host handle decodes. */
  call(
    facts: InvocationFacts,
    _api: AppApi,
    name: string,
    input: OysterJson,
    limits?: GuestLimits,
    tenantId: TenantId = defaultTenant,
  ): Promise<InstanceResult<OysterJson>> {
    return result(
      Effect.tryPromise({
        try: () =>
          this.withFrame(
            facts,
            limits,
            (runtime, frame) => {
              const api = frame.host.declaration?.api;
              if (!api) throw new AppInstanceError("invalid_invocation_facts");
              return Effect.runPromise(runtime.call(frame, api, name, input));
            },
            tenantId,
            name,
          ),
        catch: (cause) =>
          cause instanceof Error
            ? cause
            : new Error("App invocation failed", { cause }),
      }),
    );
  }
}

/** One host-selected workspace shared by App context and capability adapters. */
export type OysterWorkspace = Readonly<{
  computerId: string;
  computerName?: string | null;
  files: FileSource;
  /** Optional host-composed previews; without it, preview requests refuse with 503. */
  imagePreview?: FilePreview;
  /** Caller-scoped Computer calls; file-only workspaces omit it. */
  computer?: OysterHost["computer"];
}>;

/** Host adapters for a standalone Oyster Worker over its own bindings. */
function registryBootCapabilities(
  env: OysterWorkerEnv,
  scope: TenantScope,
): BootCapabilityStore {
  const registry = () => env.REGISTRY.getByName(scope.durableName("registry"));
  return {
    issue: async (grant) => {
      await registry().bootCapability({ kind: "issue", grant });
    },
    resolve: async (tokenDigest, now) => {
      const result = await registry().bootCapability({
        kind: "resolve",
        tokenDigest,
        now,
      });
      if (result === undefined)
        throw new Error("Boot capability lookup returned no result");
      return result === null ? null : bootCapabilityLeaseSchema.parse(result);
    },
    revoke: async (id) => {
      await registry().bootCapability({ kind: "revoke", id });
    },
  };
}

/** Resolve a scoped boot URL through the registry-backed HTTPS asset route. */
export function serveOysterBootCapability(
  request: Request,
  env: OysterWorkerEnv,
  scope: TenantScope,
): Promise<Response | null> {
  return serveBootCapability(request, {
    configuredOrigin: scope.origin,
    bucket: env.RELEASES,
    capabilities: registryBootCapabilities(env, scope),
  });
}

/**
 * The standalone UI boot check: the Worker's own BROWSER binding opens the
 * pinned `/_boot/` page on the host-selected origin, with a capability in
 * that tenant's registry. Definitive results survive separate installations
 * and registry restarts, but never cross an origin, tenant or check version.
 * Without a BROWSER binding an unchecked UI remains not checked.
 */
function oysterBootUi(
  env: OysterWorkerEnv,
  scope: TenantScope,
): OysterHost["bootUi"] {
  const artifacts = r2ArtifactStore(env.RELEASES);
  const capabilities = registryBootCapabilities(env, scope);
  const sessions =
    env.BROWSER === undefined ? null : bindingSessions(env.BROWSER);
  const registry = () => env.REGISTRY.getByName(scope.durableName("registry"));
  return async (release, openWithinMs = BOOT_DEADLINE_MS) => {
    const key = {
      tenantId: scope.tenantId,
      origin: scope.origin,
      releaseId: release.releaseId,
      artifactDigest: release.artifact.artifactDigest,
      checkVersion: BOOT_CHECK_VERSION,
    };
    const recorded = await registry().bootUiResult({ ...key, kind: "read" });
    if (recorded !== null) return recordedBootOutcome.parse(recorded);
    const outcome = await reportBootPage({
      openWithinMs,
      origin: scope.origin,
      check:
        sessions === null
          ? null
          : async (target) => {
              const { checkBootPage } = await loadLazily(
                () => import("./browser/boot.js"),
                "Oyster's boot check",
              );
              return checkBootPage(sessions, target);
            },
      readUi: () => readBootUi(artifacts, release),
      bucket: env.RELEASES,
      capabilities,
      now: Date.now,
    });
    if (outcome.kind === "not_checked") return outcome;
    return recordedBootOutcome.parse(
      await registry().bootUiResult({ ...key, kind: "record", outcome }),
    );
  };
}

/**
 * Create an Oyster host backed by this Worker environment's registry,
 * artifacts, Instances, and boot-check service.
 */
export function oysterWorkerHost(
  env: OysterWorkerEnv,
  auth: OysterAuth,
  options: Pick<OysterHost, "guestLimits" | "appToolPolicy"> &
    Readonly<{
      workspace?: OysterWorkspace;
      scope?: TenantScope;
    }> = {},
): OysterHost {
  const scope = options.scope ?? tenantScope(defaultTenant, env.OYSTER_ORIGIN);
  const registry = () => env.REGISTRY.getByName(scope.durableName("registry"));
  const installations = registryInstallations(env, scope);
  const artifacts = r2ArtifactStore(env.RELEASES);
  const originSecret = Schema.decodeUnknownOption(Schema.NonEmptyString)(
    env.OYSTER_OWNER_KEY,
  );
  const pin = { tenantId: scope.tenantId, origin: scope.origin };
  const approvalControl = (actor: HostActor): Approvals => ({
    list: (input) => registry().approvalList(pin, actor, input),
    get: (input) => registry().approvalGet(pin, actor, input),
    answer: (input) => registry().approvalAnswer(pin, actor, input),
    setAutoApprove: (input) =>
      registry().approvalSetAutoApprove(pin, actor, input),
    getFullAccess: (input) =>
      registry().approvalGetFullAccess(pin, actor, input),
    setFullAccess: (input) =>
      registry().approvalSetFullAccess(pin, actor, input),
  });
  let host: OysterHost = {
    tenantId: scope.tenantId,
    approvals: {
      submit: async (call, signal) => {
        const cancelled = () => signal.aborted;
        if (cancelled()) return { kind: "refused", reason: "cancelled" };
        const home = registry();
        const result = home.approvalSubmit(pin, call);
        const aborted = Promise.withResolvers<undefined>();
        const onAbort = () => {
          aborted.resolve(undefined);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          if (cancelled()) onAbort();
          await Promise.race([result, aborted.promise]);
          if (cancelled()) await home.approvalCancel(pin, call);
          return await result;
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
      },
    },
    auth,
    workbench: {
      directory: () => registry().directory(),
      storage: (installationId, ownerId) => ({
        read: (key) => registry().storageRead(installationId, ownerId, key),
        write: (input) =>
          registry().storageWrite(installationId, ownerId, input),
        reset: (input) =>
          registry().storageReset(installationId, ownerId, input),
        claim: (input) =>
          registry().storageClaim(installationId, ownerId, input),
      }),
      watchStorage: (ownerId, watches) =>
        registry().storageWatch(ownerId, watches),
    },
    guestLimits: guestLimits(options.guestLimits),
    artifacts,
    // Workers and workerd keep a zone cache; a runtime without one reads R2.
    ...("caches" in globalThis && {
      uiCache: edgeVerifiedObjectCache(caches.default, scope.origin),
    }),
    bootUi: oysterBootUi(env, scope),
    ...(env.OYSTER_TRIAL_LAUNCH_ID !== undefined && {
      trialLaunchId: env.OYSTER_TRIAL_LAUNCH_ID,
    }),
    // File-only hosts may keep workspace files beside their Release artifacts.
    capabilities: [
      ...fileCapabilities(
        options.workspace?.files ??
          r2FileSource(env.RELEASES, scope.workspacePrefix),
        options.workspace?.imagePreview,
      ),
      approvalCapability(approvalControl),
    ],
    installations,
    instances: {
      get: (instanceId, limits) =>
        instanceHandle(
          env.INSTANCES.getByName(instanceId),
          scope,
          guestLimits(limits),
        ),
    },
  };
  if (originSecret._tag === "Some")
    host = {
      ...host,
      backgroundOriginKey: () => backgroundOriginKey(originSecret.value),
    };
  host = { ...host, publicOrigin: scope.origin };
  if (options.workspace !== undefined)
    host = {
      ...host,
      computerId: options.workspace.computerId,
      computerName: options.workspace.computerName ?? null,
    };
  if (options.workspace?.computer !== undefined)
    host = { ...host, computer: options.workspace.computer };
  if (options.appToolPolicy !== undefined)
    host = { ...host, appToolPolicy: options.appToolPolicy };
  return {
    ...host,
    mcp: {
      handleRequest: (request) =>
        remoteOysterMcp(env.MCP, scope).handleRequest(request),
    },
  };
}

/**
 * The non-git standalone root: the single owner key over the default tenant's
 * stores. Its HTTP Worker, MCP owner and background wakes all compose here.
 */
function ownerKeyRootHost(
  env: OysterWorkerEnv,
  options: Pick<OysterHost, "guestLimits"> &
    Readonly<{
      scope?: TenantScope;
    }>,
): OysterHost {
  const scope = options.scope ?? tenantScope(defaultTenant, env.OYSTER_ORIGIN);
  return oysterWorkerHost(
    env,
    ownerKeyAuth(
      env.OYSTER_OWNER_KEY,
      "owner",
      registryOwnerSessions(() =>
        env.REGISTRY.getByName(scope.durableName("registry")),
      ),
      scope.origin,
    ),
    options,
  );
}

/** A tenant registry's owner sessions as the `OwnerSessions` port. */
export function registryOwnerSessions(
  registry: () => Pick<
    OysterRegistry,
    | "openOwnerSession"
    | "ownerSessionOwner"
    | "revokeOwnerSession"
    | "revokeOwnerSessions"
  >,
): OwnerSessions {
  return {
    open: async (owner, digest, now) => {
      await registry().openOwnerSession(owner, digest, now);
    },
    owner: async (digest, now) =>
      await registry().ownerSessionOwner(digest, now),
    revoke: async (digest) => {
      await registry().revokeOwnerSession(digest);
    },
    revokeOwner: async (owner) => {
      await registry().revokeOwnerSessions(owner);
    },
  };
}

/** The non-git standalone root's MCP owner. */
export class OysterMcp extends createOysterMcpOwner<OysterWorkerEnv>(
  (env, scope) => ownerKeyRootHost(env, { scope }),
) {}

/** Ordinary Worker execution; REGISTRY receives references and receipts only. */
export class OysterInstallationExecutor extends installationWorkerEntrypoint<OysterWorkerEnv>(
  (env, scope) => ownerKeyRootHost(env, { scope }),
) {}

/**
 * The standalone Worker's `fetch` handler; frontend hosts are cached per env.
 * MCP transports belong to the tenant Durable Object, independent of that cache.
 */
export function createOysterWorker(
  options: Pick<OysterHost, "guestLimits"> = {},
): ExportedHandler<OysterWorkerEnv> {
  const limits = guestLimits(options.guestLimits);
  const apps = new WeakMap<OysterWorkerEnv, ReturnType<typeof createOyster>>();
  return {
    async fetch(request, env) {
      return serveRequest(async () => {
        const scope = tenantScope(defaultTenant, env.OYSTER_ORIGIN);
        const refused = await refuseOlderOysterStore(request, env, scope);
        if (refused !== null) return refused;
        const boot = await serveOysterBootCapability(request, env, scope);
        if (boot !== null) return boot;
        const { createOyster } = await loadLazily(
          () => import("./host.js"),
          "Oyster's HTTP host",
        );
        let app = apps.get(env);
        if (app === undefined) {
          app = createOyster(
            ownerKeyRootHost(env, {
              guestLimits: limits,
              scope,
            }),
          );
          apps.set(env, app);
        }
        return app.fetch(request);
      });
    },
  };
}
