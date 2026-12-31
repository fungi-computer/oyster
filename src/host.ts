import { callInputMaxBytes, type CallOrigin } from "./apps/gate.js";
import { callInputRefusal, readCallBody } from "./apps/method-input.js";
import type { TerminalRefusal } from "./terminal-access.js";
import { appBackendCallMaxBytes } from "@fungi.computer/agar/apps";
import { addressKey } from "@fungi.computer/nacre/app-directory";
import { builtInAccessOf, isStarterInstallation } from "./starter-apps.js";
import { installationDeadlineMs } from "@fungi.computer/nacre/app-permissions";
import {
  readAppMethodInput,
  AppMethodInputTooLarge,
} from "./apps/method-input.js";
import { callMemberApp, hasMemberAppCalls } from "./apps/member-call.js";
import {
  AppMethodRefused,
  repositoryScopeUnsupportedMessage,
} from "./authorization.js";
import type {
  OysterApprovalCall,
  OysterApprovalResult,
} from "./approval-home.js";
export type { OysterApprovalResult };
export type { TerminalRefusal };
import {
  parsePortPreviewPort,
  portPreviewReferrerPolicy,
  portPreviewRefusalEntry,
  type PortPreviewEntry,
} from "./port-preview-entry.js";
import { hostGateFacts, releaseCache } from "./internal/host-gate.js";
import type { WorkflowControl } from "./workflows.js";
import type { ComputerControlPort } from "./computer-control-port.js";
import {
  InstallationOperationError,
  installationCommandIds,
  installationRequestIdSchema,
  installationRecoverySelectionSchema,
  installationWaitQuerySchema,
  maxSettlementWaitMs,
  type InstallationOperations,
  type InstallationOperation,
} from "./installation-operations.js";
export type { InstallationOperations };
import {
  completedInstallationResponse,
  observeInstallation,
  InstallationObservationError,
} from "./installation-client.js";
import {
  installationRecoveryFormSchema,
  appTestCopyDiscardFormSchema,
  installationRecoveryPage,
} from "./installation-recovery-page.js";
import { sameOriginChange, sameOriginReadRequest } from "./request-origin.js";
import { originMismatchRefusal } from "./owner-sign-out.js";
import {
  appTestCopySchema,
  type AppTestCopy,
  type AppTestCopyAuthority,
} from "./app-test-copies.js";
import { bootGuardScript } from "./boot-guard.js";
import { appTestCopyPage } from "./app-test-copy-page.js";
export {
  appTestCopySchema,
  appTestCopyAuthoritySchema,
  type AppTestCopy,
  type AppTestCopyAuthority,
} from "./app-test-copies.js";

import { instanceRefusal, instanceRefusalBody } from "./instance-refusal.js";
import { appSandbox } from "./app-sandbox.js";
import type { KnapsackComputer } from "@fungi.computer/knapsack";
import {
  shellModuleAsset,
  shellModuleAssetPath,
} from "@fungi.computer/puffball/assets";
import type { TenantId, TenantPrincipal } from "./tenant.js";
import { gitRepositoryNameSchema } from "@fungi.computer/puffball/git-representation";
import {
  gillRequestSchema,
  decodeGillReply,
  decodeDeclaredGillResponse,
  gillMediaHeader,
  gillReplyForCaller,
  type GillCall,
  type GillReply,
} from "@fungi.computer/gills";
import {
  causeClass,
  failureDiagnostic,
  type CauseClass,
} from "./cause-class.js";
export type { CauseClass };
import { reportedFailure } from "./reported-failure.js";
import {
  appStorageKeyNameSchema,
  appStorageWriteSchema,
  appStorageResetSchema,
  appStorageClaimSchema,
  type AppStorageWire,
} from "@fungi.computer/agar/storage";
import type { OysterRootDirectory } from "./root-data.js";
import {
  type AppGitPushFact,
  type GitPushQuestion,
  type GitRepositoryQuestion,
  type GitPushVerdict,
  type GitWriter,
} from "@fungi.computer/agar/git";
import { guestLimits, type GuestLimits } from "./guest-policy.js";
import {
  APP_INVOCATION_CEILING_MS,
  admittedCallerFacts,
  admittedRegionConnectFacts,
  admittedMethodCallerFacts,
  methodFacts,
  invocationAuthorityOf,
  invocationCallerContext,
  invocationFacts,
  type InvocationFacts,
} from "./invocation.js";
export type { GuestLimits } from "./guest-policy.js";
import { appFacetResponse } from "./backend-request.js";
import type { Context } from "hono";
import { endTime, startTime, type TimingVariables } from "hono/timing";
import { bodyLimit } from "hono/body-limit";
import { match } from "path-to-regexp";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import { type BackgroundSyncRefusal } from "@fungi.computer/puffball/background-replay";
import {
  appRoleOfCallTarget,
  emptyAppDeclaration,
  hasPlainName,
  appDisplayName,
} from "@fungi.computer/puffball/app";
import {
  applyInstallationCommand,
  defaultAppAdds,
  carryGrant,
  installationIdSchema,
  type ApprovedGrant,
  type Installation,
  type InstallationCommand,
  type InstallationReader,
} from "@fungi.computer/nacre/app-permissions";
import {
  admits,
  scopedBindings,
  grantsFor,
  computerTarget,
} from "./apps/gate.js";
import {
  declaredOperationsOf,
  releaseUpdate,
  RunningReleaseUnavailableError,
} from "./release-update.js";
import {
  appCallTargetName,
  appPermissionPageSchema,
  oysterAppUpdatesSchema,
  permissionSaveSchema,
  updateDecisionRequestSchema,
  type ResourceOption,
} from "@fungi.computer/nacre/app-permissions";
import type { AppToolPolicy } from "./apps/tools.js";
import type { LiveOysterKey } from "./keys.js";
import {
  app as appRoute,
  apps as appsRoute,
  door,
  member,
  oysterPrincipalIsOwner,
  owner,
  publicRoute,
  authorityOf,
  reachesComputer,
  hostAuthorityPorts,
  reachesInstallation,
  routes,
  serveCapability,
  serveHost,
  type OwnerPrincipal,
  type ResponseHeaders,
  type ServedTable,
  type RouteDeclaration,
  type Routes,
} from "./authorization.js";
import {
  deriveDeclaredOperations,
  appCallOperation,
  appForkOperation,
} from "./apps/operations.js";
import {
  appMethodRefusalStatus,
  type appBackendRefusalSchema,
  type AppApprovalRequired,
  type AppFailureWhere,
  type AppMethodReply,
} from "@fungi.computer/agar/backend";
import { AppFailureCodec } from "@fungi.computer/agar/failure";
import type * as z from "zod";
import type { AppCapabilityId, HostActor } from "@fungi.computer/puffball/app";
import {
  appCallsDescriptor,
  type CapabilityDescriptor,
} from "@fungi.computer/nacre/app-permissions";
import type { Release } from "@fungi.computer/puffball";
import {
  FIRST_BROWSER_OPEN_MS,
  uiBootCheckOutcomeSchema,
  type UiBootCheckOutcome,
} from "./boot-gate.js";
import {
  AppInstanceError,
  selectionOf,
  type Instance,
  type OwnerState,
  type AppInstanceErrorCode,
} from "./index.js";
import { type InstanceId } from "@fungi.computer/nacre/app-permissions";
import {
  parseRelease,
  readCachedVerified,
  ReleaseError,
  sha256,
  storedRootPresentation,
  verifyRelease,
  type ArtifactStore,
  type VerifiedObjectCache,
  type VerifiedRelease,
} from "./release.js";
import { createGitDoor, type GitDoorTarget } from "./git.js";
import { maxMuxWatches, muxWatchSchema } from "./stream-mux-wire.js";
import { cloudflareAccessAssertionHeader } from "./tenancy/cloudflare-access.js";
import { muxStream } from "./stream-mux.js";
import { maxStorageWatches, storageWatchSchema } from "./storage-watch-wire.js";
import { getCookie } from "hono/cookie";
import { returningCookieName } from "./auth.js";
import { buildGitPassPrefix, presentedGitKey } from "./git-auth.js";
import { workflowGitPassPrefix } from "@fungi.computer/braid/runtime";
import type { AdmittedGit } from "./git-admission.js";
import {
  loadPageAssets,
  PageAssetsLoadError,
  type PageAssetLoader,
} from "./page-assets.js";
import { fungiFaviconHref } from "@fungi.computer/sigils/favicon";
import type { HostPageState } from "./host-page.js";
import { renderHostPage, serveHostPageAsset } from "./host-page-lazy.js";
import { parseAccept } from "hono/utils/accept";
import { parseArtifactRef, type AppApi } from "@fungi.computer/puffball";
import type { AppMethodCallContext } from "@fungi.computer/puffball/app";
import { isBuildJobLogRef } from "./build/job-log.js";

export {
  ReleaseError,
  defaultAssetPolicy,
  parseRelease,
  resolveBackend,
  sha256,
  verifyRelease,
  type ArtifactStore,
  type VerifiedObjectCache,
  type VerifiedRelease,
} from "./release.js";

export { oysterPrincipalId } from "./tenant.js";
import { oysterPrincipalId } from "./tenant.js";

/** The outcome of authenticating one request. */
export type OysterAuthResult =
  | Readonly<{ kind: "admitted"; principal: TenantPrincipal }>
  | Readonly<{
      kind: "refused";
      status: 401 | 403 | 404 | 429;
      retryAfter?: number;
    }>;

/** The host's sign-in: who may use this Oyster. */
export type OysterAuth = Readonly<{
  /** Resolve a retained actor through current host membership, without replaying credentials. */
  resolve: (actor: HostActor) => Promise<TenantPrincipal | null>;
  /** Authenticate one request from its headers or cookies. */
  authenticate: (request: Request) => Promise<OysterAuthResult>;
  /** Handle the browser sign-in form post; returns the response to send. */
  login?: (request: Request) => Promise<Response>;
  /** End this browser's session on the server and clear its cookie. */
  logout?: (request: Request) => Promise<Response>;
  /** End all of this owner's browser sessions and clear this browser's cookie. */
  logoutEverywhere?: (request: Request) => Promise<Response>;
}>;

/** A serializable registry commit result, including across native DO RPC. */
export type InstallationCommit =
  Readonly<{ ok: true }> | Readonly<{ ok: false; code: "stale_authority" }>;

/** Durable commits remain with the host's registry; reads are tenant-scoped. */
export type InstallationStore = InstallationReader &
  Readonly<{
    /** Absence makes installation commands unavailable, never synchronous. */
    operations?: InstallationOperations;
    /** Opaque identity of this store incarnation; replacing the store mints another. */
    generation: () => Promise<string>;
    /** Registry-backed stores retain their reset audit; other hosts have none. */
    resetAt?: () => Promise<number | null>;
    /**
     * Atomically commit one reducer-produced record only over the version it
     * was computed from (0: no record). Every writer reads, may await
     * activation, then commits here, so a concurrent commit is never undone.
     */
    compareAndPut: (
      installation: Installation,
      expectedAuthorityVersion: number,
      expectedGeneration: string,
    ) => Promise<InstallationCommit>;
  }>;

/** A JSON value crossing the method boundary. */
export type OysterJson = Schema.Json;

/** The result of one Instance operation; refusals carry Oyster's error code. */
export type InstanceResult<T> =
  | Readonly<{ ok: true; value: T }>
  | (Readonly<{ ok: false }> & InstanceFailure);

/** The refused arm of an Instance result, whichever operation settled it. */
export type InstanceFailure =
  | Readonly<{
      code: AppInstanceErrorCode;
      /** Closed host diagnostic; absent when the execution owner did not supply one. */
      causeClass?: CauseClass;
    }>
  | Readonly<{
      /** The execution itself failed; `reason` says why. */
      code: "failed";
      causeClass?: CauseClass;
      /** Why it failed: the App's own code, a host decision, or our bug. */
      reason: InstanceFailureReason;
      /** Names the one host log line for this failure; shown with causes that are our bug. */
      ref: string;
      /** For `request_too_large`: what was sent and the caller's limit. */
      size?: Readonly<{ bytes: number; limit: number }>;
      /** For `approval_required`: the App and capability the owner must approve. */
      approval?: AppApprovalRequired;
      /** The connection involved in a host-reported refusal. */
      where?: AppFailureWhere;
    }>;

/** The closed reasons a failed execution states, as App pages decode them. */
export type InstanceFailureReason = z.output<
  typeof appBackendRefusalSchema
>["reason"];

/** One running App Instance, wherever the host runs it. */
export type InstanceHandle = Readonly<{
  /** Optional native App-only siblings; absence is an honest unavailable host. */
  testCopies?: Readonly<{
    /** Open a bounded snapshot or answer its retained creation request. */
    open: (
      authority: AppTestCopyAuthority,
      requestId: string,
    ) => Promise<InstanceResult<AppTestCopy>>;
    /** Observe the current sibling under fresh source and store fences. */
    inspect: (
      authority: AppTestCopyAuthority,
    ) => Promise<InstanceResult<AppTestCopy | null>>;
    /** Retire only the named resource; delayed discard cannot target a replacement. */
    discard: (
      authority: AppTestCopyAuthority,
      copyId: string,
    ) => Promise<InstanceResult<boolean>>;
    /** Serve the copied App backend without live host bindings. */
    fetch: (
      authority: AppTestCopyAuthority,
      copyId: string,
      request: Request,
    ) => Promise<Response>;
    /** Invoke one admitted declared method with owner attribution, not live grants. */
    call: (
      authority: AppTestCopyAuthority,
      copyId: string,
      name: string,
      input: OysterJson,
      caller: AppMethodCallContext,
    ) => Promise<InstanceResult<AppMethodReply>>;
  }>;
  /** Check lifecycle and construction without activating or changing Instance state. */
  prepare: (
    state: OwnerState,
    release: Release,
    uiCheck?: "defer-first-run",
  ) => Promise<InstanceResult<UiBootCheckOutcome | null>>;
  /** Activate a complete owner state only after its registry selection commits. */
  apply: (
    state: OwnerState,
    release: Release,
  ) => Promise<InstanceResult<Instance>>;
  /** Deliver an admitted Git push under this exact Instance selection. */
  onGitPush: (facts: InvocationFacts, fact: AppGitPushFact) => Promise<void>;
  /** Deliver a lane refusal only through an active zero-grant lifecycle frame. */
  syncRefused: (
    facts: InvocationFacts,
    refusal: BackgroundSyncRefusal,
  ) => Promise<void>;
  /** Ask repository reach policy under host-admitted immutable caller facts. */
  authorizeGitRepository?: (
    facts: InvocationFacts,
    question: GitRepositoryQuestion,
  ) => Promise<boolean>;
  /** Ask whole-push policy under host-admitted immutable caller facts. */
  authorizeGitPush: (
    facts: InvocationFacts,
    question: GitPushQuestion,
  ) => Promise<GitPushVerdict>;
  /** Forward an admitted HTTP request to the backend. */
  fetch: (
    facts: InvocationFacts,
    request: Request,
    /** Named only for a signed-in member's own page; see `CallOrigin`. */
    origin?: CallOrigin,
  ) => Promise<Response>;
  /** Hand an admitted Region connect to the Instance; answers its socket upgrade. */
  regionConnect: (
    facts: InvocationFacts,
    request: Request,
  ) => Promise<Response>;
  /** Invoke a declared read Gill through the same immutable invocation frame. */
  gill: (
    facts: InvocationFacts,
    api: AppApi,
    source: string,
    input: GillCall,
  ) => Promise<InstanceResult<GillReply>>;
  /** Invoke one declared App method; an App refusal is a refused reply. */
  call: (
    facts: InvocationFacts,
    api: AppApi,
    name: string,
    input: OysterJson,
    /** Named only for a signed-in member's own page; see `CallOrigin`. */
    origin?: CallOrigin,
  ) => Promise<InstanceResult<AppMethodReply>>;
}>;

