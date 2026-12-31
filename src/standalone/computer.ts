import {
  AppFailureCodec,
  homeInstructionsFailure,
} from "@fungi.computer/agar/failure";
import { oysterPrincipalId } from "../tenant.js";
import {
  homeInstructionsLimitMs,
  withinHomeInstructionsLimit,
} from "@fungi.computer/shiitake-extensions/home";
import { publicEgressEnabled } from "@fungi.computer/computer/egress";
import {
  computerStateSchema,
  computerBackendViewSchema,
  localBackendDetachSchema,
  type ComputerStopRequest,
} from "@fungi.computer/computer/fleet";
import {
  computerSizeResources,
  platformContainerResources,
} from "@fungi.computer/computer/backing";
import { HTTPException } from "hono/http-exception";
import { agentWorkspacePath } from "@fungi.computer/computer/files";
import { PortAccessError } from "@fungi.computer/computer/port-access";
import type { PortPreviewIssue } from "../port-preview-entry.js";
import {
  ComputerFileTooLargeError,
  ComputerFileWriteError,
  ComputerProcessNotFoundError,
  ComputerPortReservedError,
  maximumFileBytes,
  appComputerExecutionBudget,
  genericComputerExecutionBudget,
} from "@fungi.computer/computer-contract";
import {
  computerApiRequestSchema,
  type ComputerApiRequest,
} from "../computer-api.js";
import {
  computerSizeSchema,
  defaultComputerSize,
  hostedBackingSchema,
  type ComputerSize,
  type BackendRoute,
  type ContainerRuntimeStart,
  type HostedBacking,
} from "@fungi.computer/computer/backing";
import {
  appMethodRefusalStatus,
  type AppMethodRefusedReply,
} from "@fungi.computer/agar/backend";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import * as Schema from "effect/Schema";
import {
  computerPortsSchema,
  type ComputerPorts,
} from "@fungi.computer/agar/computer";
import type { ComputerCreateRequest } from "@fungi.computer/computer/fleet/inventory-wire";
import {
  computerCreateInputSchema,
  computerSizeOrder,
} from "@fungi.computer/agar/computer-contracts";
import { verifyRelease } from "../release.js";
import { r2ArtifactStore } from "../workers.js";
import { createBuildJobLog } from "../build/job-log.js";
import {
  createStandalonePreview,
  previewOrigins,
  PreviewConfigurationError,
  previewSelectorSchema,
  PreviewRefused,
  type PreviewSelector,
} from "./preview.js";
import { advertisedComputerCapabilities } from "./computer-capabilities.js";
import { FileRevisions } from "./file-revision.js";
import type { FileContent, FileRevisionAnswer } from "../files.js";
import { standaloneTenancy, type StandaloneTenancyEnv } from "./tenancy.js";
import { Base64 } from "effect/encoding";
import * as z from "zod";
import {
  ComputerPortConflictError,
  computerByteReadReplySchema,
  computerProcessSchema,
  installationProcessScope,
  processStartInputSchema,
  processStartToolInputSchema,
  computerServiceViewSchema,
  serviceListOutputSchema,
  serviceLogsOutputSchema,
  serviceRemoveOutputSchema,
  computerToolResultSchema,
  readOutputSchema,
} from "@fungi.computer/computer-contract";
import {
  ComputerDO as NativeComputerDO,
  type ComputerRestartOptions,
  ComputerOperationConflictError,
  ComputerBackendUnavailableError,
  OnBoxVmTimeoutError,
  OnBoxVmUnavailableError,
  type AttachedBackend,
  type ComputerEnv,
  type ComputerFilesRpc,
  isVaultExecutionContext,
  type VaultSecretGrant,
  withVaultExecution,
} from "@fungi.computer/computer";
import { withComputerRefusal } from "./computer-refusal.js";
import {
  patchInputSchema,
  patchOutputSchema,
} from "@fungi.computer/knapsack/files-patch";
import {
  ComputerFileConflict,
  ComputerFileMoveError,
  ComputerFileExistsError,
  ComputerFileRemoveError,
  type ComputerFileWriteBytesInput,
  computerExecutionRequestSchema,
  computerValueSchema,
  computerPortInputSchema,
  listInputSchema,
  listOutputSchema,
  readBytesInputSchema,
  writeInputSchema,
  replaceInputSchema,
  writeOutputSchema,
  mkdirOutputSchema,
  moveInputSchema,
  moveOutputSchema,
  removeInputSchema,
  removeOutputSchema,
  computerPortsOutputSchema,
  computerPortOutputSchema,
  computerPortRemovalOutputSchema,
  processListOutputSchema,
  processKillOutputSchema,
  processLogsInputSchema,
  processWaitInputSchema,
  processLogsOutputSchema,
  processWaitOutputSchema,
  computerOperationResultSchema,
  gitChangesCommand,
  gitChangesInputSchema,
  gitChangesOutputSchema,
  readGitChanges,
  type GitChangesOutput,
  mintComputerRequestId,
  processIdInputSchema,
  type ComputerExecutionHostHooks,
  type ComputerValue,
} from "@fungi.computer/computer-contract";
import {
  workflowGitExecutionEnvironment,
  workflowGitPassGrantSchema,
  type WorkflowGitCredential,
  type WorkflowGitPassGrant,
} from "@fungi.computer/braid/runtime";
import {
  checkComputerGrant,
  computerActionSchema,
  computerGrantSchema,
  ComputerBackingError,
  createFleetBacking,
  FleetGrantRefused,
  FleetLifecycle,
  type ComputerAction,
  type ComputerBackendView,
  type ComputerGrant,
  type LocalBackendAttachInput,
  type LocalBackendDetachInput,
} from "@fungi.computer/computer/fleet";
import { AppInstanceError, selectionOf } from "../index.js";
import { type FrameBindingMethods } from "../cloudflare.js";
import type { InvocationFrame } from "../invocation.js";
import { computerSlots } from "../computer.js";
import {
  FileDownloadChangedError,
  FileDownloadMixedError,
} from "../file-response.js";
import type { CapabilityEnv, OysterCapability } from "../host.js";
import {
  authorityOf,
  computer as computerRoute,
  keyFrameComputer,
  owner,
  reachesComputer,
  routes as routeTable,
} from "../authorization.js";
import type {
  OysterBindingRow,
  OysterInvocationHost,
  OysterWorkerEnv,
  OysterWorkspace,
} from "../workers.js";
import type { OysterKeys, OysterKeysLivePort } from "../workers-git.js";
import {
  awaitBuildReply,
  buildSessionTimeoutMs,
  oysterAppBuildTimeoutMs,
  type OysterBuildBackend,
} from "../app-builds.js";
import type { StandaloneRegistry } from "./registry.js";
import {
  ownerHoldsComputer,
  fleetResponse,
  fleetStatus,
  type StandaloneFleetRequest,
} from "./computer-fleet.js";
import { holdTerminal } from "./terminal-hold.js";
import type { TenantPrincipal, TenantScope } from "../tenant.js";
import {
  workflowGitStepGrant,
  type WorkflowGitStepEnv,
} from "./workflow-binding.js";

/** Native bindings selected by the standalone composition, never by an App. */
export type StandaloneComputerEnv = ComputerEnv &
  Pick<OysterWorkerEnv, "RELEASES"> &
  Readonly<{
    OYSTER_COMPUTER_ID: string;
    /** Local trials offer attached machines rather than hosted containers. */
    OYSTER_COMPUTER_BACKEND?: "local";
    COMPUTER: DurableObjectNamespace<ComputerDO>;
    /** The registry owns installations and this Computer's App build jobs. */
    REGISTRY: DurableObjectNamespace<StandaloneRegistry>;
    /** This single-tenant standalone's own named keys, for the `computer.use` grant check. */
    KEYS: DurableObjectNamespace<OysterKeys>;
    COMPUTER_PUBLIC_EGRESS?: string;
    OYSTER_ORIGIN?: string;
    OYSTER_PREVIEW_ORIGIN?: string;
    OYSTER_PREVIEW_DOMAIN?: string;
    OYSTER_OWNER_NAME?: string;
  }>;

/** Finite native results cross the Workers RPC mapping without recursive JSON types. */
export type StandaloneComputerResult =
  | z.output<typeof listOutputSchema>
  | Readonly<{
      path: string;
      byteOffset: number;
      content: string;
      encoding: "base64";
      truncated: boolean;
    }>
  | Readonly<{ error: "conflict" | "no_runtime" | "not_found" | "invalid" }>
  | Readonly<{ error: "into_itself" | "workspace_folder" | "read_only" }>
  | Readonly<{ error: "backend_unavailable" | "timeout" | "unavailable" }>
  | z.output<typeof writeOutputSchema>
  | z.output<typeof moveOutputSchema>
  | z.output<typeof removeOutputSchema>
  | GitChangesOutput
  | z.output<typeof mkdirOutputSchema>
  | z.output<typeof computerPortsOutputSchema>
  | z.output<typeof computerPortOutputSchema>
  | z.output<typeof computerPortRemovalOutputSchema>
  | z.output<typeof processListOutputSchema>
  | z.output<typeof processKillOutputSchema>
  | z.output<typeof processLogsOutputSchema>
  | z.output<typeof processWaitOutputSchema>
  | z.output<typeof computerServiceViewSchema>
  | z.output<typeof serviceListOutputSchema>
  | z.output<typeof serviceLogsOutputSchema>
  | z.output<typeof serviceRemoveOutputSchema>
  | z.output<typeof computerProcessSchema>
  | ComputerPorts["ports"][number]
  | z.output<typeof computerOperationResultSchema>
  | z.output<typeof readOutputSchema>
  | z.output<typeof computerToolResultSchema>;

const missingFile = z.lazy(() => z.object({ code: z.literal("ENOENT") }));
/** No machine is attached, or the attached one is offline. */
const noBackend = z.lazy(() =>
  z.object({ code: z.enum(["no_backend", "backend_unavailable"]) }),
);
// Request validators belong to the first Computer call, not Worker startup.
const workspaceId = z.lazy(() => computerGrantSchema.shape.computerId);
const command = z.lazy(() =>
  computerExecutionRequestSchema(appComputerExecutionBudget).omit({
    requestId: true,
    backend: true,
  }),
);
const empty = z.lazy(() => z.strictObject({}));
// Frame-bound callers never supply requestScope; the host mints it from the
// invoking frame's installation. The replay key is the frame's idempotency key
// when the host attests one (a Workflow node). A caller it attests none for,
// such as an external key over MCP, names its own requestId, which Shed
// passes through (see computerInvocation's "processStart" case).
const processStart = z.lazy(() =>
  processStartInputSchema
    .omit({
      requestId: true,
      requestScope: true,
    })
    .extend({ requestId: processStartInputSchema.shape.requestId.optional() }),
);
// Request identity travels only in Idempotency-Key; requestScope is host-minted.
const processStartHttpBody = z.lazy(() =>
  processStartInputSchema.omit({
    requestScope: true,
    requestId: true,
  }),
);
const processStartReply = z.lazy(() =>
  z.union([
    computerProcessSchema,
    z.strictObject({ error: z.enum(["conflict", "no_runtime"]) }),
  ]),
);
const bindingWrite = z.lazy(() =>
  writeInputSchema.extend({
    expectedContent: replaceInputSchema.shape.expectedContent.optional(),
  }),
);
const bindingMkdir = z.lazy(() =>
  z.strictObject({ path: writeInputSchema.shape.path }),
);
const bindingRemove = z.lazy(() =>
  removeInputSchema.refine(
    (input) => !input.path.split("/").includes(".."),
    "A path with .. is refused",
  ),
);
const bindingGitChanges = z.lazy(() =>
  gitChangesInputSchema.refine(
    (input) => !input.path.split("/").includes(".."),
    "A path with .. is refused",
  ),
);
const allActions = new Set(computerActionSchema.options);
const terminalGrantHeader = "X-Oyster-Computer-Grant";
const terminalGrant = z.lazy(() =>
  computerGrantSchema.extend({
    actions: z
      .array(computerActionSchema)
      .transform((actions) => new Set(actions)),
    /** Whose retained shells this upgrade may reattach to. */
    terminalOwner: z.string().min(1),
  }),
);

