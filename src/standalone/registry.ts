import { replacedByNewerVersion } from "@fungi.computer/agar/build-on-merge";
import * as Redacted from "effect/Redacted";
import { agentDirectoryForScope } from "./agent-directory.js";
import type { StandaloneAgentsEnv } from "./agents.js";
import { causeClass } from "../cause-class.js";
import { discordSnowflakeSchema } from "../channels/binding.js";
import {
  isDiscordBinding,
  discordBindingPlaceAllowed,
} from "../channels/discord-binding.js";
import type { DiscordApprovalHomePort } from "../channels/discord-approvals.js";
import { loadLazily } from "../lazy-import.js";
import { canonicalJson } from "@fungi.computer/braid";
import type { Release } from "@fungi.computer/puffball";
import {
  OysterRegistry,
  r2ArtifactStore,
  type OysterWorkerEnv,
} from "../workers.js";
import type { OysterHost } from "../host.js";
import type { OysterRootDirectory } from "../root-data.js";
import type { InstallingApp } from "@fungi.computer/nacre/workbench-directory";
import { createTrialStarters, pendingStarters } from "./trial-starters.js";
import { installationOperationsPort } from "../installation-operations.js";
import { tenantScope, type TenantScope, type TenantId } from "../tenant.js";
import { artifactsOf, type OysterGitEnv } from "../workers-git.js";
import {
  forkAppSource,
  forkableAppIds,
  createAppSourceForkRequests,
  appSourceForkRefusals,
  recordTemplateSeed,
  TemplateSeedUnavailableError,
  selfHostTemplateNaming,
  templateRepositoryForApp,
  type AppSourceForkResult,
  type TemplateSeedClaim,
  readRepositoryApp,
} from "../source/index.js";
import {
  exchangeOysterTemplateGit,
  exchangeOysterTemplateSource,
} from "../app-sources.js";
import {
  createCloudflareArtifacts,
  type CloudflareArtifactsOptions,
} from "@fungi.computer/burrow/cloudflare";
import * as Schema from "effect/Schema";
import { parseAppId } from "@fungi.computer/puffball";
import {
  createOysterAppBuilds,
  OysterBuildStartError,
  type OysterBuildStartResult,
  type OysterAppBuilds,
  type OysterBuildView,
  type OysterBuildObservation,
  type OysterBuildBackend,
} from "../app-builds.js";
import { buildJobsFromOlderOyster } from "../older-oyster-store.js";
import type { TeamAppCandidateManifest } from "../build-contract.js";
import type { BuildGitEvent } from "../build-egress.js";
import type { ContentObjectOwner } from "../build/content-objects.js";
import { standaloneTenancy, type StandaloneTenancyEnv } from "./tenancy.js";
import type { ComputerDO } from "./computer.js";
import type { ComputerEnv } from "@fungi.computer/computer";
import {
  createFleetComputers,
  ComputerInventoryError,
  type FleetComputer,
} from "@fungi.computer/computer/fleet";
import { defaultComputerSize } from "@fungi.computer/computer/backing";
import {
  standaloneFleetRequestSchema,
  type StandaloneFleetRequest,
} from "./computer-fleet.js";

/** What the registry needs to build Apps on the standalone's one Computer. */
export type StandaloneRegistryEnv = OysterWorkerEnv &
  Pick<StandaloneAgentsEnv, "AGENTS" | "AGENT_DIRECTORY"> &
  Pick<ComputerEnv, "COMPUTER_VM_DEFAULT_HOST"> &
  StandaloneTenancyEnv &
  OysterGitEnv &
  Readonly<{
    OYSTER_COMPUTER_ID: string;
    OYSTER_COMPUTER_BACKEND?: "local";
    COMPUTER: DurableObjectNamespace<ComputerDO>;
  }>;

/** One repository a build clone may read, at one installation. */
export type BuildTarget = Readonly<{
  installationId: string;
  repository: string;
  scope: "read" | "write";
}>;

/** The Git transports of the maintained Artifacts owner, which the host's
 * composition may supply; absent, Git goes to the provider's own remotes. */
export type StandaloneRegistryGit = Pick<
  CloudflareArtifactsOptions,
  "gitFetch" | "gitHttp"
>;

/** The existing REGISTRY class identity with standalone host-owned admission. */
/**
 * Operations other Worker contexts call through the REGISTRY Durable Object
 * namespace: the APPS binding (app-builds-binding.ts) and the fleet routes
 * (computer-fleet.ts). Each is an RPC entrypoint, not an in-process helper.
 */