/** Finds the running Instance for an Instance ID. */
export type InstanceDirectory = Readonly<{
  /** The Instance with this ID. The adapter must enforce the supplied guest budgets. */
  get: (instanceId: InstanceId, limits?: GuestLimits) => InstanceHandle;
}>;

/** An MCP endpoint mounted at `/mcp`. */
export type OysterMcp = Readonly<{
  /** Answer one MCP HTTP request. */
  handleRequest: (request: Request) => Promise<Response>;
  /** Close an explicitly supplied process-local adapter; remote owners expose no close. */
  close?: () => Promise<void>;
}>;

/** What Oyster's git door needs from the host beyond sign-in and Instances. */
export type OysterGitHost = Readonly<{
  /** Project the authenticated host principal into the canonical writer grammar. */
  writerOf(principal: TenantPrincipal): Extract<GitWriter, { kind: "actor" }>;
  /** Admit a host-minted Workflow Git pass for exactly one repository and
   * scope, as its arming member under the Workflow's branch grant. */
  workflowPass?(
    pass: string,
    target: GitDoorTarget,
  ): Promise<Extract<GitWriter, { kind: "actor" }> | null>;
  /** Admit a host-minted build job clone pass: one repository, read only, as
   * the owner who started the build. */
  buildPass?(
    pass: string,
    target: GitDoorTarget,
  ): Promise<Extract<GitWriter, { kind: "actor" }> | null>;
  /** Construct the installation-scoped admitted store, policy and durable journal. */
  git(installation: Installation): Promise<AdmittedGit>;
}>;

/** The host's admission of one capability request: who, for which installation. */
export type CapabilityAdmission = Readonly<{
  /** The principal the host authenticated for this request. */
  principal: TenantPrincipal;
  /** The enabled installation the gate admitted for this capability. */
  installation: Installation;
  /** The installation's approved grant for this capability: its operations and selected resources. */
  grant: ApprovedGrant;
  /**
   * This installation's grant for a named call of any capability, or `null`
   * when that call would be refused. It only tells the App what to offer.
   */
  grantForCall: (
    capability: AppCapabilityId,
    call: string,
  ) => ApprovedGrant | null;
  /**
   * Whether this same request would still be admitted now: the caller still
   * authenticates as this principal and still reaches the host's Computer
   * (the `computer()` requirement every stream route declares), the
   * installation is enabled, and its grant still holds this capability.
   * Long-lived streams ask before each frame.
   */
  stillAdmitted: () => Promise<boolean>;
  /** The same check, naming why access ended; rejects when it cannot be read. */
  accessRefusal: () => Promise<TerminalRefusal | null>;
}>;

/** Capability routes read the host's admission from `c.env`; they never authenticate. */
export type CapabilityEnv = { Bindings: CapabilityAdmission };

/** An App capability adapter, with an optional narrow owner-direct table. */
export type OysterCapability = Readonly<
  CapabilityDescriptor & {
    /** The permission declared by an App Release to use this contract. */
    permission: AppCapabilityId;
    /** Declared routes relative to the descriptor's base path; each names
     * its own requirement beyond the App holding this capability. */
    routes: Routes<CapabilityEnv>;
    /** An explicit owner-only capability table, available without an App
     * installation. It must not include the App's broader transport routes. */
    ownerDirect?: Routes<OysterEnv>;
  }
>;

/** The host table's Hono env; every route receives its principal from its declared requirement. */
export type OysterEnv = { Variables: TimingVariables };

/** Everything a host supplies to run Oyster. */
export type OysterHost = Readonly<{
  /** Tenant selected by the host before admission, never by App input. */
  tenantId: TenantId;
  /** Native approval home. A host without one cannot execute App tool writes. */
  approvals?: Readonly<{
    /** Wait for a decision and return the native home's in-call result. */
    submit(
      call: OysterApprovalCall,
      signal: AbortSignal,
    ): Promise<OysterApprovalResult>;
  }>;
  /**
   * Host-bound Workflow control; absence exposes no Workflow authority.
   * @inlineType WorkflowControl
   */
  workflows?: (principal: TenantPrincipal) => Promise<WorkflowControl | null>;
  /**
   * Drop what other owners keep for an uninstalled App. It runs after the
   * uninstall commits and again on a repeated uninstall, so it is idempotent.
   */
  installationRemoved?: (installationId: string) => Promise<void>;
  /** Owner-admitted durable Computer inventory, absent on hosts without a fleet. */
  computerControl?: (principal: TenantPrincipal) => ComputerControlPort | null;
  /** Owner-direct picker facts from the host's existing resource directories. */
  permissionResources?: (
    principal: TenantPrincipal,
  ) => Promise<readonly ResourceOption[]>;
  auth: OysterAuth;
  /** Host-held sealing key for member writes; never exposed to the guest.
   * Absence refuses eligible named member writes, even when the App has no sync continuation.
   */
  backgroundOriginKey?: () => Promise<CryptoKey>;
  artifacts: ArtifactStore;
  /** Digest-keyed copies of verified UI objects; absent, every read is verified from `artifacts`. */
  uiCache?: VerifiedObjectCache;
  installations: InstallationStore;
  instances: InstanceDirectory;
  /** Report-only host UI check; backend construction remains Instance-owned and blocking. */
  bootUi: (
    release: Release,
    /** How long its browser may take to open; the check's own time follows. */
    openWithinMs?: number,
  ) => Promise<UiBootCheckOutcome>;
  /** The `oyster try` launch this host serves; only a trial host runs deferred first-run UI checks. */
  trialLaunchId?: string;
  /**
   * The configured public origin of this Oyster; a bare local host has none.
   * Set it when a proxy sits in front: a browser change is accepted only from
   * this origin or the request's own, and a proxy that rewrites the Host would
   * otherwise refuse the Oyster's own page.
   */
  publicOrigin?: string;
  /** Fixed Computer selected by the host; request input never selects it. */
  computerId?: string;
  /** The selected Computer's name from its owner; never derived from its ID. */
  computerName?: string | null;
  /** The fixed Computer's advertised calls for one admitted caller, or null
   * when the caller holds no Computer access (for a key, without its own
   * `computer.use` grant). The Computer owner accepts each call against the
   * authority the host issued.
   */
  computer?: (
    principal: TenantPrincipal,
  ) => KnapsackComputer | null | Promise<KnapsackComputer | null>;
  /** Host-attested Agent tool policy; absence grants no App tool access. A
   * key's App access is its own grants (Ear Tag), read through `keys.live`
   * and `keyAppAccess`, never this port. */
  appToolPolicy?: (
    actor: Extract<HostActor, { kind: "agent" }>,
  ) => AppToolPolicy | null | Promise<AppToolPolicy | null>;
  /** The Ear Tag-backed key store this host owns. */
  keys?: Readonly<{
    /** One key's live facts by id; `null` for an unknown, revoked, expired or suspended key. */
    live(keyId: string): Promise<LiveOysterKey | null>;
  }>;
  /** Guest CPU/subrequest budgets; defaults to 1,000 ms and 50 per invocation. */
  guestLimits?: Partial<GuestLimits>;
  /** Shared Mycelium MCP handler; it authenticates every request itself. */
  mcp?: OysterMcp;
  /** The git door for Apps that use GIT; mounted at `/git/*`. */
  git?: OysterGitHost;
  /** Further routes the host adds (keys, webhooks, builds); each declares
   * its own requirement and receives the admitted principal from it. */
  ownerRoutes?: Routes<OysterEnv>;
  /**
   * Serve the owner's confirm page for private port previews at
   * `/computers/:computerId/ports/:port`. Only the owner's own click on it
   * posts to the owner route that issues the preview; nothing submits it.
   */
  portPreviewEntry?: boolean;
  /** Adapters granted only when the Release declares them and admission passes. */
  capabilities?: readonly OysterCapability[];
  /**
   * Root-owned desktop data and per-App storage; HTTP access remains
   * owner-only. With it, the home installation's page is the trusted shell:
   * `pageScript` must render that shell in the top-level `#oyster-shell`
   * document, where it runs with this host's escalated permissions.
   */
  workbench?: Readonly<{
    /** Read the owner's live installation directory. */
    directory(): Promise<OysterRootDirectory>;
    /** Open storage after fresh installation and owner admission. */
    storage(
      installationId: string,
      ownerId: string,
    ): Pick<AppStorageWire, "read" | "write" | "reset" | "claim">;
    /**
     * Watch many declared storage keys as one stream of server-sent frames,
     * each key under fresh owner admission; cancelling it releases them all.
     */
    watchStorage(
      ownerId: string,
      watches: readonly (readonly [string, string])[],
    ): Promise<ReadableStream<Uint8Array>>;
  }>;
  /** Root-selected home installation; the core never imports a specific home App. */
  homeInstallationId?: string;
  /** Browser composition supplied by a deployable host; defaults to Oyster shell. */
  pageScript?: string;
  /**
   * Host page-source acquisition; defaults to the generated Oyster assets.
   * @inlineType PageAssetLoader
   */
  pageAssets?: PageAssetLoader;
  /** Page title shown in the shell. */
  title?: string;
}>;

const installRequestSchema = Schema.Struct({
  firstRunUiCheck: Schema.optional(Schema.Boolean),
  defaultApp: Schema.optional(Schema.Boolean),
  addBack: Schema.optional(Schema.Literal(true)),
  release: Schema.Unknown,
  installationId: Schema.optional(
    Schema.String.pipe(
      Schema.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/)),
    ),
  ),
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function refusal(status: number, error: string, retryAfter?: number): Response {
  const init: ResponseInit = { status };
  if (retryAfter !== undefined)
    init.headers = { "Retry-After": String(retryAfter) };
  return Response.json(
    error === "repository_scope_unsupported"
      ? { error, message: repositoryScopeUnsupportedMessage }
      : { error },
    init,
  );
}

function installationOperationRefusal(
  cause: InstallationOperationError,
): Response {
  return cause.code === "stored_operation_invalid"
    ? Response.json(
        { error: cause.code, message: cause.message },
        { status: 409 },
      )
    : refusal(cause.code === "unavailable" ? 503 : 409, cause.code);
}

/** Preserve a thrown check's cause, with redaction owned by Veil and the outcome codec. */
async function failedUiCheck(cause: unknown): Promise<UiBootCheckOutcome> {
  let detail = "the browser check stopped unexpectedly";
  if (cause instanceof Error) {
    try {
      const { loadPatternRedactor } =
        await import("@fungi.computer/veil/redaction");
      detail =
        (await loadPatternRedactor()).redact(cause.message).text || detail;
    } catch {
      return {
        kind: "failed",
        code: "ui_check_failed",
        cause: "the check failed before its cause could be safely read",
      };
    }
  }
  const parsed = uiBootCheckOutcomeSchema.safeParse({
    kind: "failed",
    code: "ui_check_failed",
    cause: detail,
  });
  return parsed.success
    ? parsed.data
    : {
        kind: "failed",
        code: "ui_check_failed",
        cause: "the browser check stopped unexpectedly",
      };
}

/** An App page reads a refused method call's closed reason, never a bare code. */
function methodRefusal(reason: "invalid_argument" | "not_offered"): Response {
  return AppFailureCodec.toResponse({ reason, retryable: false });
}

/**
 * An Instance's refusal of a method call, Gill read or test copy states the
 * reason its code already names; a code that is our own bug is reported once
 * under a ref.
 */
function statedInstanceRefusal(failure: InstanceFailure): Response {
  if (failure.code === "failed") return instanceRefusal(failure);
  const refused = new AppInstanceError(failure.code);
  const { reason } = refused;
  if (reason === "internal" || reason === "binding_reply_invalid")
    return instanceRefusal(
      reportedFailure("internal", refused, "app.instance", {
        subject: "AppInstance refusal",
      }),
    );
  return AppFailureCodec.toResponse({
    reason,
    retryable: reason === "unavailable" || reason === "capacity",
  });
}

/** A backend request's body, or the refusal of one over the caller's limit. */
async function readBackendBody(
  request: Request,
  origin?: CallOrigin,
): Promise<Uint8Array<ArrayBuffer> | Response> {
  try {
    return await readCallBody(request, callInputMaxBytes(origin));
  } catch (error) {
    if (error instanceof AppMethodInputTooLarge) return callInputRefusal(error);
    throw error;
  }
}