function grant(computerId: string, actor: string): ComputerGrant {
  return {
    computerId,
    actions: allActions,
    expiresAt: Date.now() + 60_000,
    provenance: { actor },
  };
}

/**
 * The Computer grant actor for a principal `authorization.ts` lets reach this
 * Computer; null otherwise. `keysLive` is the one owner-checked port every
 * caller reaches a key's liveness through (the same one `host.keys.live`
 * is); a caller with none -- the Media binding's own workspace selection
 * never calls through to a principal at all -- fails every key closed.
 */
async function computerActor(
  principal: TenantPrincipal,
  keysLive: OysterKeysLivePort | undefined,
  computerId: string,
): Promise<string | null> {
  const authority = await authorityOf(principal, {
    liveKey: keysLive ?? (() => Promise.resolve(null)),
    appToolPolicy: () => null,
    computerId,
  });
  return reachesComputer(authority, computerId)
    ? JSON.stringify(principal)
    : null;
}

/** Native calls that only read the Workspace; every other call may change it. */
const readOnlyCalls: ReadonlySet<string> = new Set([
  "read",
  "list",
  "list_processes",
  "process_logs",
  "wait_process",
  "list_services",
  "service_logs",
]);

/** Each advertised Computer tool, the grant action that accepts it, and its result. */
const computerTools = {
  read: { action: "files.read", output: readOutputSchema },
  list: { action: "files.list", output: listOutputSchema },
  write: { action: "files.write", output: writeOutputSchema },
  move: { action: "files.move", output: moveOutputSchema },
  mkdir: { action: "mkdir", output: mkdirOutputSchema },
  bash: { action: "bash", output: computerToolResultSchema },
  exec: { action: "exec", output: computerToolResultSchema },
  start_process: { action: "processStart", output: computerProcessSchema },
  list_processes: { action: "processList", output: processListOutputSchema },
  kill_process: { action: "processKill", output: processKillOutputSchema },
  process_logs: { action: "processLogs", output: processLogsOutputSchema },
  wait_process: { action: "processWait", output: processWaitOutputSchema },
  declare_service: {
    action: "serviceDeclare",
    output: computerServiceViewSchema,
  },
  list_services: { action: "serviceList", output: serviceListOutputSchema },
  service_logs: { action: "serviceLogs", output: serviceLogsOutputSchema },
  stop_service: { action: "serviceStop", output: computerServiceViewSchema },
  start_service: { action: "serviceStart", output: computerServiceViewSchema },
  restart_service: {
    action: "serviceRestart",
    output: computerServiceViewSchema,
  },
  remove_service: {
    action: "serviceRemove",
    output: serviceRemoveOutputSchema,
  },
} as const satisfies Record<
  string,
  Readonly<{ action: ComputerAction; output: z.ZodType }>
>;
const computerTool = z.enum([
  "read",
  "list",
  "write",
  "move",
  "mkdir",
  "bash",
  "exec",
  "start_process",
  "list_processes",
  "kill_process",
  "process_logs",
  "wait_process",
  "declare_service",
  "list_services",
  "service_logs",
  "stop_service",
  "start_service",
  "restart_service",
  "remove_service",
]);

/**
 * A port-preview listing, or the typed refusal the owner route presents with
 * {@link appMethodRefusalStatus}. A refusal never escapes as a 500.
 */
export type ComputerPortPreviewsReply =
  Readonly<{ kind: "ok"; value: ComputerPorts }> | AppMethodRefusedReply;

const previewRefusal = {
  kind: "refused",
  code: "forbidden",
  message:
    "Port previews belong to the current owner of an enabled installation.",
} satisfies AppMethodRefusedReply;

/**
 * The Computer owner's bindings: the standalone Computer env plus the tenancy
 * registry that names the live canonical owner a port preview must belong to.
 */
export type StandaloneComputerOwnerEnv = StandaloneComputerEnv &
  StandaloneTenancyEnv &
  Readonly<{
    /** Each Workflows library's run owner issues its own Git credentials. */
    WORKFLOW_RUNS: Readonly<{
      getByName(libraryId: string): StandaloneWorkflowGitIssuer;
    }>;
    /** Each Agent directory owns its Agents' Vault secrets. */
    AGENT_DIRECTORY: Readonly<{
      getByName(directoryName: string): StandaloneVaultGrantOwner;
    }>;
  }>;

/** Which secrets one Agent holds now, for its command's references. */
export type StandaloneVaultGrantOwner = Readonly<{
  computerVaultGrants(agentId: string): Promise<readonly VaultSecretGrant[]>;
}>;

/** The library run owner's per-invocation Workflow Git credential ports. */
export type StandaloneWorkflowGitIssuer = Readonly<{
  issueWorkflowGit(
    invocationId: string,
    grant: WorkflowGitPassGrant,
  ): Promise<WorkflowGitCredential>;
  renewWorkflowGit(
    invocationId: string,
    grant: WorkflowGitPassGrant,
  ): Promise<void>;
  closeWorkflowGit(
    invocationId: string,
    grant: WorkflowGitPassGrant,
  ): Promise<void>;
}>;

/** The non-secret context a native command carries for its admitted Git step. */
const workflowGitExecutionContextSchema = z.lazy(() =>
  z.strictObject({ workflowGit: workflowGitPassGrantSchema }),
);

/** The Worker's terminal route reaches this native fetch through the stub. */
export type ComputerFetch = {
  fetch(request: Request): Promise<Response>;
};

/** The additional native doors an attached Agent may use on this Computer. */
export type StandaloneAgentComputerRpc = ComputerFilesRpc &
  Readonly<{
    tool(
      authority: ComputerGrant,
      capabilityId: string,
      input: ComputerValue,
    ): Promise<StandaloneComputerResult>;
    filePatch(
      authority: ComputerGrant,
      input: z.output<typeof patchInputSchema>,
    ): Promise<z.output<typeof patchOutputSchema>>;
    fileWrite(
      authority: ComputerGrant,
      path: string,
      content: FileContent,
    ): Promise<void>;
    fileCreate(
      authority: ComputerGrant,
      path: string,
      content: FileContent,
    ): Promise<"created" | "exists">;
  }>;

const sizeTable =
  "CREATE TABLE IF NOT EXISTS oyster_computer_size (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), size TEXT NOT NULL CHECK (size IN ('small','default','large'))) STRICT";

/**
 * The size fixed at creation. The configured Computer and the build Computer
 * are never created by the fleet, so they have no row and run at the default
 * size; refusing them would fail every container start and App build.
 */
export function standaloneComputerSize(
  sql: WatchdogSqliteOwner["sql"],
): ComputerSize {
  sql.exec(sizeTable);
  const row = sql
    .exec("SELECT size FROM oyster_computer_size WHERE singleton=1")
    .toArray()[0];
  return row === undefined
    ? defaultComputerSize
    : computerSizeSchema.parse(row.size);
}

/** Set once the Workspace root's Home AGENTS.md has been copied under /workspace. */
const homeInstructionsRootMarker = "home-instructions-root:v1";

/** Preserve only native, known Home-file failures before RPC drops their type. */
function homeFileFailure(
  path: string,
  operation: "read" | "save",
  cause: unknown,
): Error | undefined {
  if (path !== agentWorkspacePath("AGENTS.md")) return undefined;
  const failure = (reason: Parameters<typeof homeInstructionsFailure>[1]) =>
    AppFailureCodec.toRpcError(homeInstructionsFailure(operation, reason));
  if (cause instanceof ComputerBackendUnavailableError)
    return failure("not_ready");
  if (
    cause instanceof OnBoxVmTimeoutError ||
    (cause instanceof DOMException && cause.name === "TimeoutError")
  )
    return failure("timed_out");
  if (cause instanceof OnBoxVmUnavailableError) return failure("unavailable");
  if (cause instanceof ComputerFileWriteError) return failure(cause.reason);
  return undefined;
}

