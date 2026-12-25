/**
 * Bonsai on a standalone Oyster: the whole Worker is Oyster's own git-enabled
 * entry, plus agents on Workers AI. Bonsai is installed into it as an App
 * Release (scripts/release.mjs); nothing here is specific to Bonsai.
 */
import {
  createOysterGitWorker,
  createOysterGitMcpOwner,
  oysterGitRoot,
  type OysterGitWorkerEnv,
  type OysterGitRoot,
} from "../workers-git.js";
import { defaultTenant, tenantScope, type TenantScope } from "../tenant.js";
import { oysterPrincipalIsOwner } from "../authorization.js";
import { r2ArtifactStore } from "../workers.js";
import { standaloneCandidatePreview } from "./candidate-preview.js";
import { standaloneComputerControl } from "./computer-control.js";
import { standalonePermissionResources } from "./permission-resources.js";
import {
  onBoxVmIngress,
  ownerLocalBackendDialPath,
} from "@fungi.computer/computer";
import { WorkerEntrypoint } from "cloudflare:workers";
import { installationWorkerEntrypoint } from "../installation-execution.js";
import { putContentObject } from "../build-contract.js";
import { workflowGitPassTokenSchema } from "@fungi.computer/braid/runtime";
import {
  standaloneComputerCapabilities,
  standaloneWorkspace,
  type StandaloneComputerEnv,
} from "./computer.js";
import {
  StandaloneAgentBase,
  standaloneAgents,
  type StandaloneAgentsEnv,
} from "./agents.js";
import {
  workersMedia,
  standaloneImagePreview,
  type OysterMediaEnv,
} from "./media.js";
import { StandaloneInstance as ComputerInstance } from "./instance.js";
// Every guest binding in every frame is this one entrypoint, routed by props.
export { OysterBinding } from "./instance.js";
import {
  StandaloneWorkflowRunsBase,
  type StandaloneWorkflowEnv,
} from "./workflows.js";
import {
  standaloneTenancyForRequest,
  standaloneTenancy,
  StandaloneSeedConfigurationChanged,
  type StandaloneTenancyEnv,
} from "./tenancy.js";
export { StandaloneTenants } from "./tenancy.js";
import {
  standalonePreviewRequest,
  standalonePortEntryRoutes,
} from "./preview.js";
import {
  standaloneMachineLinkRoutes,
  type StandaloneMachineLinkBindings,
} from "./machine-link.js";
export { MachineLinkDO } from "./machine-link.js";
import { standaloneWorkflowControl } from "./workflow-control.js";
import { standaloneWorkflowWebhookRoutes } from "./workflow-webhooks.js";
import type { ErrorHandler } from "hono";
import { serveDoors } from "../authorization.js";
import { standaloneWorkerRoutes } from "./worker-routes.js";
import { doorFailureHandler } from "../door-errors.js";
import { standaloneOwnerRoutes } from "./owner-routes.js";
import { agentDirectoryForScope } from "./agent-directory.js";
import { settingsCapability } from "../settings-rail/index.js";
import { loadLazily } from "../lazy-import.js";
import { standaloneWebsiteCapabilities } from "./website-takeover.js";
import { standaloneDiscordApp } from "./discord-channels.js";
import {
  standaloneWebsiteApp,
  type StandaloneWebsiteEnv,
} from "./website-channels.js";
import { standaloneComputerSelection } from "./computer-fleet.js";
import {
  serveOysterComputerEgress,
  type OysterComputerEgressProps,
} from "./computer-egress.js";
import type { AppSourceBindingEnv } from "./app-source.js";

export { StandaloneGraphWorkflow } from "./workflows.js";

export { MediaOperationDO } from "@fungi.computer/darkroom/cloudflare";

/** Every binding the standalone Bonsai root receives. */
export type StandaloneEnv = OysterGitWorkerEnv &
  StandaloneTenancyEnv &
  StandaloneComputerEnv &
  StandaloneAgentsEnv &
  StandaloneWebsiteEnv &
  StandaloneMachineLinkBindings &
  OysterMediaEnv &
  StandaloneWorkflowEnv &
  AppSourceBindingEnv & {
    OYSTER_HOME_INSTALLATION: string;
    /** `disabled` closes the Computer's public download lane. */
    COMPUTER_PUBLIC_EGRESS?: string;
  };

/** A tenant's registry: it owns that tenant's installations and App builds. */
const tenantRegistry = (env: StandaloneComputerEnv, scope: TenantScope) =>
  env.REGISTRY.getByName(scope.durableName("registry"));