/** A refusal no cache may keep: its answer depends on current authority. */
function noStoreRefusal(status: number, error: string): Response {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** An App's typed refusal keeps its code and caller-facing message. */
function methodResponse(reply: AppMethodReply): Response {
  return reply.kind === "ok"
    ? Response.json(reply.value, { headers: { "cache-control": "no-store" } })
    : Response.json(
        { error: reply.code, message: reply.message },
        {
          status: appMethodRefusalStatus[reply.code],
          headers: { "cache-control": "no-store" },
        },
      );
}

/**
 * Admit the retained command shared by POST and PUT selection. Only POST's
 * explicit install-or-remint intent
 * may choose a fresh id for a tombstone; ordinary selection keeps the retired
 * id unavailable. App-mediated build selection stays refused until it has
 * designated install authority.
 */
async function admitInstallation(
  host: OysterHost,
  installationId: string,
  release: Release,
  principal: TenantPrincipal,
  intent: "install-or-select" | "install-or-remint" | "create-only",
  origin: "owner-direct" | "workflow" | "app",
  requestId: string = installationCommandIds.request.generate(),
  asked: Readonly<{
    firstRunUiCheck?: boolean | undefined;
    defaultApp?: boolean | undefined;
    addBack?: true | undefined;
  }> = {},
): Promise<Response | InstallationOperation> {
  // App-mediated installation has no owner-confirmation flow here, so refuse
  // it. A member's owner role is not delegated App install authority.
  if (origin !== "owner-direct" && origin !== "workflow")
    return refusal(403, "install_authority_unavailable");
  if (!oysterPrincipalIsOwner(principal)) return refusal(403, "Owner only");
  if (!installationIdSchema.safeParse(installationId).success)
    return refusal(400, "Invalid installation id");
  if (!installationRequestIdSchema.safeParse(requestId).success)
    return refusal(400, "Invalid installation request identity");
  const operations = host.installations.operations;
  if (operations === undefined)
    return refusal(503, "Installation commands unavailable");
  try {
    return await operations.admit({
      requestId,
      installationId,
      release,
      actor: principal.actor,
      intent,
      origin,
      ...(asked.firstRunUiCheck === true && { firstRunUiCheck: true }),
      ...(asked.defaultApp === true && { defaultApp: true }),
      ...(asked.addBack === true && { addBack: true }),
    });
  } catch (cause) {
    if (cause instanceof InstallationOperationError)
      return installationOperationRefusal(cause);
    throw cause;
  }
}

/** Completed selection, without re-deriving or executing outside Watchdog. */
export async function installOrSelect(
  host: OysterHost,
  installationId: string,
  release: Release,
  principal: TenantPrincipal,
  intent: "install-or-select" | "install-or-remint" | "create-only",
  origin: "owner-direct" | "workflow" | "app",
  requestId: string = installationCommandIds.request.generate(),
  signal: AbortSignal = new AbortController().signal,
): Promise<Response> {
  const admitted = await admitInstallation(
    host,
    installationId,
    release,
    principal,
    intent,
    origin,
    requestId,
  );
  return admitted instanceof Response
    ? admitted
    : settledInstallation(host, admitted, signal);
}

/** Wait for the owner to settle one admitted command and answer with its outcome. */
async function settledInstallation(
  host: OysterHost,
  admitted: InstallationOperation,
  signal: AbortSignal,
): Promise<Response> {
  const { requestId, requestedInstallationId: installationId } = admitted;
  const operations = host.installations.operations;
  if (operations === undefined)
    return refusal(503, "Installation commands unavailable");
  try {
    return completedInstallationResponse(
      await observeInstallation({
        requestId,
        initial: admitted,
        read: () =>
          operations.awaitSettled(
            requestId,
            installationId,
            maxSettlementWaitMs,
          ),
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(installationDeadlineMs + 5_000),
        ]),
      }),
    );
  } catch (cause) {
    if (
      cause instanceof InstallationObservationError &&
      cause.cause instanceof InstallationOperationError
    )
      return installationOperationRefusal(cause.cause);
    if (cause instanceof InstallationObservationError)
      return Response.json(
        {
          error: "installation_observation_failed",
          message: `Oyster could not read the update result: ${cause.cause instanceof Error && cause.cause.name === "TimeoutError" ? "the owner did not answer before the two-minute deadline" : "the connection to the installation owner failed"}. Retry to check the selected version. Reference ${requestId}.`,
          requestId,
        },
        { status: 503 },
      );
    throw cause;
  }
}

/** The tab icon of every Oyster page a person opens at the top level. */
const tabIcon = `<link rel="icon" type="image/svg+xml" href="${fungiFaviconHref}">`;

/** One host's declared routes and the one way to serve them. */
export type OysterRouteTable = Readonly<{
  /** Every route this host serves, each with its declared requirement. */
  declarations: () => readonly RouteDeclaration[];
  /** Serve the table; only declared routes answer. */
  serve: () => ServedTable<OysterEnv>;
}>;

/**
 * Create the Oyster App server: a served route table that installs App Releases, serves
 * their UI, forwards their backend requests and methods to their Instances,
 * and mounts the host's MCP endpoint. The host's adapters decide where state
 * lives and who may sign in.
 */
export function createOyster(host: OysterHost): ServedTable<OysterEnv> {
  return oysterRouteTable(host).serve();
}

/**
 * The Oyster host's declared route table: every route names its requirement
 * (`authorization.ts`), so an undeclared route is never served.
 */