/** Durable workspace and existing backings, with fleet checks at native acceptance. */
export class ComputerDO
  extends NativeComputerDO
  implements ComputerFetch, StandaloneAgentComputerRpc
{
  #backends: readonly AttachedBackend[] | undefined;
  #preview: ReturnType<typeof createStandalonePreview> | undefined;
  #lifecycle: FleetLifecycle | undefined;

  constructor(
    state: DurableObjectState,
    private readonly previewBindings: StandaloneComputerOwnerEnv,
  ) {
    // The Computer's HTTP(S) egress goes only through the gateway the
    // standalone Worker exports beside this object.
    super(state, {
      ...previewBindings,
      COMPUTER_EGRESS: (options) =>
        state.exports.OysterComputerEgress({ props: options.props }),
    });
  }

  #homeInstructionsCopied: Promise<void> | undefined;
  #homeInstructionsDone = false;
  #files: FileRevisions | undefined;

  /** The Workspace file revision every changing door raises; see {@link fileRevision}. */
  get #revisions(): FileRevisions {
    this.#files ??= new FileRevisions({ sql: this.state.storage.sql });
    return this.#files;
  }

  // Every door that may change the Workspace (an Agent's file tools, a
  // command, a process, a service, an App's own write) runs through one of
  // these native operations, so each raises the file revision when it ends.
  protected override callAfterAcceptance(
    ...[capabilityId, input, accept, context]: Parameters<
      NativeComputerDO["callAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["callAfterAcceptance"]> {
    const name = z.string().safeParse(capabilityId);
    if (name.success && readOnlyCalls.has(name.data))
      return super.callAfterAcceptance(capabilityId, input, accept, context);
    return this.#revisions.around(accept, (accepted) =>
      super.callAfterAcceptance(capabilityId, input, accepted, context),
    );
  }

  protected override writeFileAfterAcceptance(
    ...[input, content, accept, arrival]: Parameters<
      NativeComputerDO["writeFileAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["writeFileAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.writeFileAfterAcceptance(input, content, accepted, arrival),
    );
  }

  protected override applyPatchAfterAcceptance(
    ...[input, accept]: Parameters<
      NativeComputerDO["applyPatchAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["applyPatchAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.applyPatchAfterAcceptance(input, accepted),
    );
  }

  protected override writeTextAfterAcceptance(
    ...[input, accept]: Parameters<NativeComputerDO["writeTextAfterAcceptance"]>
  ): ReturnType<NativeComputerDO["writeTextAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.writeTextAfterAcceptance(input, accepted),
    );
  }

  protected override replaceFileIfUnchangedAfterAcceptance(
    ...[input, accept]: Parameters<
      NativeComputerDO["replaceFileIfUnchangedAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["replaceFileIfUnchangedAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.replaceFileIfUnchangedAfterAcceptance(input, accepted),
    );
  }

  protected override executeOperationAfterAcceptance(
    ...[input, accept, ...rest]: Parameters<
      NativeComputerDO["executeOperationAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["executeOperationAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.executeOperationAfterAcceptance(input, accepted, ...rest),
    );
  }

  protected override startProcessAfterAcceptance(
    ...[input, accept, context]: Parameters<
      NativeComputerDO["startProcessAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["startProcessAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.startProcessAfterAcceptance(input, accepted, context),
    );
  }

  protected override killProcessAfterAcceptance(
    ...[input, accept]: Parameters<
      NativeComputerDO["killProcessAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["killProcessAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.killProcessAfterAcceptance(input, accepted),
    );
  }

  override serviceToolAfterAcceptance(
    ...[tool, input, accept]: Parameters<
      NativeComputerDO["serviceToolAfterAcceptance"]
    >
  ): ReturnType<NativeComputerDO["serviceToolAfterAcceptance"]> {
    return this.#revisions.around(accept, (accepted) =>
      super.serviceToolAfterAcceptance(tool, input, accepted),
    );
  }

  /**
   * The Workspace file revision once it moves past `after`, or the same one
   * after `waitMs`. Accepted as a listing, the same grant `/files` reads with.
   * `caller` names the App installation and principal that wait, so one
   * caller can displace only its own waits.
   */
  async fileRevision(
    authority: ComputerGrant,
    caller: string,
    after: number | null,
    waitMs: number,
  ): Promise<FileRevisionAnswer> {
    this.#accept(authority, "files.list");
    return await this.#revisions.next(caller, after, waitMs);
  }

  /**
   * Once per Computer, copy an owner's Home AGENTS.md from the Workspace root,
   * where the owner editor used to write it and no guest could see it, to
   * /workspace/AGENTS.md, the file an Agent's relative path names. The root copy
   * is kept. The copy pulls every attached guest first and happens only while
   * /workspace/AGENTS.md is absent: when both exist, nothing changes, the
   * conflict is logged and the Agent uses the /workspace file. A guest that
   * cannot be pulled leaves the marker unset, so the next request tries again.
   */
  protected override async prepareFiles(): Promise<void> {
    if (this.#homeInstructionsDone) return;
    this.#homeInstructionsCopied ??= this.#copyHomeInstructions().finally(
      () => {
        this.#homeInstructionsCopied = undefined;
      },
    );
    await this.#homeInstructionsCopied;
  }

  async #copyHomeInstructions(): Promise<void> {
    try {
      if (
        (await this.state.storage.get(homeInstructionsRootMarker)) !== undefined
      ) {
        this.#homeInstructionsDone = true;
        return;
      }
      const copied = await this.copyWorkspaceFileIfFree(
        "/AGENTS.md",
        agentWorkspacePath("AGENTS.md"),
      );
      if (copied === "unknown") return;
      if (copied === "conflict")
        console.warn("home-instructions-root-conflict", {
          computerId: this.#id(),
        });
      await this.state.storage.put(homeInstructionsRootMarker, true);
      this.#homeInstructionsDone = true;
    } catch (cause) {
      console.error("Home AGENTS.md copy under /workspace failed", cause);
    }
  }

  /**
   * The configured Computer predates the name record, and the container's
   * object-id reconnect wakes it nameless after every redeploy; it learns its
   * name from the configured id once the namespace verifies it.
   */
  protected override nameCandidates(): readonly string[] {
    return [this.previewBindings.OYSTER_COMPUTER_ID];
  }

  #fleetLifecycle(): FleetLifecycle {
    if (this.#lifecycle !== undefined) return this.#lifecycle;
    this.#lifecycle = new FleetLifecycle({
      storage: this.state.storage,
      alarm: this.state,
      computerId: this.#id(),
      runtimeWatchMs: undefined,
      backend: {
        state: this.state,
        onBoxVmHost: (hostId) => this.onBoxVmHost(hostId),
        hostedContainerHost: (backing) => this.hostedContainerHost(backing),
        readyWorkspace: () => this.readyWorkspace(),
        workspace: () => this.workspace(),
        syncRecycledWorkspace: (backing, runtimeId, options) =>
          this.saveTerminalWorkspace(backing, runtimeId, options),
        attachedBackends: () => this.attachedBackends(),
        describeBackends: () => this.describeBackends(),
        requireHostedRoute: () => this.requireHostedRoute(),
        containerRunning: (backing) => this.containerRunning(backing),
        endedByIdleSleep: (backendId) => {
          this.endedByIdleSleep(backendId);
        },
        endedByPlannedStop: (backendId) => {
          this.endedByPlannedStop(backendId);
        },
        hasRunningProcesses: (backendId, since) =>
          this.hasRunningProcesses(backendId, since),
        // Standalone boots use the native host directly, not Hub's admission queue.
        vmQueuePosition: () => Promise.resolve(null),
        terminalAttached: (backing, runtimeId) =>
          this.terminalAttached(backing, runtimeId),
      },
    });
    return this.#lifecycle;
  }

  // The shared lifecycle saves an idle Computer's files and then stops it. It
  // sees only what these hooks tell it, the same ones the Hub forwards: a
  // runtime that started, work and connections that keep it up, and the alarm.

  protected override containerRuntimeStarted(
    start: ContainerRuntimeStart,
  ): void {
    this.#fleetLifecycle().containerRuntimeStarted(start);
  }

  /** Hosted work is activity, and waits out an idle save already under way. */
  async #whileRunning<T>(
    backing: HostedBacking,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await this.#fleetLifecycle().run(
        grant(this.#id(), "oyster-lifecycle"),
        backing,
        run,
      );
    } finally {
      this.#reportLifecycle();
    }
  }

  protected override async runOnBackend<T>(
    route: Extract<BackendRoute, { kind: "routed" }>,
    run: () => Promise<T>,
  ): Promise<T> {
    if (route.backend.kind === "local") return await run();
    return await this.#whileRunning(route.backend, run);
  }

  protected override withHostedResponse(
    backing: HostedBacking,
    run: () => Promise<Response>,
  ): Promise<Response> {
    return this.#whileRunning(backing, async () =>
      this.#fleetLifecycle().trackResponse(backing, await run()),
    );
  }

  protected override withTerminalResponse(
    backing: HostedBacking,
    run: () => Promise<Response>,
  ): Promise<Response> {
    return this.#whileRunning(backing, async () =>
      this.#fleetLifecycle().trackResponse(backing, await run(), {
        terminal: true,
      }),
    );
  }

  override async alarm(): Promise<void> {
    const lifecycle = this.#fleetLifecycle();
    // Arm the next look before any I/O, and again on the way out: a pass that
    // throws must leave the idle watch behind.
    await lifecycle.keepRuntimeWatch();
    try {
      await lifecycle.observe();
      // Nobody is billed for a self-hosted Computer: its intervals end here.
      lifecycle.usage.acknowledge(lifecycle.usage.pending());
    } finally {
      this.#reportLifecycle();
      await lifecycle.keepRuntimeWatch();
    }
  }

  /** Say why an idle save or stop did not happen; the Computer stays up. */
  #reportLifecycle(): void {
    const lifecycle = this.#fleetLifecycle();
    for (const fact of lifecycle.takeFacts())
      if (fact.kind === "diagnostic")
        console.error(fact.event, { code: fact.code, cause: fact.cause });
    for (const stuck of lifecycle.takeStuckSaves())
      console.error("computer_save_stuck", stuck);
  }

  /** The size fixed at creation, or the default for a non-fleet Computer. */
  protected override computerSize(): ComputerSize {
    return standaloneComputerSize(this.state.storage.sql);
  }

  /** Install the fleet's creation projection before exposing its new identity. */
  initializeFleetBackings(
    backings: readonly AttachedBackend[],
    size: ComputerSize,
  ): void {
    this.state.storage.sql.exec(sizeTable);
    this.state.storage.sql.exec(
      "INSERT OR IGNORE INTO oyster_computer_size (singleton, size) VALUES (1, ?)",
      size,
    );
    const owner = createFleetBacking(this.state.storage);
    owner.ensure();
    this.#backends = owner.computerCreated(
      this.#id(),
      z.array(hostedBackingSchema).parse(backings),
    ).backends;
  }

  /**
   * The attached set changed in storage: rebuild the Workspace now, so a
   * detached machine's live connection closes before the control returns.
   */
  #attachedSetChanged(): void {
    this.#backends = undefined;
    this.workspace();
  }

  /** The owner's attached backends with live status. Reads wake nothing. */
  readBackends(authority: ComputerGrant, actor: string): ComputerBackendView[] {
    this.#accept(authority, "backing");
    // Describing first gives a never-used Computer its creation record.
    const described = this.describeBackends();
    const owners = createFleetBacking(this.state.storage).localOwners(
      this.#id(),
    );
    return described.map((backend) => {
      const view = {
        id: backend.id,
        kind: backend.kind,
        status: backend.status,
        queuePosition: null,
        hostId: backend.hostId ?? null,
        hostLabel: backend.hostLabel ?? null,
        folderLabel: backend.folderLabel ?? null,
        detachable: owners.get(backend.id) === actor,
      };
      return backend.saveProblem === undefined
        ? view
        : { ...view, saveProblem: backend.saveProblem };
    });
  }

  /** Attach the owner's machine; a replay of the same request returns it. */
  attachLocalBackend(
    authority: ComputerGrant,
    actor: string,
    input: LocalBackendAttachInput,
  ) {
    this.#accept(authority, "backing");
    // The default Computer gains its creation record on first read.
    this.attachedBackends();
    try {
      const result = createFleetBacking(this.state.storage).attachLocal(actor, {
        ...input,
        computerId: this.#id(),
      });
      this.#attachedSetChanged();
      return { backendId: result.backendId };
    } catch (cause) {
      if (cause instanceof ComputerBackingError) return { error: cause.code };
      throw cause;
    }
  }

  /** Detach the owner's machine and close its live connection. */
  detachLocalBackend(
    authority: ComputerGrant,
    actor: string,
    input: LocalBackendDetachInput,
  ) {
    this.#accept(authority, "backing");
    this.attachedBackends();
    try {
      const result = createFleetBacking(this.state.storage).detachLocal(actor, {
        ...input,
        computerId: this.#id(),
      });
      this.#attachedSetChanged();
      return { detached: result.detached };
    } catch (cause) {
      if (cause instanceof ComputerBackingError) return { error: cause.code };
      throw cause;
    }
  }

  /** An admitted fleet control starts exactly this Computer's hosted backend. */
  async startHostedComputer(authority: ComputerGrant) {
    this.#accept(authority, "start");
    if (this.previewBindings.OYSTER_COMPUTER_BACKEND === "local") {
      const state = await this.#fleetLifecycle().readComputerState();
      return state.state === "running"
        ? state
        : { error: "no_runtime" as const };
    }
    // celld without COMPUTER_VM_DEFAULT_HOST, or Workers without containers.
    if (this.buildBackend().kind === "no_backend")
      return {
        error: "no_backend" as const,
        message: "This Oyster has no machine for its Computers.",
      };
    try {
      return await this.#fleetLifecycle().startHostedComputer(
        async (backing, run) => {
          this.#accept(authority, "start");
          await this.#whileRunning(backing, run);
        },
      );
    } catch (cause) {
      return this.unresponsiveComputer(cause);
    }
  }

  /** The registry admits the owner; the shared owner saves before stopping. */
  async restartHostedComputer(
    authority: ComputerGrant,
    runtimeId: string,
    options: ComputerRestartOptions = {},
  ) {
    this.#accept(authority, "stop");
    this.#accept(authority, "start");
    const route = this.hostedRoute();
    if (!route || !runtimeId) return { error: "no_runtime" as const };
    // An idle save already under way finishes first, as on the Hub.
    const lifecycle = this.#fleetLifecycle();
    while (lifecycle.inRuntimeMaintenance)
      await lifecycle.awaitRuntimeMaintenance();
    if (lifecycle.hasPendingOperations) return { error: "busy" as const };
    try {
      if (!(await this.discardHostedRuntime(authority, runtimeId, options)))
        return { error: "runtime_changed" as const };
      return await this.startHostedComputer(authority);
    } catch (cause) {
      return this.unresponsiveComputer(cause);
    }
  }

  /** An admitted fleet control stops exactly this Computer's hosted backend. */
  async stopHostedComputer(
    authority: ComputerGrant,
    request?: ComputerStopRequest,
  ) {
    this.#accept(authority, "stop");
    if (this.previewBindings.OYSTER_COMPUTER_BACKEND === "local")
      return { error: "no_runtime" as const };
    try {
      const result = await this.#fleetLifecycle().stopHostedComputer(request);
      return "error" in result ? { error: "busy" as const } : result;
    } catch (cause) {
      return this.unresponsiveComputer(cause);
    }
  }

  /** Observe an admitted fleet Computer without starting its backend. */
  async readHostedComputerState(authority: ComputerGrant) {
    this.#accept(authority, "start");
    const state = await this.#fleetLifecycle().readComputerState();
    if (state.state !== "running") return state;
    return {
      ...state,
      ...(await this.hostedRuntimeState()),
    };
  }

  #previewGrant(ownerId: string): ComputerGrant {
    return {
      computerId: this.#id(),
      actions: new Set(["listPorts"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: `owner:${ownerId}` },
    };
  }

  /**
   * A preview selector names the owner by tenant member ID. The configured
   * OYSTER_OWNER_NAME is only the owner's sign-in subject, so the selector is
   * compared against the live canonical owner membership on every check.
   */
  async #previewInstallation(selector: PreviewSelector) {
    const owner = await (await standaloneTenancy(this.previewBindings)).owner();
    if (selector.ownerId !== owner?.actor.memberId)
      throw new PreviewRefused("owner_required");
    const current = await this.previewBindings.REGISTRY.getByName(
      "registry",
    ).get(selector.installationId);
    if (
      current === null ||
      "kind" in current ||
      current.status !== "enabled" ||
      JSON.stringify(selectionOf(current)) !==
        JSON.stringify(selector.selection) ||
      current.release.artifact.artifactDigest !== selector.artifactDigest
    )
      throw new PreviewRefused("app_not_allowed");
    return current;
  }

  async #currentPreview(selector: PreviewSelector): Promise<void> {
    const current = await this.#previewInstallation(selector);
    const verified = await verifyRelease(
      r2ArtifactStore(this.previewBindings.RELEASES),
      current.release,
      undefined,
      false,
    );
    if (!verified.declaration?.capabilities.includes("computer.execute"))
      throw new PreviewRefused("app_not_allowed");
    await this.#previewInstallation(selector);
  }

  async #previewOwner() {
    if (this.#preview !== undefined) return this.#preview;
    const origins = await previewOrigins(this.previewBindings);
    if (origins instanceof PreviewConfigurationError)
      throw new PreviewRefused("preview_not_configured", { cause: origins });
    await this.listPortsAfterAcceptance(() => undefined);
    this.#preview = createStandalonePreview(
      this.state.storage,
      this.#id(),
      origins,
      {
        accept: (ownerId) => {
          this.#accept(this.#previewGrant(ownerId), "listPorts");
        },
        isOwner: async (ownerId) =>
          (await (await standaloneTenancy(this.previewBindings)).owner())?.actor
            .memberId === ownerId,
        keyRefusal: async (keyId) => {
          const reach = keyFrameComputer(
            await this.previewBindings.KEYS.getByName("keys").live(keyId),
            this.#id(),
          );
          if (reach.kind === "refused") return reach.reason;
          if (reach.kind === "owner-computer") return "wrong_computer";
          return (await ownerHoldsComputer(
            this.previewBindings.REGISTRY.getByName("registry"),
            reach.owner,
            this.#id(),
          ))
            ? null
            : "revoked";
        },
        forward: (port, request, accept) =>
          this.portPreviewAfterAcceptance(port, request, accept),
      },
    );
    return this.#preview;
  }

  /**
   * A read-only preflight over the maintained hosted-route selector. A
   * platform container needs a container-enabled Durable Object: a Worker run
   * without containers (`oyster try` runs Wrangler with
   * `--enable-containers=false`) has no machine to build on.
   */
  buildBackend(): OysterBuildBackend {
    const route = this.hostedRoute();
    return route === undefined ||
      (route.backing.kind === "platform-container" &&
        this.state.container === undefined)
      ? { kind: "no_backend" }
      : { kind: "hosted" };
  }

  /**
   * Run one App build job's fixed command, under the build budget. The
   * registry that minted the job re-admits it for this Computer first.
   */
  async runBuild(input: {
    jobId: string;
    command: string;
    timeoutMs: number;
  }): Promise<
    Readonly<{
      output: {
        exitCode: number | null;
        stderr: string;
      } | null;
      log: import("../build/job-log.js").BuildJobLog;
    }>
  > {
    const admitted = await this.previewBindings.REGISTRY.getByName(
      "registry",
    ).admitBuildExecution(input.jobId, this.state.id.toString());
    if (!admitted) throw new AppInstanceError("revoked");
    const log = await createBuildJobLog();
    const workspace = this.workspace();
    const result = await awaitBuildReply(
      this.executeOperationAfterAcceptance(
        {
          command: input.command,
          cwd: "/workspace",
          timeoutMs: input.timeoutMs,
          requestId: mintComputerRequestId(),
        },
        () => undefined,
        "hosted",
        { maximumTimeMs: oysterAppBuildTimeoutMs },
        undefined,
        undefined,
        {
          onEvent(event) {
            if (event.name === "stdout" || event.name === "stderr")
              log.append(event.value);
          },
        },
      ),
      buildSessionTimeoutMs,
    );
    if (result === undefined) {
      // Workspace drops its cached connections synchronously before closing
      // them. Never wait for the unresponsive transport to acknowledge close.
      this.state.waitUntil(workspace.close());
      return { output: null, log: log.finish() };
    }
    const output = z
      .object({ exitCode: z.number().nullable(), stderr: z.string() })
      .safeParse(result.output);
    return {
      output: output.success ? output.data : null,
      log: log.finish(),
    };
  }

  /** List reusable owner entry URLs for every exposed port, or refuse typed. */
  async portPreviews(
    authority: ComputerGrant,
    selectorInput: PreviewSelector,
  ): Promise<ComputerPortPreviewsReply> {
    try {
      return {
        kind: "ok",
        value: await this.#portPreviews(authority, selectorInput),
      };
    } catch (cause) {
      if (cause instanceof PreviewRefused || cause instanceof PortAccessError)
        return previewRefusal;
      throw cause;
    }
  }

  async #portPreviews(
    authority: ComputerGrant,
    selectorInput: PreviewSelector,
  ): Promise<ComputerPorts> {
    const selector = Schema.decodeUnknownSync(previewSelectorSchema)(
      selectorInput,
    );
    if (authority.provenance.actor !== `owner:${selector.ownerId}`)
      throw new PreviewRefused("app_not_allowed");
    this.#accept(authority, "listPorts");
    await this.#currentPreview(selector);
    const ports = await this.listPortsAfterAcceptance(() => {
      this.#accept(authority, "listPorts");
    });
    const projected: ComputerPorts["ports"][number][] = [];
    for (const port of ports.ports) {
      projected.push({
        port,
        previewUrl: (await this.#previewOwner()).entry(port),
        openMode: "external-only",
      });
    }
    return Schema.decodeUnknownSync(computerPortsSchema)({ ports: projected });
  }

  async issuePortConnect(
    ownerId: string,
    port: number,
  ): Promise<PortPreviewIssue> {
    const owner = await (await standaloneTenancy(this.previewBindings)).owner();
    if (owner?.actor.memberId !== ownerId)
      return { kind: "refused", reason: "owner_required" };
    try {
      const issued = await (
        await this.#previewOwner()
      ).issueOwner(ownerId, port);
      return { kind: "issued", previewUrl: issued.previewUrl };
    } catch (cause) {
      if (cause instanceof PreviewRefused)
        return { kind: "refused", reason: cause.reason };
      if (
        cause instanceof PortAccessError &&
        (cause.reason === "unexposed" || cause.reason === "capacity")
      )
        return { kind: "refused", reason: cause.reason };
      throw cause;
    }
  }

  /** A key ticket names its live Computer grant, independently of owner cookies. */
  async issueKeyPortConnect(
    keyId: string,
    port: number,
  ): Promise<ComputerPorts["ports"][number]> {
    try {
      const issued = await (await this.#previewOwner()).issueKey(keyId, port);
      return { port, previewUrl: issued.previewUrl, openMode: "external-only" };
    } catch (cause) {
      if (cause instanceof PreviewRefused || cause instanceof PortAccessError)
        throw new AppInstanceError("revoked");
      throw cause;
    }
  }

  async portPreview(port: number, request: Request): Promise<Response> {
    return (await this.#previewOwner()).fetch(port, request);
  }

  #id(): string {
    const name = this.computerName();
    if (name === undefined)
      throw new Error("Computer woken by object id before any named wake");
    return workspaceId.parse(name);
  }

  /**
   * The host side of native execution (Computer ABI 0edb0e4a): the grant's
   * library run owner issues one credential for the invocation and the
   * Computer hands it only to that command's Git environment.
   */
  protected override executionHooks(): ComputerExecutionHostHooks {
    // An Agent command's references come from the directory its grant names.
    const vault = this.vaultExecutionHooks({
      grants: ({ owner, subject }) =>
        subject.kind === "agent"
          ? this.previewBindings.AGENT_DIRECTORY.getByName(
              owner,
            ).computerVaultGrants(subject.id)
          : Promise.resolve([]),
    });
    const issuer = (context: ComputerValue) => {
      const grant =
        workflowGitExecutionContextSchema.parse(context).workflowGit;
      return {
        grant,
        runs: this.previewBindings.WORKFLOW_RUNS.getByName(grant.teamId),
      };
    };
    return withVaultExecution(vault, {
      async open(invocation, context) {
        const { grant, runs } = issuer(context);
        return {
          env: workflowGitExecutionEnvironment(
            await runs.issueWorkflowGit(invocation.id, grant),
          ),
        };
      },
      async renew(invocation, context) {
        const { grant, runs } = issuer(context);
        await runs.renewWorkflowGit(invocation.id, grant);
      },
      async close(invocation, context) {
        const { grant, runs } = issuer(context);
        await runs.closeWorkflowGit(invocation.id, grant);
      },
    });
  }

  protected override attachedBackends(): readonly AttachedBackend[] {
    if (this.#backends !== undefined) return this.#backends;
    const owner = createFleetBacking(this.state.storage);
    owner.ensure();
    const hostId = this.bindings.COMPUTER_VM_DEFAULT_HOST;
    this.#backends = owner
      .computerCreated(this.#id(), [
        hostId === undefined
          ? { kind: "platform-container" }
          : { kind: "on-box-vm", hostId },
      ])
      .backends.filter(
        (backend) =>
          this.previewBindings.OYSTER_COMPUTER_BACKEND !== "local" ||
          backend.kind === "local",
      );
    return this.#backends;
  }

  #accept(authority: ComputerGrant, action: ComputerAction): void {
    // A fleet Computer that predates the name record learns its name from the
    // first grant that names it, once the namespace verifies the claim.
    this.claimComputerName(authority.computerId);
    if (
      checkComputerGrant(authority, {
        computerId: this.#id(),
        action,
        now: Date.now(),
      }).kind !== "admitted"
    )
      throw new FleetGrantRefused();
  }

  /** One advertised Computer tool, accepted against the host-issued grant. */
  async tool(
    authority: ComputerGrant,
    capabilityId: string,
    input: ComputerValue,
  ): Promise<StandaloneComputerResult> {
    const tool = computerTool.parse(capabilityId);
    const { action, output } = computerTools[tool];
    const accept = () => {
      this.#accept(authority, action);
    };
    if (tool === "start_process")
      return this.startProcessAfterAcceptance(
        computerValueSchema.parse({
          ...processStartToolInputSchema.parse(input),
          requestId: mintComputerRequestId(),
          requestScope: `tool:${authority.provenance.actor}`,
        }),
        accept,
      );
    // The host-issued grant names whose Vault references an Agent command holds.
    const vault =
      (tool === "bash" || tool === "exec") &&
      authority.egress !== undefined &&
      isVaultExecutionContext(authority.egress)
        ? authority.egress
        : undefined;
    return output.parse(
      await this.callAfterAcceptance(tool, input, accept, vault),
    );
  }

  /** Public REST reuses native receipts, process retention and files; it owns no store. */
  async apiOperation(
    authority: ComputerGrant,
    request: ComputerApiRequest,
  ): Promise<
    | StandaloneComputerResult
    | Readonly<{ error: "too_large" | "unavailable" | "denied" }>
  > {
    try {
      const parsed = Schema.decodeUnknownSync(computerApiRequestSchema, {
        onExcessProperty: "error",
      })(request);
      switch (parsed.operation) {
        case "exec":
          return await this.executeOperationAfterAcceptance(
            { ...parsed.input, timeoutMs: parsed.input.timeoutMs ?? 10_000 },
            () => {
              this.#accept(authority, "exec");
            },
            "exec",
            genericComputerExecutionBudget,
          );
        case "start":
          return await this.value(authority, "processStart", {
            ...parsed.input,
            requestScope: `rest:${authority.provenance.actor}`,
          });
        case "logs":
          return await this.value(authority, "processLogs", parsed.input);
        case "kill":
          return await this.value(authority, "processKill", parsed.input);
        case "read":
          return readOutputSchema.parse(
            await this.callAfterAcceptance("read", parsed.input, () => {
              this.#accept(authority, "files.read");
            }),
          );
        case "write":
          if (
            new TextEncoder().encode(parsed.input.content).byteLength >
            maximumFileBytes
          )
            return { error: "too_large" };
          return await this.value(authority, "files.write", parsed.input);
        case "list":
          return await this.value(authority, "files.list", parsed.input);
        case "remove":
          return await this.value(authority, "files.remove", parsed.input);
        case "expose":
          return await this.value(authority, "exposePort", parsed.input);
      }
    } catch (cause) {
      if (cause instanceof ComputerFileTooLargeError)
        return { error: "too_large" };
      if (
        cause instanceof ComputerProcessNotFoundError ||
        missingFile.safeParse(cause).success
      )
        return { error: "not_found" };
      if (
        cause instanceof z.ZodError ||
        Schema.isSchemaError(cause) ||
        cause instanceof ComputerPortReservedError
      )
        return { error: "invalid" };
      if (
        cause instanceof ComputerOperationConflictError ||
        cause instanceof ComputerPortConflictError
      )
        return { error: "conflict" };
      if (cause instanceof FleetGrantRefused) return { error: "denied" };
      return { error: "unavailable" };
    }
  }

  /** JSON operations keep the Computer's maintained parsers and execution engine. */
  async value(
    authority: ComputerGrant,
    action: ComputerAction,
    input: ComputerValue,
    executionContext?: ComputerValue,
  ): Promise<StandaloneComputerResult> {
    // Only an exact public grant rides along, and only on a native command.
    if (
      executionContext !== undefined &&
      ((action !== "exec" && action !== "processStart") ||
        !workflowGitExecutionContextSchema.safeParse(executionContext).success)
    )
      throw new AppInstanceError("binding_unavailable");
    const accept = () => {
      this.#accept(authority, action);
    };
    switch (action) {
      case "listPorts":
        return this.listPortsAfterAcceptance(accept);
      case "exposePort":
        return this.exposePortAfterAcceptance(
          computerPortInputSchema.parse(input),
          accept,
        );
      case "unexposePort":
        return this.unexposePortAfterAcceptance(
          computerPortInputSchema.parse(input),
          accept,
        );
      case "processList":
        return this.listProcessesAfterAcceptance(accept);
      case "processStart":
        try {
          return await this.startProcessAfterAcceptance(
            input,
            accept,
            executionContext,
          );
        } catch (cause) {
          if (cause instanceof ComputerBackendUnavailableError)
            return { error: "no_runtime" };
          if (
            cause instanceof ComputerOperationConflictError ||
            cause instanceof ComputerPortConflictError
          )
            return { error: "conflict" };
          throw cause;
        }
      case "processLogs":
        return this.processLogsAfterAcceptance(
          processLogsInputSchema.parse(input),
          accept,
        );
      case "processWait":
        return this.waitProcessAfterAcceptance(
          processWaitInputSchema.parse(input),
          accept,
        );
      case "processKill":
        return this.killProcessAfterAcceptance(
          processIdInputSchema.parse(input),
          accept,
        );
      case "exec":
        return this.executeOperationAfterAcceptance(
          { ...command.parse(input), requestId: mintComputerRequestId() },
          accept,
          "bash",
          appComputerExecutionBudget,
          undefined,
          executionContext,
        );
      case "files.list":
        return listOutputSchema.parse(
          await this.callAfterAcceptance("list", input, accept),
        );
      case "files.readBytes": {
        const parsed = readBytesInputSchema.parse(input);
        const file = await this.readFileAfterAcceptance(parsed, accept);
        const bytes = new Uint8Array(
          await new Response(file.body).arrayBuffer(),
        );
        return {
          path: parsed.path,
          byteOffset: file.offset,
          content: Base64.encode(bytes),
          encoding: "base64",
          truncated:
            (parsed.byteOffset !== undefined ||
              parsed.byteLength !== undefined) &&
            file.length > 0,
        };
      }
      case "files.edit":
        try {
          return await this.replaceFileIfUnchangedAfterAcceptance(
            replaceInputSchema.parse(input),
            accept,
          );
        } catch (error) {
          if (error instanceof ComputerFileConflict)
            return { error: "conflict" };
          throw error;
        }
      case "files.write":
        return writeOutputSchema.parse(
          await this.callAfterAcceptance("write", input, accept),
        );
      case "files.move":
        try {
          return moveOutputSchema.parse(
            await this.callAfterAcceptance("move", input, accept),
          );
        } catch (error) {
          if (error instanceof ComputerFileMoveError)
            return {
              error:
                error.reason === "exists"
                  ? "conflict"
                  : error.reason === "missing"
                    ? "not_found"
                    : error.reason,
            };
          throw error;
        }
      case "files.remove":
        try {
          return removeOutputSchema.parse(
            await this.callAfterAcceptance("remove", input, accept),
          );
        } catch (error) {
          if (error instanceof ComputerFileRemoveError)
            return {
              error: error.reason === "missing" ? "not_found" : error.reason,
            };
          throw error;
        }
      case "mkdir":
        return mkdirOutputSchema.parse(
          await this.callAfterAcceptance("mkdir", input, accept),
        );
      default:
        throw new Error(
          `Computer action is not exposed by this adapter: ${action}`,
        );
    }
  }

  async fileList(
    authority: ComputerGrant,
    path: string,
    limit: number,
    offset: number,
  ) {
    try {
      return listOutputSchema.parse(
        await this.callAfterAcceptance(
          "list",
          { path, limit: Math.min(limit, 256), offset },
          () => {
            this.#accept(authority, "files.list");
          },
        ),
      );
    } catch (error) {
      if (missingFile.safeParse(error).success) return null;
      throw error;
    }
  }

  /** Inspect metadata through the Computer's file queue and read-grant acceptance fence. */
  async fileStat(
    authority: ComputerGrant,
    path: string,
  ): Promise<{ size: number } | null> {
    try {
      return await this.statFileAfterAcceptance({ path }, () => {
        this.#accept(authority, "files.readBytes");
      });
    } catch (error) {
      if (missingFile.safeParse(error).success) return null;
      throw error;
    }
  }

  /** Binary files share the same native filesystem as commands and PTYs. */
  async fileRead(
    authority: ComputerGrant,
    path: string,
  ): Promise<Uint8Array | null> {
    try {
      const file = await this.readFileAfterAcceptance(
        { path },
        () => {
          this.#accept(authority, "files.readBytes");
        },
        25 * 1024 * 1024,
      );
      return new Uint8Array(await new Response(file.body).arrayBuffer());
    } catch (error) {
      if (missingFile.safeParse(error).success) return null;
      throw homeFileFailure(path, "read", error) ?? error;
    }
  }

  /** Original downloads pull bounded native windows, keeping memory independent of file size. */
  async fileStream(
    authority: ComputerGrant,
    path: string,
    byteOffset = 0,
    byteLength?: number,
  ) {
    const accept = () => {
      this.#accept(authority, "files.readBytes");
    };
    try {
      const first = await this.readFileAfterAcceptance(
        {
          path,
          byteOffset,
          byteLength: Math.min(
            byteLength ?? maximumFileBytes,
            maximumFileBytes,
          ),
        },
        accept,
      );
      const length = Math.min(
        byteLength ?? first.total,
        first.total - byteOffset,
      );
      let offset = byteOffset;
      let initial = true;
      return {
        total: first.total,
        length,
        savedCopy: first.savedCopy,
        version: first.version,
        body: new ReadableStream<Uint8Array>({
          pull: async (controller) => {
            if (offset >= byteOffset + length) {
              if (initial) await first.body.cancel();
              controller.close();
              return;
            }
            const file = initial
              ? first
              : await this.readFileAfterAcceptance(
                  {
                    path,
                    byteOffset: offset,
                    byteLength: Math.min(
                      maximumFileBytes,
                      byteOffset + length - offset,
                    ),
                  },
                  accept,
                );
            initial = false;
            // The first window's mark is already sent and holds for every byte.
            if (file.savedCopy !== first.savedCopy) {
              await file.body.cancel();
              const error = new FileDownloadMixedError({
                byteOffset: offset,
              });
              console.error("file_download_failed", {
                code: error.code,
                cause: error.cause,
              });
              throw error;
            }
            if (file.total !== first.total || file.length === 0) {
              await file.body.cancel();
              const error = new FileDownloadChangedError({
                expectedSize: first.total,
                actualSize: file.total,
                byteOffset: offset,
                receivedBytes: file.length,
              });
              console.error("file_download_failed", {
                code: error.code,
                cause: error.cause,
              });
              throw error;
            }
            controller.enqueue(
              new Uint8Array(await new Response(file.body).arrayBuffer()),
            );
            offset += file.length;
          },
          cancel: async () => {
            if (initial) await first.body.cancel();
          },
        }),
      };
    } catch (error) {
      if (missingFile.safeParse(error).success) return null;
      throw error;
    }
  }

  async fileWrite(
    authority: ComputerGrant,
    path: string,
    content: FileContent,
  ): Promise<void> {
    await this.#writeBytes(authority, { path }, content);
  }

  /** Write a file only where nothing exists; `exists` wrote nothing. */
  async fileCreate(
    authority: ComputerGrant,
    path: string,
    content: FileContent,
  ): Promise<"created" | "exists"> {
    try {
      await this.#writeBytes(authority, { path, exclusive: true }, content);
      return "created";
    } catch (error) {
      if (error instanceof ComputerFileExistsError) return "exists";
      throw error;
    }
  }

  async #writeBytes(
    authority: ComputerGrant,
    input: ComputerFileWriteBytesInput,
    content: FileContent,
  ): Promise<void> {
    await this.writeFileAfterAcceptance(
      input,
      content instanceof ReadableStream
        ? content
        : new ReadableStream({
            start(controller) {
              controller.enqueue(content);
              controller.close();
            },
          }),
      () => {
        this.#accept(authority, "files.writeBytes");
      },
    );
  }

  /** Delete one file; a path that is already absent is already deleted. */
  async fileDelete(authority: ComputerGrant, path: string): Promise<void> {
    try {
      await this.callAfterAcceptance("remove", { path }, () => {
        this.#accept(authority, "files.remove");
      });
    } catch (error) {
      if (
        error instanceof ComputerFileRemoveError &&
        error.reason === "missing"
      )
        return;
      throw error;
    }
  }

  /** Patch is handled by the Computer's pinned native engine, not by the Agent. */
  async filePatch(
    authority: ComputerGrant,
    input: z.output<typeof patchInputSchema>,
  ): Promise<z.output<typeof patchOutputSchema>> {
    return this.applyPatchAfterAcceptance(input, () => {
      this.#accept(authority, "files.edit");
    });
  }

  async fileReplace(
    authority: ComputerGrant,
    path: string,
    expectedContent: string | null,
    content: string,
  ) {
    try {
      const result = await this.replaceFileIfUnchangedAfterAcceptance(
        { path, expectedContent, content },
        () => {
          this.#accept(authority, "files.edit");
        },
      );
      return { kind: "replaced" as const, ...result };
    } catch (error) {
      if (error instanceof ComputerFileConflict)
        return { kind: "conflict" as const };
      throw homeFileFailure(path, "save", error) ?? error;
    }
  }

  /** WebSocket upgrades use native Fetch, which can return a 101 response. */
  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/_oyster/terminal")
      return super.fetch(request);
    let authority: z.output<typeof terminalGrant>;
    try {
      authority = terminalGrant.parse(
        JSON.parse(request.headers.get(terminalGrantHeader) ?? "null"),
      );
      this.#accept(authority, "terminal");
    } catch (cause) {
      if (
        cause instanceof SyntaxError ||
        cause instanceof z.ZodError ||
        cause instanceof FleetGrantRefused
      )
        return new Response("Computer grant refused", { status: 403 });
      throw cause;
    }
    return this.terminalAfterAcceptance(
      request,
      authority.terminalOwner,
      () => {
        this.#accept(authority, "terminal");
      },
    );
  }
}