/** The standalone fleet belongs to its default tenant, whose registry also
 * owns build jobs on the fixed build Computer. */
const computerRegistry = (env: StandaloneEnv) =>
  tenantRegistry(env, tenantScope(defaultTenant, env.OYSTER_ORIGIN));

export { ComputerDO } from "./computer.js";
export {
  WorkspaceProxy,
  WorkspaceServiceProxy,
} from "@fungi.computer/computer";

import {
  StandaloneRegistry as BaseRegistry,
  type StandaloneRegistryGit,
} from "./registry.js";

/** The registry reads both Computer identity fields in process, never by self RPC. */
export class OysterRegistry extends BaseRegistry {
  readonly #rootEnv: StandaloneEnv;
  readonly #root = standaloneRoot(async () => {
    const computerId = await this.selectedComputer();
    return { computerId, computerName: this.computerName(computerId) };
  });
  constructor(
    state: DurableObjectState,
    env: StandaloneEnv,
    git: StandaloneRegistryGit = {},
  ) {
    super(state, env, git);
    this.#rootEnv = env;
  }
  protected hostFor(scope: TenantScope) {
    return this.#root.hostFor(this.#rootEnv, scope);
  }
}
export { OysterKeys } from "../workers-git.js";
// WEBHOOKS keeps its deployed class name; the standalone owner also delivers to Workflows.
export { StandaloneEventDelivery as OysterWebhooks } from "./instance.js";

export { AgentDirectory } from "./agents.js";

/** The one composition root: every door reaches a tenant's host through `hostFor`. */
const standaloneRoot = (
  selectComputer: (
    registry: ReturnType<typeof tenantRegistry>,
    keysLive: Parameters<typeof standaloneComputerSelection>[1],
    incoming?: Parameters<typeof standaloneComputerSelection>[2],
  ) => Promise<{ computerId: string; computerName: string | null }>,
) => {
  const root: OysterGitRoot<StandaloneEnv> = oysterGitRoot<StandaloneEnv>({
    tenancy: (env) => ({
      resolve: async (request) =>
        (await standaloneTenancyForRequest(env, request)).oyster.resolve(
          request,
        ),
    }),

    homeInstallationId: (env) => env.OYSTER_HOME_INSTALLATION,
    agents: standaloneAgents,
    computerSetup: async (env, _scope, computerId) =>
      env.COMPUTER.getByName(computerId).runtimeSetup(),
    permissionResources: (env, scope) =>
      standalonePermissionResources(
        {
          // Acquire the registry stub only when owner inventory is requested.
          computerFleet: (memberId, request) =>
            tenantRegistry(env, scope).computerFleet(memberId, request),
        },
        standaloneAgents(env, scope),
      ),
    workflows: standaloneWorkflowControl,
    // A Workflows library's armed triggers live in its own run owner.
    installationRemoved: (env, installationId) =>
      env.WORKFLOW_RUNS.getByName(installationId).invalidateInstallation(),
    computerControl: (env, scope) => (principal) =>
      oysterPrincipalIsOwner(principal)
        ? standaloneComputerControl(
            tenantRegistry(env, scope),
            principal.actor.memberId,
          )
        : null,
    workspace: async (env, keysLive, scope, request) => {
      const registry = tenantRegistry(env, scope);
      const { computerId, computerName } = await selectComputer(
        registry,
        keysLive,
        request,
      );
      return {
        ...standaloneWorkspace(env, keysLive, computerId),
        computerName,
        imagePreview: standaloneImagePreview(env),
      };
    },
    capabilities: (env, workspace, scope) => [
      ...standaloneComputerCapabilities(env, workspace, scope),
      ...workersMedia(env, workspace, scope.tenantId),
      // A website is served from the default tenant's directory, which owns it.
      ...(scope.tenantId === defaultTenant
        ? standaloneWebsiteCapabilities(env, () =>
            agentDirectoryForScope(env, scope),
          )
        : []),
      settingsCapability(async () => {
        const { createOyster } = await loadLazily(
          () => import("../host.js"),
          "Oyster's HTTP host",
        );
        return createOyster(await root.hostFor(env, scope));
      }),
    ],
    // A presented bearer names the library that issued it; only that
    // library's run owner admits it, for one installation repository and scope.
    workflowGitPass: async (env, _scope, bearer, target) => {
      const parsed = workflowGitPassTokenSchema.safeParse(bearer);
      if (!parsed.success) return null;
      return env.WORKFLOW_RUNS.getByName(
        parsed.data.ownerId,
      ).admitWorkflowGitPass(
        bearer,
        {
          kind: "installation",
          installationId: target.installationId,
          repository: target.repository,
        },
        target.scope,
      );
    },
    // A build job's clone reads one repository as the owner who started it.
    buildGitPass: async (env, scope, pass, target) => {
      const admitted = await tenantRegistry(env, scope).admitBuildGitPass(
        pass,
        target,
      );
      return admitted === null
        ? null
        : {
            kind: "actor",
            actor: { kind: "member", memberId: admitted.requestedBy },
            role: "owner",
          };
    },
    // The owner confirms a port preview on the host's own page before the
    // owner route below issues it.
    portPreviewEntry: true,
    // Operator source seeding and owner builds share the one owner guard.
    ownerRoutes: (env, scope) =>
      standaloneOwnerRoutes(env, scope, () => root.hostFor(env, scope))
        .include(
          standaloneCandidatePreview({
            scope,
            secret: env.OYSTER_OWNER_KEY,
            owner: async () => (await standaloneTenancy(env)).owner(),
            readBuild: (jobId) => tenantRegistry(env, scope).readBuild(jobId),
            artifacts: r2ArtifactStore(env.RELEASES),
          }).routes,
        )
        .include(
          standalonePortEntryRoutes({
            ownsComputer: (id) => tenantRegistry(env, scope).ownsComputer(id),
            issue: (id, ownerId, port) =>
              env.COMPUTER.getByName(id).issuePortConnect(ownerId, port),
          }),
        ),
  });
  return root;
};
const oysterRoot = standaloneRoot(async (registry, keysLive, incoming) => {
  const computerId = await standaloneComputerSelection(
    registry,
    keysLive,
    incoming,
  );
  return { computerId, computerName: await registry.computerName(computerId) };
});
export class OysterMcp extends createOysterGitMcpOwner(oysterRoot) {}
/** Background wakes readmit members through this root's tenancy, as HTTP and MCP do. */
export class StandaloneInstance extends ComputerInstance<StandaloneEnv> {
  protected hostFor(scope: TenantScope) {
    return oysterRoot.hostFor(this.env, scope);
  }
}
/** Agent App tools derive the same catalog as HTTP and MCP for the Agent's pinned tenant. */
export class StandaloneAgent extends StandaloneAgentBase<StandaloneEnv> {
  protected hostFor(scope: TenantScope) {
    return oysterRoot.hostFor(this.env, scope);
  }
}
/** Workflow runs admit through the same root composition as HTTP. */
export class StandaloneWorkflowRuns extends StandaloneWorkflowRunsBase<StandaloneEnv> {
  protected hostFor(scope: TenantScope) {
    return oysterRoot.hostFor(this.env, scope);
  }
}
const oyster = createOysterGitWorker(oysterRoot);