export type StandaloneRegistryRpc = {
  computerFleet(
    memberId: string,
    request: StandaloneFleetRequest,
  ): ReturnType<StandaloneRegistry["computerFleet"]>;
  registerRepositoryApp(
    input: Parameters<StandaloneRegistry["registerRepositoryApp"]>[0],
  ): ReturnType<StandaloneRegistry["registerRepositoryApp"]>;
  repositoryBuildSource(
    installationId: string,
    repository: string,
  ): ReturnType<StandaloneRegistry["repositoryBuildSource"]>;
  readRepositoryBuild(
    installationId: string,
    repository: string,
  ): ReturnType<StandaloneRegistry["readRepositoryBuild"]>;
  readBuildObservation(
    installationId: string,
    jobId: string,
    cursor: number,
  ): ReturnType<StandaloneRegistry["readBuildObservation"]>;
  readInstallationBuild(
    installationId: string,
    jobId: string,
  ): ReturnType<StandaloneRegistry["readInstallationBuild"]>;
  installWorkflowBuild(
    jobId: string,
    target: string,
    release: Release,
    memberId: string,
    callerInstallationId: string,
    newestOnly: boolean,
  ): ReturnType<StandaloneRegistry["installWorkflowBuild"]>;
};

/** Whether a registered source lives in this installation's own repository. */
function sourceOwnedBy(
  source: ReturnType<OysterAppBuilds["readSource"]>,
  installationId: string,
) {
  return (
    source?.location.kind === "installation" &&
    source.location.installationId === installationId
  );
}