/**
 * Select the fixed native Computer once for the HTTP/MCP host and its
 * adapters. `keysLive` is the host's own owner-checked `host.keys.live`
 * port, threaded in by `oysterGitWorkerHost` before this workspace exists;
 * a caller that only needs `.files` (the Media binding's own dispatch) may
 * omit it, since a team-key principal then simply never reaches the
 * Computer, rather than reading `env.KEYS` directly and skipping the check.
 */
export function standaloneWorkspace(
  env: StandaloneComputerEnv,
  keysLive?: OysterKeysLivePort,
  selectedComputerId: string = env.OYSTER_COMPUTER_ID,
): OysterWorkspace {
  const computerId = workspaceId.parse(selectedComputerId);
  const computer = () => env.COMPUTER.getByName(computerId);
  const authority = () => grant(computerId, "oyster-workspace");
  return {
    computerId,
    computer: async (principal) => {
      const actor = await computerActor(principal, keysLive, computerId);
      if (actor === null) return null;
      return {
        // Every Computer advertises the same static operations.
        getCapabilities: () =>
          Promise.resolve(advertisedComputerCapabilities()),
        call: async (capabilityId, input) =>
          computerValueSchema.parse(
            await withComputerRefusal(capabilityId, async () =>
              computer().tool(grant(computerId, actor), capabilityId, input),
            ),
          ),
      };
    },
    files: {
      stat: (path) => computer().fileStat(authority(), path),
      list: (path, limit, offset) =>
        computer().fileList(authority(), path, limit, offset),
      read: (path) => computer().fileRead(authority(), path),
      readStream: (path, offset, length) =>
        computer().fileStream(authority(), path, offset, length),
      write: (path, content) =>
        computer().fileWrite(authority(), path, content),
      create: (path, content) =>
        computer().fileCreate(authority(), path, content),
      delete: (path) => computer().fileDelete(authority(), path),
      mkdir: async (path) => {
        await computer().value(authority(), "mkdir", { path, recursive: true });
      },
      replace: (path, expected, content) =>
        computer().fileReplace(authority(), path, expected, content),
      revision: (caller, after, waitMs) =>
        computer().fileRevision(authority(), caller, after, waitMs),
    },
  };
}