/** Private loopback execution uses this root's ordinary host composition. */
export class OysterInstallationExecutor extends installationWorkerEntrypoint<StandaloneEnv>(
  (env, scope) => oysterRoot.hostFor(env, scope),
) {}

/** The Computer's egress gateway: its own HTTPS Git back into this Worker,
 * and the Vault lane through the Agent directory that owns each secret. */
export class OysterComputerEgress extends WorkerEntrypoint<
  StandaloneEnv,
  OysterComputerEgressProps
> {
  override fetch(request: Request): Promise<Response> {
    const computerObjectId = this.ctx.props.computerObjectId;
    const registry = computerRegistry(this.env);
    const computer = () =>
      this.env.COMPUTER.get(this.env.COMPUTER.idFromString(computerObjectId));
    // The Agent directory that owns each secret, not the Git owner's narrow view.
    const directories: StandaloneAgentsEnv["AGENT_DIRECTORY"] =
      this.env.AGENT_DIRECTORY;
    return serveOysterComputerEgress(request, {
      origin: this.env.OYSTER_ORIGIN,
      computerId: computerObjectId,
      publicEgress: this.env.COMPUTER_PUBLIC_EGRESS,
      internetAccess: () => computer().internetAccess(),
      vault: {
        admit: (reference) => computer().admitVaultReference(reference),
        send: (admission, data) =>
          directories
            .getByName(admission.owner)
            .sendComputerVault(admission, data),
      },
      build: {
        gitPassFor: (target) =>
          registry.buildGitPassFor(computerObjectId, target),
        exchangeTemplate: (repository, request) =>
          registry.exchangeBuildTemplate(computerObjectId, repository, request),
        admitBuild: (jobId) =>
          registry.admitBuildReport(jobId, computerObjectId),
        admitObject: (jobId, grant) =>
          registry.admitBuildObject(jobId, computerObjectId, grant),
        // The bytes stream from the Computer to R2, which checks the digest;
        // the registry only admits the upload and later reads the facts.
        storeObject: (object, body, mediaType, owner) =>
          putContentObject(
            this.env.RELEASES,
            owner,
            object,
            // R2 takes a stream of known length; the stated length is exact.
            body?.pipeThrough(new FixedLengthStream(object.byteLength)) ?? null,
            mediaType,
          ),
        submitCandidate: (jobId, manifest, grant, credentialId) =>
          registry.submitBuildCandidate(jobId, manifest, grant, credentialId),
        record: (event) => registry.recordBuildEvent(event),
      },
      // Back through this Worker's own default export, the way every other client arrives.
      forward: (admitted) => this.ctx.exports.default.fetch(admitted),
    });
  }
}