export function oysterRouteTable(host: OysterHost): OysterRouteTable {
  const limits = guestLimits(host.guestLimits);
  const table = routes<OysterEnv>();
  // One authentication per request, shared by its requirement and its door.
  const authentications = new WeakMap<Request, Promise<OysterAuthResult>>();
  const authenticate = (request: Request) => {
    let result = authentications.get(request);
    if (result === undefined) {
      result = host.auth.authenticate(request);
      authentications.set(request, result);
    }
    return result;
  };
  const ports = hostAuthorityPorts(host);
  const releaseOf = releaseCache(host.artifacts);
  const operationDescriptors = host.capabilities ?? [];
  const gateFacts = (
    installation: Installation,
    release: VerifiedRelease,
    principal: TenantPrincipal,
  ) => hostGateFacts(host, installation, release, principal);
  const effectiveShellInstallationId = async () => {
    const directory = await host.workbench?.directory();
    const surfaceId = directory?.roles.shell?.surfaceId;
    return (
      directory?.apps.find((app) => app.surfaceId === surfaceId)
        ?.installationId ?? null
    );
  };
  /** Why an App that this Oyster can't do without stays; null for any other. */
  const removalRefusal = async (installationId: string) => {
    const directory = await host.workbench?.directory();
    const holds = (surfaceId: string | null | undefined) =>
      directory?.apps.some(
        (app) =>
          app.surfaceId === surfaceId && app.installationId === installationId,
      ) === true;
    if (holds(directory?.roles.shell?.surfaceId))
      return "This App is your desktop. Choose another desktop first.";
    // Its page is the only place that adds a removed App back.
    return holds(directory?.roles.settings?.surfaceId)
      ? "This App shows your Oyster's settings, so it can't be removed."
      : null;
  };
  // Current approval for the home shell's code, read on every entry request.
  const shellApproved = async (
    installation: Installation,
    release: VerifiedRelease,
  ) => {
    const declaration = release.declaration ?? emptyAppDeclaration;
    return (
      grantsFor(
        {
          status: installation.status,
          authority: installation.authority,
          artifactDigest: installation.release.artifact.artifactDigest,
        },
        declaration,
        await deriveDeclaredOperations(
          installation.release,
          declaration,
          operationDescriptors,
        ),
        "team.shell",
      ) !== null
    );
  };
  const reduceInstallation = async (
    current: Installation | null,
    command: InstallationCommand,
    release: VerifiedRelease,
    principal: TenantPrincipal,
    identity: Pick<Installation, "installationId" | "instanceId">,
  ) => {
    const context = invocationCallerContext(
      principal,
      host.computerId ?? null,
      host.tenantId,
    );
    const declaration = release.declaration ?? emptyAppDeclaration;
    return applyInstallationCommand(current, command, {
      by: context.actor,
      role: context.role ?? null,
      expectedVersion: current?.authority.authorityVersion ?? null,
      declaration,
      declaredOperations: await deriveDeclaredOperations(
        release.release,
        declaration,
        operationDescriptors,
      ),
      now: Date.now(),
      builtInAccess: builtInAccessOf(host, {
        installationId: identity.installationId,
        appId: release.release.appId,
      }),
      // Only the owner's own save changes grants here.
      byHand: command.kind === "change-grants",
      identity,
    });
  };

  /**
   * The update waiting on one installation, as the owner reads it. One that
   * cannot be read now offers nothing: it never hides the App's permissions,
   * which the owner must always be able to take away, nor another App's update.
   */
  const heldUpdateOf = async (current: Installation) => {
    try {
      const held = await host.installations.operations?.heldUpdate(
        current.installationId,
      );
      if (held == null) return { kind: "none" as const };
      const { release, state } = held;
      const { view } = await releaseUpdate(
        host,
        current,
        { releaseId: release.releaseId, state },
        await declaredOperationsOf(host, release),
      );
      return { kind: "held" as const, release, view };
    } catch (cause) {
      const failure = reportedFailure("internal", cause, "held_update_read", {
        subject: "Waiting App update unavailable",
      });
      return {
        kind: "unreadable" as const,
        message: `Oyster could not read the waiting update: internal error, ref ${failure.ref}. Retry to read it again.`,
      };
    }
  };

  /** What the owner calls an App: its own name, or its id when that is unreadable. */
  const nameOf = async ({ installationId, release }: Installation) => {
    try {
      const { displayName } = await storedRootPresentation(
        host.artifacts,
        release,
      );
      return displayName ?? installationId;
    } catch (cause) {
      console.error("App name unavailable", {
        installationId,
        ...failureDiagnostic(cause),
      });
      return installationId;
    }
  };

  const title = host.title ?? "Oyster";
  const asset = async (name: string, contentType: string, source: string) => ({
    path: `/_oyster/assets/${(await sha256(new TextEncoder().encode(source))).slice(7)}/${name}`,
    contentType,
    source,
  });
  const prepareAssets = async () => {
    const {
      pageScript,
      grantConsentScript,
      fontStyles,
      loginFontStyles,
      shellStyles,
    } = await (host.pageAssets ?? loadPageAssets)();
    return Promise.all([
      asset(
        "page.js",
        "text/javascript; charset=utf-8",
        host.pageScript ?? pageScript,
      ),
      asset(
        "grant-consent.js",
        "text/javascript; charset=utf-8",
        grantConsentScript,
      ),
      asset("boot-guard.js", "text/javascript; charset=utf-8", bootGuardScript),
      asset("fonts.css", "text/css; charset=utf-8", fontStyles),
      asset("login-fonts.css", "text/css; charset=utf-8", loginFontStyles),
      asset("styles.css", "text/css; charset=utf-8", shellStyles),
    ]).then(([page, grantConsent, bootGuard, fonts, loginFonts, styles]) => ({
      page,
      bootGuard,
      grantConsent,
      fonts,
      loginFonts,
      styles,
    }));
  };
  let preparedAssets: ReturnType<typeof prepareAssets> | undefined;
  const assets = () =>
    (preparedAssets ??= prepareAssets().catch((cause: unknown) => {
      preparedAssets = undefined;
      throw cause instanceof PageAssetsLoadError
        ? cause
        : new PageAssetsLoadError(cause);
    }));

  // An Oyster is a private instance, never a search result: every response
  // says so, and robots.txt is public so crawlers read the rule rather than a
  // 401 (which Google treats as "crawl everything").
  const noIndex: ResponseHeaders = () => ({
    "X-Robots-Tag": "noindex, nofollow",
  });
  // An App's tab is an ordinary tab outside its sandbox. Without this a site
  // the App opens reaches the page that mounts the App through `opener.top` and
  // can replace it (Firefox allows that after one click). App documents are not
  // the host's pages; their CSP sandbox governs them.
  const standsAlone: ResponseHeaders = ({ headers }) =>
    headers.get("Content-Type")?.startsWith("text/html") === true &&
    !/(?:^|;)\s*sandbox\b/u.test(headers.get("Content-Security-Policy") ?? "")
      ? { "Cross-Origin-Opener-Policy": "same-origin" }
      : null;
  table.get(
    "/robots.txt",
    publicRoute("the crawl rule for a private instance"),
    () =>
      new Response("User-agent: *\nDisallow: /\n", {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      }),
  );
  // The home page imports this host-owned entry, never the Release module's
  // own URL: released Oyster 0.2.0 served that URL immutable, so a browser may
  // hold a copy it would import without a request. The entry is never cached
  // and rechecks current approval before it names the module.
  table.get(
    `/ui-entry/:installationId/:releaseId${shellModuleAssetPath}`,
    publicRoute("never cached; rechecks the shell's approval before naming it"),
    async (context) => {
      const installation = await host.installations.get(
        context.req.param("installationId"),
      );
      if (
        installation?.status !== "enabled" ||
        installation.release.releaseId !== context.req.param("releaseId")
      )
        return noStoreRefusal(404, "Not found");
      const release = await releaseOf(installation.release);
      if (
        release.ui?.kind !== "assets" ||
        shellModuleAsset(release.ui.build) === undefined
      )
        return noStoreRefusal(404, "Not found");
      if (!(await shellApproved(installation, release)))
        return noStoreRefusal(403, "not_approved");
      const module = `/ui/${installation.installationId}/${installation.release.releaseId}${shellModuleAssetPath}`;
      return new Response(`export * from ${JSON.stringify(module)};\n`, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    },
  );

  // App UI: digest-pinned, sandboxed, and readable without a session because
  // the opaque-origin frame cannot carry one.
  table.get(
    "/ui/:installationId/:releaseId/*",
    publicRoute("digest-pinned App bytes for an opaque-origin frame"),
    async (context) => {
      startTime(context, "registry");
      const installation = await host.installations.get(
        context.req.param("installationId"),
      );
      endTime(context, "registry");
      if (
        installation?.status !== "enabled" ||
        installation.release.releaseId !== context.req.param("releaseId")
      )
        return refusal(404, "Not found");
      const release = await releaseOf(installation.release);
      const prefix = `/ui/${installation.installationId}/${installation.release.releaseId}`;
      const path =
        new URL(context.req.url).pathname.slice(prefix.length) || "/";
      const origin = new URL(context.req.url).origin;
      if (release.ui === null) return refusal(404, "This App has no UI");
      if (release.ui.kind === "html") {
        if (path !== "/") return refusal(404, "Not found");
        const body = await readCachedVerified(
          host.artifacts,
          host.uiCache,
          release.ui.artifactRef,
          release.ui.digest,
        );
        return new Response(body, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob:; font-src data:; connect-src 'none'; frame-src 'none'; frame-ancestors ${origin}; base-uri 'none'; form-action 'none'; sandbox ${appSandbox}`,
            "X-Content-Type-Options": "nosniff",
            // Digest-pinned like an assets UI's index.html: the frame's
            // authority is its host connection, never these bytes.
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        });
      }
      const wanted = path === "/" ? "/index.html" : path;
      const asset = release.ui.build.assets.find(
        (item) => item.path === wanted,
      );
      if (asset === undefined) return refusal(404, "Not found");
      // The Release's shell module is read only through the host's entry, but
      // keeps the same per-request check; other UI assets stay digest-cacheable.
      const shellEntry = wanted === shellModuleAssetPath;
      if (shellEntry && !(await shellApproved(installation, release)))
        return noStoreRefusal(403, "not_approved");
      const body = await readCachedVerified(
        host.artifacts,
        host.uiCache,
        asset.artifactRef,
        asset.digest,
      );
      const scope = `${origin}${prefix}/`;
      return new Response(body, {
        headers: {
          "Content-Type": asset.contentType,
          "Content-Security-Policy": `default-src 'none'; script-src ${scope} 'wasm-unsafe-eval'; style-src ${scope} 'unsafe-inline'; img-src ${scope} blob: data:; media-src blob:; font-src ${scope} data:; connect-src data: ${scope}; worker-src blob:; frame-src 'none'; frame-ancestors ${origin}; base-uri 'none'; form-action 'none'; sandbox ${appSandbox}`,
          "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": shellEntry
            ? "no-store"
            : "public, max-age=31536000, immutable",
        },
      });
    },
  );

  table.get(
    "/_oyster/assets/*",
    publicRoute("content-addressed host page assets"),
    async (context) => {
      const wanted = new URL(context.req.url).pathname;
      const found = Object.values(await assets()).find(
        ({ path }) => path === wanted,
      );
      if (found === undefined) return refusal(404, "Not found");
      return new Response(found.source, {
        headers: {
          "Content-Type": found.contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  );

  const page = async (
    state: HostPageState,
    options: Omit<
      Parameters<typeof renderHostPage>[0],
      "state" | "title" | "stylesheets"
    > = {},
  ) => {
    const { loginFonts, styles } = await assets();
    return renderHostPage({
      state,
      title,
      stylesheets: [styles.path, loginFonts.path],
      canSignOutEverywhere: host.auth.logoutEverywhere !== undefined,
      ...options,
    });
  };
  const previewHeaders = {
    "Cache-Control": "no-store",
    "Referrer-Policy": portPreviewReferrerPolicy,
    "Cross-Origin-Opener-Policy": "same-origin",
    // Chromium applies form-action to the POST redirect too.
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
  };
  const namedPreviewEntry = async (
    request: Pick<Request, "url" | "method" | "headers">,
    entry: PortPreviewEntry,
  ) => {
    const caller = await authenticate(
      request instanceof Request
        ? request
        : new Request(request.url, {
            method: request.method,
            headers: request.headers,
          }),
    );
    return caller.kind === "admitted" &&
      oysterPrincipalIsOwner(caller.principal) &&
      host.computerId === entry.computerId &&
      host.computerName != null
      ? { ...entry, computerName: host.computerName }
      : entry;
  };
  const previewPage = async (entry: PortPreviewEntry, status = 200) => {
    const response = await page("open-preview", {
      previewEntry: entry,
      status,
    });
    for (const [name, value] of Object.entries(previewHeaders))
      response.headers.set(name, value);
    return response;
  };
  table.get(
    "/_oyster/host-assets/*",
    publicRoute("content-addressed host illustrations and layout"),
    (context) => serveHostPageAsset(new URL(context.req.url).pathname),
  );
  table.get("/login", publicRoute("the sign-in form"), (context) =>
    page("login", {
      returning: getCookie(context, returningCookieName) === "1",
      usedLink: context.req.query("link") === "used",
    }),
  );
  if (host.portPreviewEntry === true)
    table.get(
      "/computers/:computerId/ports/:port",
      publicRoute(
        "the owner's preview confirm page; only their own click posts to the owner route",
      ),
      async (context) => {
        // Anonymous visitors see route text only; the host adds its selected
        // Computer’s name only after authenticating its owner.
        const computerId = context.req.param("computerId");
        const portParam = context.req.param("port");
        const port = parsePortPreviewPort(portParam);
        if (port === undefined) return context.body(null, 404);
        const entry = await namedPreviewEntry(context.req.raw, {
          action: context.req.path,
          port,
          computerId,
        });
        return parseAccept(context.req.header("Accept") ?? "")[0]?.type ===
          "application/json"
          ? context.json(entry, 200, previewHeaders)
          : previewPage(entry);
      },
    );
  table.get(
    "/login/key-help",
    publicRoute("owner key recovery instructions, without a reset"),
    () => page("key-help"),
  );
  table.post(
    "/login",
    door("the host's own sign-in checks the posted key"),
    (context) =>
      host.auth.login === undefined
        ? refusal(404, "Sign-in is not available")
        : host.auth.login(context.req.raw),
  );
  table.post(
    "/logout",
    door("the host's own sign-out revokes the presented session"),
    (context) =>
      host.auth.logout === undefined
        ? refusal(404, "Sign-out is not available")
        : host.auth.logout(context.req.raw),
  );
  table.post("/logout/everywhere", owner("direct"), (context) =>
    host.auth.logoutEverywhere === undefined
      ? refusal(404, "Sign-out everywhere is not available")
      : host.auth.logoutEverywhere(context.req.raw),
  );

  if (host.mcp !== undefined) {
    const mcp = host.mcp;
    table.all(
      "/mcp",
      door("MCP authenticates every request; tools read this module's reach"),
      (context) => mcp.handleRequest(context.req.raw),
    );
  }

  if (host.git !== undefined) {
    const git = host.git;
    const gitDoor = createGitDoor({
      authenticate: async (request, target) => {
        // A Workflow Git pass header is admitted only by the pass port,
        // never as a session or key.
        const presented = presentedGitKey(request);
        if (
          presented.kind === "key" &&
          presented.value.startsWith(workflowGitPassPrefix)
        )
          return git.workflowPass === undefined
            ? null
            : git.workflowPass(presented.value, target);
        // A build clone pass likewise reaches only the build pass port.
        if (
          presented.kind === "key" &&
          presented.value.startsWith(buildGitPassPrefix)
        )
          return git.buildPass === undefined
            ? null
            : git.buildPass(presented.value, target);
        // A signed-in key reaches only the installations its grants
        // name: clone needs App read, push App use. Otherwise the door
        // refuses it.
        const result = await authenticate(request);
        if (result.kind !== "admitted") return null;
        const installation = await host.installations.get(
          target.installationId,
        );
        return installation !== null &&
          (await reachesInstallation(
            await authorityOf(result.principal, ports),
            installation,
            target.scope === "write" ? "use" : "read",
            ports,
          ))
          ? git.writerOf(result.principal)
          : null;
      },
      git: async (installationId) => {
        const installation = await host.installations.get(installationId);
        if (installation?.status !== "enabled") return null;
        return git.git(installation);
      },
    });
    table.all(
      "/git/*",
      door("Git passes and keys; a key's reach is checked per installation"),
      (context) => {
        // Before any credential is read: a browser resends a remembered Basic
        // login (and the session cookie) on requests another page starts, so
        // another page is refused whatever it carries. Reads too: their 401
        // would let that page make the browser ask for the owner's key. The git
        // command line sends neither Origin nor Sec-Fetch-Site and is unaffected.
        if (!sameOriginChange(context.req.raw, host.publicOrigin))
          return Response.json(originMismatchRefusal, {
            status: 403,
            headers: { "Cache-Control": "no-store" },
          });
        return gitDoor.fetch(context.req.raw);
      },
    );
  }
  const capabilityRoutes = (host.capabilities ?? []).flatMap((capability) =>
    Object.entries(capability.methods).map(([name, method]) => ({
      capability,
      operation: `route:${capability.id}:${name}`,
      method: method.method,
      kind: method.kind,
      matches: match(`${capability.base}${method.path}`, {
        end: method.kind !== "transport",
        sensitive: true,
        decode: false,
      }),
    })),
  );
  // Each capability's own declared table, served once; it reads the
  // dispatcher's admission from its env and never authenticates again.
  const capabilityTables = new Map<
    Routes<CapabilityEnv>,
    ServedTable<CapabilityEnv>
  >();
  const capabilityTable = (capability: OysterCapability) => {
    let served = capabilityTables.get(capability.routes);
    if (served === undefined) {
      served = serveCapability(capability.routes, ports);
      capabilityTables.set(capability.routes, served);
    }
    return served;
  };
  // Each declared capability path is a route: the App must hold that
  // capability for the call, then the capability's own route decides the
  // resource (an Agent, the Computer) under the same principal.
  const dispatchCapability = async (
    context: Context<OysterEnv>,
    principal: TenantPrincipal,
  ) => {
    const url = new URL(context.req.url);
    // A send/manage transport also matches GET requests. The Agent's model
    // catalog is an agent.read projection, not a write-capability side door.
    const agentModelRead =
      context.req.method === "GET" &&
      /^\/agents\/[^/]+\/models$/u.test(url.pathname);
    // The decoded path, as the capability's own table will read it: an encoded
    // letter must not hide which call this is.
    const matching = capabilityRoutes.filter(
      (route) =>
        (route.method === "ANY" || route.method === context.req.method) &&
        route.matches(context.req.path),
    );
    // A transport matches everything under its prefix. A path that some
    // capability declares as its own call is that capability's alone, so an
    // App's transport never carries it to the owner's route.
    const declared = matching.filter(({ kind }) => kind !== "transport");
    const candidates = declared.length > 0 ? declared : matching;
    if (candidates.length === 0) return refusal(404, "Not found");
    const browserTransport =
      context.req.header("Upgrade")?.toLowerCase() === "websocket" &&
      context.req.header("Origin") === url.origin &&
      candidates.some((route) => route.kind === "transport");
    const installationId =
      context.req.header("X-Oyster-Installation") ??
      (browserTransport ? url.searchParams.get("oysterInstallation") : null);
    // A direct owner capability is a separate, narrow table. Never lend an
    // owner's role to the ordinary App table or skip an App's installation gate.
    if (installationId === null) {
      const direct = candidates.find(
        ({ capability }) => capability.ownerDirect,
      );
      if (direct?.capability.ownerDirect !== undefined) {
        url.pathname = "/" + url.pathname.slice(direct.capability.base.length);
        return serveHost(
          direct.capability.ownerDirect,
          () => Promise.resolve({ kind: "admitted", principal }),
          ports,
        ).fetch(new Request(url, context.req.raw));
      }
    }
    const installation =
      installationId === null
        ? null
        : await host.installations.get(installationId);
    if (installation?.status !== "enabled")
      return refusal(403, "Capability permission denied");
    const facts = await gateFacts(
      installation,
      await releaseOf(installation.release),
      principal,
    );
    // What this request does to the App; every later check asks for the same.
    const effect =
      (context.req.method === "GET" || context.req.method === "HEAD") &&
      context.req.header("Upgrade")?.toLowerCase() !== "websocket"
        ? "read"
        : "write";
    for (const { capability, operation } of candidates) {
      if (agentModelRead && capability.id !== "agent.read") continue;
      if (
        admits(facts, {
          kind: "capability-route",
          capability: capability.permission,
          operation,
          effect,
        }).kind === "refused"
      )
        continue;
      // The route names its exact resource; the table decides it within this
      // grant's selection, never the principal's wider reach alone.
      const target = computerTarget([capability.permission], ports.computerId);
      const grant = grantsFor(
        facts.installation,
        facts.declaration,
        facts.declaredOperations,
        capability.permission,
        target,
      );
      if (grant === null) continue;
      url.pathname = `/${url.pathname.slice(capability.base.length)}`;
      const request = context.req.raw;
      const ended =
        principal.actor.kind === "team-key" ? "key_revoked" : "signed_out";
      const check = async (): Promise<
        TerminalRefusal | "rate_limited" | null
      > => {
        const caller = await authenticate(
          new Request(request.url, { headers: request.headers }),
        );
        if (caller.kind === "refused" && caller.status === 429)
          return "rate_limited";
        if (
          caller.kind !== "admitted" ||
          oysterPrincipalId(caller.principal) !== oysterPrincipalId(principal)
        )
          return ended;
        // The only streams are the Computer's, so a key that no longer
        // reaches it (computer.use removed or narrowed) is refused too.
        if (
          !reachesComputer(
            await authorityOf(caller.principal, ports),
            ports.computerId ?? null,
          )
        )
          return "key_scope";
        const current = await host.installations.get(
          installation.installationId,
        );
        if (current?.status !== "enabled") return "app_access";
        const now = await gateFacts(
          current,
          await releaseOf(current.release),
          caller.principal,
        );
        if (
          admits(now, {
            kind: "capability-route",
            capability: capability.permission,
            operation,
            effect,
          }).kind === "refused"
        )
          // A key that may now only read the App lost that itself.
          return caller.principal.actor.kind === "team-key" &&
            effect === "write" &&
            now.access?.level !== "write"
            ? "key_scope"
            : "app_access";
        const held =
          grantsFor(
            now.installation,
            now.declaration,
            now.declaredOperations,
            capability.permission,
            target,
          ) !== null;
        return held ? null : "app_access";
      };
      // A stream ends on any answer but yes.
      const stillAdmitted = async () => (await check()) === null;
      // A held socket is not closed for too many attempts, which say nothing
      // about this caller: it is asked again later.
      const accessRefusal = async () => {
        const answer = await check();
        if (answer === "rate_limited")
          throw new Error("Sign-in is rate limited");
        return answer;
      };
      return capabilityTable(capability).fetch(new Request(url, request), {
        principal,
        installation,
        grant,
        grantForCall: (id, call) => {
          const other = grantsFor(
            facts.installation,
            facts.declaration,
            facts.declaredOperations,
            id,
          );
          return other?.operations.includes(`route:${id}:${call}`) === true
            ? other
            : null;
        },
        stillAdmitted,
        accessRefusal,
      });
    }
    return refusal(403, "Capability permission denied");
  };
  const capabilityPaths = new Set(
    (host.capabilities ?? []).flatMap((capability) =>
      Object.values(capability.methods).flatMap((method) => {
        const path = `${capability.base}${method.path}`;
        return method.kind === "transport" ? [path, `${path}/*`] : [path];
      }),
    ),
  );
  for (const path of capabilityPaths)
    table.all(path, appRoute(), (context, admitted) =>
      dispatchCapability(context, admitted.principal),
    );

  table.get("/", appsRoute(), async (context, admitted) => {
    const shellId = await effectiveShellInstallationId();
    if (shellId !== null) {
      const shell = await host.installations.get(shellId);
      if (
        shell?.status === "enabled" &&
        (await admitted.reaches(shell)) &&
        (await shellApproved(shell, await releaseOf(shell.release)))
      )
        return context.redirect(
          `/apps/${encodeURIComponent(shell.installationId)}/`,
        );
    }
    const installations: Installation[] = [];
    const stored = await host.installations.list();
    for (const installation of stored)
      if (
        installation.status === "enabled" &&
        (await admitted.reaches(installation))
      )
        installations.push(installation);
    const resetAt = await host.installations.resetAt?.();
    const reset =
      resetAt !== undefined &&
      resetAt !== null &&
      !stored.some((installation) => installation.status === "enabled");
    const directory = host.workbench ? await host.workbench.directory() : null;
    const names = new Map(
      directory?.apps.map((app) => [app.installationId, app.displayName]),
    );
    const apps = await Promise.all(
      installations.map(async (installation) => {
        const id = installation.installationId;
        const app = { id, name: names.get(id) ?? id };
        if (admitted.authority.kind !== "owner") return app;
        const held = await host.installations.operations?.heldUpdate(id);
        return {
          ...app,
          accessHref: `/api/installations/${encodeURIComponent(id)}/grants`,
          updateWaiting: held?.state === "waiting",
        };
      }),
    );
    const home = installations.find(
      (installation) => installation.installationId === host.homeInstallationId,
    );
    let desktopApprovalHref: string | undefined;
    if (home !== undefined && admitted.authority.kind === "owner") {
      const release = await releaseOf(home.release);
      if (
        release.declaration?.roles.includes("shell") === true &&
        release.ui?.kind === "assets" &&
        shellModuleAsset(release.ui.build) !== undefined &&
        !(await shellApproved(home, release))
      )
        desktopApprovalHref = `/api/installations/${encodeURIComponent(home.installationId)}/grants`;
    }
    let options: Parameters<typeof page>[1] = {
      apps,
      reset,
    };
    if (desktopApprovalHref !== undefined)
      options = { ...options, desktopApprovalHref };
    if (
      desktopApprovalHref === undefined &&
      host.homeInstallationId !== undefined &&
      directory?.installing?.some(
        (app) =>
          app.installationId === host.homeInstallationId &&
          app.state === "installing",
      )
    )
      options = { ...options, desktopInstalling: host.homeInstallationId };
    return page(
      host.homeInstallationId !== undefined
        ? "desktop-missing"
        : apps.length === 0
          ? "empty"
          : "root",
      options,
    );
  });

  if (host.ownerRoutes !== undefined) table.include(host.ownerRoutes);

  table.get("/api/workbench/directory", owner("direct"), async (context) => {
    if (host.workbench === undefined) return refusal(404, "Not found");
    startTime(context, "registry");
    let directory = await host.workbench.directory();
    endTime(context, "registry");
    if (host.computerId !== undefined)
      directory = {
        ...directory,
        computer: { computerId: host.computerId, name: host.computerId },
      };
    return Response.json(directory, {
      headers: { "Cache-Control": "no-store" },
    });
  });
  // One shared stream for every storage key a page watches, so a page with
  // many open Apps stays under an HTTP/1.1 host's six-connection limit.
  table.get(
    "/api/workbench/storage-events",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const workbench = host.workbench;
      if (workbench === undefined) return refusal(404, "Not found");
      const decoded = (context.req.queries("watch") ?? []).map((raw) =>
        Schema.decodeUnknownOption(Schema.fromJsonString(storageWatchSchema))(
          raw,
        ),
      );
      const watches = decoded.flatMap((watch) =>
        watch._tag === "Some" &&
        Schema.decodeUnknownOption(appStorageKeyNameSchema)(watch.value[1])
          ._tag === "Some"
          ? [watch.value]
          : [],
      );
      if (
        watches.length === 0 ||
        watches.length !== decoded.length ||
        watches.length > maxStorageWatches
      )
        return refusal(400, "Invalid storage watches");
      return new Response(
        await workbench.watchStorage(oysterPrincipalId(principal), watches),
        {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          },
        },
      );
    },
  );
  // One shared stream for every agent event stream a page holds beyond its
  // first few, so a desktop of many Apps stays under an HTTP/1.1 host's
  // six-connection limit. Each watch is the very GET the page would have made,
  // answered by this same table, so each is admitted as a dedicated one is.
  let multiplexed: ServedTable<OysterEnv> | undefined;
  table.get("/api/workbench/stream-mux", owner("direct"), (context) => {
    // A watch that does not decode, or is not an event stream, is refused on
    // its own; the others on this connection carry on.
    const watches = (context.req.queries("watch") ?? []).map((raw) => {
      const decoded = Schema.decodeUnknownOption(
        Schema.fromJsonString(muxWatchSchema),
      )(raw);
      return decoded._tag === "Some" ? decoded.value : { url: "" };
    });
    if (watches.length === 0 || watches.length > maxMuxWatches)
      return refusal(400, "Invalid stream watches");
    multiplexed ??= serveHost(table, authenticate, ports, {
      serverTiming: { totalDescription: "Oyster" },
      headers: [noIndex],
    });
    const served = multiplexed;
    const origin = new URL(context.req.url).origin;
    const incoming = context.req.raw.headers;
    return new Response(
      muxStream(watches, (watch, signal) => {
        const headers = new Headers({ Accept: "text/event-stream" });
        for (const name of [
          "cookie",
          "authorization",
          cloudflareAccessAssertionHeader,
        ]) {
          const value = incoming.get(name);
          if (value !== null) headers.set(name, value);
        }
        if (watch.installation !== undefined)
          headers.set("X-Oyster-Installation", watch.installation);
        if (watch.lastEventId !== undefined)
          headers.set("Last-Event-ID", watch.lastEventId);
        return served.fetch(
          new Request(`${origin}${watch.url}`, { headers, signal }),
          context.env,
          context.executionCtx,
        );
      }),
      {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        },
      },
    );
  });
  table.all(
    "/api/workbench/storage/:installationId/:operation",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const workbench = host.workbench;
      if (workbench === undefined) return refusal(404, "Not found");
      const view = workbench.storage(
        context.req.param("installationId"),
        oysterPrincipalId(principal),
      );
      const operation = context.req.param("operation");
      if (operation === "read" && context.req.method === "GET") {
        const key = Schema.decodeUnknownOption(appStorageKeyNameSchema)(
          context.req.query("key"),
        );
        if (key._tag === "None") return refusal(400, "Invalid storage key");
        return Response.json(await view.read(key.value));
      }
      if (operation === "claim" && context.req.method === "POST") {
        const input = Schema.decodeUnknownOption(appStorageClaimSchema, {
          onExcessProperty: "error",
        })(await context.req.json());
        return input._tag === "None"
          ? refusal(400, "Invalid storage claim")
          : Response.json(await view.claim(input.value));
      }
      if (
        (operation === "write" || operation === "reset") &&
        context.req.method === "POST"
      ) {
        if (operation === "write") {
          const input = Schema.decodeUnknownOption(appStorageWriteSchema, {
            onExcessProperty: "error",
          })(await context.req.json());
          return input._tag === "None"
            ? refusal(400, "Invalid storage write")
            : Response.json(await view.write(input.value));
        }
        const input = Schema.decodeUnknownOption(appStorageResetSchema, {
          onExcessProperty: "error",
        })(await context.req.json());
        return input._tag === "None"
          ? refusal(400, "Invalid storage reset")
          : Response.json(await view.reset(input.value));
      }
      return refusal(404, "Not found");
    },
  );

  table.get("/api/installations", owner("direct-or-app"), async () =>
    Response.json(await host.installations.list()),
  );

  /** What the owner removed, with what each may do again once it is back. */
  table.get("/api/installations/removed", owner("direct"), async () => {
    const removed = (await host.installations.list()).filter(
      ({ status }) => status === "disabled",
    );
    const apps = await Promise.all(
      removed.map(async (installation) => {
        const presentation = await storedRootPresentation(
          host.artifacts,
          installation.release,
        ).catch((cause: unknown) => {
          // Its name is lost, its data is not: it can still come back.
          reportedFailure("internal", cause, "removed_app_name", {
            subject: "Removed App name unavailable",
          });
          return null;
        });
        return {
          installationId: installation.installationId,
          name: presentation?.displayName ?? installation.installationId,
          icon: presentation?.icon ?? null,
          approved: installation.authority.approvedGrants.map(
            ({ capability }) => capability,
          ),
        };
      }),
    );
    return Response.json(
      { apps },
      { headers: { "Cache-Control": "no-store" } },
    );
  });

  table.put(
    "/api/artifacts/:artifactRef",
    owner("direct-or-app"),
    async (context) => {
      let artifactRef;
      try {
        artifactRef = parseArtifactRef(context.req.param("artifactRef"));
      } catch {
        return refusal(400, "Invalid artifact reference");
      }
      if (isBuildJobLogRef(artifactRef))
        return refusal(409, "build_job_log_ref_reserved");
      const expected = context.req.query("digest");
      const bytes = new Uint8Array(await context.req.arrayBuffer());
      if (expected === undefined || (await sha256(bytes)) !== expected)
        return refusal(422, "Artifact bytes do not match the digest");
      await host.artifacts.put(artifactRef, bytes);
      return new Response(null, { status: 204 });
    },
  );

  const prepare = async (
    installation: Installation,
    verifiedRelease: VerifiedRelease,
  ) => {
    if (verifiedRelease.backend === null) return null;
    const result = await host.instances
      .get(selectionOf(installation).instanceId, limits)
      .prepare(
        { ...selectionOf(installation), status: installation.status },
        installation.release,
      );
    return result.ok ? null : instanceRefusal(result);
  };
  const apply = async (
    installation: Installation,
    verifiedRelease: VerifiedRelease,
  ) => {
    if (verifiedRelease.backend === null) return null;
    const result = await host.instances
      .get(selectionOf(installation).instanceId, limits)
      .apply(
        { ...selectionOf(installation), status: installation.status },
        installation.release,
      );
    return result.ok ? null : instanceRefusal(result);
  };

  // What installing this Release would ask for, before anything is installed;
  // the CLI shows it once and the owner confirms. The artifacts are already
  // uploaded, and verification is the same one install runs. Over an existing
  // installation the install keeps its current grants, so `update` names only
  // what the owner would have to accept before the running version is replaced.
  table.post("/api/installations/preview", owner("direct"), async (context) => {
    let release;
    let installationId;
    let setup;
    try {
      const request = Schema.decodeUnknownSync(installRequestSchema)(
        await context.req.json(),
      );
      setup = request.defaultApp === true;
      release = parseRelease(request.release);
      installationId =
        request.installationId ?? release.appId.replaceAll("_", "-");
    } catch {
      return refusal(400, "Invalid install request");
    }
    try {
      const verified = await verifyRelease(host.artifacts, release);
      const declaration = verified.declaration ?? emptyAppDeclaration;
      const existing = await host.installations.get(installationId);
      if (
        !hasPlainName(declaration) &&
        existing?.release.artifact.artifactDigest !==
          release.artifact.artifactDigest
      )
        return refusal(422, "invalid_release");
      const defaults =
        setup &&
        isStarterInstallation(installationId, release.appId) &&
        // As the install will: after a decline, setup adds nothing by itself.
        (await host.installations.operations?.hasDeclined(installationId)) !==
          true
          ? defaultAppAdds(
              existing === null || existing.status === "deleted"
                ? null
                : existing.authority,
              declaration,
            )
          : [];
      return Response.json({
        ...(defaults.length > 0 && { defaults }),
        name: appDisplayName(declaration) ?? release.appId,
        capabilities: declaration.capabilities,
        builtInAccess: builtInAccessOf(host, {
          installationId,
          appId: release.appId,
        }),
        update:
          // A deleted id is retired: installing it again is a fresh install.
          existing === null || existing.status === "deleted"
            ? null
            : {
                installationId,
                needsApproval: (
                  await releaseUpdate(
                    host,
                    existing,
                    { releaseId: release.releaseId, state: "waiting" },
                    await deriveDeclaredOperations(
                      verified.release,
                      declaration,
                      host.capabilities ?? [],
                    ),
                  )
                ).asks.map(({ capability }) => capability),
              },
      });
    } catch (cause) {
      if (cause instanceof ReleaseError) return refusal(422, cause.code);
      if (cause instanceof RunningReleaseUnavailableError)
        return Response.json(
          instanceRefusalBody("running_release_unavailable"),
          { status: 503 },
        );
      throw cause;
    }
  });

  table.post(
    "/api/installations",
    owner("direct-or-app"),
    async (context, { origin, principal }) => {
      let request;
      let release;
      try {
        request = Schema.decodeUnknownSync(installRequestSchema)(
          await context.req.json(),
        );
        release = parseRelease(request.release);
      } catch {
        return refusal(400, "Invalid install request");
      }
      const installationId =
        request.installationId ?? release.appId.replaceAll("_", "-");
      if (!installationIdSchema.safeParse(installationId).success)
        return refusal(400, "Invalid installation id");
      const key = installationRequestIdSchema.safeParse(
        context.req.header("Idempotency-Key"),
      );
      if (!key.success)
        return refusal(400, "Invalid installation request identity");
      const admitted = await admitInstallation(
        host,
        installationId,
        release,
        principal,
        "install-or-remint",
        origin,
        key.data,
        request,
      );
      return admitted instanceof Response
        ? admitted
        : Response.json(admitted, { status: 202 });
    },
  );

  table.get("/recovery", owner("direct"), async (context) => {
    const operations = host.installations.operations;
    if (operations === undefined)
      return noStoreRefusal(503, "Installation commands unavailable");
    try {
      let operation: InstallationOperation | null = null;
      if (context.req.query("requestId") !== undefined) {
        const key = installationRequestIdSchema.safeParse(
          context.req.query("requestId"),
        );
        const id = installationIdSchema.safeParse(
          context.req.query("installationId"),
        );
        if (!key.success || !id.success)
          return noStoreRefusal(400, "Invalid rollback identity");
        operation = await operations.read(key.data, id.data);
        if (operation === null)
          return noStoreRefusal(404, "Installation request not found");
      }
      const installations = (await host.installations.list()).filter(
        (installation) => installation.status !== "deleted",
      );
      const entries = await Promise.all(
        installations.map(async (installation) => {
          const entry: Parameters<typeof installationRecoveryPage>[0][number] =
            {
              installation,
              recovery: await operations.recovery(installation.installationId),
              copy: null,
              copyAuthority: null,
            };
          if (
            installation.status !== "enabled" ||
            installation.instanceId === null
          )
            return entry;
          const copies = host.instances.get(
            installation.instanceId,
            limits,
          ).testCopies;
          if (copies === undefined) return entry;
          const authority = {
            selection: selectionOf(installation),
            storeGeneration: await host.installations.generation(),
          };
          let observed;
          try {
            observed = await copies.inspect(authority);
          } catch (cause) {
            // Optional copy observation must not take down rollback controls.
            console.error("Oyster recovery: test copy unavailable", {
              causeClass: causeClass(cause),
            });
            return entry;
          }
          return observed.ok
            ? { ...entry, copy: observed.value, copyAuthority: authority }
            : entry;
        }),
      );
      const confirm = installationIdSchema.safeParse(
        context.req.query("confirm"),
      );
      return await installationRecoveryPage(
        entries,
        operation,
        confirm.success ? confirm.data : null,
      );
    } catch (cause) {
      if (cause instanceof InstallationOperationError)
        return installationOperationRefusal(cause);
      throw cause;
    }
  });

  table.post(
    "/recovery/:installationId/rollback",
    owner("direct"),
    async (context, { principal }) => {
      const id = installationIdSchema.safeParse(
        context.req.param("installationId"),
      );
      if (!id.success) return noStoreRefusal(400, "Invalid installation id");
      let form;
      try {
        form = installationRecoveryFormSchema.parse(
          await context.req.parseBody(),
        );
      } catch {
        return noStoreRefusal(400, "Invalid rollback request");
      }
      const operations = host.installations.operations;
      if (operations === undefined)
        return noStoreRefusal(503, "Installation commands unavailable");
      try {
        await operations.admit({
          ...form,
          installationId: id.data,
          actor: principal.actor,
          intent: "rollback",
          origin: "owner-direct",
        });
        const query = new URLSearchParams({
          installationId: id.data,
          requestId: form.requestId,
        });
        return new Response(null, {
          status: 303,
          headers: {
            Location: `/recovery?${query.toString()}`,
            "Cache-Control": "no-store",
          },
        });
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return installationOperationRefusal(cause);
        throw cause;
      }
    },
    {
      // A recovery change names its page; a bare request is not one.
      origin: { requireOrigin: true },
      middleware: [
        bodyLimit({
          maxSize: 64 * 1024,
          onError: () => noStoreRefusal(413, "Recovery request too large"),
        }),
      ],
    },
  );

  const copyOwner = async (
    context: Context<OysterEnv>,
    principal: OwnerPrincipal,
  ) => {
    // Provenance first: no installation or copy state answers a foreign page.
    if (context.req.method === "GET" && !sameOriginReadRequest(context.req.raw))
      return noStoreRefusal(403, "Same origin required");
    const id = installationIdSchema.safeParse(
      context.req.param("installationId"),
    );
    if (!id.success) return noStoreRefusal(400, "Invalid installation id");
    const installation = await host.installations.get(id.data);
    if (installation?.status !== "enabled" || installation.instanceId === null)
      return noStoreRefusal(404, "Enabled App Instance required");
    const copies = host.instances.get(
      installation.instanceId,
      limits,
    ).testCopies;
    if (copies === undefined)
      return noStoreRefusal(503, "Native test copies unavailable");
    return {
      principal,
      installation,
      copies,
      authority: {
        selection: selectionOf(installation),
        storeGeneration: await host.installations.generation(),
      },
    };
  };
  const copyForm = async <T>(
    context: Context<OysterEnv>,
    schema: z.ZodType<T>,
  ) => {
    try {
      return schema.parse(await context.req.parseBody());
    } catch {
      return noStoreRefusal(400, "Invalid test copy request");
    }
  };
  const copyBodyLimit = {
    // A copy change names its page; a bare request is not one.
    origin: { requireOrigin: true },
    middleware: [
      bodyLimit({
        maxSize: 64 * 1024,
        onError: () => noStoreRefusal(413, "Recovery request too large"),
      }),
    ],
  };
  table.post(
    "/recovery/:installationId/test-copy",
    owner("direct"),
    async (context, { principal }) => {
      const copyOwned = await copyOwner(context, principal);
      if (copyOwned instanceof Response) return copyOwned;
      const form = await copyForm(context, installationRecoveryFormSchema);
      if (form instanceof Response) return form;
      if (
        form.authorityVersion !==
          copyOwned.authority.selection.authorityVersion ||
        form.storeGeneration !== copyOwned.authority.storeGeneration
      )
        return noStoreRefusal(409, "Stale copy authority");
      const opened = await copyOwned.copies.open(
        copyOwned.authority,
        form.requestId,
      );
      if (!opened.ok) return statedInstanceRefusal(opened);
      return new Response(null, {
        status: 303,
        headers: {
          Location: `/recovery/${copyOwned.installation.installationId}/test-copy/${opened.value.copyId}`,
          "Cache-Control": "no-store",
        },
      });
    },
    copyBodyLimit,
  );
  table.post(
    "/recovery/:installationId/test-copy/:copyId/discard",
    owner("direct"),
    async (context, { principal }) => {
      const copyOwned = await copyOwner(context, principal);
      if (copyOwned instanceof Response) return copyOwned;
      const form = await copyForm(context, appTestCopyDiscardFormSchema);
      if (form instanceof Response) return form;
      if (
        form.authorityVersion !==
          copyOwned.authority.selection.authorityVersion ||
        form.storeGeneration !== copyOwned.authority.storeGeneration ||
        form.copyId !== context.req.param("copyId")
      )
        return noStoreRefusal(409, "Stale copy authority");
      const discarded = await copyOwned.copies.discard(
        copyOwned.authority,
        form.copyId,
      );
      if (!discarded.ok) return statedInstanceRefusal(discarded);
      return new Response(null, {
        status: 303,
        headers: { Location: "/recovery", "Cache-Control": "no-store" },
      });
    },
    copyBodyLimit,
  );
  table.get(
    "/recovery/:installationId/test-copy/:copyId",
    owner("direct"),
    async (context, { principal }) => {
      const copyOwned = await copyOwner(context, principal);
      if (copyOwned instanceof Response) return copyOwned;
      const observed = await copyOwned.copies.inspect(copyOwned.authority);
      if (!observed.ok) return statedInstanceRefusal(observed);
      if (observed.value?.copyId !== context.req.param("copyId"))
        return noStoreRefusal(404, "Test copy expired or discarded");
      return appTestCopyPage(
        copyOwned.installation.installationId,
        observed.value,
        (await releaseOf(copyOwned.installation.release)).declaration,
        (await assets()).page.path,
      );
    },
  );
  table.put(
    "/recovery/:installationId/test-copy/:copyId/backend",
    owner("direct"),
    async (context, { principal }) => {
      const copyOwned = await copyOwner(context, principal);
      if (copyOwned instanceof Response) return copyOwned;
      const copyId = appTestCopySchema.shape.copyId.safeParse(
        context.req.param("copyId"),
      );
      if (!copyId.success) return noStoreRefusal(400, "Invalid copy id");
      const body = await readBackendBody(context.req.raw);
      if (body instanceof Response) return body;
      const request = new Request("https://app.internal/", {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body,
      });
      return copyOwned.copies.fetch(copyOwned.authority, copyId.data, request);
    },
    {
      middleware: [
        bodyLimit({
          maxSize: appBackendCallMaxBytes,
          onError: () => noStoreRefusal(413, "Request too large"),
        }),
      ],
    },
  );
  table.post(
    "/recovery/:installationId/test-copy/:copyId/methods/:name",
    owner("direct"),
    async (context, { principal }) => {
      const copyOwned = await copyOwner(context, principal);
      if (copyOwned instanceof Response) return copyOwned;
      const copyId = appTestCopySchema.shape.copyId.safeParse(
        context.req.param("copyId"),
      );
      if (!copyId.success) return noStoreRefusal(400, "Invalid copy id");
      const release = await releaseOf(copyOwned.installation.release);
      if (release.api === null)
        return noStoreRefusal(404, "This App declares no methods");
      let input: OysterJson;
      try {
        input = await readAppMethodInput(context.req.raw);
      } catch (error) {
        return error instanceof AppMethodInputTooLarge
          ? callInputRefusal(error)
          : noStoreRefusal(400, "Method input must be JSON");
      }
      const name = context.req.param("name");
      const admitted = admits(
        await gateFacts(copyOwned.installation, release, copyOwned.principal),
        { kind: "method", name, input, via: "ui" },
      );
      if (admitted.kind === "refused")
        return noStoreRefusal(
          admitted.code === "invalid_input" ? 400 : 403,
          admitted.code,
        );
      const result = await copyOwned.copies.call(
        copyOwned.authority,
        copyId.data,
        name,
        input,
        invocationCallerContext(copyOwned.principal, null, host.tenantId),
      );
      return result.ok
        ? methodResponse(result.value)
        : statedInstanceRefusal(result);
    },
  );

  table.get(
    "/api/installations/:installationId/recovery",
    owner("direct"),
    async (context) => {
      if (!sameOriginReadRequest(context.req.raw))
        return refusal(403, "Cross-origin recovery refused");
      const id = installationIdSchema.safeParse(
        context.req.param("installationId"),
      );
      if (!id.success) return refusal(400, "Invalid installation id");
      const operations = host.installations.operations;
      if (operations === undefined)
        return refusal(503, "Installation commands unavailable");
      try {
        return Response.json(await operations.recovery(id.data));
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return installationOperationRefusal(cause);
        throw cause;
      }
    },
  );

  table.post(
    "/api/installations/:installationId/rollback",
    owner("direct"),
    async (context, { principal }) => {
      const id = installationIdSchema.safeParse(
        context.req.param("installationId"),
      );
      const key = installationRequestIdSchema.safeParse(
        context.req.header("Idempotency-Key"),
      );
      if (!id.success || !key.success)
        return refusal(400, "Invalid rollback identity");
      let selection;
      try {
        selection = installationRecoverySelectionSchema.parse(
          await context.req.json(),
        );
      } catch {
        return refusal(400, "Invalid rollback request");
      }
      const operations = host.installations.operations;
      if (operations === undefined)
        return refusal(503, "Installation commands unavailable");
      try {
        return Response.json(
          await operations.admit({
            ...selection,
            requestId: key.data,
            installationId: id.data,
            actor: principal.actor,
            intent: "rollback",
            origin: "owner-direct",
          }),
          { status: 202 },
        );
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return installationOperationRefusal(cause);
        throw cause;
      }
    },
  );

  table.get(
    "/api/installations/:installationId/status",
    owner("direct"),
    async (context) => {
      const key = installationRequestIdSchema.safeParse(
        context.req.query("requestId"),
      );
      if (!key.success)
        return refusal(400, "Invalid installation request identity");
      const wait = installationWaitQuerySchema.safeParse(
        context.req.query("waitMs"),
      );
      if (!wait.success) return refusal(400, "Invalid installation wait");
      const operations = host.installations.operations;
      if (operations === undefined)
        return refusal(503, "Installation commands unavailable");
      try {
        const installationId = context.req.param("installationId");
        // With waitMs, the owner answers when it settles the command.
        const operation =
          wait.data === undefined
            ? await operations.read(key.data, installationId)
            : await operations.awaitSettled(
                key.data,
                installationId,
                wait.data,
              );
        return operation === null
          ? refusal(404, "Installation request not found")
          : Response.json(operation);
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return installationOperationRefusal(cause);
        throw cause;
      }
    },
  );

  table.get(
    "/api/installations/:installationId/grants",
    owner("direct"),
    async (context, { principal }) => {
      const generation = await host.installations.generation();
      const current = await host.installations.get(
        context.req.param("installationId"),
      );
      if (current === null || current.status === "deleted")
        return refusal(404, "Not found");
      const verified = await releaseOf(current.release);
      const declaration = verified.declaration ?? emptyAppDeclaration;
      const declared = await deriveDeclaredOperations(
        current.release,
        declaration,
        operationDescriptors,
      );
      const directory = host.workbench
        ? await host.workbench.directory()
        : null;
      const appCalls = (declaration.calls ?? []).flatMap((call) => {
        const targetName = appCallTargetName(directory, call.appId);
        return call.methods.map((method) => ({
          operation: appCallOperation(call.appId, method),
          method,
          targetName,
        }));
      });
      const held = await heldUpdateOf(current);
      const config = appPermissionPageSchema.parse({
        storeGeneration: generation,
        installationId: current.installationId,
        appId: current.appId,
        appName: appDisplayName(declaration) ?? current.installationId,
        appCalls,
        artifactDigest: current.release.artifact.artifactDigest,
        canEdit: oysterPrincipalIsOwner(principal),
        update: held.kind === "held" ? held.view : null,
        // The selected Release with nothing left to ask never confirmed it
        // started. With something to ask, it is an ordinary question: a host
        // update added calls to a permission the App already holds.
        updateNeedsActivation:
          held.kind === "held" &&
          held.release.releaseId === current.release.releaseId &&
          held.view.asks.length === 0,
        ...(held.kind === "unreadable" && { updateError: held.message }),
        resources:
          host.permissionResources === undefined
            ? host.computerId === undefined
              ? []
              : [
                  {
                    kind: "computer",
                    id: host.computerId,
                    label: host.computerId,
                  },
                ]
            : await host.permissionResources(principal),
        permissions: {
          // Show only approvals the declaration still covers; a changed
          // operation needs approval again, as a new one does.
          authority: {
            ...current.authority,
            approvedGrants: current.authority.approvedGrants.map((grant) =>
              carryGrant(grant, declared),
            ),
          },
          declaredOperations: declared,
        },
      });
      if (context.req.header("Accept")?.includes("application/json"))
        return Response.json(config, {
          headers: { "Cache-Control": "no-store" },
        });
      const pageAssets = await assets();
      const response = await renderHostPage({
        state: "permissions",
        title,
        stylesheets: [pageAssets.loginFonts.path, pageAssets.styles.path],
        permissions: { config, script: pageAssets.grantConsent.path },
      });
      response.headers.set(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      );
      return response;
    },
  );

  table.put(
    "/api/installations/:installationId/grants",
    // Capability-origin requests cannot become direct owner consent.
    owner("direct"),
    async (context, { principal }) => {
      const body = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Unknown),
      )(await context.req.text());
      if (body._tag === "None") return refusal(400, "Invalid approval");
      const parsed = permissionSaveSchema.safeParse(body.value);
      if (!parsed.success || parsed.data.command.kind !== "change-grants")
        return refusal(400, "Invalid approval");
      const generation = await host.installations.generation();
      if (generation !== parsed.data.storeGeneration)
        return refusal(409, "stale_authority");
      const current = await host.installations.get(
        context.req.param("installationId"),
      );
      if (current === null) return refusal(404, "Not found");
      // A retired installation's pins can never match a live record: the
      // page already offers a reload, which then finds the App gone.
      if (current.status === "deleted") return refusal(409, "stale_authority");
      if (
        current.authority.authorityVersion !== parsed.data.authorityVersion ||
        current.release.artifact.artifactDigest !== parsed.data.artifactDigest
      )
        return refusal(409, "stale_authority");
      const release = await releaseOf(current.release);
      // The owner approved what the page displayed: a host snapshot that
      // changed since (not the stored one) needs a reload and a fresh review.
      const snapshot = await deriveDeclaredOperations(
        current.release,
        release.declaration ?? emptyAppDeclaration,
        operationDescriptors,
      );
      if (snapshot.digest !== parsed.data.declaredOperationsDigest)
        return refusal(409, "stale_authority");
      const update = await reduceInstallation(
        current,
        parsed.data.command,
        release,
        principal,
        current,
      );
      if (Result.isFailure(update)) return refusal(409, update.failure.code);
      const preflightRefusal = await prepare(update.success.next, release);
      if (preflightRefusal !== null) return preflightRefusal;
      const commit = await host.installations.compareAndPut(
        update.success.next,
        parsed.data.authorityVersion,
        parsed.data.storeGeneration,
      );
      if (!commit.ok) return refusal(409, commit.code);
      const refused = await apply(update.success.next, release);
      if (refused !== null) return refused;
      return Response.json(update.success.next);
    },
    {
      middleware: [
        bodyLimit({
          maxSize: 64 * 1024,
          onError: () => refusal(413, "Approval request too large"),
        }),
      ],
    },
  );

  // Every App update kept back for the owner; the host's own page announces them.
  table.get("/api/app-updates", owner("direct"), async () => {
    const updates = (
      await Promise.all(
        (await host.installations.list()).map(async (installation) => {
          if (installation.status !== "enabled") return [];
          const held = await heldUpdateOf(installation);
          if (held.kind === "unreadable") return [{ error: held.message }];
          if (held.kind !== "held") return [];
          return [
            {
              installationId: installation.installationId,
              appName: await nameOf(installation),
              sourceRevision: held.release.artifact.provenance.sourceRevision,
              update: held.view,
            },
          ];
        }),
      )
    ).flat();
    const unreadable = updates.find((item) => "error" in item);
    if (unreadable !== undefined && "error" in unreadable)
      return Response.json(
        { error: "held_update_unavailable", message: unreadable.error },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    return Response.json(
      oysterAppUpdatesSchema.parse({
        updates: updates.filter((item) => !("error" in item)),
      }),
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  });

  table.post(
    "/api/installations/:installationId/update",
    // Accepting adds access: an App acting for the owner can never answer.
    owner("direct"),
    async (context, { principal }) => {
      if (!sameOriginReadRequest(context.req.raw))
        return refusal(403, "Cross-origin update decision refused");
      const id = installationIdSchema.safeParse(
        context.req.param("installationId"),
      );
      if (!id.success) return refusal(400, "Invalid installation id");
      const body = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Unknown),
      )(await context.req.text());
      const parsed = updateDecisionRequestSchema.safeParse(
        body._tag === "Some" ? body.value : undefined,
      );
      if (!parsed.success) return refusal(400, "Invalid update decision");
      const { decision, storeGeneration, authorityVersion, ...answer } =
        parsed.data;
      const fence = { storeGeneration, authorityVersion };
      const operations = host.installations.operations;
      if (operations === undefined)
        return refusal(503, "Installation commands unavailable");
      try {
        if (decision === "decline") {
          await operations.declineUpdate(
            id.data,
            { releaseId: answer.releaseId, state: answer.state },
            fence,
          );
          return new Response(null, { status: 204 });
        }
        const requestId = installationRequestIdSchema.safeParse(
          context.req.header("Idempotency-Key") ??
            installationCommandIds.request.generate(),
        );
        if (!requestId.success)
          return refusal(400, "Invalid update request id");
        const admitted = await operations.admit({
          requestId: requestId.data,
          installationId: id.data,
          actor: principal.actor,
          intent: "accept-update",
          origin: "owner-direct",
          ...answer,
          ...fence,
        });
        if (context.req.header("Prefer") === "respond-async")
          return Response.json(admitted, {
            status: 202,
            headers: { "Cache-Control": "no-store" },
          });
        return await settledInstallation(
          host,
          admitted,
          context.req.raw.signal,
        );
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return installationOperationRefusal(cause);
        throw cause;
      }
    },
    {
      middleware: [
        bodyLimit({
          maxSize: 64 * 1024,
          onError: () => refusal(413, "Update decision too large"),
        }),
      ],
    },
  );

  // Runs the UI check an `oyster try` first-run install deferred (see
  // `defersFirstRunUiCheck` in installation execution). The owner's trial
  // host checks the installation's current Release only while its
  // recorded check is `boot_deferred`, one check at a time. A definitive
  // verdict replaces that record; later requests read it without another check.
  table.post(
    "/api/installations/:installationId/ui-check",
    owner("direct"),
    async (context) => {
      const operations = host.installations.operations;
      const installationId = context.req.param("installationId");
      const current = await host.installations.get(installationId);
      if (
        operations === undefined ||
        current?.status !== "enabled" ||
        host.trialLaunchId === undefined ||
        (installationId !== "hello" && installationId !== "tourtois")
      )
        return refusal(404, "Not found");
      const releaseId = current.release.releaseId;
      const claim = await operations.claimUiCheck(installationId, releaseId);
      if (claim === "not_owed") return refusal(404, "Not found");
      if (claim === "running") return refusal(409, "ui_check_running");
      if (claim.kind === "recorded") return Response.json(claim.outcome);
      let outcome: UiBootCheckOutcome;
      try {
        const { release } = await releaseOf(current.release);
        // Nobody waits for this check, so it can wait for its browser download.
        outcome = await host.bootUi(release, FIRST_BROWSER_OPEN_MS);
      } catch (cause) {
        outcome = await failedUiCheck(cause);
      }
      try {
        await operations.settleUiCheck(
          installationId,
          releaseId,
          claim.token,
          outcome,
        );
      } catch (cause) {
        // A storage failure must not hide the browser's original failed check.
        // Successful/inconclusive checks still require a durable settlement.
        if (outcome.kind !== "failed") throw cause;
        console.error("Could not record the failed UI check", cause);
      }
      return Response.json(outcome);
    },
  );

  table.put(
    "/api/installations/:installationId/release",
    owner("direct-or-app"),
    async (context, admitted) => {
      let release;
      try {
        release = parseRelease(await context.req.json());
      } catch {
        return refusal(400, "Invalid Release");
      }
      const key = installationRequestIdSchema.safeParse(
        context.req.header("Idempotency-Key") ??
          installationCommandIds.request.generate(),
      );
      if (!key.success)
        return refusal(400, "Invalid installation request identity");
      // PUT retains its completed-response meaning. Cancellation only stops this
      // observer; Watchdog's retained command continues independently.
      return installOrSelect(
        host,
        context.req.param("installationId"),
        release,
        admitted.principal,
        "install-or-select",
        admitted.origin,
        key.data,
        context.req.raw.signal,
      );
    },
  );

  /** Switch one installation off, on again, or delete it for good. */
  const setStatus = async (
    installationId: string,
    status: Installation["status"],
    principal: TenantPrincipal,
  ): Promise<Response | Installation> => {
    const generation = await host.installations.generation();
    const current = await host.installations.get(installationId);
    if (current === null || current.status === "deleted")
      return refusal(404, "Not found");
    // Asked twice, or already done: nothing changes.
    if (current.status === status) return current;
    const release = await releaseOf(current.release);
    const update = await reduceInstallation(
      current,
      { kind: "set-status", status },
      release,
      principal,
      current,
    );
    if (Result.isFailure(update)) return refusal(409, update.failure.code);
    const next = update.success.next;
    const refused = await prepare(next, release);
    if (refused !== null) return refused;
    const commit = await host.installations.compareAndPut(
      next,
      current.authority.authorityVersion,
      generation,
    );
    if (!commit.ok) return refusal(409, commit.code);
    return (await apply(next, release)) ?? next;
  };

  table.delete(
    "/api/installations/:installationId",
    owner("direct-or-app"),
    async (context, admitted) => {
      const installationId = context.req.param("installationId");
      const deleted = await setStatus(
        installationId,
        "deleted",
        admitted.principal,
      );
      // The App hears of its deletion before other owners drop what they keep.
      // Asking again about a deleted App finishes an interrupted cleanup.
      if ((await host.installations.get(installationId))?.status === "deleted")
        await host.installationRemoved?.(installationId);
      return deleted instanceof Response
        ? deleted
        : new Response(null, { status: 204 });
    },
  );

  // Removing an App switches it off and keeps its data and approvals; adding
  // it back returns those approvals, so only the owner in person does either.
  table.put(
    "/api/installations/:installationId/status",
    owner("direct"),
    async (context, { principal }) => {
      const body = Schema.decodeUnknownOption(
        Schema.fromJsonString(
          Schema.Struct({ status: Schema.Literals(["enabled", "disabled"]) }),
        ),
      )(await context.req.text());
      if (body._tag === "None") return refusal(400, "Invalid App status");
      const installationId = context.req.param("installationId");
      if (body.value.status === "disabled") {
        const needed = await removalRefusal(installationId);
        if (needed !== null) return refusal(409, needed);
      }
      const changed = await setStatus(
        installationId,
        body.value.status,
        principal,
      );
      return changed instanceof Response ? changed : Response.json(changed);
    },
    {
      middleware: [
        bodyLimit({
          maxSize: 1024,
          onError: () => refusal(413, "App status request too large"),
        }),
      ],
    },
  );

  const enabled = async (context: Context<OysterEnv>) => {
    const installationId = context.req.param("installationId") ?? "";
    startTime(context, "registry");
    const installation = await host.installations.get(installationId);
    endTime(context, "registry");
    return installation?.status === "enabled" ? installation : null;
  };

  table.get("/apps/:installationId/", appRoute(), async (context, admitted) => {
    const installation = await enabled(context);
    if (installation === null) return refusal(404, "Not found");
    const release = await releaseOf(installation.release);
    const declaration = release.declaration;
    const principal = admitted.principal;
    const facts = await gateFacts(installation, release, principal);
    if (principal.actor.kind === "team-key" && facts.access === null)
      return refusal(403, "App access denied");
    const capabilities: CapabilityDescriptor[] = [];
    for (const capability of host.capabilities ?? []) {
      const methods = Object.fromEntries(
        Object.entries(capability.methods).filter(
          ([name, method]) =>
            admits(facts, {
              kind: "capability-route",
              capability: capability.permission,
              operation: `route:${capability.id}:${name}`,
              effect: method.method === "GET" ? "read" : "write",
            }).kind === "admitted",
        ),
      );
      if (Object.keys(methods).length > 0) {
        const { id, version, base } = capability;
        // Two grants can each admit some methods of one capability.
        const held = capabilities.findIndex((row) => row.id === id);
        const row = {
          id,
          version,
          base,
          methods: { ...capabilities[held]?.methods, ...methods },
        };
        if (held === -1) capabilities.push(row);
        else capabilities[held] = row;
      }
    }
    if (hasMemberAppCalls(facts)) {
      capabilities.push({
        ...appCallsDescriptor,
        base: `/apps/${encodeURIComponent(installation.installationId)}/calls/`,
      });
    }
    const workbench =
      oysterPrincipalIsOwner(principal) &&
      host.workbench !== undefined &&
      (await effectiveShellInstallationId()) === installation.installationId &&
      declaration?.capabilities.includes("team.shell") === true &&
      grantsFor(
        facts.installation,
        facts.declaration,
        facts.declaredOperations,
        "team.shell",
      ) !== null;
    const uiPath = `/ui/${installation.installationId}/${installation.release.releaseId}/`;
    // Immutable App documents also carry the host's sandbox policy.
    const uiUrl = `${uiPath}?${new URLSearchParams({ sandbox: appSandbox }).toString()}`;
    const computerId = invocationCallerContext(
      principal,
      host.computerId ?? null,
      host.tenantId,
    ).computerId;
    const config = {
      workbench,
      // The home shell's own code: the module its Release ships beside
      // index.html. Null when that Release ships none; the page then refuses.
      shellModuleUrl:
        workbench &&
        release.ui?.kind === "assets" &&
        shellModuleAsset(release.ui.build) !== undefined
          ? `/ui-entry/${installation.installationId}/${installation.release.releaseId}${shellModuleAssetPath}`
          : null,
      storage:
        oysterPrincipalIsOwner(principal) &&
        host.workbench !== undefined &&
        (declaration?.storage?.length ?? 0) > 0,
      appsOpen: declaration?.capabilities.includes("apps.open") === true,
      appsFork:
        principal.actor.kind === "member" &&
        admits(facts, {
          kind: "capability-route",
          capability: "apps.fork",
          operation: appForkOperation,
          effect: "write",
        }).kind === "admitted",
      computerId,
      computerName: computerId === null ? null : (host.computerName ?? null),

      authorityVersion: installation.authority.authorityVersion,
      capabilities,
      commands: declaration?.commands ?? [],
      icon: declaration?.icon ?? null,
      roles: declaration?.roles ?? [],
      installationId: installation.installationId,
      appId: installation.release.appId,
      releaseId: installation.release.releaseId,
      uiUrl,
      backendUrl: `/apps/${installation.installationId}/backend`,
      methodsUrl: `/apps/${installation.installationId}/methods/`,
      regionUrl: `/apps/${installation.installationId}/region`,
    };
    if (context.req.header("Accept") === "application/json")
      return Response.json(config, {
        headers: { "Cache-Control": "no-store", Vary: "Accept" },
      });
    // The shell module imports its chunks a few levels deep; naming every
    // digest-pinned chunk up front fetches them side by side instead.
    const shellPreloads =
      config.shellModuleUrl !== null && release.ui?.kind === "assets"
        ? release.ui.build.assets
            .filter(
              (asset) =>
                asset.contentType.startsWith("text/javascript") &&
                asset.path !== shellModuleAssetPath,
            )
            .map(
              (asset) =>
                `<link rel="modulepreload" href="${escapeHtml(`${uiPath.slice(0, -1)}${asset.path}`)}">`,
            )
            .join("")
        : "";
    const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,interactive-widget=resizes-content"><title>${escapeHtml(installation.installationId)} · ${escapeHtml(title)}</title>${tabIcon}<link rel="stylesheet" href="${(await assets()).fonts.path}">${shellPreloads}`;
    const tail = `<script type="application/json" id="oyster-config">${JSON.stringify(config).replaceAll("<", "\\u003c")}</script><script src="${(await assets()).bootGuard.path}" data-page="${(await assets()).page.path}"></script><script type="module" src="${(await assets()).page.path}"></script>`;
    // The home shell is trusted: the host's page script renders it in this
    // top-level document, and it mounts each App's sandboxed frame inside
    // that App's window. Every other App page is its one framed App, under
    // the header that App publishes when it publishes one.
    return new Response(
      config.workbench
        ? `${head}<style>html,body,#oyster-shell{margin:0;height:100%}body{font-family:var(--font-sans)}</style><div id="oyster-shell"></div>${tail}`
        : `${head}<style>html,body{margin:0;height:100%}body{display:flex;flex-direction:column;font-family:var(--font-sans)}iframe{border:0;width:100%;height:100%;min-height:0}</style><iframe id="oyster-app" sandbox="${appSandbox}" allow="clipboard-write" allowfullscreen title="${escapeHtml(appDisplayName(declaration) ?? installation.installationId)}"></iframe>${tail}`,
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          // worker-src would otherwise fall back to script-src 'self': trusted
          // shell code must not outlive revocation in a Worker or Service Worker.
          // blob: is the shell's own object URLs, such as widget thumbnails.
          "Content-Security-Policy": `default-src 'none'; script-src 'self'; worker-src 'none'; style-src 'self' 'unsafe-inline'; font-src data:; frame-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        },
      },
    );
  });

  table.put(
    "/apps/:installationId/backend",
    appRoute(),
    async (context, { principal }) => {
      const installation = await enabled(context);
      if (installation === null) return refusal(404, "Not found");
      const release = await releaseOf(installation.release);
      const decision = admits(
        await gateFacts(installation, release, principal),
        {
          kind: "backend",
        },
      );
      if (decision.kind === "refused") return refusal(403, decision.code);
      const origin = memberPageOrigin(principal, context.req.raw);
      const body = await readBackendBody(context.req.raw, origin);
      if (body instanceof Response) return body;
      const request = new Request("https://app.internal/", {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body,
      });
      const response = await host.instances
        .get(selectionOf(installation).instanceId, limits)
        .fetch(
          admittedCallerFacts(
            installation,
            release,
            invocationCallerContext(
              principal,
              host.computerId ?? null,
              host.tenantId,
            ),
            decision.grants,
          ),
          request,
          origin,
        );
      return appFacetResponse(response);
    },
  );

  // A Region socket is the same backend admission, then a native upgrade.
  table.get(
    "/apps/:installationId/region",
    appRoute(),
    async (context, { principal }) => {
      if (context.req.header("Upgrade") !== "websocket")
        return refusal(426, "Expected a WebSocket");
      // A browser always names its page: a cross-site page cannot ride the session.
      if (!sameOriginReadRequest(context.req.raw))
        return refusal(403, "Cross-site Region connect refused");
      const installation = await enabled(context);
      if (installation === null) return refusal(404, "Not found");
      const release = await releaseOf(installation.release);
      const decision = admits(
        await gateFacts(installation, release, principal),
        { kind: "backend" },
      );
      if (decision.kind === "refused") return refusal(403, decision.code);
      return host.instances
        .get(selectionOf(installation).instanceId, limits)
        .regionConnect(
          admittedRegionConnectFacts(
            installation,
            release,
            invocationCallerContext(
              principal,
              host.computerId ?? null,
              host.tenantId,
            ),
          ),
          context.req.raw,
        );
    },
  );

  table.put(
    "/apps/:installationId/gills",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const caller = invocationCallerContext(
        principal,
        host.computerId ?? null,
        host.tenantId,
      );
      const installation = await enabled(context);
      if (installation === null) return refusal(404, "Not found");
      const body = await context.req.text();
      if (new TextEncoder().encode(body).byteLength > appBackendCallMaxBytes)
        return refusal(413, "Request too large");
      const decoded = Schema.decodeUnknownOption(
        Schema.fromJsonString(gillRequestSchema),
        { onExcessProperty: "error" },
      )(body);
      if (decoded._tag === "None") return refusal(400, "Invalid Gill request");
      const request = decoded.value;
      const release = await releaseOf(installation.release);
      const gill = release.declaration?.gills?.find(
        (item) => item.id === request.viewId,
      );
      if (
        gill?.view !== "rows" ||
        release.api === null ||
        release.backend === null
      )
        return refusal(404, "Gill is not declared");
      if (installation.instanceId === null)
        return instanceRefusal({ code: "invalid_invocation_facts" });
      const params = request.params ?? {};
      const declared = gill.params ?? [];
      if (
        Object.keys(params).some(
          (key) => !declared.some((param) => param.key === key),
        )
      )
        return refusal(400, "Undeclared Gill parameter");
      for (const param of declared) {
        if (
          param.kind === "repository" &&
          params[param.key] !== undefined &&
          !gitRepositoryNameSchema.safeParse(params[param.key]).success
        )
          return refusal(400, "Invalid repository parameter");
        if (
          param.kind === "computer" &&
          params[param.key] !== undefined &&
          params[param.key] !== host.computerId
        )
          return refusal(403, "Computer is not admitted");
      }
      const selected =
        request.options === undefined
          ? null
          : declared.find((param) => param.key === request.options);
      if (request.options !== undefined && selected === undefined)
        return refusal(400, "Undeclared Gill options");
      const source =
        selected === null || selected?.kind === "computer"
          ? gill.source
          : selected?.options;
      const method =
        source !== undefined && Object.hasOwn(release.api.methods, source)
          ? release.api.methods[source]
          : undefined;
      if (
        source === undefined ||
        method?.effect !== "read" ||
        !method.requires.every((capability) =>
          release.declaration?.capabilities.includes(capability),
        )
      )
        return refusal(403, "Gill source is not admitted");
      const current = await gateFacts(installation, release, principal);
      if (
        current.declaredOperations.artifactDigest !==
        installation.release.artifact.artifactDigest
      )
        return refusal(403, "stale_authority");
      if (
        method.requires.some(
          (capability) =>
            grantsFor(
              {
                status: installation.status,
                authority: installation.authority,
                artifactDigest: installation.release.artifact.artifactDigest,
              },
              current.declaration,
              current.declaredOperations,
              capability,
            ) === null,
        )
      )
        return refusal(403, "requires_not_granted");
      if (selected?.kind === "computer")
        return Response.json({
          options:
            host.computerId === undefined
              ? []
              : [{ value: host.computerId, label: host.computerId }],
        });
      const missing = declared.find(
        (param) => param.required && !params[param.key],
      );
      if (request.options === undefined && missing !== undefined)
        return Response.json({
          viewId: gill.id,
          title: gill.title,
          state: "error",
          rows: [],
          reason: "params_required",
          error: `Choose a ${missing.kind}`,
          recovery: { kind: "configure", param: missing.key },
        });
      const authority = invocationAuthorityOf(installation, release);
      const grants = scopedBindings(authority.grants, method, "read");
      const deadlineAt = Date.now() + APP_INVOCATION_CEILING_MS;
      const facts = invocationFacts.fromCaller(
        { ...authority, grants },
        caller,
        {
          deadlineAt,
          grantExpiresAt: deadlineAt,
        },
        { name: source, effect: "read" },
      );
      const { viewId, ...selectors } = request;
      const result = await host.instances
        .get(facts.instanceId, limits)
        .gill(facts, release.api, source, { id: viewId, ...selectors });
      if (!result.ok) return statedInstanceRefusal(result);
      try {
        const reply = decodeGillReply(result.value);
        return Response.json(
          "viewId" in reply
            ? gillReplyForCaller(
                decodeDeclaredGillResponse(reply, gill),
                context.req.header(gillMediaHeader),
              )
            : reply,
        );
      } catch (error) {
        // The App's backend answered a view this host cannot read: its bug.
        return instanceRefusal(
          reportedFailure("backend_error", error, "gill_reply"),
        );
      }
    },
  );

  // A key or a grant arrives in `Authorization`; the App's page sends neither.
  const memberPageOrigin = (
    principal: TenantPrincipal,
    request: Request,
  ): CallOrigin | undefined =>
    principal.actor.kind === "member" && !request.headers.has("Authorization")
      ? "member-page"
      : undefined;

  const executeMethod = async (
    installation: Installation,
    release: VerifiedRelease,
    principal: TenantPrincipal,
    name: string,
    request: Request,
    recheck?: () => Promise<TenantPrincipal | Response>,
    origin?: CallOrigin,
  ): Promise<Response> => {
    if (recheck !== undefined) {
      const fresh = await recheck();
      if (fresh instanceof Response) return fresh;
      principal = fresh;
    }
    if (release.api === null) return methodRefusal("not_offered");
    let input: OysterJson;
    try {
      input = await readAppMethodInput(request, callInputMaxBytes(origin));
    } catch (error) {
      if (error instanceof AppMethodInputTooLarge)
        return callInputRefusal(error);
      return methodRefusal("invalid_argument");
    }
    if (recheck !== undefined) {
      const fresh = await recheck();
      if (fresh instanceof Response) return fresh;
      principal = fresh;
    }
    const decision = admits(await gateFacts(installation, release, principal), {
      kind: "method",
      name: name,
      input,
      via: "ui",
      origin,
    });
    if (decision.kind === "refused")
      return decision.code === "invalid_input"
        ? methodRefusal("invalid_argument")
        : decision.bytes !== undefined && decision.limit !== undefined
          ? callInputRefusal({ bytes: decision.bytes, limit: decision.limit })
          : refusal(403, decision.code);
    const method = decision.method;
    if (method === undefined) return refusal(403, "not_declared");
    let facts: Awaited<ReturnType<typeof admittedMethodCallerFacts>>;
    try {
      let methodCaller = invocationCallerContext(
        principal,
        host.computerId ?? null,
        host.tenantId,
      );
      if (origin !== undefined && principal.actor.kind === "member")
        methodCaller = { ...methodCaller, memberWindow: true };
      facts = await admittedMethodCallerFacts(
        host,
        installation,
        release,
        methodCaller,
        decision.grants,
        methodFacts(name, method),
      );
    } catch (cause) {
      if (cause instanceof AppMethodRefused) return refusal(403, cause.code);
      if (cause instanceof AppInstanceError)
        return statedInstanceRefusal({ code: cause.code });
      throw cause;
    }
    if (recheck !== undefined) {
      const current = await recheck();
      if (current instanceof Response) return current;
    }
    const result = await host.instances
      .get(selectionOf(installation).instanceId, limits)
      .call(facts, release.api, name, input, origin);
    if (!result.ok) return statedInstanceRefusal(result);
    return methodResponse(result.value);
  };

  table.post(
    "/apps/:installationId/methods/:name",
    appRoute(),
    async (context, { principal }) => {
      const installation = await enabled(context);
      if (installation === null) return refusal(404, "Not found");
      startTime(context, "method", "admission and Instance call");
      const response = await executeMethod(
        installation,
        await releaseOf(installation.release),
        principal,
        context.req.param("name"),
        context.req.raw,
        undefined,
        memberPageOrigin(principal, context.req.raw),
      );
      endTime(context, "method");
      return response;
    },
  );

  table.post(
    "/apps/:caller/calls/:appId/:method",
    member(),
    async (context, { principal }) => {
      const appId = context.req.param("appId");
      const method = context.req.param("method");
      let currentPrincipal: TenantPrincipal = principal;
      const select = async (
        installation: Installation,
        member: TenantPrincipal,
      ) => {
        const release = await releaseOf(installation.release);
        return {
          id: installation.installationId,
          releaseId: installation.release.releaseId,
          facts: await gateFacts(installation, release, member),
          value: { installation, release },
        };
      };
      return callMemberApp(
        {
          principal: {
            actor: principal.actor,
            role: "role" in principal ? principal.role : null,
          },
          async read(includeTargets) {
            const fresh = await host.auth.resolve(
              invocationCallerContext(
                principal,
                host.computerId ?? null,
                host.tenantId,
              ).actor,
            );
            if (fresh === null)
              return { principal: null, caller: null, targets: [] };
            currentPrincipal = fresh;
            const caller = await host.installations.get(
              context.req.param("caller"),
            );
            // A job's target is its holder in the directory Settings shows.
            const role = appRoleOfCallTarget(appId);
            const holder =
              includeTargets && role !== null
                ? (await host.workbench?.directory())?.roles[role]?.surfaceId
                : undefined;
            const rows = includeTargets
              ? (await host.installations.list()).filter(
                  (row) =>
                    row.status === "enabled" &&
                    (role === null
                      ? row.release.appId === appId
                      : addressKey({
                          kind: "installation",
                          installationId: row.installationId,
                        }) === holder),
                )
              : [];
            return {
              principal: {
                actor: fresh.actor,
                role: "role" in fresh ? fresh.role : null,
              },
              caller:
                caller?.status === "enabled"
                  ? await select(caller, fresh)
                  : null,
              targets: await Promise.all(rows.map((row) => select(row, fresh))),
            };
          },
          execute: ({ installation, release }, recheck) =>
            executeMethod(
              installation,
              release,
              currentPrincipal,
              method,
              context.req.raw,
              async () => (await recheck()) ?? currentPrincipal,
            ),
        },
        appId,
        method,
      );
    },
  );

  // Present errors only at the host's document boundary. App assets, transports
  // and API responses retain their status, headers and machine-readable body.
  const appEntry = match("/apps/:installationId/", { decode: false });
  const previewEntryPath = match<{ computerId: string; port: string }>(
    "/computers/:computerId/ports/:port",
    { decode: false },
  );
  const documentResponse = async (
    request: Pick<Request, "url" | "method" | "headers">,
    response: Response,
  ) => {
    const path = new URL(request.url).pathname;
    const previewTarget =
      host.portPreviewEntry === true ? previewEntryPath(path) : false;
    if (capabilityRoutes.some((route) => route.matches(path))) return response;
    const document =
      parseAccept(request.headers.get("Accept") ?? "").find(
        (entry) =>
          entry.q > 0 && ["text/html", "application/json"].includes(entry.type),
      )?.type === "text/html" &&
      ((request.method === "GET" &&
        (Boolean(appEntry(path)) ||
          ![
            "/api",
            "/ui",
            "/ui-entry",
            "/_oyster",
            "/apps",
            "/mcp",
            "/git",
          ].some(
            (prefix) => path === prefix || path.startsWith(`${prefix}/`),
          ))) ||
        (request.method === "POST" &&
          (path === "/login" || Boolean(previewTarget))));
    if (!document || response.status < 400) return response;
    const previewEntry =
      request.method === "POST" && previewTarget
        ? await portPreviewRefusalEntry(response, {
            action: path,
            computerId: previewTarget.params.computerId,
            port: previewTarget.params.port,
          })
        : undefined;
    const state =
      path === "/login" && [400, 401].includes(response.status)
        ? "login-invalid"
        : response.status === 403
          ? "access-denied"
          : response.status >= 500
            ? "server-error"
            : "not-found";
    let rendered: Response;
    try {
      rendered = previewEntry
        ? await previewPage(
            await namedPreviewEntry(request, previewEntry),
            response.status,
          )
        : await page(state, { status: response.status });
    } catch (cause) {
      if (!(cause instanceof PageAssetsLoadError)) throw cause;
      console.error(
        "Host page assets unavailable; serving recovery document",
        cause,
      );
      rendered = await renderHostPage(
        previewEntry
          ? {
              state: "open-preview",
              title,
              status: response.status,
              previewEntry,
            }
          : { state, title, status: response.status },
      );
    }
    // Keep timing, robots and retry metadata from the original refusal.
    response.headers.forEach((value, name) => {
      if (
        ![
          "content-type",
          "content-length",
          "content-encoding",
          "cache-control",
          "etag",
          "vary",
        ].includes(name)
      )
        rendered.headers.set(name, value);
    });
    if (previewEntry)
      for (const [name, value] of Object.entries(previewHeaders))
        rendered.headers.set(name, value);
    return rendered;
  };
  return {
    declarations: () => table.declarations(),
    serve: () => {
      const served = serveHost(table, authenticate, ports, {
        serverTiming: { totalDescription: "Oyster" },
        headers: [noIndex, standsAlone],
      });
      return {
        ...served,
        fetch: async (...args) =>
          documentResponse(args[0], await served.fetch(...args)),
        request: async (...args) => {
          const [input, init] = args;
          const request = {
            url:
              input instanceof Request
                ? input.url
                : new URL(input, "http://localhost").href,
            method:
              init?.method ?? (input instanceof Request ? input.method : "GET"),
            headers: new Headers(
              init?.headers ??
                (input instanceof Request ? input.headers : undefined),
            ),
          };
          return documentResponse(request, await served.request(...args));
        },
      };
    },
  };
}