/**
 * One Computer's AGENTS.md as the principal behind `actor`: the Computer's
 * grant names that person or key. A missing file reads as null.
 */
export function standaloneHomeInstructionsFile(
  computer: Pick<ComputerDO, "fileRead" | "fileReplace">,
  computerId: string,
  actor: string,
  limitMs: Readonly<{ read: number; save: number }> = homeInstructionsLimitMs,
) {
  const authority = grant(computerId, actor);
  const path = agentWorkspacePath("AGENTS.md");
  const within = async <T>(
    operation: "read" | "save",
    run: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await withinHomeInstructionsLimit(limitMs[operation], run);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "TimeoutError")
        throw AppFailureCodec.toRpcError(
          homeInstructionsFailure(operation, "timed_out"),
        );
      throw cause;
    }
  };
  return {
    /** A file that is not UTF-8 text is the owner's to repair, not a fault. */
    read: async (): Promise<
      string | null | Readonly<{ error: "not_text" }>
    > => {
      const bytes = await within("read", () =>
        computer.fileRead(authority, path),
      );
      if (bytes === null) return null;
      try {
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } catch (cause) {
        if (cause instanceof TypeError) return { error: "not_text" };
        throw cause;
      }
    },
    /** Replace what the owner last read, or with null create it only while absent. */
    replace: (expectedContent: string | null, content: string) =>
      within("save", () =>
        computer.fileReplace(authority, path, expectedContent, content),
      ),
  };
}