/** The public website channel: one edge, authenticated per request. */
const website = standaloneWebsiteApp();
/** The public Discord channel: one signed door per bound application. */
const discord = standaloneDiscordApp();

const standaloneWorkerErrorHandler: ErrorHandler = async (error, context) => {
  if (error instanceof StandaloneSeedConfigurationChanged) {
    const { refusal } = error;
    return context.json(
      {
        ...refusal,
        message:
          refusal.recovery === "restore_origin"
            ? `This Oyster's data belongs to ${refusal.seededOrigin}, but OYSTER_ORIGIN is ${refusal.configuredOrigin}. Nothing was changed or deleted. Set OYSTER_ORIGIN back to ${refusal.seededOrigin} and deploy again; everything is still there. An Oyster cannot move to another address yet.`
            : "This Oyster's data belongs to another OYSTER_OWNER_NAME. Nothing was changed or deleted. Set OYSTER_OWNER_NAME back to the name you first deployed with and deploy again; everything is still there.",
      },
      409,
    );
  }
  return doorFailureHandler(error, context);
};

export default {
  async fetch(request, env, context) {
    const preview = await standalonePreviewRequest(
      request,
      env,
      (computerId) => computerRegistry(env).ownsComputer(computerId),
      (computerId, port, incoming) =>
        env.COMPUTER.getByName(computerId).portPreview(port, incoming),
    );
    if (preview !== null) return preview;
    const ingress = onBoxVmIngress(request, env, env.COMPUTER);
    if (ingress !== undefined) return ingress;
    const fetchOyster = oyster.fetch;
    if (fetchOyster === undefined)
      throw new Error("Oyster fetch handler is missing");
    // Doors before any tenant is selected; every other path reaches the
    // tenant host's own declared table.
    const response = await serveDoors(
      standaloneWorkerRoutes({
        machineLink: (incoming) =>
          serveDoors(
            standaloneMachineLinkRoutes(env).onError(
              standaloneWorkerErrorHandler,
            ),
          ).fetch(incoming, env, context),
        website: (incoming) =>
          Promise.resolve(website.fetch(incoming, env, context)),
        discord: (incoming) =>
          Promise.resolve(discord.fetch(incoming, env, context)),
        localBackendDial: async (incoming) => {
          const dial = ownerLocalBackendDialPath.exec(
            new URL(incoming.url).pathname,
          );
          // Only a Computer this Oyster owns is addressed; no stray object is made.
          if (
            dial === null ||
            !(await computerRegistry(env).ownsComputer(dial[1] ?? ""))
          )
            return new Response(null, { status: 404 });
          return env.COMPUTER.getByName(dial[1] ?? "").fetch(incoming);
        },
        workflowWebhooks: standaloneWorkflowWebhookRoutes(
          env,
          async (incoming) => {
            const admitted = await oysterRoot.admit(env, incoming);
            return admitted === null
              ? null
              : oysterRoot.hostFor(env, admitted.scope);
          },
        ),
        // The tenant table answers the Worker's own incoming request.
        tenant: async () => fetchOyster(request, env, context),
      }).onError(standaloneWorkerErrorHandler),
    ).fetch(request, env, context);
    if (
      env.OYSTER_TRIAL_LAUNCH_ID &&
      request.method === "GET" &&
      new URL(request.url).pathname === "/login"
    ) {
      const out = new Response(response.body, response);
      out.headers.set("X-Oyster-Launch", env.OYSTER_TRIAL_LAUNCH_ID);
      return out;
    }
    return response;
  },
} satisfies ExportedHandler<StandaloneEnv>;