export abstract class StandaloneRegistry
  extends OysterRegistry
  implements StandaloneRegistryRpc
{
  protected abstract hostFor(scope: TenantScope): Promise<OysterHost>;
  readonly #env: StandaloneRegistryEnv;
  readonly #git: StandaloneRegistryGit;
  #builds: Promise<OysterAppBuilds> | undefined;
  readonly #sourceArtifacts:
    import("@fungi.computer/burrow").Artifacts | undefined;
  readonly #computers: ReturnType<typeof createFleetComputers>;
  readonly #fleetStorage: DurableObjectStorage;
  readonly #trial: ReturnType<typeof createTrialStarters>;

  constructor(
    state: DurableObjectState,
    env: StandaloneRegistryEnv,
    git: StandaloneRegistryGit = {},
    sourceArtifacts?: import("@fungi.computer/burrow").Artifacts,
  ) {
    super(state, env);
    this.#env = env;
    this.#git = git;
    this.#sourceArtifacts = sourceArtifacts;
    this.#fleetStorage = state.storage;
    this.#trial = createTrialStarters({
      starters: {
        read: () =>
          state.storage.get<readonly InstallingApp[]>("trial.starters"),
        write: (value) => state.storage.put("trial.starters", value),
      },
      retries: {
        read: () => state.storage.get<readonly string[]>("trial.retries"),
        write: (value) => state.storage.put("trial.retries", value),
      },
    });
    // Native hosts own infrastructure capacity. Standalone has no Team quota.
    this.#computers = createFleetComputers(state.storage);
    this.#computers.ensure();
  }

  /** Starter Apps a trial is still setting up, cleared once each is installed. */
  override async directory(): Promise<OysterRootDirectory> {
    const base = await super.directory();
    const installing = pendingStarters(
      await this.#trial.list(),
      base.apps.flatMap((app) =>
        app.installationId === null ? [] : [app.installationId],
      ),
    );
    return installing.length === 0 ? base : { ...base, installing };
  }
  async reportTrialStarters(
    installing: readonly InstallingApp[],
  ): Promise<void> {
    await this.#trial.report(installing);
  }
  trialStartersList() {
    return this.#trial.list();
  }
  requestTrialRetry(installationId: string): Promise<boolean> {
    return this.#trial.requestRetry(installationId);
  }
  takeTrialRetries() {
    return this.#trial.takeRetries();
  }

  /** Whether installations or build jobs were written by Oyster 0.2 or earlier. */
  override storeFromOlderOyster(): boolean {
    return (
      super.storeFromOlderOyster() ||
      buildJobsFromOlderOyster(this.ctx.storage.sql)
    );
  }

  /** Re-admit the live owner before inventory access or a hosted start. */
  async computerFleet(memberId: string, request: StandaloneFleetRequest) {
    const shared = await standaloneTenancy(this.#env);
    if ((await shared.owner())?.actor.memberId !== memberId)
      return { error: "owner_required" };
    const input = standaloneFleetRequestSchema.parse(request);
    switch (input.operation) {
      case "create": {
        const hostId = this.#env.COMPUTER_VM_DEFAULT_HOST;
        let created;
        try {
          created = this.#computers.create(
            { kind: "owner", id: memberId },
            input.request,
            this.#env.OYSTER_COMPUTER_BACKEND === "local"
              ? []
              : [
                  hostId === undefined
                    ? { kind: "platform-container" }
                    : { kind: "on-box-vm", hostId },
                ],
          ).computer;
        } catch (cause) {
          if (cause instanceof ComputerInventoryError)
            return { error: cause.code };
          throw cause;
        }
        const backings = this.#computers.readBacking(created.computerId);
        if (backings === null) throw new Error("Computer backing is missing");
        await this.#env.COMPUTER.getByName(
          created.computerId,
        ).initializeFleetBackings(backings, created.size);
        return created;
      }
      case "list": {
        // A trial's Computer is configured, not created: report it ahead of
        // the fleet without a row, as the picker does.
        const configured = this.#localConfigured();
        return configured === null
          ? this.#computers.list(input.page)
          : this.#withConfigured(input.page, configured);
      }
      case "choices": {
        // The configured build Computer is an existing supported workspace,
        // not a fabricated fleet creation receipt. Keep its UI row outside inventory.
        const { computerId, name } = this.#configured();
        return this.#withConfigured(input.page, { computerId, name });
      }
      case "read":
        return (
          this.#computers.read(input.computerId) ??
          this.#trialComputer(input.computerId)
        );
      case "resolve":
        // Context may name the configured build Computer, which has no fleet
        // creation receipt. Keep canonical-owner admission above this lookup.
        return this.ownsComputer(input.computerId)
          ? { computerId: input.computerId }
          : null;
      case "read-internet-access":
      case "set-internet-access": {
        if (this.#computers.read(input.computerId) === null)
          return this.#withoutSwitches(input.computerId);
        const computer = this.#env.COMPUTER.getByName(input.computerId);
        return {
          enabled: await computer.internetAccess(
            input.operation === "set-internet-access"
              ? input.enabled
              : undefined,
          ),
        };
      }
      case "read-keep-awake":
      case "set-keep-awake": {
        if (this.#computers.read(input.computerId) === null)
          return this.#withoutSwitches(input.computerId);
        const computer = this.#env.COMPUTER.getByName(input.computerId);
        return {
          enabled: await computer.keepAwake(
            input.operation === "set-keep-awake" ? input.enabled : undefined,
          ),
        };
      }
      case "backends":
      case "attach-local":
      case "detach-local":
        return this.#machines(memberId, input);
      case "select": {
        const computer =
          this.#computers.read(input.computerId) ??
          this.#trialComputer(input.computerId);
        if (computer === null) return null;
        await this.#fleetStorage.put("selected-computer", input.computerId);
        return computer;
      }
      case "state":
        if (!this.ownsComputer(input.computerId)) return null;
        return this.#env.COMPUTER.getByName(
          input.computerId,
        ).readHostedComputerState({
          computerId: input.computerId,
          actions: new Set(["start"]),
          expiresAt: Date.now() + 60_000,
          provenance: { actor: memberId },
        });
      case "restart":
        if (!this.ownsComputer(input.computerId)) return null;
        return this.#env.COMPUTER.getByName(
          input.computerId,
        ).restartHostedComputer(
          {
            computerId: input.computerId,
            actions: new Set(["stop", "start"]),
            expiresAt: Date.now() + 60_000,
            provenance: { actor: memberId },
          },
          input.runtimeId,
          {
            withoutSaving: input.withoutSaving,
            losingFiles: input.losingFiles,
            losingOthers: input.losingOthers,
          },
        );
      case "stop":
        if (!this.ownsComputer(input.computerId)) return null;
        return this.#env.COMPUTER.getByName(
          input.computerId,
        ).stopHostedComputer(
          {
            computerId: input.computerId,
            actions: new Set(["stop"]),
            expiresAt: Date.now() + 60_000,
            provenance: { actor: memberId },
          },
          { agreed: input.agreed },
        );
      case "start":
        if (!this.ownsComputer(input.computerId)) return null;
        return this.#env.COMPUTER.getByName(
          input.computerId,
        ).startHostedComputer({
          computerId: input.computerId,
          actions: new Set(["start"]),
          expiresAt: Date.now() + 60_000,
          provenance: { actor: memberId },
        });
    }
  }

  /**
   * The one definition of the configured Computer, however a caller meets it
   * (picker row, inventory row, ownership, default). It was never created
   * through the fleet, so it has no inventory row and no recorded creation
   * time.
   */
  #configured(): FleetComputer {
    const computerId = this.#env.OYSTER_COMPUTER_ID;
    return {
      computerId,
      name: computerId,
      size: defaultComputerSize,
      createdAt: 0,
      updatedAt: 0,
    };
  }

  /** The configured Computer as a local trial's inventory entry; hosted fleets list only what they created. */
  #localConfigured(): FleetComputer | null {
    return this.#env.OYSTER_COMPUTER_BACKEND === "local"
      ? this.#configured()
      : null;
  }

  #trialComputer(computerId: string): FleetComputer | null {
    const configured = this.#localConfigured();
    return configured?.computerId === computerId ? configured : null;
  }

  /**
   * A trial's Computer is the owner's own machine: it has no sleep to keep
   * off and no egress policy to switch, so its Settings switches are
   * unavailable rather than missing.
   */
  #withoutSwitches(computerId: string) {
    return this.#trialComputer(computerId) === null
      ? null
      : ({ error: "unavailable" } as const);
  }

  /** One page of the configured Computer ahead of the fleet's own. */
  #withConfigured<Configured>(
    { limit, offset }: Readonly<{ limit: number; offset: number }>,
    configured: Configured,
  ) {
    const first = offset === 0;
    if (first && limit === 1)
      return {
        computers: [configured],
        nextOffset: this.#computers.count() > 0 ? 1 : null,
      };
    const page = this.#computers.list({
      limit: limit - (first ? 1 : 0),
      offset: Math.max(0, offset - 1),
    });
    return {
      computers: first ? [configured, ...page.computers] : page.computers,
      nextOffset: page.nextOffset === null ? null : page.nextOffset + 1,
    };
  }

  /** Attached machines of one owned Computer; the Computer holds the rows. */
  async #machines(
    memberId: string,
    input: Extract<
      StandaloneFleetRequest,
      { operation: "backends" | "attach-local" | "detach-local" }
    >,
  ) {
    const computerId =
      input.operation === "backends"
        ? input.computerId
        : input.request.computerId;
    if (!this.ownsComputer(computerId)) return null;
    const computer = this.#env.COMPUTER.getByName(computerId);
    const authority = {
      computerId,
      actions: new Set<"backing">(["backing"]),
      expiresAt: Date.now() + 60_000,
      provenance: { actor: memberId },
    };
    switch (input.operation) {
      case "backends":
        // The RPC result is disposable; the registry returns plain data.
        return {
          backends: [...(await computer.readBackends(authority, memberId))],
        };
      case "attach-local":
        return await computer.attachLocalBackend(
          authority,
          memberId,
          input.request,
        );
      case "detach-local":
        return await computer.detachLocalBackend(
          authority,
          memberId,
          input.request,
        );
    }
  }

  /** A durable selection snapshot; the configured default remains the App build Computer. */
  async selectedComputer(): Promise<string> {
    const selected = await this.#fleetStorage.get("selected-computer");
    if (selected === undefined) return this.#configured().computerId;
    const computerId = Schema.decodeUnknownSync(Schema.NonEmptyString)(
      selected,
    );
    if (
      this.#computers.read(computerId) === null &&
      this.#trialComputer(computerId) === null
    )
      throw new Error("Selected Computer is missing");
    return computerId;
  }

  /** Name for the host's captured selection, from the same owner as the picker. */
  computerName(computerId: string): string | null {
    const configured = this.#configured();
    const computer =
      this.#computers.read(computerId) ??
      (configured.computerId === computerId ? configured : null);
    return computer?.name ?? null;
  }

  /** Frame dispatch checks inventory ownership, not a mutable UI selection. */
  ownsComputer(computerId: string): boolean {
    return (
      computerId === this.#configured().computerId ||
      this.#computers.read(computerId) !== null
    );
  }

  /** Adapt the explicit owner identity and existing Agent directory to the shared approval owner. */
  protected override discordApprovalPort = (
    scope: TenantScope,
  ): DiscordApprovalHomePort | undefined => {
    const configured = discordSnowflakeSchema.safeParse(
      this.#env.OYSTER_OWNER_DISCORD_ID,
    );
    if (!configured.success) return undefined;
    const directory = () => agentDirectoryForScope(this.#env, scope);
    const linkedOwner = async () => {
      const tenancy = await standaloneTenancy(this.#env);
      return tenancy.tenantId === scope.tenantId ? tenancy.owner() : null;
    };
    return {
      openUrl: scope.origin,
      guildLimiter: {
        limit: ({ key }) => directory().discordApprovalLimit("guild", key),
      },
      owner: async (id) =>
        id === configured.data
          ? ((await linkedOwner())?.actor.memberId ?? null)
          : null,
      linked: async () => (await linkedOwner()) !== null,
      channel: (agentId, sessionId) =>
        this.#env.AGENTS.getByName(agentId).approvalChannel(sessionId),
      binding: async (bindingId) => {
        const binding = await directory().channelBinding(bindingId);
        if (binding === null || !isDiscordBinding(binding)) return null;
        return {
          agentId: binding.agentId,
          lifecycle: binding.lifecycle,
          applicationId: binding.selector.applicationId,
          guildIds: binding.selector.guildIds,
          channelIds: binding.selector.channelIds,
        };
      },
      send: async (address, message) => {
        const binding = await directory().channelBinding(address.bindingId);
        if (
          binding === null ||
          !isDiscordBinding(binding) ||
          !discordBindingPlaceAllowed(
            binding.selector,
            binding.lifecycle,
            address,
          )
        )
          return "gone";
        return directory().discordSend(address.bindingId, {
          ...message,
          applicationId: address.applicationId,
          guildId: address.guildId,
          channelId: address.channelId,
        });
      },
      report: (operation, cause) => {
        console.warn("discord_approval_failed", {
          operation,
          causeClass: causeClass(cause),
        });
      },
    };
  };

  /** One atomic registry admission proves the stored creator is still the owner. */
  protected override async currentOwner(
    memberId: string,
    tenantId: TenantId,
  ): Promise<string | null> {
    const shared = await standaloneTenancy(this.#env);
    if (tenantId !== shared.tenantId) return null;
    return (await shared.owner())?.actor.memberId === memberId
      ? memberId
      : null;
  }

  #artifacts() {
    return (
      this.#sourceArtifacts ??
      createCloudflareArtifacts({
        ...this.#git,
        namespace: artifactsOf(this.#env),
        repositories: this.artifactsRepositories,
      })
    );
  }

  /** Operator-only: one smart-HTTP exchange with an App's template
   * repository, the `git push` that seeds it. */
  async exchangeTemplateSource(
    rawAppId: string,
    suffix: string,
    request: Request,
  ): Promise<Response> {
    return exchangeOysterTemplateSource(
      this.#artifacts(),
      rawAppId,
      suffix,
      request,
    );
  }

  /** Operator-only: record the seed the operator just pushed to this
   * Oyster's editable App source template, register the platform App itself
   * as this tenant's own publisher so a later `forkApp` can authorize
   * against it (`fork.ts` reads this record), and make that template the
   * App's build source with the recipe its seed receipt pins, so the
   * published seed revision builds on the Computer. */
  async publishSource(
    rawAppId: string,
    claim: TemplateSeedClaim,
    teamId: string,
  ) {
    const result = await recordTemplateSeed(
      this.appSourceReceipts,
      this.#artifacts(),
      rawAppId,
      claim,
      selfHostTemplateNaming,
    ).catch((cause: unknown) => {
      if (cause instanceof TemplateSeedUnavailableError)
        return { kind: "unavailable" as const };
      throw cause;
    });
    if (result.kind === "recorded" || result.kind === "existing") {
      const appId = parseAppId(rawAppId);
      const registered = await this.appRegistrations.register({
        appId,
        teamId,
        source: {
          provider: "artifacts",
          repository: templateRepositoryForApp(appId),
          branch: "main",
        },
        sourceSharing: claim.sourceSharing,
      });
      if (registered.kind === "conflict") return { kind: "conflict" as const };
      if (
        claim.sourceSharing !== undefined &&
        (await this.appRegistrations.setSourceSharing(
          appId,
          teamId,
          claim.sourceSharing,
        )) !== "updated"
      )
        return { kind: "conflict" as const };
      const receipt = await this.appSourceReceipts.read(
        appId,
        result.receipt.seedRevision,
      );
      if (receipt === null) return { kind: "conflict" as const };
      (await this.#appBuilds()).registerSource({
        appId,
        location: { kind: "template" },
        recipe: receipt.recipe,
        buildRecipeDigest: receipt.buildRecipeDigest,
      });
    }
    return result;
  }

  /** Installed Apps the owner can copy with `forkApp`. */
  forkableApps(teamId: string): Promise<string[]> {
    return forkableAppIds(
      {
        teamId,
        appIds: this.list()
          .filter((entry) => entry.status !== "deleted")
          .map((entry) => entry.appId),
      },
      this.appRegistrations,
    );
  }

  /** Fork an installed App's shared source into a distinct Team-owned App,
   * as repository `name` of the calling installation's Git (so its owner
   * edits and merges it there), and register that repository as the new
   * App's build source with the template's pinned recipe, so a merged
   * commit builds without further setup. */
  async forkApp(
    input: Readonly<{
      teamId: string;
      memberId: string;
      platformAppId: string;
      installationId: string;
      repositoryPrefix: string;
      name: string;
    }>,
  ): Promise<AppSourceForkResult> {
    const shared = await standaloneTenancy(this.#env);
    const recordFailure = (
      failure: import("../source/index.js").AppSourceForkError,
    ) => {
      console.warn(
        "App source fork failed",
        { code: failure.code },
        Redacted.make(failure),
      );
    };
    const owner = createAppSourceForkRequests({
      teamId: input.teamId,
      sql: this.ctx.storage.sql,
      commit: (body) => Promise.resolve(this.ctx.storage.transactionSync(body)),
      authorize: async (actor) =>
        input.teamId === shared.tenantId &&
        (await shared.owner())?.actor.memberId === actor
          ? null
          : "owner_required",
      installedSource: (_actor, appId) => {
        const selected = this.list().find(
          (entry) => entry.status !== "deleted" && entry.appId === appId,
        );
        return Promise.resolve(
          selected === undefined
            ? { kind: "absent" as const }
            : { kind: "installed" as const, release: selected.release },
        );
      },
      repository: () => `${input.repositoryPrefix}${input.name}`,
      recordFailure,
      forkAndRegister: async ({ release, ...request }) => {
        const forked = await forkAppSource(request, {
          registry: this.appRegistrations,
          artifacts: this.#artifacts(),
          receipts: this.appSourceReceipts,
          naming: selfHostTemplateNaming,
          recordFailure,
          releaseForApp: () => Promise.resolve(release),
        });
        if (forked.kind !== "forked") return forked;
        const registration = await this.appRegistrations.read(request.appId);
        const seed =
          registration.kind === "found"
            ? registration.registration.templateSeed
            : undefined;
        const receipt =
          seed === undefined
            ? null
            : await this.appSourceReceipts.read(seed.appId, seed.revision);
        if (receipt === null)
          return {
            kind: "refused",
            code: "build_recipe_unavailable",
            message: appSourceForkRefusals.build_recipe_unavailable.message,
          };
        (await this.#appBuilds()).registerSource({
          appId: request.appId,
          location: {
            kind: "installation",
            installationId: input.installationId,
            repository: input.name,
          },
          recipe: receipt.recipe,
          buildRecipeDigest: receipt.buildRecipeDigest,
        });
        return forked;
      },
    });
    const result = await owner.fork({
      actorUserId: input.memberId,
      requestId: `${input.installationId}:${input.name}`,
      platformAppId: parseAppId(input.platformAppId),
    });
    return result.kind === "forked"
      ? { ...result, repository: input.name }
      : result;
  }

  /** The tenant's App build owner on its one fixed Computer. */
  #appBuilds(): Promise<OysterAppBuilds> {
    this.#builds ??= standaloneTenancy(this.#env)
      .then((shared) => {
        const env = this.#env;
        const name = env.OYSTER_COMPUTER_ID;
        return createOysterAppBuilds({
          owner: {
            sql: this.ctx.storage.sql,
            transactionSync: (operation) =>
              this.ctx.storage.transactionSync(operation),
          },
          tenantId: shared.tenantId,
          computer: {
            name,
            objectId: env.COMPUTER.idFromName(name).toString(),
            port: {
              buildBackend: () => env.COMPUTER.getByName(name).buildBackend(),
              runBuild: (input) => env.COMPUTER.getByName(name).runBuild(input),
            },
          },
          artifacts: r2ArtifactStore(env.RELEASES),
          templates: this.appSourceReceipts,
        });
      })
      .catch((cause: unknown) => {
        this.#builds = undefined;
        throw cause;
      });
    return this.#builds;
  }

  /** Register the committed root App, never the installation's mutable Files projection. */
  async registerRepositoryApp(
    input: Readonly<{
      memberId: string;
      installationId: string;
      repository: string;
    }>,
  ): Promise<
    | Readonly<{ kind: "registered"; appId: string; sourceRevision: string }>
    | Readonly<{ kind: "invalid_app"; reason: string }>
    | Readonly<{ kind: "unauthorized" | "conflict" }>
  > {
    const shared = await standaloneTenancy(this.#env);
    if ((await shared.owner())?.actor.memberId !== input.memberId)
      return { kind: "unauthorized" };
    const scope = tenantScope(shared.tenantId, this.#env.OYSTER_ORIGIN);
    const repository = await artifactsOf(this.#env).get(
      scope.repositoryPrefix(input.installationId) + input.repository,
    );
    const [head] = await repository.log({ ref: "main", limit: 1, offset: 0 });
    if (head === undefined)
      return {
        kind: "invalid_app",
        reason: "This project has no commit on main yet. Push one first.",
      };
    const read = await readRepositoryApp({
      readRoot: () => repository.readTree(head.treeHash),
      readText: async (hash, maxBytes) => {
        const blob = await repository.readBlob(hash);
        if (blob === null) return null;
        return blob.size > maxBytes
          ? { tooLarge: true }
          : { text: await blob.text() };
      },
    });
    // This host has no other issuer of App identities.
    if (read.kind === "invalid_app") return read;
    if (read.app.appId === undefined)
      return {
        kind: "invalid_app",
        reason:
          "This project's package.json has no fungi.appId. Add one and push it.",
      };
    const app = { appId: read.app.appId, recipe: read.app.recipe };
    const registered = (await this.#appBuilds()).registerRepositorySource({
      appId: app.appId,
      location: {
        kind: "installation",
        installationId: input.installationId,
        repository: input.repository,
      },
      recipe: app.recipe,
    });
    if (registered.kind === "conflict") return registered;
    return {
      kind: "registered",
      appId: registered.source.appId,
      sourceRevision: "git:" + head.hash,
    };
  }

  /** Owner: start one build of an App's source at one commit; it runs on. */
  async startBuild(input: {
    appId: string;
    sourceRevision: string;
    requestedBy: string;
    /**
     * The installation whose admitted APPS call asks; it must own the source.
     * Omitted only by the host owner's own HTTP build route.
     */
    callerInstallationId?: string;
    workflow?: {
      requestId: string;
      installationId?: string;
      /** A push started it: build only while its commit is still main. */
      newestOnly?: boolean;
    };
  }): Promise<OysterBuildStartResult> {
    try {
      const builds = await this.#appBuilds();
      const request: Parameters<OysterAppBuilds["start"]>[0] = {
        appId: input.appId,
        sourceRevision: input.sourceRevision,
        requestedBy: input.requestedBy,
      };
      // An APPS caller builds only its own installation's registered App. A
      // foreign or template App reads as unregistered, never as another's
      // existence.
      if (
        input.callerInstallationId !== undefined &&
        !sourceOwnedBy(
          builds.readSource(input.appId),
          input.callerInstallationId,
        )
      )
        return { kind: "refused", reason: "no_source" };
      if (input.workflow !== undefined) {
        request.requestId = input.workflow.requestId;
        if (input.workflow.installationId !== undefined)
          request.installAt = input.workflow.installationId;
        if (input.workflow.newestOnly === true)
          request.main = () => this.#sourceMain(builds, input.appId);
      }
      const { build, run } = await builds.start(request);
      this.ctx.waitUntil(run());
      return { kind: "started", build };
    } catch (cause) {
      if (cause instanceof OysterBuildStartError)
        return { kind: "refused", reason: cause.reason };
      throw cause;
    }
  }

  /** The commit the main of an App's own repository is at now. */
  async #sourceMain(
    builds: OysterAppBuilds,
    appId: string,
  ): Promise<string | null> {
    const location = builds.readSource(appId)?.location;
    if (location?.kind !== "installation") return null;
    const shared = await standaloneTenancy(this.#env);
    const scope = tenantScope(shared.tenantId, this.#env.OYSTER_ORIGIN);
    const repository = await artifactsOf(this.#env).get(
      scope.repositoryPrefix(location.installationId) + location.repository,
    );
    const [head] = await repository.log({ ref: "main", limit: 1, offset: 0 });
    return head === undefined ? null : `git:${head.hash}`;
  }

  /** The calling installation's existing source record, never a registration. */
  async repositoryBuildSource(installationId: string, repository: string) {
    const source = (await this.#appBuilds()).readRepositorySource(
      installationId,
      repository,
    );
    return source === null ? null : { appId: source.appId };
  }

  /** Owner: whether this Oyster's Computer can run App builds, read
   * without starting a machine. */
  async buildBackend(): Promise<OysterBuildBackend> {
    const env = this.#env;
    return env.COMPUTER.getByName(env.OYSTER_COMPUTER_ID).buildBackend();
  }

  async readBuild(jobId: string): Promise<OysterBuildView | null> {
    return (await this.#appBuilds()).read(jobId);
  }

  async readBuildLog(jobId: string) {
    return (await this.#appBuilds()).readLog(jobId);
  }

  /** Owner-only APPS reads stay within the job's captured Git installation. */
  async readBuildObservation(
    installationId: string,
    jobId: string,
    cursor: number,
  ): Promise<OysterBuildObservation | null> {
    return (await this.#appBuilds()).observe(installationId, jobId, cursor);
  }

  /** A job ID alone never grants another installation access to its status. */
  async readInstallationBuild(
    installationId: string,
    jobId: string,
  ): Promise<OysterBuildView | null> {
    const builds = await this.#appBuilds();
    const build = builds.read(jobId);
    return build !== null &&
      sourceOwnedBy(builds.readSource(build.appId), installationId)
      ? build
      : null;
  }

  /** Repository status belongs to the same captured Git owner as registration. */
  async readRepositoryBuild(installationId: string, repository: string) {
    const latest = (await this.#appBuilds()).latestRepositoryBuild(
      installationId,
      repository,
    );
    return latest === null ? null : this.readBuild(latest.jobId);
  }

  /** Only the APPS dispatcher of an admitted Workflow node calls this operation.
   * Reads and alarms never choose a Release. The build row owns the decision. */
  async installWorkflowBuild(
    jobId: string,
    target: string,
    release: Release,
    memberId: string,
    callerInstallationId: string,
    /** A push started the run: install only while its commit is still main. */
    newestOnly: boolean,
  ) {
    const builds = await this.#appBuilds();
    const build = builds.read(jobId);
    if (
      build === null ||
      !sourceOwnedBy(builds.readSource(build.appId), callerInstallationId) ||
      build.installation?.installationId !== target ||
      build.release === null ||
      canonicalJson(Schema.decodeUnknownSync(Schema.Json)(build.release)) !==
        canonicalJson(Schema.decodeUnknownSync(Schema.Json)(release))
    )
      return {
        status: 409,
        body: { error: "Release does not match this build and installation" },
      };
    const shared = await standaloneTenancy(this.#env);
    if ((await shared.owner())?.actor.memberId !== memberId)
      return { status: 403, body: { error: "Workflow authority revoked" } };
    await builds.install(
      jobId,
      async (release, installationId) => {
        const owner = await shared.owner();
        if (owner?.actor.memberId !== memberId)
          return {
            kind: "failed",
            installationId,
            detail: "App owner unavailable",
          };
        const scope = tenantScope(shared.tenantId, this.#env.OYSTER_ORIGIN);
        const root = await this.hostFor(scope);
        // Use the in-process owner port; do not RPC this registry back into itself.
        const host: OysterHost = {
          ...root,
          installations: {
            ...root.installations,
            get: (id) => Promise.resolve(this.get(id)),
            generation: () => Promise.resolve(this.generation()),
            // Only the owner's journal commits; nothing here writes around it.
            compareAndPut: () =>
              Promise.reject(
                new Error(
                  "Workflow installation commits only through its owner",
                ),
              ),
            operations: installationOperationsPort(
              (request) => this.installationOperation(request),
              { tenantId: scope.tenantId, origin: scope.origin },
            ),
          },
        };
        const principal = await host.auth.resolve(owner.actor);
        if (principal === null)
          return {
            kind: "failed",
            installationId,
            detail: "App owner unavailable",
          };
        const { installOrSelect } = await loadLazily(
          () => import("../host.js"),
          "Oyster's installation host",
        );
        const response = await installOrSelect(
          host,
          installationId,
          release,
          principal,
          "install-or-select",
          "workflow",
          // One retained owner command per build: a retry observes it.
          "workflow-build:" + jobId,
        );
        if (response.ok) return { kind: "installed", installationId };
        const body: unknown = await response.json();
        if (
          Schema.is(Schema.Struct({ error: Schema.Literal("needs_consent") }))(
            body,
          )
        )
          return { kind: "needs_consent", installationId };
        return {
          kind: "failed",
          installationId,
          detail:
            "Automatic installation refused (HTTP " +
            String(response.status) +
            ")",
        };
      },
      newestOnly ? () => this.#sourceMain(builds, build.appId) : undefined,
    );
    const outcome = builds.read(jobId)?.installation;
    switch (outcome?.kind) {
      case "installed":
        return {
          status: 200,
          body: { installationId: target, status: "enabled" },
        };
      case "needs_consent":
        return {
          status: 409,
          body: {
            code: "needs_consent",
            error: "New Release needs owner consent",
          },
        };
      case "failed":
        return {
          status: outcome.detail === replacedByNewerVersion ? 409 : 503,
          body: { error: outcome.detail },
        };
      default:
        // Another installer holds this owner: the Workflow waits and retries.
        return { status: 202, body: { pending: true } };
    }
  }

  /** The Computer re-admits each build execution here. */
  async admitBuildExecution(
    jobId: string,
    computerObjectId: string,
  ): Promise<boolean> {
    return (await this.#appBuilds()).admitExecution(jobId, computerObjectId);
  }

  /** The egress: which live job a build report from this Computer speaks for. */
  async admitBuildReport(
    jobId: string,
    computerObjectId: string,
  ): Promise<Readonly<{ credentialId: string }> | null> {
    return (await this.#appBuilds()).admitBuild(jobId, computerObjectId);
  }

  /** The egress: the clone pass for this Computer's live job on one repository. */
  async buildGitPassFor(
    computerObjectId: string,
    target: BuildTarget,
  ): Promise<string | null> {
    return (await this.#appBuilds()).gitPassFor(computerObjectId, target);
  }

  /** The Git door: admit a presented build clone pass. */
  async admitBuildGitPass(
    pass: string,
    target: BuildTarget,
  ): Promise<Readonly<{ requestedBy: string }> | null> {
    return (await this.#appBuilds()).admitGitPass(pass, target);
  }

  /** The egress: one read-only Git exchange with a template repository, for
   * this Computer's live template build job only. */
  async exchangeBuildTemplate(
    computerObjectId: string,
    repository: string,
    request: Request,
  ): Promise<Response> {
    if (
      !(await this.#appBuilds()).admitTemplateClone(
        computerObjectId,
        repository,
      )
    )
      return new Response(null, { status: 403 });
    return exchangeOysterTemplateGit(
      this.#artifacts(),
      `https://git.team.internal/${repository}.git`,
      repository,
      request,
      "read",
    );
  }

  async recordBuildEvent(event: BuildGitEvent): Promise<void> {
    await (await this.#appBuilds()).record(event);
  }

  /** The egress: may this Computer's live job upload one object, how large? */
  async admitBuildObject(
    jobId: string,
    computerObjectId: string,
    grant: string,
  ): Promise<Readonly<{
    maxObjectBytes: number;
    owner: ContentObjectOwner;
  }> | null> {
    return (await this.#appBuilds()).admitObjectUpload(
      jobId,
      computerObjectId,
      grant,
    );
  }

  /** The egress: a live job's candidate manifest; its objects are stored. */
  async submitBuildCandidate(
    jobId: string,
    manifest: TeamAppCandidateManifest,
    grant: string,
    credentialId: string,
  ): Promise<Response> {
    return (await this.#appBuilds()).submitCandidate(
      jobId,
      manifest,
      grant,
      credentialId,
    );
  }
}