/**
 * Owner/key capability routes over the selected Computer's native
 * namespace. Each route declares the Computer requirement, so a key reaches
 * it only with its own `computer.use` grant (`authorization.ts`).
 */
export function standaloneComputerCapabilities(
  env: StandaloneComputerEnv,
  workspace: OysterWorkspace,
  scope: TenantScope,
): readonly OysterCapability[] {
  const routes = routeTable<CapabilityEnv>();
  const reach = computerRoute();
  const authority = (principal: TenantPrincipal) =>
    grant(workspace.computerId, JSON.stringify(principal));
  const computer = () => env.COMPUTER.getByName(workspace.computerId);
  const fleet = (principal: TenantPrincipal, request: StandaloneFleetRequest) =>
    env.REGISTRY.getByName(scope.durableName("registry")).computerFleet(
      oysterPrincipalId(principal),
      request,
    );
  const value = <S extends z.ZodType>(
    raw: Awaited<ReturnType<StandaloneRegistry["computerFleet"]>>,
    schema: S,
  ): z.output<S> => {
    if (
      raw === null ||
      z.object({ error: z.string() }).safeParse(raw).success
    ) {
      const response = fleetResponse(raw);
      throw new HTTPException(fleetStatus(raw), { res: response });
    }
    return schema.parse(raw);
  };
  const selected = (
    operation:
      "read" | "state" | "backends" | "read-internet-access" | "start" | "stop",
  ) => ({ operation, computerId: workspace.computerId });
  const inventory = z.object({
    computerId: z.string(),
    name: z.string(),
    size: computerSizeSchema,
  });
  const switchValue = z.object({ enabled: z.boolean() });
  const access = (enabled: boolean) => ({
    enabled,
    effective: enabled && publicEgressEnabled(env.COMPUTER_PUBLIC_EGRESS),
    blockedBy:
      enabled && !publicEgressEnabled(env.COMPUTER_PUBLIC_EGRESS)
        ? ("global" as const)
        : null,
  });
  routes.get(
    "/instrument",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const record = value(await fleet(principal, selected("read")), inventory);
      const runtime = value(
        await fleet(principal, selected("state")),
        computerStateSchema,
      );
      const backends = value(
        await fleet(principal, selected("backends")),
        z.object({ backends: z.array(computerBackendViewSchema) }),
      ).backends;
      const rawInternet = await fleet(
        principal,
        selected("read-internet-access"),
      );
      const internet = z
        .object({ error: z.literal("unavailable") })
        .safeParse(rawInternet).success
        ? null
        : access(value(rawInternet, switchValue).enabled);
      const primary = backends.find((backend) => backend.kind !== "local");
      const vm = primary?.kind === "on-box-vm";
      const container = primary?.kind === "platform-container";
      const resources = vm
        ? computerSizeResources(record.size)
        : container
          ? {
              vcpus: platformContainerResources.vcpus,
              memMib: platformContainerResources.memoryMib,
            }
          : null;
      return context.json({
        computerId: record.computerId,
        name: record.name,
        runtime,
        backends,
        internet,
        size: resources
          ? {
              id: vm ? record.size : "standard-4",
              vcpus: resources.vcpus,
              memoryGib: resources.memMib / 1024,
            }
          : null,
        rates: [...new Set(backends.map((backend) => backend.kind))].map(
          (kind) => ({ kind, hourlyCoefficient: 0 }),
        ),
      });
    },
  );
  // The owner's own fleet. Both routes are owner-only and ride the dedicated
  // computer.create permission, never computer.execute: an App must declare
  // and be granted it before it can list sizes or add a Computer.
  routes.get("/fleet/offers", owner("direct-or-app"), (context) =>
    context.json(computerSizeOrder.map((id) => ({ id, hourlyUsd: null }))),
  );
  routes.post(
    "/fleet/create",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const input = computerCreateInputSchema.parse(await context.req.json());
      const request: ComputerCreateRequest = {
        size: input.size,
        requestId: input.requestId,
      };
      if (input.name) request.name = input.name;
      const created = await fleet(principal, {
        operation: "create",
        request,
      });
      const failure = z.object({ error: z.string() }).safeParse(created);
      if (created === null || failure.success) {
        const error = failure.success ? failure.data.error : "owner_required";
        return context.json({
          kind: "refused",
          cause:
            error === "name_taken"
              ? "name_taken"
              : error === "invalid"
                ? "invalid"
                : error === "owner_required"
                  ? "not_allowed"
                  : "unavailable",
          message:
            error === "name_taken"
              ? "A Computer with that name already exists."
              : error === "invalid"
                ? "That name or size isn't allowed for a Computer."
                : error === "owner_required"
                  ? "Only this machine's owner can create Computers."
                  : "Computers can't be created right now. Try again shortly.",
        });
      }
      const computer = inventory.parse(created);
      if (!input.internet)
        await fleet(principal, {
          operation: "set-internet-access",
          computerId: computer.computerId,
          enabled: false,
        });
      return context.json({
        kind: "created",
        computer: {
          computerId: computer.computerId,
          name: computer.name,
          size: computer.size,
        },
      });
    },
  );
  routes.get(
    "/instrument/usage",
    owner("direct-or-app"),
    async (context, { principal }) => {
      value(await fleet(principal, selected("read")), inventory);
      return context.json({ kind: "unmetered" });
    },
  );
  for (const operation of ["start", "stop"] as const)
    routes.post(
      `/instrument/${operation}`,
      owner("direct-or-app"),
      async (context, { principal }) =>
        context.json(
          value(
            await fleet(principal, selected(operation)),
            computerStateSchema,
          ),
        ),
    );
  routes.put(
    "/instrument/internet-access",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const input = z
        .strictObject({ enabled: z.boolean() })
        .parse(await context.req.json());
      return context.json(
        access(
          value(
            await fleet(principal, {
              operation: "set-internet-access",
              computerId: workspace.computerId,
              enabled: input.enabled,
            }),
            switchValue,
          ).enabled,
        ),
      );
    },
  );
  routes.post(
    "/instrument/detach-local",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const input = z
        .strictObject({ backendId: z.string() })
        .parse(await context.req.json());
      const request = localBackendDetachSchema.parse({
        computerId: workspace.computerId,
        backendId: input.backendId,
      });
      return context.json(
        value(
          await fleet(principal, { operation: "detach-local", request }),
          z.object({ detached: z.boolean() }),
        ),
      );
    },
  );
  routes.get(
    "/ports",
    owner("direct-or-app"),
    async (context, { principal }) => {
      const origins = await previewOrigins(env);
      if (origins instanceof PreviewConfigurationError)
        return context.json({
          error: "port_previews_not_configured",
          setup: origins.reason,
        });
      const { installation } = context.env;
      const ownerId = oysterPrincipalId(principal);
      const ownerAuthority = authority(principal);
      const reply = await computer().portPreviews(
        {
          ...ownerAuthority,
          provenance: {
            ...ownerAuthority.provenance,
            actor: `owner:${ownerId}`,
          },
        },
        {
          ownerId,
          installationId: installation.installationId,
          selection: selectionOf(installation),
          artifactDigest: installation.release.artifact.artifactDigest,
        },
      );
      return reply.kind === "ok"
        ? context.json(reply.value)
        : context.json(
            { error: reply.code, message: reply.message },
            appMethodRefusalStatus[reply.code],
          );
    },
  );
  // The host wire body is `{ port }`, as on Hub; it is parsed here.
  routes.post("/ports/expose", reach, async (context, { principal }) => {
    const input = computerPortInputSchema.safeParse(await context.req.json());
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    return Response.json(
      await computer().value(authority(principal), "exposePort", input.data),
    );
  });
  // The host wire body is `{ port }`, as on Hub; it is parsed here.
  routes.post("/ports/unexpose", reach, async (context, { principal }) => {
    const input = computerPortInputSchema.safeParse(await context.req.json());
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    return Response.json(
      await computer().value(authority(principal), "unexposePort", input.data),
    );
  });
  routes.get("/processes", reach, async (_context, { principal }) =>
    Response.json(
      await computer().value(authority(principal), "processList", {}),
    ),
  );
  routes.post("/processes/start", reach, async (context, { principal }) => {
    const requestId = context.req.header("Idempotency-Key");
    if (requestId === undefined || requestId === "")
      return context.json({ error: "idempotency_key_required" }, 400);
    const command = processStartHttpBody.safeParse(await context.req.json());
    const input = processStartInputSchema
      .omit({ requestScope: true })
      .safeParse(
        command.success
          ? {
              ...command.data,
              requestId,
            }
          : null,
      );
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    const caller = authority(principal);
    const result = processStartReply.parse(
      await computer().value(
        caller,
        "processStart",
        computerValueSchema.parse({
          ...input.data,
          requestScope: `rest:${caller.provenance.actor}`,
        }),
      ),
    );
    return Response.json(result, {
      status:
        "error" in result ? (result.error === "no_runtime" ? 503 : 409) : 200,
    });
  });
  // The host wire body is `{ id }`, as on Hub; it is parsed here.
  routes.post("/processes/kill", reach, async (context, { principal }) => {
    const input = processIdInputSchema.safeParse(await context.req.json());
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    return Response.json(
      await computer().value(authority(principal), "processKill", input.data),
    );
  });
  routes.get("/processes/logs", reach, async (context, { principal }) => {
    const query = {
      id: context.req.query("id"),
      lines: context.req.query("lines"),
    };
    const input = processLogsInputSchema.safeParse({
      id: query.id,
      lines: query.lines === undefined ? undefined : Number(query.lines),
    });
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    return Response.json(
      await computer().value(authority(principal), "processLogs", input.data),
    );
  });
  routes.get("/terminal", reach, async (context, { principal }) => {
    const { accessRefusal } = context.env;
    // The member and the App, as on Hub. The rest of a principal (its role)
    // changes while a shell is open and must not orphan it.
    const terminalOwner = JSON.stringify([
      oysterPrincipalId(principal),
      context.env.installation.installationId,
    ]);
    const terminal = authority(principal);
    const url = new URL(context.req.url);
    url.pathname = "/_oyster/terminal";
    return holdTerminal(
      await computer().fetch(
        new Request(url, {
          headers: {
            Upgrade: "websocket",
            [terminalGrantHeader]: JSON.stringify({
              ...terminal,
              actions: [...terminal.actions],
              terminalOwner,
            }),
          },
        }),
      ),
      accessRefusal,
    );
  });
  // One control capability, two grants: a permission covers only its own methods.
  const { instrumentControl } = computerSlots;
  const { start, stop, ...manage } = instrumentControl.methods;
  return [
    ...[
      computerSlots.instrumentRead,
      { ...instrumentControl, methods: { start, stop } },
      computerSlots.ports,
      computerSlots.processes,
      computerSlots.terminal,
    ].map((slot) => ({
      ...slot,
      permission: "computer.execute" as const,
      routes,
    })),
    // Creating a Computer, and changing what one may reach, are their own
    // grants, never a side effect of running commands.
    {
      ...computerSlots.fleetCreate,
      permission: "computer.create" as const,
      routes,
    },
    {
      ...instrumentControl,
      methods: manage,
      permission: "computer.manage" as const,
      routes,
    },
  ];
}

/** The COMPUTER row's codecs, as the standalone Instance joins them. */
export type ComputerFrameMethods = Readonly<{
  COMPUTER: OysterBindingRow<OysterWorkerEnv>["methods"];
}>;

/** Closed COMPUTER binding codecs, joined into the standalone Instance. */
export const computerFrameMethods: ComputerFrameMethods = {
  COMPUTER: {
    list: {
      decodeArgs: (args) => z.tuple([listInputSchema]).parse(args),
      decodeResult: (value) => listOutputSchema.parse(value),
      requiredOperations: () => ["list"],
    },
    read: {
      decodeArgs: (args) => z.tuple([readBytesInputSchema]).parse(args),
      decodeResult: (value) =>
        z
          .union([
            computerByteReadReplySchema,
            z.strictObject({ error: z.literal("not_found") }),
          ])
          .parse(value),
      requiredOperations: () => ["read"],
    },
    gitChanges: {
      decodeArgs: (args) => z.tuple([bindingGitChanges]).parse(args),
      decodeResult: (value) =>
        z
          .union([
            gitChangesOutputSchema,
            z.strictObject({
              error: z.enum(["backend_unavailable", "timeout", "unavailable"]),
            }),
          ])
          .parse(value),
      requiredOperations: () => ["gitChanges"],
    },
    write: {
      decodeArgs: (args) => z.tuple([bindingWrite]).parse(args),
      decodeResult: (value) =>
        z
          .union([
            writeOutputSchema,
            z.strictObject({ error: z.enum(["conflict", "not_found"]) }),
          ])
          .parse(value),
      requiredOperations: () => ["write"],
    },
    mkdir: {
      decodeArgs: (args) => z.tuple([bindingMkdir]).parse(args),
      decodeResult: (value) => mkdirOutputSchema.parse(value),
      requiredOperations: () => ["mkdir"],
    },
    move: {
      decodeArgs: (args) => z.tuple([moveInputSchema]).parse(args),
      decodeResult: (value) =>
        z
          .union([
            moveOutputSchema,
            z.strictObject({
              error: z.enum([
                "conflict",
                "not_found",
                "into_itself",
                "workspace_folder",
                "invalid",
              ]),
            }),
          ])
          .parse(value),
      requiredOperations: () => ["move"],
    },
    remove: {
      decodeArgs: (args) => z.tuple([bindingRemove]).parse(args),
      decodeResult: (value) =>
        z
          .union([
            removeOutputSchema,
            z.strictObject({
              error: z.enum([
                "not_found",
                "read_only",
                "workspace_folder",
                "invalid",
              ]),
            }),
          ])
          .parse(value),
      requiredOperations: () => ["remove"],
    },
    ports: {
      decodeArgs: (args) => z.tuple([empty]).parse(args),
      decodeResult: (value) => computerPortsOutputSchema.parse(value),
      requiredOperations: () => ["ports"],
    },
    processes: {
      decodeArgs: (args) => z.tuple([empty]).parse(args),
      decodeResult: (value) => processListOutputSchema.parse(value),
      requiredOperations: () => ["processes"],
    },
    exec: {
      decodeArgs: (args) => z.tuple([command]).parse(args),
      decodeResult: (value) => computerOperationResultSchema.parse(value),
      requiredOperations: () => ["exec"],
    },
    processStart: {
      decodeArgs: (args) => z.tuple([processStart]).parse(args),
      decodeResult: (value) => processStartReply.parse(value),
      requiredOperations: () => ["processStart"],
    },
    processKill: {
      decodeArgs: (args) => z.tuple([processIdInputSchema]).parse(args),
      decodeResult: (value) => processKillOutputSchema.parse(value),
      requiredOperations: () => ["processKill"],
    },
    preview: {
      decodeArgs: (args) => z.tuple([computerPortInputSchema]).parse(args),
      decodeResult: (value) => {
        const ports = Schema.decodeUnknownSync(computerPortsSchema, {
          onExcessProperty: "error",
        })({ ports: [value] });
        const preview = ports.ports[0];
        if (preview === undefined) throw new AppInstanceError("revoked");
        return preview;
      },
      requiredOperations: () => ["preview"],
    },
  },
} satisfies FrameBindingMethods<StandaloneComputerResult>;

/** Owner-only preview issuance checks the verified frame's Installation selection. */
async function computerPreviewInvocation(
  env: StandaloneComputerEnv,
  frame: InvocationFrame<OysterInvocationHost>,
  args: readonly unknown[],
): Promise<ComputerPorts["ports"][number]> {
  const subject = frame.facts.subject;
  const owner = frame.facts.selection.owner;
  if (
    subject.kind !== "call" ||
    subject.context.actor.kind !== "member" ||
    subject.context.role !== "owner" ||
    owner.kind !== "installation"
  )
    throw new AppInstanceError("revoked");
  const computerId = workspaceId.parse(subject.context.computerId);
  // The admitted owner's member ID; the Computer owner proves it is still
  // the live canonical owner before issuing any ticket.
  const ownerId = subject.context.actor.memberId;
  const [parsed] = z.tuple([computerPortInputSchema]).parse(args);
  const native = env.COMPUTER.getByName(computerId);
  frame.signal.throwIfAborted();
  const result = await native.portPreviews(
    {
      computerId,
      actions: new Set(["listPorts"]),
      expiresAt: Math.min(frame.facts.deadlineAt, Date.now() + 60_000),
      provenance: { actor: `owner:${ownerId}` },
    },
    {
      ownerId,
      installationId: owner.id,
      selection: frame.facts.selection,
      artifactDigest: frame.host.artifact.release.artifact.artifactDigest,
    },
  );
  if (result.kind === "refused") throw new AppInstanceError("revoked");
  const preview = result.value.ports.find((row) => row.port === parsed.port);
  if (preview === undefined) throw new AppInstanceError("revoked");
  return preview;
}

/**
 * Re-admit the Computer captured by this invocation, never the current UI
 * selection. A key's frame also re-reads that key (`keyFrameComputer`): once
 * it is revoked or expired the next call stops here. A key with no
 * `computer.use` grant keeps the owner's Computer, as any App call does; one
 * with a grant must still name this Computer, held by the key's owner.
 */
async function frameComputerId(
  env: StandaloneComputerEnv,
  scope: TenantScope,
  frame: InvocationFrame<OysterInvocationHost>,
): Promise<string> {
  frame.signal.throwIfAborted();
  const subject = frame.facts.subject;
  if (subject.kind !== "call" || subject.context.computerId === null)
    throw new AppInstanceError("revoked");
  const computerId = workspaceId.parse(subject.context.computerId);
  const registry = env.REGISTRY.getByName(scope.durableName("registry"));
  const { actor } = subject.context;
  if (actor.kind === "team-key") {
    const reach = keyFrameComputer(
      await env.KEYS.getByName(scope.durableName("keys")).live(actor.keyId),
      computerId,
    );
    if (reach.kind === "refused") throw new AppInstanceError(reach.reason);
    const admitted =
      reach.kind === "owner-computer"
        ? await registry.ownsComputer(computerId)
        : await ownerHoldsComputer(registry, reach.owner, computerId);
    if (!admitted) throw new AppInstanceError("revoked");
  } else if (!(await registry.ownsComputer(computerId)))
    throw new AppInstanceError("revoked");
  frame.signal.throwIfAborted();
  return computerId;
}

/** Media and Computer bindings capture the same inventory-admitted workspace. */
export async function standaloneFrameWorkspace(
  env: StandaloneComputerEnv,
  scope: TenantScope,
  frame: InvocationFrame<OysterInvocationHost>,
): Promise<OysterWorkspace> {
  return standaloneWorkspace(
    env,
    undefined,
    await frameComputerId(env, scope, frame),
  );
}

/** Dispatch one admitted COMPUTER operation under its captured frame. */
export async function computerInvocation(
  env: StandaloneComputerEnv & WorkflowGitStepEnv,
  scope: TenantScope,
  frame: InvocationFrame<OysterInvocationHost>,
  method: string,
  args: readonly unknown[],
): Promise<StandaloneComputerResult> {
  const computerId = await frameComputerId(env, scope, frame);
  const subject = frame.facts.subject;
  if (subject.kind !== "call") throw new AppInstanceError("revoked");
  const actor = subject.context.actor;
  if (method === "preview") {
    if (actor.kind === "team-key") {
      const [input] = z.tuple([computerPortInputSchema]).parse(args);
      return env.COMPUTER.getByName(computerId).issueKeyPortConnect(
        actor.keyId,
        input.port,
      );
    }
    return computerPreviewInvocation(env, frame, args);
  }
  const actorId =
    actor.kind === "member"
      ? actor.memberId
      : actor.kind === "agent"
        ? actor.agentId
        : actor.keyId;
  let action: ComputerAction;
  let input: ComputerValue;
  let changesPath: string | undefined;
  switch (method) {
    case "gitChanges": {
      const [parsed] = z.tuple([bindingGitChanges]).parse(args);
      changesPath = parsed.path;
      action = "exec";
      input = {
        command: gitChangesCommand,
        cwd: parsed.path,
        timeoutMs: 10_000,
      };
      break;
    }
    case "list":
      action = "files.list";
      [input] = z.tuple([listInputSchema]).parse(args);
      break;
    case "read":
      action = "files.readBytes";
      [input] = z.tuple([computerValueSchema]).parse(args);
      break;
    case "write": {
      const [parsed] = z.tuple([bindingWrite]).parse(args);
      action =
        parsed.expectedContent === undefined ? "files.write" : "files.edit";
      input =
        parsed.expectedContent === undefined
          ? { path: parsed.path, content: parsed.content }
          : {
              path: parsed.path,
              content: parsed.content,
              expectedContent: parsed.expectedContent,
            };
      break;
    }
    case "mkdir": {
      const [parsed] = z.tuple([bindingMkdir]).parse(args);
      action = "mkdir";
      input = { path: parsed.path, recursive: true };
      break;
    }
    case "move":
      action = "files.move";
      [input] = z.tuple([moveInputSchema]).parse(args);
      break;
    case "remove":
      action = "files.remove";
      [input] = z.tuple([bindingRemove]).parse(args);
      break;
    case "ports":
      action = "listPorts";
      [input] = z.tuple([empty]).parse(args);
      break;
    case "processes":
      action = "processList";
      [input] = z.tuple([empty]).parse(args);
      break;
    case "exec":
      action = "exec";
      [input] = z.tuple([computerValueSchema]).parse(args);
      break;
    case "processStart": {
      const [parsed] = z.tuple([processStart]).parse(args);
      const requestId = subject.context.idempotencyKey ?? parsed.requestId;
      const owner = frame.facts.selection.owner;
      const methodName = frame.host.method?.name;
      if (
        requestId === undefined ||
        actor.kind === "agent" ||
        owner.kind !== "installation" ||
        methodName === undefined
      )
        throw new AppInstanceError("revoked");
      action = "processStart";
      input = computerValueSchema.parse({
        ...parsed,
        requestId,
        requestScope: installationProcessScope(owner.id, methodName, {
          kind: actor.kind,
          id: actorId,
        }),
      });
      break;
    }
    case "processKill":
      action = "processKill";
      [input] = z.tuple([processIdInputSchema]).parse(args);
      break;
    default:
      throw new AppInstanceError("revoked");
  }
  // A Workflow Git step's native commands carry only its public grant.
  const grant =
    method === "exec" || method === "processStart"
      ? await workflowGitStepGrant(
          env,
          env.REGISTRY.getByName(scope.durableName("registry")),
          frame,
        )
      : null;
  const native = env.COMPUTER.getByName(computerId);
  frame.signal.throwIfAborted();
  try {
    const reply = await native.value(
      {
        computerId,
        actions: new Set([action]),
        expiresAt: Math.min(frame.facts.deadlineAt, Date.now() + 60_000),
        provenance: { actor: `${actor.kind}:${actorId}` },
      },
      action,
      input,
      grant === null
        ? undefined
        : computerValueSchema.parse(
            JSON.parse(JSON.stringify({ workflowGit: grant })),
          ),
    );
    if (changesPath === undefined) return reply;
    const { output } = computerOperationResultSchema.parse(reply);
    // The command always exits 0, so a cancelled one was stopped at its limit.
    return (
      readGitChanges(output, changesPath) ?? {
        error: output?.status === "cancelled" ? "timeout" : "unavailable",
      }
    );
  } catch (cause) {
    if (changesPath !== undefined && noBackend.safeParse(cause).success)
      return { error: "backend_unavailable" };
    // A missing file or parent folder is a domain answer. Rethrown, native RPC
    // reports it to an Agent only as an unrecognized sandbox failure.
    if (
      (action === "files.write" ||
        action === "files.edit" ||
        action === "files.readBytes") &&
      missingFile.safeParse(cause).success
    )
      return { error: "not_found" };
    throw cause;
  }
}
