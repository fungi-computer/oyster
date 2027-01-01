import type { StoredRunDelivery } from "@fungi.computer/braid/runtime";
import {
  outsideCeiling,
  sharedSourceRead,
  withheldTools,
  withheldRepeat,
  type SourceChoice,
} from "../channels/outside-ceiling.js";
import { createHash } from "node:crypto";
import { createMemberUiConnection, memberUiModuleId } from "../member-ui.js";
import { aiGatewayHeaders } from "@fungi.computer/veil/ai-gateway-privacy";
import { AppFailureCodec } from "@fungi.computer/agar/failure";
import { chooseAgentComputer } from "../agent-computers.js";
import type { StandaloneRegistryRpc } from "./registry.js";
import { standaloneComputerChoices } from "./permission-resources.js";
import { discordApprovalSqlLimiter } from "../channels/discord-approval-rate.js";
import { discordBindingPlaceAllowed } from "../channels/discord-binding.js";
import { discordConversationPlace } from "../channels/discord-interactions.js";
import type { DiscordApprovalAddress } from "../channels/discord-approvals.js";
import {
  verifyDiscordBinding,
  DiscordInstallError,
} from "../channels/discord-install.js";
import type { AgentControlDirectory } from "@fungi.computer/shiitake/agent-control";
import { selectedModelPreference } from "@fungi.computer/shiitake/model-preference";
import { oysterPrincipalId } from "../tenant.js";
import type { OysterMediaEnv } from "./media.js";
import { standaloneAgentImageSource } from "./agent-images.js";
import {
  DoorError,
  doorFailureAt,
  doorOperation,
  withDoorFailures,
} from "../door-errors.js";
import { isDeepStrictEqual } from "node:util";
import { loadPatternRedactor } from "@fungi.computer/veil/redaction";
import { redactionWithheld } from "../build/job-log.js";
import { createSelfSource } from "./agent-self.js";
import { agentCodeExecutionTimeoutMs } from "@fungi.computer/computer-contract";
import {
  isRetryableProviderRejection,
  normalizeModel,
  observeProviderStatus,
  providerDisplayNames,
  streamModel,
  supplierCause,
  supplierCauseSentence,
  type ProviderRejection,
} from "@fungi.computer/mule/effect";
import type {
  Api,
  AssistantMessage,
  Model,
  SimpleStreamOptions,
} from "@fungi.computer/mule/effect";
import {
  standaloneTenancy,
  type StandaloneTenancy,
  type StandaloneTenancyEnv,
} from "./tenancy.js";
import {
  AcceptedSchema,
  bindSessionExtension,
} from "@fungi.computer/session-wire";
import { createSessionClient } from "@fungi.computer/session-wire";
import { ShiitakeError } from "@fungi.computer/session-wire";
import {
  AgentArchiveRefused,
  AgentCreateRefused,
} from "@fungi.computer/shiitake/agent-control-refusals";
import {
  AgentDelegation,
  AgentDisclosureRefused,
  machineAgentCodecs,
} from "@fungi.computer/shiitake/delegation";
import type { createConversationAgents } from "@fungi.computer/shiitake-extensions/roster/conversation-agents";
import type { PostEnvelope } from "@fungi.computer/carrier/post";
import {
  FungiMessageMetaSchema,
  mayReceiveMemberGuidance,
  mergeWorkMetadata,
} from "@fungi.computer/agar/agents";
import { agentMail } from "./agent-mail.js";
import {
  createChannelConversations,
  createChannelRetention,
  channelPartyKey,
  type ChannelConversation,
  type ChannelConversations,
  type ChannelHandoffResult,
} from "../channels/conversations.js";
import { upgradeStoredAuthors } from "../channels/stored-authors.js";
import {
  transcriptLine,
  type WebsiteTranscript,
} from "@fungi.computer/nacre/website-channels";
import type { ConversationBinding } from "../channels/binding.js";
import {
  personChannelInstructions,
  type CreateWebsiteInput,
  type UpdateWebsiteInput,
  type WebsiteBinding,
} from "../channels/web-binding.js";
import {
  decideChannelRunSafely,
  type ChannelRunDecision,
} from "../channels/run-decision.js";
import {
  outsideAccessChange,
  outsideCapabilities,
} from "../channels/outside-access.js";
import {
  createWebsiteChannelOwner,
  websiteOutcome,
  type WebsiteChannelOwner,
  type WebsiteRefusal,
  type WebsiteSite,
} from "./website-channels.js";
import {
  createDiscordReplies,
  discordReplies002,
  type DiscordDelivery,
  type DiscordRecordDenial,
  type DiscordReplies,
} from "../channels/discord-replies.js";
import {
  isDiscordBinding,
  createDiscordBindings,
  createDiscordInputSchema,
  updateDiscordInputSchema,
  type CreateDiscordInput,
  type DiscordBinding,
  type DiscordBindings,
  type UpdateDiscordInput,
} from "../channels/discord-binding.js";
import {
  DISCORD_SETTLEMENT_WAIT_MS,
  discordDenial,
  type DiscordAsk,
  discordFailureText,
  patchOriginal,
  postChannelMessage,
  postFollowUp,
  quoted,
  STILL_WORKING_TEXT,
  splitDiscordMessage,
  registerAskCommand,
} from "../channels/discord-interactions.js";
import {
  discordOutcome,
  sealDiscordToken,
  type DiscordRefusal,
} from "./discord-channels.js";
import {
  computerSkillsEmpty,
  createComputerSkillSource,
  standalonePlatformSkills,
} from "./computer-skill-source.js";
import { createComputerWork } from "../computer-work.js";
import { channelSessionDoor } from "./channel-session-door.js";
import {
  createRetentionNotices,
  createRetentionPeriods,
  type RetentionPeriods,
} from "./channel-retention.js";
import {
  createChannelOperator,
  type AddressedConversation,
  type ChannelOperatorPerson,
  type ChannelReplyResult,
} from "../channels/operator.js";
import { createAuthenticatedVisitorChannel } from "../channels/visitor-channel.js";
import { verifyVisitor, type ProvenVisitor } from "./visitor-proof.js";
import { createVisitorStreamSlots } from "../channels/visitor-stream-slots.js";
import type { VisitorReadOptions } from "../channels/conversations.js";
import {
  createStandaloneMachineEnrollment,
  standaloneMachineAgentHome,
  standaloneMachineLinkAuthority,
  type StandaloneMachineLinkBindings,
  type StandaloneMachineJoinResult,
} from "./machine-link.js";
import {
  createMachineLinkFences,
  MachineEnrollmentRefused,
  MachineLinkRefused,
  createMachineAgentClient,
  type MachineAgentSettlementPrincipal,
  type MachineAgentHome,
  type MachineEnrollment,
  type MachineLinkCaller,
  type MachineLinkIdentity,
} from "../machine-link/index.js";
import { memberInboxItemSchema } from "@fungi.computer/puffball/inbox";
/** Workers AI binding surface used by the standalone provider adapter. */
export type AiBinding = {
  aiGatewayLogId: string | null;
  /** AI binding transport supplied by the Worker runtime. */
  fetch?: (
    input: Request | string | URL,
    init?: RequestInit,
  ) => Promise<Response>;
};

/**
 * Agents on a standalone Oyster Worker. Each agent is one Durable Object that
 * composes its Session engine (Shiitake today, see `agent-engine.ts`); a directory
 * Durable Object names them and keeps the member's visits. The model comes
 * from a pluggable `ModelSource`; the default runs Workers AI through the
 * Worker's AI binding, with no API token.
 */
import { agentDirectoryForScope } from "./agent-directory.js";
import {
  createAgentComputers,
  type ComputerAttachmentInput,
} from "../agent-computers.js";
import {
  createAgentComputerSource,
  memberFileGuidance,
  readAgentComputerConnections,
  type AgentComputerSnapshot,
  type AgentComputerConnection,
} from "../agent-computer-source.js";
import {
  standaloneAgentComputerPorts,
  standaloneBrowserSave,
  type StandaloneAgentComputerAccess,
  type StandaloneAgentComputerReply,
} from "./agent-computers.js";
import {
  FleetGrantRefused,
  type ComputerAction,
  type ComputerGrant,
} from "@fungi.computer/computer/fleet";
import {
  vaultExecutionContext,
  type VaultReferenceAdmission,
  type VaultSecretGrant,
} from "@fungi.computer/computer";
import type { VaultRequestData } from "@fungi.computer/computer/egress";
import type {
  ConnectionSubject,
  ConnectionUsage,
  HttpDestinations,
  Placement,
} from "@fungi.computer/veil/connections";
import {
  homeContract,
  homeInstructionsLimit,
} from "@fungi.computer/shiitake-extensions/home";
import { DurableObject } from "cloudflare:workers";
import {
  standaloneHomeInstructionsFile,
  type StandaloneComputerEnv,
} from "./computer.js";
import { shiitakeEngine, type AgentEngine } from "./agent-engine.js";
import {
  hostedAgentExtensionsGrant,
  hostedAppExtensions,
  type HostedAppAttachment,
} from "@fungi.computer/shiitake/hosted";
import { isAgentExtensionApi } from "@fungi.computer/agar/backend-definition";
import { agentStoreKeeping } from "./agent-store.js";
import {
  createAgentExtensionAttachments,
  extensionChoices,
  type AgentExtensionAttachments,
} from "./agent-extension-attachments.js";
import {
  CredentialError,
  type CredentialStorage,
  type StoredCredential,
} from "@fungi.computer/veil/credential-store";
import {
  createInstanceCredentialStore,
  createModelKeyVault,
  instanceCredentialKeyring,
  instanceSecretCustody,
  ModelKeyRefused,
  type ModelKeyRecord,
  type ModelKeyRefusal,
  type ModelKeySealInput,
} from "./model-key-vault.js";
import { createModelKeyUsage } from "./model-key-usage.js";
import type { VaultCommand, VaultResult } from "./vault.js";
import { agentArchiveOwner } from "./agent-archive-owner.js";
import { agentArchiveProjection } from "../agent-archive-projection.js";
import {
  standaloneBrowserLiveView,
  standaloneBrowserSource,
} from "./browser.js";
import { standaloneWebSource } from "./web.js";
import type {
  HoldRepeat,
  CloudflareHostWork,
  CloudflareShiitakeOptions,
} from "@fungi.computer/shiitake/cloudflare";
import {
  configuredProviderEgress,
  providerFetch,
} from "@fungi.computer/veil/gatekeeper";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import {
  agentModelChoice,
  agentModelChoiceSchema,
  AgentModelRefused,
  resolveDefaultChoice,
  selectAgentModel,
  type AgentModelChoice,
  type AgentModelChoiceView,
  type AgentModelRefusal,
} from "./agent-model-choice.js";
import { workersAiToolModelIds } from "./agent-model-sources.js";
import {
  CLOUDFLARE_GATEWAY_BINDING_AUTH_SENTINEL,
  createAiBindingFetch,
} from "@earendil-works/pi-ai/api/cloudflare-ai-binding";
import { cloudflareAccountReady } from "./cloudflare-account.js";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { decode as decodeBase64Url } from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
// Named imports only: Veil's redaction module is already in the startup graph
// (its egress paths import it), and naming the two calls lets the bundler drop
// the maintained pattern rules this Worker never runs. A dynamic import would
// keep the whole module, rules included, in the evaluated idle state.
import {
  createFingerprintRedactor,
  createFingerprintSet,
  type FingerprintSet,
} from "@fungi.computer/veil/redaction";
import type {
  ColdSessionPageRequest,
  SessionRedactor,
} from "@fungi.computer/shiitake";
import { z } from "zod";
import {
  type FrameBindingMethods,
  type FrameBindingProps,
} from "../cloudflare.js";
import { AppInstanceError } from "../index.js";
import {
  agentScheduleBindingArgs,
  appAgentScheduleListInputSchema,
  agentSchedulePageSchema,
  agentScheduleControlReceiptSchema,
  type AppAgentScheduleListInput,
  type AgentSchedulePage,
  type AgentScheduleTarget,
  type AgentScheduleControlReceipt,
} from "../agent-schedules.js";
import type { AutomationCauses } from "@fungi.computer/shiitake-extensions/schedules/client";
import { agentScheduleTargetSchema } from "@fungi.computer/shiitake-extensions/schedules";
import {
  agentAvatarSchema,
  createAgentAvatarStore,
  type AgentAvatarStore,
} from "../agent-avatars.js";
import {
  createStarterLedger,
  repairStarterHome,
  starterAgent,
  offerStarterAgent,
  runStarterAgent,
  seedStarterHome,
  isStarterRequestId,
  starterSeedStatus,
  starterWake,
  type StarterLedgerStore,
  type StarterOffer,
  type StarterSeedStatus,
  type StarterWorkHost,
} from "../starter-agent.js";
import type { Avatar } from "@fungi.computer/sprite/avatar";
import type { InvocationFrame } from "../invocation.js";
import type { OysterJson } from "../host.js";
import {
  agentIds,
  createAgentDirectory,
  createFleetSessions,
  DirectoryError,
  type AgentGrant,
  type DirectoryAgent,
  type FleetMessage,
} from "@fungi.computer/shiitake/fleet";
import { commandSettlementSchema } from "@fungi.computer/session-wire/client-wire";
import type { AppSurfaceCache, OysterExtensionCall } from "../mcp.js";
import { appToolPolicySchema, type AppToolPolicy } from "../apps/index.js";
import { type Installation } from "@fungi.computer/nacre/app-permissions";
import type { OysterHost } from "../host.js";
import {
  AppMethodRefused,
  agentCeiling,
  oysterPrincipalIsOwner,
} from "../authorization.js";
import {
  defaultTenant,
  tenantIdSchema,
  tenantScope,
  type TenantScope,
  type TenantId,
  type TenantPrincipal,
} from "../tenant.js";
import type { ReadonlyTenancy } from "../tenancy/index.js";
import type { HostActor } from "@fungi.computer/puffball/app";
import type { OysterWorkerEnv } from "../workers.js";
import { createCodemodeSandbox } from "@fungi.computer/mycelium/workers";
import { forageDiscoveryInstructions } from "@fungi.computer/mycelium/effect";
import type { UiConnection } from "@fungi.computer/knapsack";
import type { ConnectionAccess, ConnectionInput } from "../agents.js";
import type {
  EgressRef,
  McpRequestData,
} from "@fungi.computer/veil/connections";
import type { createAgentMcpConnections } from "./agent-connections.js";
import type {
  CapabilitySource,
  CapabilitySourceContext,
} from "@fungi.computer/mycelium";
import type {
  OysterAgent,
  OysterAgentInstructions,
  AgentPolicyActor,
  OysterAgents,
  OysterInboxItem,
  OysterSessionRow,
} from "../agents.js";
import { agentsSchema } from "./agents-schema.js";

/** A failure for the host log: Veil's pattern rules mask any key in its text. */
const redactedFailure = (cause: unknown): Promise<string> =>
  loadPatternRedactor().then(
    (redactor) =>
      redactor.redact(
        cause instanceof Error
          ? `${cause.name}: ${cause.message}`
          : String(cause),
      ).text,
    () => redactionWithheld,
  );

/** Logs a failure once its text is masked; the log line never blocks the caller. */
const logRedactedFailure = (label: string, cause: unknown): void => {
  void redactedFailure(cause).then((text) => {
    console.error(label, text);
  });
};

/** Wall budget for one hosted-extension prompt or tools call, as on the Hub. */
const hostedExtensionBudgetMs = 3000;

/** The starter's Home attachment: one fixed id, so a replayed create attaches once. */
const starterHomeAttachment = "starter-home:v1";
/** The Agent's own storage key for the setup prompt it carries while it has no Home. */
const firstConversationKey = "first-conversation";
/** The kept prompt, and the owner whose grant writes it to a later Home. */
const firstConversationSchema = z.object({
  content: z.string().min(1),
  actor: z.string().min(1),
});

const noHomeInstructions: OysterAgentInstructions = {
  home: null,
  content: null,
  bytes: 0,
  limit: homeInstructionsLimit,
};

function homeInstructions(
  home: string,
  content: string | null,
): OysterAgentInstructions {
  return {
    home: { name: home },
    content,
    bytes: content === null ? 0 : new TextEncoder().encode(content).byteLength,
    limit: homeInstructionsLimit,
  };
}

/** The model door an agent runs on; Shiitake's own contract. */
export type StandaloneModelSource = CloudflareShiitakeOptions["model"];

/** Shown when the AI Gateway spend limit blocks a model call; same sentence as media. */
const DAILY_LIMIT_COPY =
  "Today's spending limit for this Oyster is used up. It resets at 00:00 UTC.";

/** Own transport evidence and exact-message decisions for one model lease. */
function observedModels(
  model: Model<Api>,
  defaults: SimpleStreamOptions,
  gatewaySpendLimit = false,
  fallbacks: readonly Model<Api>[] = [],
): StandaloneModelSource {
  return {
    acquire: ({ signal }) => {
      let activeModel = model;
      const retryableMessages = new WeakSet<AssistantMessage>();
      const safeFailures = new WeakMap<AssistantMessage, string>();
      const failure = (
        message: AssistantMessage,
        rejection: ProviderRejection | undefined,
      ) => {
        // Pi can include raw response bodies in errorMessage. No provider
        // prose enters a Session, retry journal, model context or diagnostics.
        // The gateway publishes no body code for a spend-limit block, only 429,
        // and Oyster configures no gateway rate-limit rule. A 429 through the
        // gateway therefore means the daily spend limit; retrying cannot help.
        const spendLimit =
          gatewaySpendLimit && rejection?.code === "rate-limit";
        const cause = supplierCause(rejection ?? { code: "request_failed" });
        // Words only this host can say; every other failure is worded by the
        // shared run owner from the classified cause, as on Hub.
        const own = spendLimit
          ? DAILY_LIMIT_COPY
          : rejection?.code === "usage-limit-reached"
            ? `${providerDisplayNames.get(model.provider) ?? model.provider} usage limit reached.`
            : undefined;
        const terminal: AssistantMessage = {
          role: "assistant",
          content: [],
          api: message.api,
          provider: message.provider,
          model: message.model,
          usage: message.usage,
          stopReason: message.stopReason,
          errorMessage: own ?? supplierCauseSentence(cause),
          ...(!spendLimit && {
            modelFailure: {
              provider: model.provider,
              cause: rejection ?? { code: "request_failed" },
            },
          }),
          timestamp: message.timestamp,
        };
        if (own !== undefined) safeFailures.set(terminal, own);
        if (!spendLimit && isRetryableProviderRejection(rejection))
          retryableMessages.add(terminal);
        return terminal;
      };
      return Promise.resolve({
        get model() {
          return activeModel;
        },
        retryable: (message) =>
          !signal.aborted &&
          message.stopReason === "error" &&
          retryableMessages.has(message),
        // The cut-off call may still be charged to the owner's provider
        // account. A second one could charge twice; the person can retry.
        retryAfterLimit: false,
        failureReason: (message) => safeFailures.get(message),
        stream: (selected, context, options) => {
          const upstream = { ...options, ...defaults };
          const observed = observeProviderStatus(upstream);
          const events = createAssistantMessageEventStream();
          void (async () => {
            try {
              const candidates = [selected, ...fallbacks];
              for (const [index, candidate] of candidates.entries()) {
                signal.throwIfAborted();
                activeModel = candidate;
                const response = await streamModel(candidate, context, {
                  ...upstream,
                  fetch: observed.fetch,
                  onProviderStreamEvent: observed.onProviderStreamEvent,
                });
                let next = false;
                for await (const event of response) {
                  const failed =
                    event.type === "error"
                      ? event.error
                      : event.type === "done" &&
                          (event.message.stopReason === "error" ||
                            event.message.stopReason === "aborted")
                        ? event.message
                        : undefined;
                  if (failed !== undefined) {
                    const terminal = failure(
                      failed,
                      observed.rejection(failed),
                    );
                    if (
                      !signal.aborted &&
                      terminal.modelFailure?.cause.code === "model_retired" &&
                      index + 1 < candidates.length
                    ) {
                      next = true;
                      break;
                    }
                    if (event.type === "error")
                      events.push({ ...event, error: terminal });
                    else if (event.type === "done")
                      events.push({ ...event, message: terminal });
                    events.end(terminal);
                    return;
                  }
                  events.push(event);
                }
                if (next) continue;
                const result = await response.result();
                const terminal =
                  result.stopReason === "error" ||
                  result.stopReason === "aborted"
                    ? failure(result, observed.rejection(result))
                    : result;
                if (
                  !signal.aborted &&
                  terminal.modelFailure?.cause.code === "model_retired" &&
                  index + 1 < candidates.length
                )
                  continue;
                events.end(terminal);
                return;
              }
            } catch {
              // A transport exception can contain headers or provider text.
              const terminal = failure(
                {
                  role: "assistant",
                  content: [],
                  api: activeModel.api,
                  provider: activeModel.provider,
                  model: activeModel.id,
                  usage: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    totalTokens: 0,
                    cost: {
                      input: 0,
                      output: 0,
                      cacheRead: 0,
                      cacheWrite: 0,
                      total: 0,
                    },
                  },
                  stopReason: signal.aborted ? "aborted" : "error",
                  timestamp: Date.now(),
                },
                { code: "provider_unavailable" },
              );
              events.push({
                type: "error",
                reason: signal.aborted ? "aborted" : "error",
                error: terminal,
              });
              events.end(terminal);
            }
          })();
          return events;
        },
        release: () => Promise.resolve(),
      });
    },
  };
}

/** The refusal a run ends with when no model provider is connected, in the host's own failure wording. */
const setupRequiredFailure =
  "No model provider is connected. Connect one in Model keys in Settings, then try again.";

/**
 * A run refused before contacting the model: end with the host’s stable reason.
 * A transport error would read as an outage and be retried.
 */
function refusedModels(
  model: Model<Api>,
  reason: string,
  code: "setup_required" | "tools_unsupported",
): StandaloneModelSource {
  return {
    acquire: () => {
      const failed = new WeakSet<AssistantMessage>();
      return Promise.resolve({
        model,
        refusal: new ShiitakeError("model", "rejected", reason, undefined, {
          code,
        }),
        retryable: () => false,
        failureReason: (message) => (failed.has(message) ? reason : undefined),
        stream: () => {
          const events = createAssistantMessageEventStream();
          const terminal: AssistantMessage = {
            role: "assistant",
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
            stopReason: "error",
            errorMessage: reason,
            modelFailure: { provider: model.provider, cause: { code } },
            timestamp: Date.now(),
          };
          failed.add(terminal);
          events.push({ type: "error", reason: "error", error: terminal });
          events.end(terminal);
          return events;
        },
        release: () => Promise.resolve(),
      });
    },
  };
}

/**
 * Workers AI over the AI binding. Requests go through AI Gateway's
 * `workers-ai` passthrough on the binding, so no API token is needed.
 */
async function workersAiModels(
  ai: AiBinding,
  options: WorkersAiOptions,
): Promise<StandaloneModelSource> {
  const { cloudflareWorkersAIProvider } =
    await import("@earendil-works/pi-ai/providers/cloudflare-workers-ai");
  const id = options.model;
  const listed = cloudflareWorkersAIProvider()
    .getModels()
    .find((model) => model.id === id);
  if (listed === undefined)
    throw new Error(`Workers AI has no chat model ${id}`);
  const model = {
    ...listed,
    baseUrl: `https://workers-binding.ai/ai-gateway/gateways/${options.gateway ?? "default"}/workers-ai/v1`,
  };
  const fetch = createAiBindingFetch(ai);
  const streamOptions: SimpleStreamOptions = {
    fetch,
    apiKey: CLOUDFLARE_GATEWAY_BINDING_AUTH_SENTINEL,
    headers: {
      ...aiGatewayHeaders(),
      "cf-aig-authorization": `Bearer ${CLOUDFLARE_GATEWAY_BINDING_AUTH_SENTINEL}`,
      // The binding carries identity; a request auth header would be
      // taken as a provider key that overrides the gateway's own.
      Authorization: null,
    },
  };
  if (options.reasoning !== undefined)
    streamOptions.reasoning = options.reasoning;
  const fallbacks = workersAiToolModelIds
    .filter((candidate) => candidate !== id)
    .map((candidate) => {
      const listed = cloudflareWorkersAIProvider()
        .getModels()
        .find((entry) => entry.id === candidate);
      if (listed === undefined)
        throw new Error(
          `Workers AI tool model missing from Pi catalog: ${candidate}`,
        );
      return normalizeModel({ ...listed, baseUrl: model.baseUrl });
    });
  return observedModels(normalizeModel(model), streamOptions, true, fallbacks);
}

/** Where Workers AI requests go: which model, through which gateway. */
type WorkersAiOptions = Readonly<{
  model: string;
  gateway?: string;
  reasoning?: SimpleStreamOptions["reasoning"];
}>;

/** One directory entry: an agent's id, display name and own avatar. */
export type AgentEntry = Readonly<{
  agentId: string;
  createdBy: string | null;
  name: string;
  avatar: Avatar;
}>;

/** Bindings the agent host reads. */
export type StandaloneAgentsEnv = Readonly<{
  /** Owner-visible Computer choices from the existing registry directory. */
  REGISTRY: {
    getByName(name: string): Pick<StandaloneRegistryRpc, "computerFleet">;
  };
  /**
   * Host secret (at least 32 bytes) that signs a website visitor's identity
   * between the public edge and its website Agent. Without it no website
   * Agent admits a visitor. Never sent to a browser.
   */
  OYSTER_WEBSITE_PROOF_KEY?: string;
  /** Configured standalone-owner identity subject; never a stored member ID. */
  OYSTER_OWNER_NAME?: string;
  /** The host's own configured Computer; the starter's Home when it is there. */
  OYSTER_COMPUTER_ID?: string;
  /** Gateway custody remains in Veil; only the host receives these bindings. */
  AI_GATEWAY_AUTH_TOKEN?: string;
  AI_GATEWAY_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  /** Optional owner-funded Parallel key for `web.search`; Veil holds custody. */
  PARALLEL_API_KEY?: string;
  /** Workers AI, the default model door. */
  AI?: AiBinding;
  /** The AI Gateway the binding routes through (default `default`). */
  OYSTER_AI_GATEWAY?: string;
  /** Maintained current-member authority; absent means no nondefault-tenant policy admission. */
  TENANCY?: Pick<ReadonlyTenancy, "memberById">;
  TENANTS?: StandaloneTenancyEnv["TENANTS"];
  KEYS?: StandaloneTenancyEnv["KEYS"];
  OYSTER_ORIGIN: string;
  OYSTER_OWNER_KEY?: string;
  /** Active wrapping key (32 bytes, base64url), held outside the stored data. */
  OYSTER_CREDENTIAL_KEY?: string;
  OYSTER_CREDENTIAL_KEY_ID?: string;
  /** JSON object of retained key ids to base64url wrapping keys. */
  OYSTER_CREDENTIAL_PREVIOUS_KEYS?: string;
  AGENTS: Pick<DurableObjectNamespace<StandaloneAgentBase>, "getByName">;
  /** Host-only directory custody. Guest entrypoints expose operations, not this binding; Codemode receives only Mycelium modules. */
  AGENT_DIRECTORY: Pick<DurableObjectNamespace<AgentDirectory>, "getByName">;
}>;

/** An agent host's whole env: its own bindings and the Oyster's. */
export type StandaloneAgentEnv = Pick<OysterMediaEnv, "IMAGES"> &
  StandaloneAgentsEnv &
  OysterWorkerEnv &
  StandaloneComputerEnv &
  StandaloneMachineLinkBindings;

const policyDirectorySchema = Schema.Struct({
  directoryName: Schema.NonEmptyString,
  tenantId: tenantIdSchema,
});

const instructions = [
  forageDiscoveryInstructions,
  "Attached Computers are independent env.computers.<name> modules, including their Files and execute operations; no App is needed. Discover their exact operations before calling.",
  "You are an agent on a personal Oyster: a small, self-hosted home for Apps.",
  "Your tool is execute: it runs JavaScript in an isolated sandbox. Each installed App is an env.<APP> module; dotted method names are nested properties, e.g. `return await env.BONSAI.repos.list({})`.",
  "Remote MCP servers the owner connected are env.mcp.<server> modules; call a tool as `return await env.mcp.<server>.<tool>({...})`.",
  "Discover what exists with `return await forage.list({limit:50})` and `return await forage.describe({path})` before calling a method you have not seen.",
  "Only the value your program returns is visible to you; console.log output is not. Always `return` the result.",
  "Be direct and brief. Say plainly when you cannot do something.",
].join("\n");

/** Added outside channel conversations: a visitor owns nothing and has no desktop. */
const ownerInstructions = [
  "Your own voice, instructions and skills are your owner's to change. When your owner dislikes how you work, offer to change it and load the fungible-computing skill.",
  "To show a result, you may open an App or a file on their screen with ui.open_app or ui.open_file: only in their own desktop conversation, once, and never to pull them away while they are typing.",
  memberFileGuidance,
].join("\n");

/** The product text a visitor with no tools keeps: none of it names a tool. */
const talkOnlyInstructions = {
  revision: "oyster-talk-only-1",
  text: [
    "You are an agent on a personal Oyster: a small, self-hosted home for Apps.",
    "Be direct and brief. Say plainly when you cannot do something.",
  ].join("\n"),
};

/** A row of this agent's own inbox, before the directory names the agent. */
export type AgentInboxRows = Readonly<{
  rows: readonly OysterSessionRow[];
  revision: number;
}>;

/**
 * One agent: this Durable Object keeps Oyster's own Agent state and composes
 * one Session engine; its root supplies `hostFor`.
 */
export abstract class StandaloneAgentBase<
  Env extends StandaloneAgentEnv = StandaloneAgentEnv,
> extends DurableObject<Env> {
  #engine: AgentEngine | undefined;
  /** The Session engine this Agent composes; Shiitake over this Agent's options. */
  protected engine(): AgentEngine {
    return shiitakeEngine(this.ctx, this.env, () => this.shiitakeOptions());
  }
  private agentEngine(): AgentEngine {
    return (this.#engine ??= this.engine());
  }
  /** The engine's open Session agent. */
  protected shiitake() {
    return this.agentEngine().agent();
  }
  /** One bounded page of the engine's cold Sessions, for the store keeper. */
  protected readColdSessions(request: ColdSessionPageRequest) {
    return this.agentEngine().coldSessions(request);
  }
  /** Persist a wake and run one engine reconciliation pass. */
  protected wakeRuntime() {
    return this.agentEngine().wake();
  }
  /** Reconcile due runtime and host work through the engine. */
  override alarm() {
    return this.agentEngine().alarm();
  }
  /** The host's own routes first, then the engine's Session wire. */
  override fetch(request: Request) {
    return this.hostFetch(request) ?? this.agentEngine().fetch(request);
  }
  private archiveControlOwner: ReturnType<typeof agentArchiveOwner> | undefined;
  private archiveControl() {
    return (this.archiveControlOwner ??= agentArchiveOwner({
      storage: this.ctx.storage,
      agentId: () => this.ctx.id.name,
      agent: () => this.shiitake(),
      scheduledExtensions: true,
      refreshOutstanding: (agentId) =>
        this.delegation().refreshOutstanding((target, sessionId, commandId) =>
          this.machineClient().then((client) =>
            client.settlement(target, sessionId, commandId, agentId),
          ),
        ),
      record: async (agentId, archived, revision) => {
        const pin = await this.policyDirectory();
        if (pin === null) return false;
        return withDoorFailures(() =>
          this.env.AGENT_DIRECTORY.getByName(pin.directoryName).recordArchive(
            agentId,
            archived,
            revision,
          ),
        );
      },
      wake: () => this.wakeRuntime(),
      waitUntil: (task) => {
        this.ctx.waitUntil(task);
      },
    }));
  }

  /** Owner-local atomic transition. The caller checks human/creator authority. */
  setArchived(archived: boolean) {
    return doorOperation("agents.agent.setArchived", () => {
      return this.archiveControl().setArchived(archived);
    });
  }

  /** The deployable root's host for this Agent's pinned tenant. */
  protected abstract hostFor(scope: TenantScope): Promise<OysterHost>;
  private channelOwner: ChannelConversations | undefined;
  private channelDoor: ReturnType<typeof channelSessionDoor> | undefined;
  private readonly acquireChannelStream = createVisitorStreamSlots();
  /** The website bindings that name this Agent, as the directory last said. */
  private readonly websiteBindings = new Map<
    string,
    WebsiteBinding | DiscordBinding
  >();
  /** The owner's current record of one binding; hosts and tests supply it. */
  protected readChannelBinding(
    bindingId: string,
  ): Promise<WebsiteBinding | DiscordBinding | null> {
    return agentDirectoryForScope(
      this.env,
      tenantScope(defaultTenant, this.env.OYSTER_ORIGIN),
    ).channelBinding(bindingId);
  }
  /**
   * Read one binding afresh from its owner: suspension, persona and edits are
   * never stale. A binding that names another Agent is not this Agent's.
   */
  protected async loadChannelBinding(
    bindingId: string,
  ): Promise<WebsiteBinding | DiscordBinding | null> {
    const binding = await this.readChannelBinding(bindingId);
    if (binding === null || binding.agentId !== this.ctx.id.name) {
      this.websiteBindings.delete(bindingId);
      this.retentionPeriods().record(bindingId, undefined);
      return null;
    }
    this.websiteBindings.set(bindingId, binding);
    this.retentionPeriods().record(bindingId, binding.retentionDays);
    return binding;
  }

  /** The directory keeps visitor identities; hosts and tests supply it. */
  protected forgetChannelVisitor(visitorId: string): Promise<void> {
    return this.discordDirectory().websiteForgetVisitor(visitorId);
  }

  private retentionPeriodsOwner: RetentionPeriods | undefined;
  private retentionPeriods(): RetentionPeriods {
    return (this.retentionPeriodsOwner ??= createRetentionPeriods(
      this.ctx.storage.sql,
    ));
  }
  private channelRetention() {
    return createChannelRetention({
      conversations: () => this.channelConversations(),
      retentionDays: (bindingId) => this.retentionPeriods().days(bindingId),
      deleteSession: async (sessionId) => {
        await (await this.shiitake()).deleteSession(sessionId);
      },
      forgetVisitor: (visitorId) => this.forgetChannelVisitor(visitorId),
      now: () => Date.now(),
    });
  }
  /**
   * The owner's retention periods on this Agent's alarm; a full option override
   * must run it. An Agent whose channels keep everything never wakes for it.
   */
  protected channelRetentionWork(): CloudflareHostWork {
    return {
      pending: () => {
        const nextWakeAt = this.retentionPeriods().any()
          ? this.channelRetention().wakeAt()
          : null;
        return { due: false, nextWakeAt };
      },
      run: async () => {
        if (!this.retentionPeriods().any() || !this.channelRetention().due())
          return;
        // Nothing is deleted on a period the owner has since changed.
        for (const bindingId of this.retentionPeriods().bindings())
          await this.loadChannelBinding(bindingId);
        await this.channelRetention().sweep();
      },
    };
  }
  /**
   * The owner changed how long one binding keeps conversations, or what its
   * visitors may do. A run in progress loses the tools at its next call.
   */
  async channelBindingChanged(bindingId: string): Promise<void> {
    return doorOperation("agents.agent.channelBindingChanged", async () => {
      if ((await this.loadChannelBinding(bindingId)) === null) return;
      const conversations = this.channelConversations();
      for (const sessionId of conversations.sessionIds())
        if (
          conversations.sessionConversation(sessionId)?.bindingId === bindingId
        )
          this.deliverToolGrants(sessionId);
      await this.wakeRuntime();
    });
  }
  /** A web host shares its edge's private assertion key with its Agent. */
  protected channelProofKey(): string | null {
    return this.env.OYSTER_WEBSITE_PROOF_KEY ?? null;
  }
  /**
   * The one per-Session decision, with the binding read afresh: an owner
   * Session is private, a visitor's runs only while its binding is active.
   * An active binding's outside-access choice says whether the visitor may use
   * the Agent's tools.
   */
  private async channelRun(sessionId: string | undefined) {
    const conversation =
      sessionId === undefined
        ? null
        : this.channelConversations().sessionConversation(sessionId);
    if (conversation !== null)
      await this.loadChannelBinding(conversation.bindingId);
    return this.cachedChannelRun(sessionId);
  }
  /** The same decision from what this Agent already read; unknown denies. */
  private cachedChannelRun(sessionId: string | undefined) {
    return decideChannelRunSafely(
      () => {
        const conversation =
          sessionId === undefined
            ? null
            : this.channelConversations().sessionConversation(sessionId);
        return {
          conversationBindingId: conversation?.bindingId ?? null,
          binding:
            conversation === null
              ? null
              : (this.websiteBindings.get(conversation.bindingId) ?? null),
        };
      },
      sessionId ?? "none",
      (cause) => {
        logRedactedFailure("channel run decision failed", cause);
      },
    );
  }
  /** The owner always may; a visitor only where the owner chose it. */
  private mayUseTools(
    run: ChannelRunDecision<WebsiteBinding | DiscordBinding>,
  ): boolean {
    return (
      run.kind === "private" ||
      (run.kind === "channel" &&
        outsideCapabilities(run.binding.outsideAccess, "oyster").tools)
    );
  }
  /** The command whose tool call each Session made last. */
  private readonly workingCommands = new Map<string, string>();
  /** A report asked for by that call carries this command's limits. */
  workingCommand(sessionId: string): Promise<string | null> {
    return Promise.resolve(this.workingCommands.get(sessionId) ?? null);
  }

  private sourceChoicesOwner: ReturnType<typeof sharedSourceRead> | undefined;
  /**
   * The channels work began on, read from the directory as they are now,
   * whichever Agent serves them.
   */
  private readSourceChoices(bindingIds: readonly string[]) {
    return (this.sourceChoicesOwner ??= sharedSourceRead(
      async (ids) =>
        new Map(
          await Promise.all(
            ids.map(async (bindingId) => {
              const binding = await this.readChannelBinding(bindingId);
              const choice: SourceChoice =
                binding?.lifecycle !== "active"
                  ? null
                  : { step: binding.outsideAccess };
              return [bindingId, choice] as const;
            }),
          ),
        ),
    ))(bindingIds);
  }
  /** Why the work behind a call gets no tools, read at every call. */
  private async heldForWork(
    meta: Parameters<HoldRepeat>[0],
  ): Promise<string | undefined> {
    return withheldTools(
      await outsideCeiling(meta, "oyster", (bindingIds) =>
        this.readSourceChoices(bindingIds),
      ),
    );
  }
  /** Every grant key Shiitake-built tools use; each needs a delivered grant. */
  private toolGrantKeys: readonly string[] = [];
  /**
   * Store this Session's grants for the tools Shiitake builds. The very next
   * call reads them, and a Session with none delivered is refused every key.
   */
  private deliverToolGrants(sessionId: string): void {
    const run = this.cachedChannelRun(sessionId);
    const binding =
      run.kind === "private"
        ? null
        : run.kind === "channel"
          ? run.binding
          : this.websiteBindings.get(run.bindingId);
    // An unknown binding starts no turn and offers no tool source.
    if (binding === undefined) return;
    const grant = this.mayUseTools(run) ? "write" : "none";
    this.agentEngine().deliverGrants(sessionId, {
      version: binding?.authorityVersion ?? 0,
      grants: Object.fromEntries(this.toolGrantKeys.map((key) => [key, grant])),
    });
  }
  /** One capability source, refused to visitors the owner gave no tools. */
  private channelSource(source: CapabilitySource): CapabilitySource {
    return {
      ...source,
      acquire: async (context) => {
        const sessionId = context.session?.sessionId;
        const run = await this.channelRun(sessionId);
        if (!this.mayUseTools(run))
          return {
            snapshot: { version: "channel-denied", modules: [] },
            release: () => Promise.resolve(),
          };
        const acquired = await source.acquire(context);
        if (run.kind === "private") return acquired;
        const { Mycelium } = await import("@fungi.computer/mycelium");
        // The choice is read again at every call, so lowering it stops a run.
        const gate = async () =>
          this.mayUseTools(await this.channelRun(sessionId))
            ? ({ kind: "allow" } as const)
            : ({
                kind: "refuse",
                value: {
                  refused: true,
                  tool: source.id,
                  reason: "outside-choice",
                },
              } as const);
        return {
          snapshot: {
            version: acquired.snapshot.version,
            modules: acquired.snapshot.modules.map((module) =>
              Mycelium.gate(module, gate),
            ),
          },
          release: () => acquired.release(),
        };
      },
    };
  }
  /** Shiitake calls instructions.load at the start of the actual model turn.
   * Capture that command before any asynchronous guidance can change the
   * handoff version; participant projection otherwise hides its reply. The
   * owner's Sessions add what is theirs to change and how to show it. A
   * visitor's Session adds the fixed channel rules and the owner's persona to
   * the Agent's own instructions; one with no tools gets no tool guidance.
   * Every turn, resumed ones included, delivers its grants here first. */
  protected channelInstructions(
    source: CloudflareShiitakeOptions["instructions"],
  ): CloudflareShiitakeOptions["instructions"] {
    return {
      load: async (input) => {
        const conversation = this.channelConversations().sessionConversation(
          input.sessionId,
        );
        if (conversation === null) {
          this.deliverToolGrants(input.sessionId);
          const own = await source.load(input);
          return {
            revision: own.revision,
            text: `${own.text}\n\n${ownerInstructions}`,
          };
        }
        this.channelConversations().captureTurn(
          input.sessionId,
          input.commandId,
        );
        const decision = await this.channelRun(input.sessionId);
        if (decision.kind !== "channel")
          throw new Error("Website channel binding is unavailable");
        this.deliverToolGrants(input.sessionId);
        const base = this.mayUseTools(decision)
          ? await this.withoutSetup(await source.load(input))
          : talkOnlyInstructions;
        return {
          revision: `${base.revision}+${decision.binding.selector.provider}-${String(decision.binding.authorityVersion)}`,
          text: `${base.text}\n\n${personChannelInstructions(decision.binding.persona)}`,
        };
      },
    };
  }
  /**
   * A verified Discord question for this Agent. The public edge has already
   * checked the application's signature and the guild and channel. The reply
   * is recorded as owed before anything else, then paid off by the Agent's
   * durable host work: an Agent evicted mid-run still answers when it wakes.
   */
  async askDiscord(
    bindingId: string,
    ask: DiscordAsk,
  ): Promise<DiscordRecordDenial | "unmapped" | "suspended" | null> {
    const binding = await this.loadChannelBinding(bindingId);
    if (binding === null || !isDiscordBinding(binding)) return "unmapped";
    if (binding.lifecycle !== "active") return "suspended";
    const denied = await this.discordReplies().record(
      bindingId,
      ask,
      (pending) =>
        this.channelConversations().precheck(
          bindingId,
          `${ask.guildId}:${ask.channelId}:${ask.userId}`,
          channelPartyKey(
            { kind: "discord-user", guildId: ask.guildId, userId: ask.userId },
            "",
          ),
          pending,
          ask.interactionId,
        ),
    );
    if (denied !== null) return denied;
    this.ctx.waitUntil(
      this.wakeRuntime().catch((cause: unknown) => {
        logRedactedFailure("discord reply wake failed", cause);
      }),
    );
    return null;
  }
  private discordReplyOwner: DiscordReplies | undefined;
  private discordReplies(): DiscordReplies {
    return (this.discordReplyOwner ??= createDiscordReplies({
      sql: this.ctx.storage.sql,
      now: () => Date.now(),
      ...instanceSecretCustody({
        owner: this.ctx.storage,
        ownerId: this.ctx.id.toString(),
        env: this.env,
        tables: [discordReplies002],
      }),
      // This standalone directory has no Fungi Team/bot policy.
      personAllowed: () => Promise.resolve(true),
      deliver: (reply) => this.deliverDiscord(reply),
      onExpired: (interactionId) => {
        console.warn("discord reply expired undelivered", interactionId);
      },
    }));
  }
  /** How long one pass waits on an unfinished run before looking again. */
  protected discordSettlementWaitMs(): number {
    return DISCORD_SETTLEMENT_WAIT_MS;
  }
  /** The directory, which holds the sealed bot token and sends with it. */
  private discordDirectory() {
    return agentDirectoryForScope(
      this.env,
      tenantScope(defaultTenant, this.env.OYSTER_ORIGIN),
    );
  }
  /** The Discord replies this Agent owes; a full option override must run it. */
  protected discordReplyWork() {
    return this.discordReplies().work;
  }
  /** Replies of one Discord binding that never reached Discord; the host admits the owner first. */
  async discordUndelivered(bindingId: string) {
    const binding = await this.loadChannelBinding(bindingId);
    return binding === null ? [] : this.discordReplies().closed(bindingId);
  }
  /** One attempt at one owed reply; intake is idempotent per interaction. */
  private async deliverDiscord(
    reply: Parameters<Parameters<typeof createDiscordReplies>[0]["deliver"]>[0],
  ): Promise<DiscordDelivery> {
    const { ask } = reply;
    // While the interaction token lives the answer fills the original and
    // follows it; once it has lapsed (or Discord says it is gone) the same
    // messages go to the channel as the owner's bot, mentioning the member.
    const sayPart = async (
      content: string,
      index: number,
      withReply: boolean,
    ): Promise<DiscordDelivery> => {
      try {
        if (reply.tokenLive) {
          const outcome = await (index === 0 ? patchOriginal : postFollowUp)(
            fetch,
            {
              applicationId: ask.applicationId,
              interactionToken: ask.interactionToken,
              content,
              withReply,
            },
          );
          if (outcome !== "gone") return outcome;
          this.discordReplies().tokenGone(reply.interactionId);
          return "waiting";
        }
        return await this.discordDirectory().discordSend(reply.bindingId, {
          applicationId: reply.ask.applicationId,
          guildId: reply.ask.guildId,
          channelId: ask.channelId,
          content: index === 0 ? `<@${ask.userId}> ${content}` : content,
          withReply,
          mentionUserId: index === 0 ? ask.userId : null,
        });
      } catch (cause) {
        console.warn(
          "discord reply delivery failed",
          cause instanceof Error ? cause.name : "unknown",
        );
        return "retry";
      }
    };
    const say = (content: string, withReply: boolean) =>
      sayPart(content, 0, withReply);
    const binding = await this.loadChannelBinding(reply.bindingId);
    if (
      binding === null ||
      !isDiscordBinding(binding) ||
      binding.lifecycle !== "active"
    )
      return say("This Agent is not available right now.", false);
    let accepted = reply.accepted;
    if (accepted === null) {
      const result = await this.channelConversations().receive({
        bindingId: reply.bindingId,
        conversation: `${ask.guildId}:${ask.channelId}:${ask.userId}`,
        eventId: ask.interactionId,
        party: {
          kind: "discord-user",
          guildId: ask.guildId,
          userId: ask.userId,
          displayName: ask.displayName,
        },
        text: ask.text,
      });
      if (result.kind === "denied")
        return say(discordDenial[result.reason], false);
      if (result.kind === "held")
        return say("A person has taken over this conversation.", false);
      accepted = { sessionId: result.sessionId, commandId: result.commandId };
      this.discordReplies().attach(reply.interactionId, accepted);
    }
    const session = (await this.shiitake()).session(accepted.sessionId);
    const settlement = await session.readSettlement(accepted.commandId, {
      timeoutMs: this.discordSettlementWaitMs(),
    });
    if (settlement === undefined) {
      if (reply.stillWorkingDue) {
        // The token is about to lapse: say so now; the answer follows in the channel.
        const told = await sayPart(STILL_WORKING_TEXT, 0, false);
        if (told === "delivered")
          this.discordReplies().markStillWorking(reply.interactionId);
      }
      return "waiting";
    }
    const answered =
      settlement.terminal.outcome === "completed" &&
      settlement.content.trim().length > 0;
    if (!answered) {
      const { messages } = await session.read({ limit: 20 });
      return say(
        discordFailureText({
          outcome: settlement.terminal.outcome,
          commandId: accepted.commandId,
          diagnostic: settlement.terminal.diagnostic,
          messages,
          hostCause: (errorMessage) =>
            errorMessage === DAILY_LIMIT_COPY ? "daily_limit" : undefined,
        }),
        false,
      );
    }
    // The member's own quoted words open the first message; the answer follows
    // in as many messages as it takes, in order.
    const parts = splitDiscordMessage(
      ask.echo === undefined
        ? settlement.content
        : `${quoted(ask.echo)}\n\n${settlement.content}`,
      // A channel message opens with a mention of the member.
      reply.tokenLive ? undefined : 1_950,
    );
    let done = reply.deliveredParts;
    for (; done < parts.length; done += 1) {
      const last = done === parts.length - 1;
      const outcome = await sayPart(parts[done] ?? "", done, last);
      if (outcome !== "delivered") return outcome;
      this.discordReplies().progress(reply.interactionId, done + 1);
    }
    return "delivered";
  }

  /** Host-only provenance for this actual Session; tool arguments cannot choose it. */
  async approvalChannel(
    sessionId: string,
  ): Promise<DiscordApprovalAddress | null> {
    const conversation =
      this.channelConversations().sessionConversation(sessionId);
    if (conversation === null) return null;
    const binding = await this.loadChannelBinding(conversation.bindingId);
    if (binding === null || !isDiscordBinding(binding)) return null;
    const place = discordConversationPlace(conversation.conversation);
    return place === null
      ? null
      : {
          bindingId: binding.bindingId,
          applicationId: binding.selector.applicationId,
          ...place,
        };
  }

  /** Owner read of one binding's conversations; the host admits the owner first. */
  async bindingConversations(
    bindingId: string,
  ): Promise<readonly ChannelConversation[]> {
    const binding = await this.loadChannelBinding(bindingId);
    return binding === null ? [] : this.channelConversations().list(bindingId);
  }
  /** Owner read of one conversation of a binding, from its Session. */
  async bindingTranscript(
    bindingId: string,
    sessionId: string,
  ): Promise<WebsiteTranscript | null> {
    const binding = await this.loadChannelBinding(bindingId);
    const conversation =
      this.channelConversations().sessionConversation(sessionId);
    if (binding === null || conversation?.bindingId !== bindingId) return null;
    const snapshot = await (
      await this.shiitake()
    )
      .session(sessionId)
      .read({ limit: 200 });
    return {
      sessionId,
      label: conversation.label,
      lines: snapshot.messages.flatMap((message) => {
        const line = transcriptLine(message);
        return line === null ? [] : [line];
      }),
    };
  }
  private channelOperator() {
    return createChannelOperator({
      conversations: () => this.channelConversations(),
      sessionDoor: () => this.channelSessionDoor(),
      cancelRunningTurn: async (sessionId) => {
        const session = (await this.shiitake()).session(sessionId);
        const { queue } = (await session.read()).activity;
        if (queue.state === "running")
          await session.cancel({ commandId: queue.commandId });
      },
    });
  }
  /** Take over, hand back or dismiss for the owner; the host admits the owner first. */
  async changeConversation(
    person: ChannelOperatorPerson,
    change: AddressedConversation &
      Readonly<{
        kind: "hold" | "release" | "dismiss";
        expectedVersion: number;
        confirm: boolean;
      }>,
  ): Promise<ChannelHandoffResult> {
    if ((await this.loadChannelBinding(change.bindingId)) === null)
      return { kind: "not_found" };
    const operator = this.channelOperator();
    switch (change.kind) {
      case "hold":
        return operator.hold(person, change);
      case "release":
        return operator.release(person.id, change);
      case "dismiss":
        return operator.dismiss(change);
    }
  }
  /** Say one thing to the visitor as the owner, without starting the Agent. */
  async replyToConversation(
    person: ChannelOperatorPerson,
    reply: AddressedConversation &
      Readonly<{ requestId: string; text: string }>,
  ): Promise<ChannelReplyResult> {
    return (await this.loadChannelBinding(reply.bindingId)) === null
      ? { kind: "not_found" }
      : this.channelOperator().reply(person, reply);
  }
  private channelBinding(bindingId: string): ConversationBinding | null {
    return this.websiteBindings.get(bindingId) ?? null;
  }
  private channelSessionDoor() {
    return (this.channelDoor ??= channelSessionDoor(
      () => this.shiitake(),
      () => {
        // Grants are delivered when the turn starts, in channelInstructions.
      },
      () => this.channelConversations(),
    ));
  }
  /**
   * Compose Oyster's channel owner on this Agent's real store and Shiitake.
   * A host must supply its own binding lookup after authenticating its edge;
   * this does not install an inbound route or mint provider credentials.
   */
  protected channelConversations(): ChannelConversations {
    if (this.channelOwner !== undefined) return this.channelOwner;
    const owner = createChannelConversations({
      sql: this.ctx.storage.sql,
      transactionSync: (body) => this.ctx.storage.transactionSync(body),
      binding: (id) => this.channelBinding(id),
      door: this.channelSessionDoor(),
      now: () => Date.now(),
    });
    return (this.channelOwner = owner);
  }
  /**
   * Internal DO RPC only: the HTTP edge authenticates once in the central
   * visitor owner, then selects this Agent. No bearer or client-provided
   * visitor id enters this method. Its caller retains the SSE recheck callback.
   */
  private visitorConversation() {
    const conversations = this.channelConversations();
    return createAuthenticatedVisitorChannel({
      binding: (id) => this.channelBinding(id),
      conversations: () => conversations,
      sessionDoor: () => this.channelSessionDoor(),
      intake: (event) => conversations.receive(event),
      acquireStream: this.acquireChannelStream,
      now: () => Date.now(),
    });
  }
  private async verifiedVisitor(bindingId: string, visitor: ProvenVisitor) {
    const binding = await this.loadChannelBinding(bindingId);
    if (binding?.lifecycle !== "active")
      throw new Error("Website channel binding is unavailable");
    return verifyVisitor(bindingId, visitor, this.channelProofKey());
  }
  async sendChannelVisitor(
    bindingId: string,
    visitor: ProvenVisitor,
    requestId: string,
    text: string,
  ) {
    const verified = await this.verifiedVisitor(bindingId, visitor);
    return this.visitorConversation().send(
      bindingId,
      verified,
      requestId,
      text,
    );
  }
  async withdrawChannelVisitor(
    bindingId: string,
    visitor: ProvenVisitor,
    requestId: string,
  ) {
    const verified = await this.verifiedVisitor(bindingId, visitor);
    return this.visitorConversation().withdraw(bindingId, verified, requestId);
  }
  async latestPendingChannelVisitor(bindingId: string, visitor: ProvenVisitor) {
    const verified = await this.verifiedVisitor(bindingId, visitor);
    return this.visitorConversation().latestPending(bindingId, verified);
  }
  async openChannelVisitor(
    bindingId: string,
    visitor: ProvenVisitor,
    options: VisitorReadOptions,
  ) {
    const verified = await this.verifiedVisitor(bindingId, visitor);
    return this.visitorConversation().open(bindingId, verified, options);
  }
  /**
   * A stream is reauthorized at every beat by the central visitor owner, not
   * by a callback held across this Durable Object's RPC boundary: the site must
   * still be active and the visitor still live.
   */
  async watchChannelVisitor(bindingId: string, visitor: ProvenVisitor) {
    const verified = await this.verifiedVisitor(bindingId, visitor);
    return this.visitorConversation().watch(
      bindingId,
      verified,
      async (visitorId) => {
        const binding = await this.loadChannelBinding(bindingId);
        return (
          binding?.lifecycle === "active" &&
          (await this.channelVisitorLive(bindingId, visitorId))
        );
      },
    );
  }
  /** Whether the central visitor owner still serves this visitor. */
  protected channelVisitorLive(
    bindingId: string,
    visitorId: string,
  ): Promise<boolean> {
    return agentDirectoryForScope(
      this.env,
      tenantScope(defaultTenant, this.env.OYSTER_ORIGIN),
    ).websiteVisitorLive(bindingId, visitorId);
  }
  /** Each installed Release's verified catalog surface, built once per Release for this Agent's lifetime. */
  #appSurfaces: AppSurfaceCache | undefined;
  private uiOwner: UiConnection | undefined;
  private async machineClient() {
    const pin = await this.policyDirectory();
    const agentId = this.ctx.id.name;
    const identity = () =>
      pin === null || agentId === undefined
        ? null
        : { teamId: pin.directoryName, agentId };
    return createMachineAgentClient({
      identity,
      home: standaloneMachineAgentHome({
        identity,
        directory: this.env.AGENT_DIRECTORY,
      }),
      links: this.env.MACHINE_LINK,
      codecs: machineAgentCodecs,
      // Lend the client only the three hosted Agent entry points it routes to.
      hosted: {
        getByName: (agentId) => {
          const agent = this.env.AGENTS.getByName(agentId);
          return {
            deliver: (envelope) => agent.deliver(envelope),
            fetch: (request) => agent.fetch(request),
            settlement: (principal, sessionId, commandId) =>
              agent.settlement(principal, sessionId, commandId),
          };
        },
      },
    });
  }
  private computerSnapshot: AgentComputerSnapshot | null = null;
  private computerSnapshotLoad: Promise<AgentComputerSnapshot | null> | null =
    null;
  private computerSnapshotGeneration: number | null | undefined;
  private computerSnapshotRevision = 0;
  private readonly computerInvalidations = new Set<() => void>();
  private readonly computerWork = createComputerWork();

  /** Host invalidation drops captured discovery, not just its displayed names. */
  invalidateComputerConnections(): void {
    this.computerSnapshot = null;
    this.computerSnapshotLoad = null;
    this.computerSnapshotGeneration = undefined;
    this.computerSnapshotRevision += 1;
    for (const invalidate of this.computerInvalidations) invalidate();
  }

  private computerAccess(): StandaloneAgentComputerAccess {
    return {
      computer: (computerId) => this.env.COMPUTER.getByName(computerId),
      admit: async (captured) => {
        const pin = await this.policyDirectory();
        if (pin?.directoryName !== captured.scopeId)
          throw new FleetGrantRefused();
        const grant = await this.env.AGENT_DIRECTORY.getByName(
          pin.directoryName,
        ).admitAgentComputer(
          {
            scopeId: captured.scopeId,
            agentId: captured.agentId,
            attachment: captured.attachment,
          },
          pin.tenantId,
        );
        return {
          computerId: grant.computerId,
          actions: new Set(grant.actions),
          expiresAt: grant.expiresAt,
          provenance: grant.provenance,
          // Whose Vault secrets this Agent's commands may name: its directory's.
          egress: vaultExecutionContext({
            owner: pin.directoryName,
            subject: { kind: "agent", id: captured.agentId },
          }),
        };
      },
    };
  }

  private computerConnections() {
    return {
      read: () => this.computerSnapshot,
      connect: (connection: AgentComputerConnection) =>
        this.computerWork.watch(
          standaloneAgentComputerPorts(
            this.computerAccess(),
            connection,
            this.env.IMAGES,
          ),
        ),
    };
  }

  /** Revalidate the owner's generation before reusing a Home or tool snapshot. */
  private async preparedComputerSnapshot(): Promise<AgentComputerSnapshot | null> {
    for (;;) {
      const revision = this.computerSnapshotRevision;
      const generation = await this.readComputerGeneration();
      if (revision !== this.computerSnapshotRevision) continue;
      const cachedGeneration = this.computerSnapshotGeneration;
      if (
        generation !== null &&
        cachedGeneration !== null &&
        cachedGeneration !== undefined &&
        generation < cachedGeneration
      )
        continue;
      if (generation !== this.computerSnapshotGeneration) {
        this.computerSnapshot = null;
        this.computerSnapshotLoad = null;
        this.computerSnapshotGeneration = generation;
      }
      const load = (this.computerSnapshotLoad ??= this.readComputerSnapshot());
      try {
        const snapshot = await load;
        if (
          revision !== this.computerSnapshotRevision ||
          generation !== this.computerSnapshotGeneration
        )
          continue;
        if (snapshot !== null && snapshot.projection.revision !== generation) {
          this.computerSnapshotGeneration = undefined;
          this.computerSnapshotLoad = null;
          continue;
        }
        this.computerSnapshot = snapshot;
        return snapshot;
      } catch (error) {
        if (this.computerSnapshotLoad === load)
          this.computerSnapshotLoad = null;
        throw error;
      }
    }
  }

  private async readComputerGeneration(): Promise<number | null> {
    const pin = await this.policyDirectory();
    const agentId = this.ctx.id.name;
    return pin === null || agentId === undefined
      ? null
      : this.env.AGENT_DIRECTORY.getByName(
          pin.directoryName,
        ).agentComputerRevision(agentId, pin.tenantId);
  }

  private async readComputerSnapshot(): Promise<AgentComputerSnapshot | null> {
    const pin = await this.policyDirectory();
    const agentId = this.ctx.id.name;
    return pin === null || agentId === undefined
      ? null
      : this.env.AGENT_DIRECTORY.getByName(
          pin.directoryName,
        ).agentComputerSnapshot(agentId, pin.tenantId);
  }

  private async ui(): Promise<UiConnection> {
    const { Knapsack } = await import("@fungi.computer/knapsack");
    return (this.uiOwner ??= createMemberUiConnection({
      id: "oyster-ui",
      create: Knapsack.ui,
      hasSession: (sessionId) => this.agentEngine().hasStoredSession(sessionId),
      isChannelSession: (sessionId) =>
        this.channelConversations().sessionConversation(sessionId) !== null,
    }));
  }

  /**
   * The host's own routes, in front of the engine's: a response answers the
   * request, undefined lets the engine serve it.
   */
  protected hostFetch(request: Request): Promise<Response> | undefined {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/models" && request.method === "GET")
      return this.readAgentModels();
    if (pathname.startsWith("/cloud-browser/"))
      return standaloneBrowserLiveView(this.env.BROWSER, () => ({
        teamId: this.env.OYSTER_ORIGIN,
        agentId: this.ctx.id.name ?? "agent",
      }))(request);
    if (pathname.startsWith("/browser/"))
      return this.ui().then((connection) => connection.fetch(request));
    // The Home command reads attachments inside a synchronous state transaction.
    // Prepare its directory snapshot before Shiitake enters that transaction.
    if (
      request.method === "POST" &&
      pathname.startsWith("/sessions/") &&
      pathname.endsWith(`/extensions/${homeContract.id}/commands/home`)
    )
      return this.preparedComputerSnapshot().then(() =>
        this.agentEngine().fetch(request),
      );
    return undefined;
  }

  private async readAgentModels(): Promise<Response> {
    const pin = await this.policyDirectory();
    const agentId = this.ctx.id.name;
    if (
      pin === null ||
      agentId === undefined ||
      !(await withDoorFailures(() =>
        this.env.AGENT_DIRECTORY.getByName(pin.directoryName).has(agentId),
      ))
    )
      return new Response("Agent scope is unavailable", { status: 403 });
    const { agentModelListSchema, publishedCost } =
      await import("@fungi.computer/shiitake/model-list");
    const { availableAgentModels } = await import("./agent-model-catalog.js");
    const { modelKeyProviderChoices } =
      await import("./model-key-providers.js");
    const entries = await availableAgentModels(await this.modelReadiness());
    const { getSupportedThinkingLevels } =
      await import("@earendil-works/pi-ai/models");
    return Response.json(
      agentModelListSchema.parse(
        entries.map(({ choice, model }) => ({
          providerId: choice.model.providerId,
          providerName:
            choice.model.providerId === "cloudflare-workers-ai"
              ? "Workers AI"
              : (modelKeyProviderChoices.find(
                  (provider) => provider.id === choice.model.providerId,
                )?.label ?? choice.model.providerId),
          id: choice.model.modelId,
          name: model.name,
          upstream: `${model.provider}/${model.id}`,
          reasoning: getSupportedThinkingLevels(model).filter(
            (level) => level !== "off",
          ),
          cost: publishedCost(model.cost),
        })),
      ),
    );
  }

  /** Close the browser connection and the engine before storage erasure. */
  protected async closeShiitake(): Promise<void> {
    try {
      await (await this.ui()).close();
    } finally {
      await this.agentEngine().close();
    }
  }

  private controlDirectory(): AgentControlDirectory {
    const list: AgentControlDirectory["list"] = async (signal, options) => {
      signal.throwIfAborted();
      const pin = await this.policyDirectory();
      if (pin === null) throw new Error("Agent directory is unavailable");
      const directory = this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
      const agents = await withDoorFailures(() => directory.list(options));
      const caller = this.ctx.id.name;
      if (
        caller === undefined ||
        !(await withDoorFailures(() => directory.has(caller)))
      )
        throw new Error("Agent is outside this scope");
      signal.throwIfAborted();
      return agents;
    };
    const changeArchive = async (
      targetId: string,
      archived: boolean,
      signal: AbortSignal,
    ) => {
      await list(signal);
      const caller = this.ctx.id.name;
      const pin = await this.policyDirectory();
      if (caller === undefined || pin === null)
        throw new AgentArchiveRefused(
          "unreadable",
          "Agent scope is unavailable",
        );
      if (targetId === caller)
        throw new AgentArchiveRefused(
          "self",
          "An Agent cannot archive or restore itself",
        );
      const directory = this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
      if (
        (await withDoorFailures(() => directory.createdBy(targetId))) !== caller
      )
        throw new AgentArchiveRefused(
          "not_creator",
          "An Agent can change only one it created",
        );
      const target = this.env.AGENTS.getByName(targetId);
      const targetPin = await withDoorFailures(() => target.policyDirectory());
      if (
        targetPin?.directoryName !== pin.directoryName ||
        targetPin.tenantId !== pin.tenantId
      )
        throw new AgentArchiveRefused(
          "unreadable",
          "Agent archive scope does not match",
        );
      signal.throwIfAborted();
      const result = await withDoorFailures(() => target.setArchived(archived));
      if ("error" in result)
        throw new AgentArchiveRefused(
          result.error,
          result.message ?? `Agent archive refused: ${result.error}`,
        );
    };
    return {
      list,
      isOutsideSession: (sessionId) =>
        this.channelConversations().sessionConversation(sessionId) !== null,
      create: async (input, signal) => {
        await list(signal);
        const { assertOrdinaryAgentCreation } =
          await import("@fungi.computer/shiitake-extensions/roster/conversation-agents");
        assertOrdinaryAgentCreation(input);
        const pin = await this.policyDirectory();
        const createdBy = this.ctx.id.name;
        if (pin === null || createdBy === undefined)
          throw new AgentCreateRefused(
            "no_creator",
            "Agent directory is unavailable",
          );
        const directory = this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
        const owner = await withDoorFailures(() =>
          directory.readCreator(createdBy),
        );
        if (owner === null)
          throw new AgentCreateRefused(
            "no_creator",
            "Agent credential owner is unavailable",
          );
        const entry = await withDoorFailures(() =>
          directory.create(
            input.name ?? `Agent ${input.requestId}`,
            input.requestId,
            { actor: { kind: "member", memberId: owner }, role: "owner" },
            "owner-direct",
            undefined,
            createdBy,
          ),
        );
        await withDoorFailures(() =>
          this.env.AGENTS.getByName(entry.agentId).usePolicyDirectory(pin),
        );
        return entry;
      },
      send: (input, sessionId, signal, invocation) =>
        this.delegation().send(input, sessionId, signal, invocation),
      recall: (input, sessionId, signal) =>
        this.delegation().recall(input, sessionId, signal),
      archive: (input, signal) => changeArchive(input.agentId, true, signal),
      unarchive: (input, signal) => changeArchive(input.agentId, false, signal),
      open: async (agentId, signal) => {
        const admit = async () => {
          if (
            !(await list(signal)).some((agent) => agent.agentId === agentId)
          ) {
            const pin = await this.policyDirectory();
            if (
              pin !== null &&
              (await withDoorFailures(() =>
                this.env.AGENT_DIRECTORY.getByName(pin.directoryName).archived(
                  agentId,
                ),
              ))
            )
              throw new ShiitakeError(
                "contract",
                "archived",
                "Agent is archived",
              );
            throw new Error("Agent is outside this scope");
          }
        };
        await admit();
        const agent = createSessionClient({
          baseUrl: "https://agent.internal",
          fetch: async (input, init) => {
            await admit();
            const request = new Request(input, init);
            if (new URL(request.url).origin !== "https://agent.internal")
              throw new Error("Agent transport origin is invalid");
            return (await this.machineClient()).dispatch(agentId, request);
          },
        });
        return { agent, release: () => agent.close() };
      },
    };
  }

  private delegationOwner: AgentDelegation | undefined;
  private delegation(): AgentDelegation {
    const outbox = this.mail();
    const mailRoom = outbox.host.mailRoom;
    return (this.delegationOwner ??= new AgentDelegation({
      storage: this.ctx.storage,
      expiresAt: () => Date.now() + 60_000,
      identity: async () => {
        const pin = await this.policyDirectory();
        const agentId = this.ctx.id.name;
        return pin === null || agentId === undefined
          ? null
          : { scopeId: pin.directoryName, agentId };
      },
      // Delegation custody and settlement still see archived identities;
      // Agent-control discovery keeps its active-only default. New sends
      // reach the recipient's admission door and get contract/archived.
      directory: () => {
        const control = this.controlDirectory();
        return {
          ...control,
          list: async (signal: AbortSignal) => [
            ...(await control.list(signal)),
            ...(await control.list(signal, { archived: true })),
          ],
        };
      },
      deliver: (mail) => this.mail().deliver(mail),
      isOutsideSession: (sessionId) =>
        this.channelConversations().sessionConversation(sessionId) !== null,
      prepare: () => Promise.resolve(),
      stageAcceptedNotice: (mail, scopeId) => {
        mailRoom.stageAcceptedNotice(mail, scopeId);
      },
      accept: async (mail, reply, stageAcceptedNotice) => {
        const host = await this.shiitake();
        const accepted = await host.acceptMail(
          mail,
          mail.meta,
          reply,
          stageAcceptedNotice,
        );
        if (mail.to.sessionId === undefined && reply === undefined) {
          if (accepted.sessionId === undefined)
            throw new Error("Sessionless mail acceptance returned no Session");
          const { adoptDelegatedGoal } =
            await import("@fungi.computer/shiitake-extensions/roster/conversation-agents");
          const { delegation } = FungiMessageMetaSchema.parse(mail.meta);
          await adoptDelegatedGoal(host.session(accepted.sessionId), {
            text: mail.content,
            goal: delegation?.goal,
            commandId: accepted.commandId,
          });
        }
        return accepted;
      },
    }));
  }

  /** Host-only mail admission; an HTTP caller never receives this binding. */
  async deliver(envelope: PostEnvelope) {
    return this.delegation().receive(envelope);
  }

  private mailOwner: ReturnType<typeof agentMail> | undefined;
  private conversationAgentsOwner:
    ReturnType<typeof createConversationAgents> | undefined;
  /** This Agent's children by createdBy, and its conversations' watched sends. */
  private async conversationAgents() {
    const { createConversationAgents } =
      await import("@fungi.computer/shiitake-extensions/roster/conversation-agents");
    return (this.conversationAgentsOwner ??= createConversationAgents(
      this.ctx.storage,
      () => this.ctx.id.name ?? this.ctx.id.toString(),
    ));
  }
  private mail() {
    return (this.mailOwner ??= agentMail({
      storage: this.ctx.storage,
      namespace: {
        getByName: (agentId) => ({
          deliver: async (envelope) =>
            (await this.machineClient()).namespace
              .getByName(agentId)
              .deliver(envelope),
        }),
      },
      identity: async () => {
        const pin = await this.policyDirectory();
        const agentId = this.ctx.id.name;
        return pin === null || agentId === undefined
          ? null
          : { scopeId: pin.directoryName, agentId };
      },
      workMeta: async (sessionId, commandId) =>
        (await this.shiitake()).readWorkMeta(sessionId, commandId),
      recipientInTeam: (mail) =>
        this.delegation().isTeammate(
          mail.to.agentId,
          AbortSignal.timeout(10_000),
        ),
      replySettlement: async (mail) => {
        const pin = await this.policyDirectory();
        if (pin === null || mail.reply === undefined)
          throw new Error("Delegated reply identity is unavailable");
        if (mail.reply.outcome === "undeliverable") return undefined;
        if (mail.from.kind !== "agent")
          throw new Error("Delegated reply Agent identity is unavailable");
        return (await this.machineClient()).settlement(
          mail.from.agentId,
          mail.from.sessionId,
          mail.reply.commandId,
          mail.to.agentId,
        );
      },
      onUndeliverable: (original, reply) =>
        this.delegation().localUndeliverable(original, reply),
      wake: () => this.wakeRuntime(),
    }));
  }

  /** Undefined is disclosure refusal; unavailable evidence fails before RPC. */
  async settlement(
    principal: MachineAgentSettlementPrincipal,
    sessionId: string,
    commandId: string,
  ): Promise<string | undefined> {
    const pin = await this.policyDirectory();
    if (pin?.directoryName !== principal.teamId) return undefined;
    try {
      const facts = await this.delegation().settlement(
        { scopeId: principal.teamId, agentId: principal.actor.id },
        sessionId,
        commandId,
        await this.shiitake(),
      );
      if (facts === undefined)
        throw new Error("Settled delegated command evidence is unavailable");
      return Schema.encodeSync(Schema.fromJsonString(commandSettlementSchema))(
        facts,
      );
    } catch (cause) {
      // A disclosure refusal is data before crossing the DO RPC boundary.
      if (cause instanceof AgentDisclosureRefused) return undefined;
      throw cause;
    }
  }

  /** The root host for this Agent's pinned policy directory; unpinned Agents have no App tools. */
  private async appHost(): Promise<OysterHost | null> {
    const stored = await this.ctx.storage.get("app-policy-directory");
    if (stored === undefined) return null;
    const pinned = Schema.decodeUnknownSync(policyDirectorySchema)(stored);
    const scope = tenantScope(pinned.tenantId, this.env.OYSTER_ORIGIN);
    return pinned.directoryName === scope.durableName("agents")
      ? this.hostFor(scope)
      : null;
  }

  /**
   * The installation an owner may attach as this Agent's hosted extension:
   * enabled, running, and its current Release declares the whole method
   * family. Its Instance pins the attachment.
   */
  async extensionInstallation(
    installationId: string,
  ): Promise<Readonly<{ installationId: string; instanceId: string }> | null> {
    return doorOperation("agents.agent.extensionInstallation", async () => {
      const host = await this.appHost();
      if (host === null) return null;
      const installation = await host.installations.get(installationId);
      if (
        installation?.status !== "enabled" ||
        installation.instanceId === null
      )
        return null;
      const { appSurfaceCache } = await import("../mcp.js");
      this.#appSurfaces ??= appSurfaceCache(host);
      const surface = await this.#appSurfaces(installation.release);
      return surface !== null && isAgentExtensionApi(surface.api)
        ? { installationId, instanceId: installation.instanceId }
        : null;
    });
  }

  /**
   * Every enabled, running installation that is an Agent extension, with the
   * name the owner sees for it (the installation's id when the host names none).
   * The owner's choices are drawn from these; each pins an attachment.
   */
  async extensionCandidates(): Promise<
    readonly Readonly<{
      installationId: string;
      instanceId: string;
      name: string;
    }>[]
  > {
    return doorOperation("agents.agent.extensionCandidates", async () => {
      const host = await this.appHost();
      if (host === null) return [];
      const { appSurfaceCache } = await import("../mcp.js");
      this.#appSurfaces ??= appSurfaceCache(host);
      const names = new Map(
        (await host.workbench?.directory())?.apps.map((app) => [
          app.installationId,
          app.displayName,
        ]),
      );
      const found = [];
      for (const installation of await host.installations.list()) {
        if (
          installation.status !== "enabled" ||
          installation.instanceId === null
        )
          continue;
        const surface = await this.#appSurfaces(installation.release);
        if (surface !== null && isAgentExtensionApi(surface.api))
          found.push({
            installationId: installation.installationId,
            instanceId: installation.instanceId,
            name:
              names.get(installation.installationId) ??
              installation.installationId,
          });
      }
      return found;
    });
  }

  /** The instance directory that owns this Agent's sealed model keys. */
  private async keyDirectory() {
    const pin = await this.policyDirectory();
    if (pin === null) throw new AgentModelRefused("key_not_connected");
    return this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
  }

  /** The instance directory that owns this Agent's MCP connections and their credentials. */
  private async mcpDirectory() {
    const pin = await this.policyDirectory();
    if (pin === null) throw new Error("Agent directory is unavailable");
    return this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
  }

  private agentName(): string {
    const name = this.ctx.id.name;
    if (name === undefined) throw new Error("Agent has no name");
    return name;
  }

  /** A byok choice must name a stored key of the chosen provider. */
  private async admitKey(choice: AgentModelChoice): Promise<void> {
    if (choice.keySource !== "byok" || choice.keyId === undefined) return;
    const record = await (await this.keyDirectory()).modelKey(choice.keyId);
    if (record === null) throw new AgentModelRefused("key_removed");
    if (record.provider !== choice.model.providerId)
      throw new AgentModelRefused("key_source_mismatch");
  }

  /** The same source readiness governs discovery, defaults and Session selection. */
  private async modelReadiness() {
    const pin = await this.policyDirectory();
    return {
      workersAi: cloudflareAccountReady(this.env),
      gateway:
        configuredProviderEgress(this.env).baseUrl("ai-gateway") !== null,
      keys:
        pin === null
          ? []
          : await withDoorFailures(() =>
              this.env.AGENT_DIRECTORY.getByName(
                pin.directoryName,
              ).listModelKeys(),
            ),
    };
  }

  private choice() {
    return agentModelChoice(
      this.ctx.storage,
      async (choice) => {
        await this.admitKey(choice);
        if (
          choice.keySource === "ai-gateway" &&
          configuredProviderEgress(this.env).baseUrl("ai-gateway") === null
        )
          throw new AgentModelRefused("key_not_connected");
        if (choice.keySource === "workers-ai" && this.env.AI === undefined)
          throw new AgentModelRefused("key_not_connected");
      },
      async () => resolveDefaultChoice(await this.modelReadiness()),
    );
  }

  /** Which Home this Agent uses: its recorded choice, else its only attachment. */
  private async homeComputer(): Promise<
    Readonly<{ name: string; computerId: string }> | undefined
  > {
    const { resolveHome } =
      await import("@fungi.computer/shiitake-extensions/home/host");
    const attachments =
      (await this.preparedComputerSnapshot())?.projection.attachments ?? [];
    // Home's choice is Agent state; any Session id projects it, run or not.
    const session = (await this.shiitake()).session("home-choice");
    const view = bindSessionExtension(session, homeContract).view(
      await session.read(),
    );
    const chosen = resolveHome(
      view.status === "running" ? view.value : null,
      attachments,
    );
    return attachments.find(
      ({ attachmentId }) => attachmentId === chosen?.attachmentId,
    );
  }
  /**
   * The AGENTS.md on this Agent's Home Computer. The host admits the owner
   * first; `actor` names who the Computer's grant records.
   */
  async readInstructions(
    actor: string,
  ): Promise<OysterAgentInstructions | Readonly<{ error: "not_text" }>> {
    return doorOperation(
      "agents.agent.readInstructions",
      async () => {
        const home = await this.homeComputer();
        if (home === undefined) return noHomeInstructions;
        const content = await standaloneHomeInstructionsFile(
          this.env.COMPUTER.getByName(home.computerId),
          home.computerId,
          actor,
        ).read();
        // The file's text or its absence; the only object is the refusal.
        return content instanceof Object
          ? content
          : homeInstructions(home.name, content);
      },
      { preserve: (cause) => AppFailureCodec.fromRpcError(cause) !== null },
    );
  }
  /**
   * Replace it only if it still holds what the owner read; null creates it only
   * while absent. The next run follows the new text; a run already going does not.
   */
  async replaceInstructions(
    actor: string,
    expectedContent: string | null,
    content: string,
  ): Promise<
    | OysterAgentInstructions
    | Readonly<{ error: "conflict" | "too_large" | "no_home" }>
  > {
    return doorOperation(
      "agents.agent.replaceInstructions",
      async () => {
        if (
          new TextEncoder().encode(content).byteLength > homeInstructionsLimit
        )
          return { error: "too_large" };
        const home = await this.homeComputer();
        if (home === undefined) return { error: "no_home" };
        const result = await standaloneHomeInstructionsFile(
          this.env.COMPUTER.getByName(home.computerId),
          home.computerId,
          actor,
        ).replace(expectedContent, content);
        return result.kind === "conflict"
          ? { error: "conflict" }
          : homeInstructions(home.name, content);
      },
      { preserve: (cause) => AppFailureCodec.fromRpcError(cause) !== null },
    );
  }

  /** Secret-free default of this Agent; stored separately from Session history. */
  async readModelChoice(): Promise<AgentModelChoiceView> {
    return doorOperation("agents.agent.readModelChoice", async () => {
      return this.choice().read();
    });
  }

  /**
   * Keep the starter's setup prompt on this Agent while it has no Home to hold
   * an AGENTS.md. Written once; Agents that never needed it have no such key.
   * `actor` is the owner whose grant later writes it into a Home.
   */
  async seedFirstConversation(content: string, actor: string): Promise<void> {
    return doorOperation("agents.agent.seedFirstConversation", async () => {
      if ((await this.ctx.storage.get(firstConversationKey)) === undefined)
        await this.ctx.storage.put(
          firstConversationKey,
          firstConversationSchema.parse({ content, actor }),
        );
    });
  }

  /** The instructions every run of this Agent starts from. */
  /** A pending first conversation is with the owner, never with an outsider. */
  private async withoutSetup(base: { revision: string; text: string }) {
    const stored = await this.ctx.storage.get(firstConversationKey);
    if (stored === undefined) return base;
    const { content } = firstConversationSchema.parse(stored);
    return { ...base, text: base.text.replace(`\n\n${content}`, "") };
  }

  protected async agentInstructions(): Promise<{
    revision: string;
    text: string;
  }> {
    const { appApprovalInstructions } = await import("../mcp.js");
    const first = await this.firstConversation();
    const search =
      configuredProviderEgress(this.env).baseUrl("parallel") !== null;
    const webGuidance = [
      "Use web.fetch to read a known public address.",
      search
        ? "Use web.search to find public pages."
        : "Web search is unavailable. Tell the person what you could not do; do not claim to have searched.",
      'If a search fails, say in one sentence: "I could not search; web.fetch of a known address still works." Then try a supplied or known public address, or ask for one; never invent an address or claim to have read it without a result.',
    ].join(" ");
    return {
      revision:
        (first === null ? "oyster-9" : "oyster-9+first-conversation") +
        ":web-search:" +
        (search ? "on" : "off"),
      text:
        instructions +
        "\n" +
        appApprovalInstructions +
        "\n\n" +
        webGuidance +
        (first === null ? "" : "\n\n" + first),
    };
  }

  /**
   * The kept setup prompt, until a Home exists. Then it moves into that Home's
   * AGENTS.md when the Home has none (the starter seed's rule), so an
   * interview that gains a Home midway keeps its instructions, and the kept
   * copy is dropped. A Home that already has an AGENTS.md is left as it is.
   */
  private async firstConversation(): Promise<string | null> {
    const stored = await this.ctx.storage.get(firstConversationKey);
    if (stored === undefined) return null;
    const { content, actor } = firstConversationSchema.parse(stored);
    const attachments =
      (await this.preparedComputerSnapshot())?.projection.attachments ?? [];
    if (attachments.length === 0) return content;
    // Until the move lands (the Home went away, or its Computer could not
    // write), the prompt keeps riding in the instructions; a later run retries.
    let moved: Awaited<ReturnType<typeof this.replaceInstructions>>;
    try {
      moved = await this.replaceInstructions(actor, null, content);
    } catch (cause: unknown) {
      logRedactedFailure("starter setup prompt move failed", cause);
      return content;
    }
    if ("error" in moved && moved.error !== "conflict") {
      if (moved.error === "too_large")
        logRedactedFailure(
          "starter setup prompt move failed",
          new Error("The setup prompt exceeds the AGENTS.md limit"),
        );
      return content;
    }
    await this.ctx.storage.delete(firstConversationKey);
    return null;
  }

  async setModelChoice(
    input: AgentModelChoice,
  ): Promise<AgentModelChoice | Readonly<{ error: AgentModelRefusal }>> {
    return doorOperation("agents.agent.setModelChoice", async () => {
      try {
        return await this.choice().set(input);
      } catch (error) {
        // DO RPC does not preserve Error prototypes. Transport a domain
        // refusal as data, not an exception the root must recognize by name.
        if (error instanceof AgentModelRefused) return { error: error.reason };
        throw error;
      }
    });
  }

  /** Capture one model and credential source when the Agent's run acquires it. */
  protected modelSource(): StandaloneModelSource {
    return {
      acquire: async (input) => {
        input.signal.throwIfAborted();
        const choice = await this.readModelChoice();
        const preference = input.preference;
        let selected = choice;
        if (preference !== null) {
          const modelId =
            choice.keySource === "workers-ai" &&
            choice.retirement?.modelId === preference.modelId
              ? choice.model.modelId
              : preference.modelId;
          if (
            preference.providerId !== choice.model.providerId ||
            modelId !== choice.model.modelId
          ) {
            const { availableAgentModels } =
              await import("./agent-model-catalog.js");
            const available = await availableAgentModels(
              await this.modelReadiness(),
            );
            const match = available.find(
              ({ choice, model }) =>
                choice.model.providerId === preference.providerId &&
                (choice.model.modelId === modelId || model.id === modelId),
            );
            if (match === undefined)
              throw new AgentModelRefused("model_unavailable");
            selected = match.choice;
          }
          selected = {
            ...selected,
            model: {
              ...selected.model,
              reasoning: preference.reasoning ?? selected.model.reasoning,
            },
          };
        }
        const source = await this.sourceFor(selected);
        const acquired = await source.acquire(input);
        return {
          ...acquired,
          get model() {
            return acquired.model;
          },
          get preference() {
            return selectedModelPreference(
              {
                providerId: acquired.model.provider,
                modelId: acquired.model.id,
              },
              selected.model.reasoning,
            );
          },
        };
      },
    };
  }

  private async sourceFor(
    choice: AgentModelChoice,
  ): Promise<StandaloneModelSource> {
    const modelChoice = await selectAgentModel(choice);
    // Saved choices remain readable, but an Agent needs tools. Stop before a
    // provider request instead of letting a chat-only choice fail opaquely.
    if (modelChoice.provider !== "cloudflare-workers-ai") {
      const { agentModelSupportsTools } =
        await import("./agent-model-providers.js");
      if (!agentModelSupportsTools(modelChoice))
        return refusedModels(
          normalizeModel(modelChoice),
          "Model request failed (tools_unsupported). Pick a model marked tools.",
          "tools_unsupported",
        );
    }
    if (choice.keySource === "byok" && choice.keyId !== undefined) {
      await this.admitKey(choice);
      const directory = await this.keyDirectory();
      const keyId = choice.keyId;
      const streamOptions: SimpleStreamOptions = {
        // Pi needs some credential to build its request; the vault replaces it.
        apiKey: "oyster-model-key",
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const sent = await directory.sendModelKey(
            keyId,
            {
              url: request.url,
              method: request.method,
              headers: [...request.headers],
              body: request.body === null ? null : await request.text(),
            },
            this.ctx.id.name ?? null,
          );
          if (!(sent instanceof Response))
            throw new AgentModelRefused(
              sent.error === "key_removed"
                ? "key_removed"
                : "key_not_connected",
            );
          return sent;
        },
      };
      if (choice.model.reasoning !== undefined)
        streamOptions.reasoning = choice.model.reasoning;
      const configuration = await directory.modelKeyBaseUrl(keyId);
      if ("error" in configuration)
        throw new AgentModelRefused(
          configuration.error === "key_removed"
            ? "key_removed"
            : "key_not_connected",
        );
      const { baseUrl } = configuration;
      return observedModels(
        normalizeModel({ ...modelChoice, baseUrl }),
        streamOptions,
      );
    }
    if (choice.keySource === "ai-gateway") {
      const egress = configuredProviderEgress(this.env);
      const baseUrl = egress.baseUrl("ai-gateway");
      if (baseUrl === null) throw new AgentModelRefused("key_not_connected");
      return {
        acquire: async (input) => {
          const model = { ...modelChoice, id: "openai/gpt-6-luna", baseUrl };
          const streamOptions: SimpleStreamOptions = {
            apiKey: "oyster-provider-egress",
            fetch: providerFetch(egress, "ai-gateway"),
          };
          if (choice.model.reasoning !== undefined)
            streamOptions.reasoning = choice.model.reasoning;
          return observedModels(normalizeModel(model), streamOptions).acquire(
            input,
          );
        },
      };
    }
    if (this.env.AI === undefined)
      throw new AgentModelRefused("key_not_connected");
    // The AI binding is declared everywhere; only a Cloudflare account answers it.
    if (!cloudflareAccountReady(this.env))
      return refusedModels(
        normalizeModel(modelChoice),
        setupRequiredFailure,
        "setup_required",
      );
    let options: WorkersAiOptions = { model: modelChoice.id };
    if (this.env.OYSTER_AI_GATEWAY !== undefined)
      options = { ...options, gateway: this.env.OYSTER_AI_GATEWAY };
    if (choice.model.reasoning !== undefined)
      options = { ...options, reasoning: choice.model.reasoning };
    return workersAiModels(this.env.AI, options);
  }

  /** Host-only initialization; Agent/App transports never receive this directory binding. */
  async usePolicyDirectory(input: {
    directoryName: string;
    tenantId: TenantId;
  }): Promise<void> {
    return doorOperation("agents.agent.usePolicyDirectory", async () => {
      const directory = Schema.decodeUnknownSync(policyDirectorySchema)(input);
      const previous = await this.ctx.storage.get("app-policy-directory");
      if (previous !== undefined) {
        const pinned = Schema.decodeUnknownSync(policyDirectorySchema)(
          previous,
        );
        if (
          pinned.directoryName !== directory.directoryName ||
          pinned.tenantId !== directory.tenantId
        )
          throw new Error("Agent policy directory mismatch");
        return;
      }
      await this.ctx.storage.put("app-policy-directory", directory);
      this.invalidateComputerConnections();
    });
  }

  /** Host-only policy pin read, used before an owner can approve tools. */
  async policyDirectory(): Promise<typeof policyDirectorySchema.Type | null> {
    return doorOperation("agents.agent.policyDirectory", async () => {
      const stored = await this.ctx.storage.get("app-policy-directory");
      return stored === undefined
        ? null
        : Schema.decodeUnknownSync(policyDirectorySchema)(stored);
    });
  }

  /** Borrow the native owner only after matching its real initialization pin. */
  private async scheduleOwner(
    expected: typeof policyDirectorySchema.Type,
    agentId: string,
  ) {
    const directory = Schema.decodeUnknownSync(policyDirectorySchema)(expected);
    const pin = await this.policyDirectory();
    if (
      agentId !== this.ctx.id.name ||
      pin?.directoryName !== directory.directoryName ||
      pin.tenantId !== directory.tenantId
    )
      throw new AppInstanceError("revoked");
    // As on the Hub: an archived Agent's schedules are neither read nor resumed.
    this.archiveControl().assertOpen();
    return this.shiitake();
  }

  /** One admitted Agent's bounded native schedule page; this is not a directory scan. */
  async readSchedules(
    directory: typeof policyDirectorySchema.Type,
    input: AppAgentScheduleListInput,
  ): Promise<AgentSchedulePage> {
    const { readAgentSchedulePage } =
      await import("@fungi.computer/shiitake-extensions/schedules/client");
    const { agentId, ...page } = appAgentScheduleListInputSchema.parse(input);
    const owner = await this.scheduleOwner(directory, agentId);
    return readAgentSchedulePage(agentId, owner, page);
  }

  /** Counts only, for the owner: no id, name or prompt leaves the Agent. */
  async automationCauses(
    directory: typeof policyDirectorySchema.Type,
  ): Promise<AutomationCauses> {
    const { readAutomationCauses } =
      await import("@fungi.computer/shiitake-extensions/schedules/client");
    const owner = await this.scheduleOwner(directory, this.agentName());
    return readAutomationCauses(owner);
  }

  /** Manage authority returns native identity/state only, never schedule content. */
  async controlSchedule(
    directory: typeof policyDirectorySchema.Type,
    input: AgentScheduleTarget,
    action: "pause" | "resume" | "delete",
  ): Promise<AgentScheduleControlReceipt> {
    const { controlAgentSchedule } =
      await import("@fungi.computer/shiitake-extensions/schedules/client");
    const target = agentScheduleTargetSchema.parse(input);
    const owner = await this.scheduleOwner(directory, target.agentId);
    return controlAgentSchedule(owner, target, action);
  }

  /** Listeners from live codemode acquisitions, told when the server list changes. */
  private readonly mcpInvalidations = new Set<() => void>();

  /** Host-only: the directory told us this Agent's connections changed. */
  invalidateMcpConnections(): void {
    for (const invalidate of this.mcpInvalidations) invalidate();
  }

  /**
   * The hosted extensions the owner attached to this Agent, under the shared
   * composer. Both consents are required: the owner's attachment and the
   * Agent's current App-tool approval, whose level also decides whether the
   * extension's tools reach the run. A denied visitor Session asks nothing.
   * Every guest call goes through the same App door as App tools.
   */
  private async hostedExtensions(principal: {
    readonly actor: Extract<HostActor, { kind: "agent" }>;
  }) {
    const { oysterExtensionDoor, appSurfaceCache, appBindingName } =
      await import("../mcp.js");
    return hostedAppExtensions<
      HostedAppAttachment & Readonly<{ call: OysterExtensionCall }>
    >({
      guestBudgetMs: hostedExtensionBudgetMs,
      attachments: async (sessionId) => {
        if (!this.mayUseTools(await this.channelRun(sessionId))) return null;
        const pin = await this.policyDirectory();
        const host = await this.appHost();
        if (pin === null || host === null) return null;
        const policy = (await host.appToolPolicy?.(principal.actor)) ?? null;
        if (policy === null) return null;
        const attached = await withDoorFailures(() =>
          this.env.AGENT_DIRECTORY.getByName(
            pin.directoryName,
          ).extensionAttachmentsFor(this.agentName(), pin.tenantId),
        );
        this.#appSurfaces ??= appSurfaceCache(host);
        const surfaces = this.#appSurfaces;
        const current = await Promise.all(
          attached.map(async ({ installationId, instanceId }) => {
            const installation = await host.installations.get(installationId);
            if (installation?.instanceId !== instanceId) return [];
            const call = await oysterExtensionDoor(
              host,
              surfaces,
              principal,
              { kind: "agent", policy },
              installation,
              sessionId,
            );
            if (call === null) return [];
            return [
              {
                bindingName: appBindingName(installationId),
                installationId,
                level: policy.level,
                cacheKey: JSON.stringify([
                  installationId,
                  instanceId,
                  installation.release.releaseId,
                  installation.release.artifact.artifactDigest,
                  installation.authority.authorityVersion,
                  policy.revision,
                ]),
                call,
              },
            ];
          }),
        );
        return current.flat();
      },
      call: async (attachment, method, input, deadlineAt) => {
        try {
          return {
            kind: "ok",
            value: await attachment.call(
              method,
              input,
              deadlineAt === null
                ? undefined
                : AbortSignal.timeout(Math.max(0, deadlineAt - Date.now())),
            ),
          };
        } catch (cause) {
          if (cause instanceof AppMethodRefused)
            return { kind: "refused", reason: cause.code };
          throw cause;
        }
      },
      report: (report) => {
        logRedactedFailure(
          `hosted extension ${report.kind}`,
          report.kind === "tools_skipped" ? report.outcome : report.cause,
        );
      },
    });
  }

  /**
   * A full override must retain channelSource and channelInstructions:
   * dropping them removes a suspended website's run refusal and turn capture,
   * and it must run discordReplyWork or an evicted Discord run never answers.
   */
  protected async shiitakeOptions(): Promise<CloudflareShiitakeOptions> {
    const [
      { oysterAgentExtensions },
      { Knapsack },
      { agentMcpSourceOptions },
      { mcpRequestData },
      { memoryExtension, memoryGrant },
      { homeExtension, homeGrant },
    ] = await Promise.all([
      import("@fungi.computer/shiitake-extensions/roster/conversation-agents"),
      import("@fungi.computer/knapsack"),
      import("./agent-connections.js"),
      import("@fungi.computer/veil/connections"),
      import("@fungi.computer/shiitake-extensions/memory/host"),
      import("@fungi.computer/shiitake-extensions/home/host"),
    ]);
    const conversationAgents = await this.conversationAgents();
    const computerSource = createAgentComputerSource({
      ...this.computerConnections(),
      subscribe: (invalidate) => {
        this.computerInvalidations.add(invalidate);
        return () => this.computerInvalidations.delete(invalidate);
      },
    });
    // Skills the owner put on the Agent's Computer, found by the rules Local uses on a disk.
    const extensions = oysterAgentExtensions(
      conversationAgents.source(this.controlDirectory()),
      {
        source: createComputerSkillSource({
          platform: standalonePlatformSkills({
            cloudBrowser: this.env.BROWSER !== undefined,
          }),
          work: this.computerWork,
          memberGuidance: async (sessionId, commandId) => {
            try {
              const channel = await this.channelRun(sessionId);
              const meta = await (
                await this.shiitake()
              ).readWorkMeta(sessionId, commandId);
              return mayReceiveMemberGuidance({
                commandId,
                outsideSession: channel.kind !== "private",
                meta,
              });
            } catch (cause) {
              logRedactedFailure("skill work origin unavailable", cause);
              return false;
            }
          },
          builtIns: async (sessionId) =>
            this.mayUseTools(await this.channelRun(sessionId)),
          computers: async (sessionId) => {
            if (!this.mayUseTools(await this.channelRun(sessionId))) return [];
            await this.preparedComputerSnapshot();
            return readAgentComputerConnections(this.computerConnections()).map(
              ({ id, name, files }) => ({ id, name, port: files.port }),
            );
          },
        }),
        empty: computerSkillsEmpty,
      },
    );
    const keeping = agentStoreKeeping(this.ctx.storage, (request) =>
      this.readColdSessions(request),
    );
    const principal = {
      actor: { kind: "agent", agentId: this.ctx.id.name ?? "agent" },
    } as const;
    const observationScope = await this.policyDirectory();
    const memory = memoryExtension(
      (port) => (input, context) => port.read(input, context),
    );
    const grants = [
      ...extensions.grants,
      homeGrant,
      memoryGrant,
      hostedAgentExtensionsGrant,
    ];
    this.toolGrantKeys = [
      ...grants.map((grant) => grant.grantKey ?? grant.id),
      "files",
    ];
    return {
      observeTurn: (event) => {
        console.info(
          JSON.stringify({
            event: "agent_turn_phase",
            ...event,
            teamId: observationScope?.directoryName,
            agentId: this.ctx.id.name,
          }),
        );
      },
      model: this.modelSource(),
      meta: {
        schema: FungiMessageMetaSchema,
        mergeWork: mergeWorkMetadata,
        canResumeWork: (sessionId) =>
          this.cachedChannelRun(sessionId).kind === "private",
      },
      ...this.mail().host,
      instructions: this.channelInstructions({
        load: () => this.agentInstructions(),
      }),
      tools: {
        // A run outlasts one ten-minute Computer command; waiting for a
        // sandbox slot keeps its shorter bound.
        execution: {
          timeoutMs: agentCodeExecutionTimeoutMs,
          admissionWaitMs: 180_000,
        },
        sources: [
          {
            id: "oyster-apps",
            // Capture once per catalog acquisition, so the next run sees
            // changed Releases, installation authority and removals.
            acquire: async (context: CapabilitySourceContext) => {
              const host = await this.appHost();
              if (host === null)
                return {
                  snapshot: { version: "unpinned", modules: [] },
                  release: () => Promise.resolve(),
                };
              const policy =
                (await host.appToolPolicy?.(principal.actor)) ?? null;
              const { appSurfaceCache, oysterAppMethods } =
                await import("../mcp.js");
              this.#appSurfaces ??= appSurfaceCache(host);
              const source = await oysterAppMethods(
                host,
                principal,
                policy === null ? null : { kind: "agent", policy },
                this.#appSurfaces,
              );
              return source.acquire(context);
            },
          },
          {
            id: computerSource.id,
            acquire: async (context: CapabilitySourceContext) => {
              await this.preparedComputerSnapshot();
              return computerSource.acquire(context);
            },
          },
          standaloneAgentImageSource({
            images: this.env.IMAGES,
            read: () => this.preparedComputerSnapshot(),
            subscribe: (invalidate) => {
              this.computerInvalidations.add(invalidate);
              return () => this.computerInvalidations.delete(invalidate);
            },
            access: this.computerAccess(),
          }),
          Knapsack.mcpServers(
            agentMcpSourceOptions({
              // Like attached Computers: an Agent not yet pinned to its
              // directory has no connections, rather than a failing source.
              read: async () =>
                (await this.policyDirectory()) === null
                  ? { revision: 0, connections: [] }
                  : (await this.mcpDirectory()).mcpProjection(this.agentName()),
              subscribe: (invalidate) => {
                this.mcpInvalidations.add(invalidate);
                return () => this.mcpInvalidations.delete(invalidate);
              },
              onUnavailable: (error) => {
                console.warn("agent MCP server unavailable", {
                  serverId: error.serverId,
                  reason: error.reason,
                });
              },
              // Completed by the owner, which holds the credential.
              fetch: async (ref, request) => {
                const answer = await (
                  await this.mcpDirectory()
                ).mcpFetch(
                  this.agentName(),
                  ref,
                  await mcpRequestData(request),
                );
                if ("error" in answer)
                  throw new Error(`MCP connection refused: ${answer.error}`);
                return answer;
              },
            }),
          ),
          createSelfSource({
            agentId: this.agentName(),
            isChannelSession: (sessionId) =>
              this.channelConversations().sessionConversation(sessionId) !==
              null,
            directory: async () => {
              const pin = await this.policyDirectory();
              if (pin === null)
                throw new Error("Agent has no pinned directory");
              return this.env.AGENT_DIRECTORY.getByName(pin.directoryName);
            },
          }),
          conversationAgents.control(() => this.controlDirectory()),
          (await this.ui()).source,
          standaloneWebSource(this.env),
          standaloneBrowserSource(
            this.env.BROWSER,
            () => ({
              teamId: this.env.OYSTER_ORIGIN,
              agentId: principal.actor.agentId,
            }),
            standaloneBrowserSave(
              {
                admit: this.computerAccess().admit,
                write: (computerId, grant, path, bytes) =>
                  this.env.COMPUTER.getByName(computerId).fileWrite(
                    grant,
                    path,
                    bytes,
                  ),
              },
              () => this.computerSnapshot,
            ),
            (task) => {
              this.ctx.waitUntil(task);
            },
          ),
        ].map((source) => this.channelSource(source)),
        sandbox: createCodemodeSandbox(this.env.LOADER, "oyster-workerd"),
        access: { required: this.toolGrantKeys },
        // A talk-only channel Session is refused by its own gate, which names
        // the owner's choice; the work's limit covers every other Session.
        hold: async (session, call) => {
          if (session.commandId !== undefined)
            this.workingCommands.set(session.sessionId, session.commandId);
          const own = await this.channelRun(session.sessionId);
          return call.module === memberUiModuleId ||
            (own.kind === "channel" && !this.mayUseTools(own))
            ? undefined
            : this.heldForWork(session.meta);
        },
      },
      holdRepeat: async (meta, sessionId) =>
        withheldRepeat(
          await outsideCeiling(meta, "oyster", (bindingIds) =>
            this.readSourceChoices(bindingIds),
          ),
          meta,
          this.cachedChannelRun(sessionId).kind === "private"
            ? "conversation"
            : "none",
        ),
      extensions: {
        promptForRun: (id, { sessionId }) =>
          id === homeGrant.id ||
          this.mayUseTools(this.cachedChannelRun(sessionId)),
        roster: [
          ...extensions.roster,
          homeExtension({
            computers: {
              prepare: async () => {
                await this.preparedComputerSnapshot();
              },
              offersFiles: ({ sessionId }) =>
                this.mayUseTools(this.cachedChannelRun(sessionId)),
              outsider: ({ sessionId }) =>
                this.cachedChannelRun(sessionId).kind !== "private",
              chosen: memory.chosen,
              read: ({ sessionId }) =>
                (this.cachedChannelRun(sessionId).kind !== "denied"
                  ? readAgentComputerConnections(this.computerConnections())
                  : []
                ).map(({ name, attachmentId, files }) => ({
                  name,
                  attachmentId,
                  port: files.port,
                })),
            },
          }),
          memory.extension,
          await this.hostedExtensions(principal),
        ],
        grants,
      },
      ...keeping,
      admission: {
        assertOpen: () => {
          this.archiveControl().assertOpen();
        },
      },
      hostWork: [
        ...keeping.hostWork,
        this.archiveControl().work,
        this.discordReplyWork(),
        this.channelRetentionWork(),
      ],
      redaction: this.vaultRedaction(),
    };
  }

  private vaultRedactor:
    | Readonly<{ revision: string; redactor: Promise<SessionRedactor> }>
    | undefined;

  /**
   * Session redaction from this instance's stored credentials. The directory
   * that holds them sends fingerprints only, never a value; an Agent with no
   * directory, or a directory that cannot answer, fails closed.
   */
  protected vaultRedaction(): NonNullable<
    CloudflareShiitakeOptions["redaction"]
  > {
    return {
      load: async () => {
        const pin = await this.policyDirectory();
        if (pin === null) throw new Error("Agent directory is unavailable");
        const answer = await this.env.AGENT_DIRECTORY.getByName(
          pin.directoryName,
        ).redactionFingerprints();
        if (this.vaultRedactor?.revision !== answer.revision) {
          this.vaultRedactor = {
            revision: answer.revision,
            redactor: createFingerprintRedactor(answer.set),
          };
        }
        return this.vaultRedactor.redactor;
      },
    };
  }

  /**
   * Send an installation-admitted message through fleet Session operations.
   * `originWorks` names the work this message reports back on, so the run it
   * starts keeps that work's limits.
   */
  async sendFromApp(
    installationId: string,
    sessionId: string,
    message: FleetMessage,
    originWorks?: StoredRunDelivery["originWorks"],
  ) {
    const id = this.ctx.id.name;
    if (id === undefined) throw new Error("Agent address is unnamed");
    const sessions = createFleetSessions(async () => {
      const agent = await this.shiitake();
      return {
        agent:
          originWorks === undefined
            ? agent
            : agent.withMeta(undefined, "app", originWorks),
        release: () => Promise.resolve(),
      };
    });
    const grant: AgentGrant = {
      agents: [id],
      actions: ["send"],
      expiresAt: Date.now() + 60_000,
      provenance: { actor: installationId },
    };
    return sessions.send(grant, id, sessionId, message);
  }

  /** Latest inbox clock from the engine, without reading Session rows. */
  revision(): Promise<number> {
    return doorOperation("agents.agent.revision", () => {
      return this.agentEngine().inboxRevision();
    });
  }

  /** Every live Session of this agent, as inbox rows. */
  async inboxRows(): Promise<AgentInboxRows> {
    const changes = await this.agentEngine().inboxChanges(0, 1_000);
    const rows: OysterSessionRow[] = [];
    for (const row of changes.rows) {
      if ("deleted" in row) continue;
      rows.push(row);
    }
    return { rows, revision: changes.latest };
  }
}

const actingInstallationSchema = Schema.Union([
  Schema.Literal("owner-direct"),
  Schema.Struct({ installationId: Schema.NonEmptyString }),
]);
const approverVersionSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
const storedPolicySchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending"),
    level: Schema.Literals(["read", "write"]),
    revision: Schema.NonEmptyString,
    actingInstallation: actingInstallationSchema,
  }),
  Schema.Struct({
    status: Schema.Literal("approved"),
    policy: appToolPolicySchema,
    membershipVersion: approverVersionSchema,
    actingInstallation: actingInstallationSchema,
  }),
]);
type StoredPolicy = typeof storedPolicySchema.Type;

const visitRow = Schema.Struct({
  agent_id: Schema.String,
  session_id: Schema.String,
  visited_at: Schema.Number,
});
const counterRow = Schema.Struct({ value: Schema.Number });

/** Names this Oyster's agents and remembers which Sessions the member opened. */
/** Set while a connection's secret still waits to be deleted. */
const connectionCleanupKey = "connection-cleanup";

/**
 * An admitted Agent Computer call as it crosses the directory's RPC boundary:
 * plain data, which the Agent turns into its fleet grant with the Vault
 * context of the directory that admitted it.
 */
export type AdmittedAgentComputer = Readonly<{
  computerId: string;
  actions: readonly ComputerAction[];
  expiresAt: number;
  provenance: ComputerGrant["provenance"];
}>;

/** One log line when the owner changes what outside people can do. */
function logOutsideAccess(
  memberId: string,
  before: Parameters<typeof outsideAccessChange>[1],
  after: Parameters<typeof outsideAccessChange>[2],
) {
  const fields = outsideAccessChange(
    createHash("sha256").update(memberId).digest("hex"),
    before,
    after,
  );
  if (fields !== null)
    console.info(
      JSON.stringify({
        event: "channel_outside_access_changed",
        level: "info",
        ...fields,
      }),
    );
}

export class AgentDirectory extends DurableObject<StandaloneAgentEnv> {
  private archiveProjectionOwner:
    ReturnType<typeof agentArchiveProjection> | undefined;
  private archiveProjection() {
    return (this.archiveProjectionOwner ??= agentArchiveProjection(
      this.ctx.storage.sql,
    ));
  }

  /** Apply the Agent DO's revisioned fact; an older repair cannot undo a newer one. */
  recordArchive(agentId: string, archived: boolean, revision: number): boolean {
    return doorOperation("agents.directory.recordArchive", () => {
      const projection = this.archiveProjection();
      return this.ctx.storage.transactionSync(() => {
        if (!this.has(agentId)) return false;
        const result = projection.record(agentId, archived, revision);
        if (result === "advanced") this.bump();
        // A replay after projection but before the Agent's ack still succeeds.
        return result !== "stale";
      });
    });
  }

  /** Directory's bounded-stale projection, never the Agent's flag authority. */
  archived(agentId: string): boolean {
    return doorOperation("agents.directory.archived", () => {
      return this.archiveProjection().archived(agentId);
    });
  }

  private credentialOptions() {
    return {
      owner: this.ctx.storage,
      ownerId: this.ctx.id.toString(),
      keyring: instanceCredentialKeyring(this.env),
      storage: credentialStorage(this.ctx.storage),
    };
  }

  private modelKeys() {
    return createModelKeyVault(this.credentialOptions());
  }

  /** Domain refusals cross the DO RPC boundary as data, not as Error prototypes. */
  async sealModelKey(
    input: ModelKeySealInput,
  ): Promise<
    ModelKeyRecord | Readonly<{ error: ModelKeyRefusal; message?: string }>
  > {
    return doorOperation("agents.directory.sealModelKey", async () => {
      try {
        return await this.modelKeys().seal(input);
      } catch (error) {
        if (error instanceof ModelKeyRefused)
          return error.explanation === undefined
            ? { error: error.reason }
            : { error: error.reason, message: error.explanation };
        throw error;
      }
    });
  }

  listModelKeys(): Promise<readonly ModelKeyRecord[]> {
    return doorOperation("agents.directory.listModelKeys", () => {
      return this.modelKeys().list();
    });
  }

  async modelKeyBaseUrl(
    keyId: string,
  ): Promise<
    Readonly<{ baseUrl: string }> | Readonly<{ error: ModelKeyRefusal }>
  > {
    try {
      return { baseUrl: await this.modelKeys().baseUrl(keyId) };
    } catch (error) {
      if (error instanceof ModelKeyRefused) return { error: error.reason };
      throw error;
    }
  }

  modelKey(keyId: string): Promise<ModelKeyRecord | null> {
    return this.modelKeys().get(keyId);
  }

  removeModelKey(keyId: string): Promise<"deleted" | "absent"> {
    return doorOperation("agents.directory.removeModelKey", () => {
      return this.modelKeys().remove(keyId);
    });
  }

  /** Host-only: the one place a stored key meets a provider request. */
  async sendModelKey(
    keyId: string,
    request: Readonly<{
      url: string;
      method: string;
      headers: readonly (readonly [string, string])[];
      body: string | null;
    }>,
    /** The Agent the use is audited to; never its prompt or reply. */
    agentId: string | null = null,
  ): Promise<Response | Readonly<{ error: ModelKeyRefusal }>> {
    let status: number | null = null;
    try {
      const response = await this.modelKeys().send(
        keyId,
        new Request(request.url, {
          method: request.method,
          headers: request.headers.map(([name, value]) => [name, value]),
          body: request.body,
        }),
      );
      status = response.status;
      return response;
    } catch (error) {
      if (error instanceof ModelKeyRefused) return { error: error.reason };
      throw error;
    } finally {
      this.modelKeyUsage().record({ keyId, agentId, status });
    }
  }

  private modelKeyUsageOwner:
    ReturnType<typeof createModelKeyUsage> | undefined;
  private modelKeyUsage() {
    return (this.modelKeyUsageOwner ??= createModelKeyUsage({
      sql: this.ctx.storage.sql,
    }));
  }

  /** The Vault page's one owner door: every stored credential, write-only. */
  async vault(command: VaultCommand): Promise<VaultResult> {
    const { createInstanceVault } = await import("./vault.js");
    return createInstanceVault({
      connections: await this.mcpConnections(),
      modelKeys: () => this.listModelKeys(),
      modelKeyUsage: (keyId) => this.modelKeyUsage().list(keyId),
    })(command);
  }

  private redactionSet:
    Readonly<{ revision: string; set: FingerprintSet }> | undefined;

  /**
   * Host-only: fingerprints of every credential this directory stores (model
   * keys, connections and Discord tokens), for Session redaction. The HMAC
   * subkey derives from the instance credential key; no value leaves here.
   */
  async redactionFingerprints(): Promise<
    Readonly<{ revision: string; set: FingerprintSet }>
  > {
    const storage = credentialStorage(this.ctx.storage);
    const rows = [...(await storage.list("credential:")).values()];
    // Each seal draws a fresh IV, so any stored change is a new revision.
    const revision = rows
      .map((row) => `${row.credentialId}:${row.sealed}`)
      .sort()
      .join("\n");
    const cached = this.redactionSet;
    if (cached?.revision === revision) return cached;
    // A set that fails to build is never cached: the next read retries.
    const fresh = { revision, set: await this.fingerprintSet(rows) };
    this.redactionSet = fresh;
    return fresh;
  }

  private async fingerprintSet(
    rows: readonly StoredCredential[],
  ): Promise<FingerprintSet> {
    const store = createInstanceCredentialStore(this.credentialOptions());
    const values = new Set<string>();
    for (const row of rows)
      await store.withSecret(row.credentialId, (secret) => {
        for (const value of secretStrings(secret)) values.add(value);
      });
    // With no stored values there is nothing to find; any key will do. A
    // malformed key refuses in createFingerprintSet, so redaction fails closed.
    const key = this.env.OYSTER_CREDENTIAL_KEY;
    const ownerKey =
      key === undefined
        ? crypto.getRandomValues(new Uint8Array(32))
        : Result.getOrElse(decodeBase64Url(key), () => new Uint8Array(0));
    // The set goes only to this Oyster's own Agents, which run in the same
    // Worker that holds the values, so it may carry short-prefix fingerprints:
    // live output then waits only on text that begins a stored value.
    return createFingerprintSet(ownerKey, [...values], { prefixes: true });
  }

  private mcpOwner: ReturnType<typeof createAgentMcpConnections> | undefined;
  /** Loaded on the first MCP request: the SDK and OpenAPI decoders stay out of startup. */
  private async mcpConnections() {
    const { createAgentMcpConnections } =
      await import("./agent-connections.js");
    const storage = this.ctx.storage;
    return (this.mcpOwner ??= createAgentMcpConnections({
      ownerId: this.ctx.id.name ?? "agents",
      store: storage,
      vault: createInstanceCredentialStore(this.credentialOptions()),
      // The Worker's own egress: public internet only.
      send: (request) => fetch(request),
      hasAgent: (agentId) => this.has(agentId),
      // Asked at grant and before every secret send. The registry's
      // ownsComputer is the same owner frameComputerId re-admits through.
      // Outside the instance's own directory nothing stands (fail closed).
      subjectLive: async (subject) => {
        const scope = this.machineScope();
        if (this.ctx.id.name !== scope.durableName("agents")) return false;
        const bindings: StandaloneComputerEnv = this.env;
        switch (subject.kind) {
          case "agent":
            return this.has(subject.id);
          case "computer":
            return bindings.REGISTRY.getByName(
              scope.durableName("registry"),
            ).ownsComputer(subject.id);
          case "team-key":
            return (
              (await this.env.KEYS.getByName(scope.durableName("keys")).live(
                subject.id,
              )) !== null
            );
          case "app":
            return false;
        }
      },
      notify: (agentId) =>
        this.env.AGENTS.getByName(agentId).invalidateMcpConnections(),
      cleanupFailed: ({ connectionId, attempts }) => {
        logRedactedFailure(
          "connection_secret_delete_failed",
          new Error(`${connectionId} attempt ${String(attempts)}`),
        );
        this.ctx.waitUntil(this.armConnectionCleanup());
      },
      callbackUrl: mcpCallbackUrl(this.env.OYSTER_ORIGIN),
    }));
  }

  /** Remembered in storage, so an alarm after a restart still deletes it. */
  private async armConnectionCleanup() {
    await this.ctx.storage.put(connectionCleanupKey, true);
    await this.armAlarm();
  }

  /** Delete what is due of the secrets a failed deletion left behind. */
  private async retryConnectionCleanup() {
    if ((await this.ctx.storage.get(connectionCleanupKey)) === undefined)
      return;
    await (await this.mcpConnections()).sweep();
  }

  private async connectionCleanupDue() {
    if ((await this.ctx.storage.get(connectionCleanupKey)) === undefined)
      return null;
    const due = (await this.mcpConnections()).nextCleanupAt();
    if (due === null) await this.ctx.storage.delete(connectionCleanupKey);
    return due;
  }

  /** Host-only: every connection with the Agents that may use it, never a credential. */
  async connections() {
    return (await this.mcpConnections()).list();
  }

  async addConnection(input: ConnectionInput) {
    return (await this.mcpConnections()).add(input);
  }

  async grantConnection(
    connectionId: string,
    agentId: string,
    access: ConnectionAccess,
  ) {
    return (await this.mcpConnections()).grant(connectionId, agentId, access);
  }

  async ungrantConnection(connectionId: string, agentId: string) {
    return (await this.mcpConnections()).ungrant(connectionId, agentId);
  }

  async removeConnection(connectionId: string) {
    return (await this.mcpConnections()).remove(connectionId);
  }

  async connectionReads(connectionId: string) {
    return (await this.mcpConnections()).reads(connectionId);
  }

  async confirmConnectionReads(connectionId: string, names: readonly string[]) {
    return (await this.mcpConnections()).confirmReads(connectionId, names);
  }

  /** Host-only: save one Vault secret bound to exact destinations. */
  async addSecret(
    input: Readonly<{
      name: string;
      destinations: HttpDestinations;
      placement: Placement;
      secret: string;
    }>,
  ): Promise<Readonly<{ connectionId: string }> | Readonly<{ error: string }>> {
    return (await this.mcpConnections()).addSecret(input);
  }

  async grantSecret(
    connectionId: string,
    subject: ConnectionSubject,
  ): Promise<Readonly<{ ok: true }> | Readonly<{ error: string }>> {
    return (await this.mcpConnections()).grantSecret(connectionId, subject);
  }

  async ungrantSecret(
    connectionId: string,
    subject: ConnectionSubject,
  ): Promise<void> {
    await (await this.mcpConnections()).ungrantSecret(connectionId, subject);
  }

  async secretUsage(connectionId: string): Promise<readonly ConnectionUsage[]> {
    return (await this.mcpConnections()).secretUsage(connectionId);
  }

  /** A Computer opening one Agent command: which secrets it holds now; never a value. */
  async computerVaultGrants(
    agentId: string,
  ): Promise<readonly VaultSecretGrant[]> {
    const granted = await (await this.mcpConnections()).projection(agentId);
    return granted.connections.flatMap((connection) =>
      connection.surface.kind === "http"
        ? [
            {
              name: connection.name,
              connectionId: connection.connectionId,
              grantVersion: connection.grantVersion,
            },
          ]
        : [],
    );
  }

  /** The Computer gateway's Vault lane: one resolved reference's request, sent here. */
  async sendComputerVault(
    admission: VaultReferenceAdmission,
    data: VaultRequestData,
  ): Promise<Response | Readonly<{ error: string }>> {
    return (await this.mcpConnections()).fetchSecret(
      admission.subject,
      {
        connectionId: admission.connectionId,
        grantVersion: admission.grantVersion,
      },
      data,
    );
  }

  async connectionTools(connectionId: string) {
    return (await this.mcpConnections()).tools(connectionId);
  }

  async completeMcpConnection(query: {
    state: string;
    code: string;
    iss: string | undefined;
  }) {
    return (await this.mcpConnections()).complete(query);
  }

  /** Secret-free grants for one Agent: ids, versions and endpoints. */
  async mcpProjection(agentId: string) {
    return (await this.mcpConnections()).projection(agentId);
  }

  /** Host-only: complete one Agent MCP request; the credential opens only here. */
  async mcpFetch(agentId: string, ref: EgressRef, request: McpRequestData) {
    return (await this.mcpConnections()).fetch(agentId, ref, request);
  }

  private readonly computers: ReturnType<typeof createAgentComputers>;
  private readonly computerNames = new Map<string, string>();
  private readonly directory: ReturnType<typeof createAgentDirectory>;
  private readonly avatars: AgentAvatarStore;
  private readonly extensionAttachments: AgentExtensionAttachments;
  private composedTenancy: Promise<StandaloneTenancy> | undefined;
  private machineEnrollmentOwner:
    ReturnType<typeof createStandaloneMachineEnrollment> | undefined;
  private machineFencesOwner:
    ReturnType<typeof createMachineLinkFences> | undefined;

  private machineScope() {
    return tenantScope(defaultTenant, this.env.OYSTER_ORIGIN);
  }

  private machineEnrollment() {
    const env = this.env;
    const scope = this.machineScope();
    return (this.machineEnrollmentOwner ??= createStandaloneMachineEnrollment({
      owner: this.ctx.storage,
      scopeId: scope.durableName("agents"),
      ownerId: async () => {
        if (env.TENANTS === undefined) return null;
        if (this.ctx.id.name !== scope.durableName("agents")) return null;
        // An inactive/missing scope must not cold-start tenancy's seed path.
        const tenant =
          await env.TENANTS.getByName("registry").get(defaultTenant);
        if (tenant?.status !== "active") return null;
        const tenancy = await standaloneTenancy({
          ...env,
          TENANTS: env.TENANTS,
        });
        return (await tenancy.owner())?.actor.memberId ?? null;
      },
      liveKey: (keyId) =>
        env.KEYS.getByName(scope.durableName("keys")).live(keyId),
      onAgentCreated: () => {
        this.bump();
      },
    }));
  }

  /** Host-only join: consumption, enrollment and directory share one commit. */
  async enrollMachine(
    keyId: string,
    input: MachineEnrollment,
  ): Promise<StandaloneMachineJoinResult> {
    try {
      return {
        kind: "enrolled",
        value: await this.machineEnrollment().enrollWithKey(keyId, input),
      };
    } catch (cause) {
      if (cause instanceof MachineEnrollmentRefused)
        return {
          kind: "refused",
          error:
            cause.reason === "request_conflict" || cause.reason === "capacity"
              ? cause.reason
              : "not_allowed",
        };
      if (cause instanceof MachineLinkRefused)
        return { kind: "refused", error: "not_allowed" };
      if (cause instanceof DOMException && cause.name === "DataError")
        return { kind: "refused", error: "invalid_enrollment" };
      throw cause;
    }
  }

  machineDevice(id: MachineLinkIdentity) {
    return this.machineEnrollment().admitDevice(id);
  }

  machineFence(id: MachineLinkIdentity) {
    return this.machineEnrollment().currentFence(id);
  }

  machineDirectory(id: MachineLinkIdentity) {
    return this.machineEnrollment().publicDirectory(id);
  }

  machineTarget(
    caller: MachineLinkCaller,
    agentId: string,
    requester: string | null,
  ) {
    return this.machineEnrollment().target(caller, agentId, requester);
  }

  machineKeyRetired(deviceId: string) {
    return this.machineEnrollment().keyRetired(deviceId);
  }

  /** Catalog home only; no hosted DO is opened to discover a machine home. */
  agentHome(agentId: string): Promise<MachineAgentHome | null> {
    return doorOperation("agents.directory.agentHome", () => {
      if (!this.has(agentId)) return Promise.resolve(null);
      if (
        this.ctx.id.name !==
        tenantScope(defaultTenant, this.env.OYSTER_ORIGIN).durableName("agents")
      )
        return Promise.resolve({ kind: "hosted" });
      return Promise.resolve(
        this.machineEnrollment().home(agentId) ?? { kind: "hosted" },
      );
    });
  }

  private machineFences() {
    if (this.env.TENANTS === undefined)
      throw new MachineLinkRefused("actor_not_allowed");
    const env = { ...this.env, TENANTS: this.env.TENANTS };
    const enrollment = this.machineEnrollment();
    const authority = () => standaloneMachineLinkAuthority(env);
    return (this.machineFencesOwner ??= createMachineLinkFences({
      owner: this.ctx.storage,
      enrollment,
      readFact: (deviceId) =>
        authority().currentFence({
          teamId: this.machineScope().durableName("agents"),
          deviceId,
        }),
      push: (fact) => authority().deliverControlFact(fact),
      wakeNow: () => {
        this.ctx.waitUntil(
          this.ctx.storage.setAlarm(Date.now()).catch((cause: unknown) => {
            logRedactedFailure("machine-link.first-fence-wake", cause);
          }),
        );
      },
      retryDelayMs: (failures) =>
        Math.min(60_000, 1_000 * 2 ** Math.min(failures, 6)),
      report: (operation, cause) => {
        logRedactedFailure(operation, cause);
      },
    }));
  }

  /** The directory's one alarm, at the earlier of the machine fences and the starter. */
  private async armAlarm() {
    const dues = [
      this.env.TENANTS === undefined
        ? null
        : this.machineFences().family.nextDue(),
      starterWake(this.starterLedger),
      this.retentionNotices().nextAt(),
      await this.connectionCleanupDue(),
    ].filter((due) => due !== null);
    if (dues.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...dues));
  }

  /** Only the current canonical owner can retire a device, before fence push. */
  async revokeMachineDevice(memberId: string, deviceId: string) {
    if (this.env.TENANTS === undefined)
      throw new MachineLinkRefused("actor_not_allowed");
    const owner = await (
      await standaloneTenancy({ ...this.env, TENANTS: this.env.TENANTS })
    ).owner();
    if (owner?.actor.memberId !== memberId)
      throw new MachineLinkRefused("actor_not_allowed");
    try {
      return await this.machineFences().revoke(memberId, deviceId);
    } finally {
      await this.armAlarm();
    }
  }

  override async alarm() {
    try {
      try {
        // Machine links need the tenancy registry; a host without one has none.
        if (this.env.TENANTS !== undefined)
          await this.machineFences().family.deliver();
      } finally {
        await this.retryConnectionCleanup();
        await runStarterAgent(this.starterHost());
        await this.retentionNotices().deliver();
      }
    } finally {
      await this.armAlarm();
    }
  }

  private grant(): AgentGrant {
    return {
      agents: "all",
      actions: ["create", "read", "manage"],
      expiresAt: Date.now() + 60_000,
      provenance: { actor: this.env.OYSTER_OWNER_NAME ?? "owner" },
    };
  }

  constructor(ctx: DurableObjectState, env: StandaloneAgentEnv) {
    super(ctx, env);
    // 0.33.0 kept owner text here; instructions now live in Home's AGENTS.md.
    ctx.storage.sql.exec(agentsSchema.dropIF);
    this.directory = createAgentDirectory(ctx.storage.sql);
    this.avatars = createAgentAvatarStore(ctx.storage.sql);
    this.extensionAttachments = createAgentExtensionAttachments(
      ctx.storage.sql,
    );
    this.computers = createAgentComputers({
      sql: ctx.storage.sql,
      transactionSync: (body) => ctx.storage.transactionSync(body),
      readComputerName: (computerId) => {
        const name = this.computerNames.get(computerId);
        if (name === undefined) throw new FleetGrantRefused();
        return name;
      },
      revoke: (_requestId, attachment) => {
        ctx.waitUntil(
          env.AGENTS.getByName(
            attachment.agentId,
          ).invalidateComputerConnections(),
        );
      },
      enqueueProjection: (agentId) => {
        this.bump();
        ctx.waitUntil(
          env.AGENTS.getByName(agentId).invalidateComputerConnections(),
        );
      },
    });
    ctx.storage.sql.exec(agentsSchema.createVisits);
    ctx.storage.sql.exec(agentsSchema.createCounters);
    ctx.storage.sql.exec(agentsSchema.createAppToolPolicies);
    // Stored authors from before every author carried a kind are upgraded once.
    ctx.storage.transactionSync(() => {
      const done = ctx.storage.sql
        .exec("SELECT 1 AS done FROM counters WHERE name = 'stored_authors_v1'")
        .toArray();
      if (done.length > 0) return;
      upgradeStoredAuthors(ctx.storage.sql, (skipped) => {
        console.warn("stored_author_upgrade_skipped", skipped);
      });
      ctx.storage.sql.exec(
        "INSERT INTO counters (name, value) VALUES ('stored_authors_v1', 1)",
      );
    });
  }

  private async computerOwner(
    agentId: string,
    tenantId: TenantId,
    principal?: TenantPrincipal,
  ) {
    const scope = tenantScope(tenantId, this.env.OYSTER_ORIGIN);
    if (this.ctx.id.name !== scope.durableName("agents")) return null;
    if (!this.has(agentId)) return null;
    const creator = this.readCreator(agentId);
    if (creator === null) return null;
    const member = await this.currentMember(tenantId, creator);
    if (member === null || !oysterPrincipalIsOwner(member)) return null;
    if (
      principal !== undefined &&
      (!oysterPrincipalIsOwner(principal) ||
        oysterPrincipalId(principal) !== creator)
    )
      return null;
    return member;
  }

  private async loadComputerNames(
    agentId: string,
    tenantId: TenantId,
    memberId: string,
    extra?: string,
  ): Promise<boolean> {
    const scope = tenantScope(tenantId, this.env.OYSTER_ORIGIN);
    const bindings: StandaloneComputerEnv = this.env;
    const registry = bindings.REGISTRY.getByName(scope.durableName("registry"));
    const ids = new Set(this.computers.attachedComputers(agentId));
    if (extra !== undefined) ids.add(extra);
    for (const computerId of ids) {
      const admitted = await registry.computerFleet(memberId, {
        operation: "resolve",
        computerId,
      });
      if (
        admitted === null ||
        !("computerId" in admitted) ||
        admitted.computerId !== computerId
      )
        return false;
      const computer =
        computerId === this.env.OYSTER_COMPUTER_ID
          ? { name: computerId }
          : await registry.computerFleet(memberId, {
              operation: "read",
              computerId,
            });
      if (computer === null || !("name" in computer)) return false;
      this.computerNames.set(computerId, computer.name);
    }
    return true;
  }

  /** Check the existing transactional revision without resolving fleet names. */
  async agentComputerRevision(
    agentId: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<number | null> {
    return (await this.computerOwner(agentId, tenantId)) === null
      ? null
      : this.computers.revision(agentId);
  }

  /** Read the shared owner only after current membership and real fleet lookup. */
  async agentComputerSnapshot(
    agentId: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<AgentComputerSnapshot | null> {
    if (this.computers.attachedComputers(agentId).length === 0) return null;
    const owner = await this.computerOwner(agentId, tenantId);
    if (
      owner === null ||
      !(await this.loadComputerNames(
        agentId,
        tenantId,
        oysterPrincipalId(owner),
      ))
    )
      return null;
    return {
      scopeId: tenantScope(tenantId, this.env.OYSTER_ORIGIN).durableName(
        "agents",
      ),
      agentId,
      projection: this.computers.read(agentId),
    };
  }

  private async computerCommand(
    operation: "attach" | "detach" | "read",
    agentId: string,
    principal: TenantPrincipal,
    tenantId: TenantId,
    command?: ComputerAttachmentInput,
  ): Promise<StandaloneAgentComputerReply> {
    const owner = await this.computerOwner(agentId, tenantId, principal);
    if (owner === null) return { kind: "refused", error: "not_granted" };
    if (
      !(await this.loadComputerNames(
        agentId,
        tenantId,
        oysterPrincipalId(owner),
        operation === "attach" ? command?.computerId : undefined,
      ))
    )
      return { kind: "refused", error: "not_found" };
    try {
      const projection =
        operation === "read"
          ? this.computers.read(agentId)
          : operation === "attach" && command !== undefined
            ? this.computers.attachComputer(command)
            : operation === "detach" && command !== undefined
              ? this.computers.detachComputer(command)
              : null;
      if (projection === null) throw new Error("Missing attachment command");
      return { kind: "ok", projection };
    } catch (error) {
      const refusal = z
        .object({
          code: z.enum([
            "request_conflict",
            "attachment_identity_conflict",
            "not_attached",
          ]),
        })
        .safeParse(error);
      if (!refusal.success) throw error;
      return {
        kind: "refused",
        error:
          refusal.data.code === "not_attached"
            ? "not_found"
            : refusal.data.code,
      };
    }
  }

  /** Owner attachment commands retain the shared owner's receipts and versions. */
  attachComputer(
    command: ComputerAttachmentInput,
    principal: TenantPrincipal,
    tenantId: TenantId = defaultTenant,
  ) {
    return doorOperation("agents.directory.attachComputer", () => {
      return this.computerCommand(
        "attach",
        command.agentId,
        principal,
        tenantId,
        command,
      );
    });
  }

  /** Detach advances the owner version and invalidates the Agent's held discovery. */
  detachComputer(
    command: ComputerAttachmentInput,
    principal: TenantPrincipal,
    tenantId: TenantId = defaultTenant,
  ) {
    return doorOperation("agents.directory.detachComputer", () => {
      return this.computerCommand(
        "detach",
        command.agentId,
        principal,
        tenantId,
        command,
      );
    });
  }

  /** The owner HTTP read uses the same projection as direct discovery. */
  readAgentComputers(
    agentId: string,
    principal: TenantPrincipal,
    tenantId: TenantId = defaultTenant,
  ) {
    return doorOperation("agents.directory.readAgentComputers", () => {
      return this.computerCommand("read", agentId, principal, tenantId);
    });
  }

  /** Every captured native call rechecks the exact live attachment and credential owner. */
  async admitAgentComputer(
    captured: Pick<
      AgentComputerConnection,
      "scopeId" | "agentId" | "attachment"
    >,
    tenantId: TenantId,
  ): Promise<AdmittedAgentComputer> {
    const owner = await this.computerOwner(captured.agentId, tenantId);
    const scope = tenantScope(tenantId, this.env.OYSTER_ORIGIN);
    const held = captured.attachment;
    if (
      owner === null ||
      captured.scopeId !== scope.durableName("agents") ||
      !this.computers
        .attachments()
        .some(
          (current) =>
            current.agentId === captured.agentId &&
            current.attachmentId === held.attachmentId &&
            current.computerId === held.computerId &&
            current.version === held.version,
        )
    )
      throw new FleetGrantRefused();
    const bindings: StandaloneComputerEnv = this.env;
    const computer = await bindings.REGISTRY.getByName(
      scope.durableName("registry"),
    ).computerFleet(oysterPrincipalId(owner), {
      operation: "resolve",
      computerId: held.computerId,
    });
    if (
      computer === null ||
      !("computerId" in computer) ||
      computer.computerId !== held.computerId
    )
      throw new FleetGrantRefused();
    return {
      computerId: held.computerId,
      actions: [
        "files.read",
        "files.readBytes",
        "files.list",
        "files.glob",
        "files.grep",
        "files.edit",
        "files.write",
        "mkdir",
        "bash",
        "exec",
        "processStart",
        "processList",
        "processKill",
        "serviceDeclare",
        "serviceList",
        "serviceLogs",
        "serviceStop",
        "serviceStart",
        "serviceRestart",
        "serviceRemove",
      ],
      expiresAt: Date.now() + 60_000,
      provenance: { actor: oysterPrincipalId(owner), via: captured.agentId },
    };
  }

  private websiteChannelsOwner: WebsiteChannelOwner | undefined;
  private websites(): WebsiteChannelOwner {
    return (this.websiteChannelsOwner ??= createWebsiteChannelOwner({
      sql: this.ctx.storage.sql,
      transactionSync: (body) => this.ctx.storage.transactionSync(body),
      agentExists: (agentId) => this.has(agentId),
      agentIdentity: (agentId) => {
        const id = agentIds.agent.parse(agentId);
        if (!id.ok || this.archived(agentId)) return null;
        const entry = this.directory.read(this.grant(), id.value);
        return entry === null
          ? null
          : { name: entry.name, avatar: this.avatars.read(agentId) };
      },
    }));
  }

  /** Owner read of every website bound to one of this tenant's Agents. */
  websiteList(
    principal: TenantPrincipal,
  ): readonly WebsiteBinding[] | WebsiteRefusal {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    return this.websites().bindings.list();
  }

  /** Owner-only: put a chosen Agent behind a new site key. */
  websiteCreate(
    principal: TenantPrincipal,
    input: CreateWebsiteInput,
    requestId: string,
  ): WebsiteBinding | WebsiteRefusal {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    return websiteOutcome(() => {
      const { bindings } = this.websites();
      const existing = bindings.list();
      const created = bindings.create(input, requestId);
      // A replayed request returns an existing binding and changes nothing.
      if (!existing.some(({ bindingId }) => bindingId === created.bindingId))
        logOutsideAccess(principal.actor.memberId, null, created);
      return created;
    });
  }

  /** Owner-only edit, fenced by the version the owner last read. */
  async websiteUpdate(
    principal: TenantPrincipal,
    bindingId: string,
    input: UpdateWebsiteInput,
  ): Promise<WebsiteBinding | WebsiteRefusal> {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    const updated = websiteOutcome(() => {
      const { bindings } = this.websites();
      const before = bindings.read(bindingId);
      const after = bindings.update(bindingId, input);
      logOutsideAccess(principal.actor.memberId, before, after);
      return after;
    });
    if (
      !("error" in updated) &&
      (input.retentionDays !== undefined || input.outsideAccess !== undefined)
    )
      await this.tellBindingChanged(updated.agentId, bindingId);
    return updated;
  }

  private retentionNoticesOwner:
    ReturnType<typeof createRetentionNotices> | undefined;
  private retentionNotices() {
    return (this.retentionNoticesOwner ??= createRetentionNotices({
      sql: this.ctx.storage.sql,
      now: () => Date.now(),
      tell: (agentId, bindingId) =>
        withDoorFailures(() =>
          this.env.AGENTS.getByName(agentId).channelBindingChanged(bindingId),
        ),
      report: logRedactedFailure,
    }));
  }
  /** Owed before it is tried, so a failure here is retried from the alarm. */
  private async tellBindingChanged(agentId: string, bindingId: string) {
    await this.retentionNotices().announce(agentId, bindingId, () =>
      this.armAlarm(),
    );
  }

  private discordOwner: DiscordBindings | undefined;
  private discords(): DiscordBindings {
    return (this.discordOwner ??= createDiscordBindings({
      sql: this.ctx.storage.sql,
      transactionSync: (body) => this.ctx.storage.transactionSync(body),
      agentExists: (agentId) => this.has(agentId),
    }));
  }
  private discordVault() {
    return createInstanceCredentialStore(this.credentialOptions());
  }

  /** Owner read of every Discord application bound to one of this tenant's Agents. */
  discordList(
    principal: TenantPrincipal,
  ): readonly DiscordBinding[] | DiscordRefusal {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    return this.discords().list();
  }

  /**
   * Owner-only: bind the owner's own Discord application to a chosen Agent. The
   * bot token is sealed under the instance credential key before the binding
   * exists and is never returned, listed or logged.
   */
  async discordCreate(
    principal: TenantPrincipal,
    input: CreateDiscordInput,
    requestId: string,
  ): Promise<DiscordBinding | DiscordRefusal> {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    const parsed = createDiscordInputSchema.safeParse(input);
    if (!parsed.success) return { error: "invalid_input" };
    const { botToken, ...facts } = parsed.data;
    const bindings = this.discords();
    // A replay of a created binding returns it without sealing the token again.
    const replayed = discordOutcome(() => bindings.replay(facts, requestId));
    if (replayed !== null) return replayed;
    try {
      await verifyDiscordBinding(fetch, {
        ...facts,
        botToken,
        channelIds: facts.channelIds,
      });
    } catch (cause) {
      if (cause instanceof DiscordInstallError) return { error: cause.code };
      throw cause;
    }
    const sealed = await sealDiscordToken(this.discordVault(), botToken);
    if ("error" in sealed) return sealed;
    const outcome = discordOutcome(() => {
      const existing = bindings.list();
      const created = bindings.create(facts, sealed.credentialId, requestId);
      if (!existing.some(({ bindingId }) => bindingId === created.bindingId))
        logOutsideAccess(principal.actor.memberId, null, created);
      return created;
    });
    if ("error" in outcome)
      await this.discordVault().remove(sealed.credentialId);
    return outcome;
  }

  /** Owner-only edit, fenced by the version the owner last read. */
  async discordUpdate(
    principal: TenantPrincipal,
    bindingId: string,
    input: UpdateDiscordInput,
  ): Promise<DiscordBinding | DiscordRefusal> {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    const parsed = updateDiscordInputSchema.safeParse(input);
    if (!parsed.success) return { error: "invalid_input" };
    const { botToken, ...edit } = parsed.data;
    const bindings = this.discords();
    const previous = bindings.tokenCredentialId(bindingId);
    if (previous === null) return { error: "not_found" };
    const current = bindings.read(bindingId);
    if (current === null) return { error: "not_found" };
    if (
      botToken !== undefined ||
      edit.publicKey !== undefined ||
      edit.guildIds !== undefined ||
      edit.channelIds !== undefined
    ) {
      try {
        const verify = (token: string) =>
          verifyDiscordBinding(fetch, {
            applicationId: current.selector.applicationId,
            publicKey: edit.publicKey ?? current.selector.publicKey,
            botToken: token,
            guildIds: edit.guildIds ?? current.selector.guildIds,
            channelIds: edit.channelIds ?? current.selector.channelIds,
          });
        if (botToken !== undefined) await verify(botToken);
        else await this.discordVault().withSecret(previous, verify);
      } catch (cause) {
        if (cause instanceof DiscordInstallError) return { error: cause.code };
        throw cause;
      }
    }
    let replacement: string | null = null;
    if (botToken !== undefined) {
      const sealed = await sealDiscordToken(this.discordVault(), botToken);
      if ("error" in sealed) return sealed;
      replacement = sealed.credentialId;
    }
    const outcome = discordOutcome(() => {
      const before = bindings.read(bindingId);
      const after = bindings.update(bindingId, edit, replacement);
      logOutsideAccess(principal.actor.memberId, before, after);
      return after;
    });
    try {
      // Exactly one of the old and the new credential survives the edit.
      if (replacement !== null)
        await this.discordVault().remove(
          "error" in outcome ? replacement : previous,
        );
    } finally {
      // The period is saved by now, so the Agent is told even if that failed.
      if (
        !("error" in outcome) &&
        (edit.retentionDays !== undefined || edit.outsideAccess !== undefined)
      )
        await this.tellBindingChanged(outcome.agentId, bindingId);
    }
    return outcome;
  }

  /**
   * Owner-only: register `/ask` in each bound guild with the sealed bot token,
   * which stays inside this call. Discord says which guilds took it.
   */
  async discordRegisterCommands(
    principal: TenantPrincipal,
    bindingId: string,
  ): Promise<
    | Readonly<{ registered: readonly string[]; failed: readonly string[] }>
    | DiscordRefusal
  > {
    if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
    const binding = this.discords().read(bindingId);
    const credentialId = this.discords().tokenCredentialId(bindingId);
    if (binding === null || credentialId === null)
      return { error: "not_found" };
    const registered: string[] = [];
    const failed: string[] = [];
    try {
      await this.discordVault().withSecret(credentialId, async (botToken) => {
        for (const guildId of binding.selector.guildIds) {
          const took = await registerAskCommand(fetch, {
            applicationId: binding.selector.applicationId,
            guildId,
            botToken,
          }).catch((cause: unknown) => {
            // Transport text can echo request headers; log only the kind.
            console.warn(
              "discord command registration failed",
              guildId,
              cause instanceof Error ? cause.name : "unknown",
            );
            return false;
          });
          if (took) registered.push(guildId);
          else failed.push(guildId);
        }
      });
    } catch (error) {
      if (error instanceof CredentialError)
        return { error: "custody_unavailable" };
      throw error;
    }
    return { registered, failed };
  }

  /** Global durable click quotas, shared by every Agent and bot in this directory. */
  discordApprovalLimit(kind: "user" | "guild", key: string) {
    return discordApprovalSqlLimiter(this.ctx.storage)(kind, key);
  }

  /**
   * Host-only: post one channel message as this binding's bot, for an answer
   * that outlived its interaction token. The sealed token stays inside this call.
   */
  async discordSend(
    bindingId: string,
    message: Pick<
      Parameters<typeof postChannelMessage>[1],
      | "channelId"
      | "content"
      | "withReply"
      | "mentionUserId"
      | "components"
      | "nonce"
    > &
      Readonly<{ applicationId: string; guildId: string }>,
  ): Promise<"delivered" | "gone" | "retry"> {
    const binding = this.discords().read(bindingId);
    if (
      binding === null ||
      !discordBindingPlaceAllowed(binding.selector, binding.lifecycle, message)
    )
      return "gone";
    const credentialId = this.discords().tokenCredentialId(bindingId);
    if (credentialId === null) return "gone";
    try {
      return await this.discordVault().withSecret(credentialId, (botToken) =>
        postChannelMessage(fetch, { ...message, botToken }),
      );
    } catch (cause) {
      if (cause instanceof CredentialError)
        return cause.code === "absent" ? "gone" : "retry";
      console.warn(
        "discord channel message failed",
        cause instanceof Error ? cause.name : "unknown",
      );
      return "retry";
    }
  }

  /** Host-only: the website or Discord binding an Agent serves, read fresh on every use. */
  channelBinding(bindingId: string): WebsiteBinding | DiscordBinding | null {
    return (
      this.websites().bindings.read(bindingId) ??
      this.discords().read(bindingId)
    );
  }

  /** Host-only public lookup: a site key resolves to its site, or to nothing. */
  websiteSite(siteKey: string): WebsiteSite | null {
    return this.websites().site(siteKey);
  }

  /** Host-only: a swept conversation's visitor can no longer sign back in. */
  websiteForgetVisitor(visitorId: string): void {
    this.websites().visitors.forget(visitorId);
  }

  websiteMint(bindingId: string, siteKey: string, addressHash: string) {
    return this.websites().visitors.mint(
      this.websites().bindings.read(bindingId),
      siteKey,
      addressHash,
    );
  }

  websiteRefresh(bindingId: string, refreshSecret: string) {
    return this.websites().visitors.refresh(
      this.websites().bindings.read(bindingId),
      refreshSecret,
    );
  }

  websiteRotate(
    bindingId: string,
    siteKey: string,
    accessToken: string,
    addressHash: string,
  ) {
    return this.websites().visitors.rotate(
      this.websites().bindings.read(bindingId),
      siteKey,
      accessToken,
      addressHash,
    );
  }

  websiteVisitorLive(bindingId: string, visitorId: string): boolean {
    return this.websites().visitors.live(bindingId, visitorId);
  }

  websiteAuthenticate(bindingId: string, accessToken: string) {
    return this.websites().visitors.authenticate(bindingId, accessToken);
  }

  list(options?: Readonly<{ archived?: boolean }>): readonly AgentEntry[] {
    return doorOperation("agents.directory.list", () => {
      const archived = this.archiveProjection().archivedIds();
      return this.directory
        .list(this.grant())
        .filter(({ agentId }) =>
          options?.archived === true
            ? archived.has(agentId)
            : !archived.has(agentId),
        )
        .map(({ agentId, name, createdBy }) => ({
          agentId,
          createdBy,
          name,
          avatar: this.avatars.read(agentId),
        }));
    });
  }

  has(agentId: string): boolean {
    return doorOperation("agents.directory.has", () => {
      const id = agentIds.agent.parse(agentId);
      return id.ok && this.directory.read(this.grant(), id.value) !== null;
    });
  }

  private starterLedgerOwner: StarterLedgerStore | undefined;
  private get starterLedger(): StarterLedgerStore {
    return (this.starterLedgerOwner ??= createStarterLedger(
      this.ctx.storage.sql,
    ));
  }
  /**
   * The owner's directory read: records that the starter is owed to them and
   * arms the alarm, which does the work. It never creates anything itself,
   * so a read that ends early loses nothing. Only the owner's own read, on
   * this tenant's own directory, records who asked.
   */
  offerStarter(
    principal: TenantPrincipal,
    tenantId: TenantId = defaultTenant,
  ): Promise<StarterOffer | "not-owner"> {
    return doorOperation("agents.directory.offerStarter", async () => {
      const scope = tenantScope(tenantId, this.env.OYSTER_ORIGIN);
      if (
        !oysterPrincipalIsOwner(principal) ||
        this.ctx.id.name !== scope.durableName("agents")
      )
        return "not-owner";
      // Old starters predate Home attachment. Stage their repair once; the
      // existing durable seed workflow owns retries and visible failure reasons.
      if (this.env.OYSTER_COMPUTER_ID) {
        const done = this.ctx.storage.sql
          .exec("SELECT value FROM counters WHERE name = 'starter_home_v1'")
          .toArray();
        if (done.length === 0) {
          const recorded = this.starterLedger.read()?.agentId;
          const receipt = this.directory.readCreationReceipt(
            this.grant(),
            starterAgent.requestId,
          );
          const agentId = recorded ?? receipt?.agent.agentId;
          const existing = this.list().find(
            (agent) => agent.agentId === agentId && agent.createdBy === null,
          );
          if (existing !== undefined) {
            this.ctx.storage.transactionSync(() => {
              if (this.computers.revision(existing.agentId) === 0)
                repairStarterHome(
                  this.ctx.storage.sql,
                  existing.agentId,
                  JSON.stringify({
                    tenantId,
                    memberId: principal.actor.memberId,
                  }),
                  Date.now(),
                );
              this.ctx.storage.sql.exec(
                "INSERT OR IGNORE INTO counters(name, value) VALUES('starter_home_v1', 1)",
              );
            });
          }
        }
      }
      const offer = offerStarterAgent(
        {
          ledger: this.starterLedger,
          // Every Agent in the directory, archived ones included.
          agentCount: () => this.directory.list(this.grant()).length,
        },
        JSON.stringify({ tenantId, memberId: principal.actor.memberId }),
      );
      await this.armAlarm();
      return offer;
    });
  }
  /** Fresh projects owe setup; a populated pre-starter project keeps its desktop. */
  setupCompletion(): "pending" | "unknown" {
    return doorOperation("agents.directory.setupCompletion", () => {
      const row = this.starterLedger.read();
      if (row?.outcome === "team-not-empty") return "unknown";
      if (row === undefined && this.directory.list(this.grant()).length > 0)
        return "unknown";
      return "pending";
    });
  }
  /** Where the starter stands, read from its ledger alone. */
  starterStatus(): StarterSeedStatus {
    return doorOperation("agents.directory.starterStatus", () =>
      starterSeedStatus(this.starterLedger),
    );
  }
  /**
   * The starter's create and Home seed, as the alarm runs them. The create
   * acts for the owner who asked, once their ownership is read again; the
   * seed writes as the member who created the Agent.
   */
  private starterHost(): StarterWorkHost {
    const report = (cause: unknown) => {
      doorFailureAt(cause, "agents.starter");
    };
    const asOwner = (memberId: string) =>
      ({ actor: { kind: "member", memberId }, role: "owner" }) as const;
    return {
      ledger: this.starterLedger,
      mayCreate: async (requestedBy) => {
        const asked = decodeStarterRequester(requestedBy);
        if (asked === null) return false;
        const scope = tenantScope(asked.tenantId, this.env.OYSTER_ORIGIN);
        if (this.ctx.id.name !== scope.durableName("agents")) return false;
        const current = await this.currentMember(
          asked.tenantId,
          asked.memberId,
        );
        return (
          current !== null &&
          oysterPrincipalIsOwner(current) &&
          oysterPrincipalId(current) === asked.memberId
        );
      },
      // The ordinary create commits before Home attachment. The durable seed
      // step then attaches the configured Computer and records any refusal.
      // An Oyster is never suspended: the owner's own host runs its Home.
      maySeed: () => Promise.resolve(true),
      create: async (requestedBy, request) => {
        const asked = decodeStarterRequester(requestedBy);
        if (asked === null)
          throw new Error("the starter's owner is unreadable");
        const principal = asOwner(asked.memberId);
        // A create that committed for an earlier owner, cut off before the
        // ledger heard of it, is the starter: it is adopted, never made twice,
        // and its policy pin, approval and Home are finished as for a replay.
        // Only one the ledger ran it as, and no Agent created.
        const receipt = this.directory.readCreationReceipt(
          this.grant(),
          request.requestId,
        );
        const earlier = new Set(
          request.earlierOwners.flatMap((owner) => {
            const decoded = decodeStarterRequester(owner);
            return decoded === null
              ? []
              : [oysterPrincipalId(asOwner(decoded.memberId))];
          }),
        );
        const adopted =
          receipt !== null &&
          receipt.agent.createdBy === null &&
          earlier.has(receipt.actorUserId)
            ? receipt.agent
            : null;
        const agent = await createOwnedAgent(
          this.env,
          {
            directoryName: tenantScope(
              asked.tenantId,
              this.env.OYSTER_ORIGIN,
            ).durableName("agents"),
            tenantId: asked.tenantId,
          },
          {
            create: () =>
              Promise.resolve(
                adopted === null
                  ? this.#createAgent(
                      {
                        name: request.name,
                        requestId: request.requestId,
                        createdBy: null,
                        starter: true,
                      },
                      principal,
                      "owner-direct",
                    )
                  : this.#withPolicy(adopted),
              ),
            approve: (agentId, revision) =>
              this.approveAppToolPolicy(
                agentId,
                principal,
                "write",
                revision,
                "owner-direct",
                asked.tenantId,
              ),
          },
          "owner-direct",
        );
        return { status: "created", agentId: agent.agentId };
      },
      // No money step on Oyster: the owner brings their own model, so the
      // seed is only the first-run section, written to a Home that has no
      // AGENTS.md. A Home the owner already wrote to is left as it is. With
      // no Home, the same section stays on the Agent until it has one.
      seedHome: async (agentId) => {
        const creator = this.readCreator(agentId);
        if (creator === null) throw new Error("the starter has no creator");
        const actor = JSON.stringify(asOwner(creator));
        const agent = this.env.AGENTS.getByName(agentId);
        const computerId = this.env.OYSTER_COMPUTER_ID;
        if (computerId && this.computers.revision(agentId) === 0) {
          const requested = decodeStarterRequester(
            this.starterLedger.read()?.requestedBy ?? "",
          );
          try {
            const attached = await this.attachComputer(
              {
                agentId,
                attachmentId: starterHomeAttachment,
                computerId,
                requestId: starterHomeAttachment,
              },
              asOwner(creator),
              requested?.tenantId ?? defaultTenant,
            );
            if (attached.kind !== "ok")
              throw new Error(
                attached.error === "not_found"
                  ? "The configured Computer is not available on this Oyster"
                  : attached.error === "not_granted"
                    ? "The owner no longer has permission to attach this Computer"
                    : "The Computer attachment conflicts with an earlier request",
              );
          } catch (cause: unknown) {
            // The starter can begin setup while its Home repair remains failed.
            // Keep the original attach cause for the durable status and UI action.
            await seedStarterHome((content) =>
              withDoorFailures(() =>
                agent.seedFirstConversation(content, actor),
              ),
            );
            throw cause;
          }
        }
        await seedStarterHome(async (content) => {
          const result = await withDoorFailures(() =>
            agent.replaceInstructions(actor, null, content),
          );
          if (!("error" in result)) return;
          if (result.error === "conflict") return;
          if (result.error === "no_home")
            return withDoorFailures(() =>
              agent.seedFirstConversation(content, actor),
            );
          throw new Error(`Starter Home seed refused: ${result.error}`);
        });
      },
      report,
    };
  }

  /** Resolve the existing recorded creator for host-side owner admission. */
  readCreator(agentId: string): string | null {
    return doorOperation("agents.directory.readCreator", () => {
      return this.directory.readCreator(this.grant(), agentId);
    });
  }

  /** Immutable creating Agent, distinct from the human credential owner. */
  createdBy(agentId: string): string | null {
    return doorOperation("agents.directory.createdBy", () => {
      const id = agentIds.agent.parse(agentId);
      return id.ok
        ? (this.directory.read(this.grant(), id.value)?.createdBy ?? null)
        : null;
    });
  }

  /** An owner or the Agent itself may rename it; another Agent's name is refused. */
  rename(
    agentId: string,
    name: string,
    principal: TenantPrincipal,
  ):
    | AgentEntry
    | Readonly<{ error: "not_found" | "name_taken" | "not_granted" }> {
    return doorOperation(
      "agents.directory.rename",
      ():
        | AgentEntry
        | Readonly<{ error: "not_found" | "name_taken" | "not_granted" }> => {
        if (
          principal.actor.kind === "agent"
            ? principal.actor.agentId !== agentId
            : !oysterPrincipalIsOwner(principal)
        )
          return { error: "not_granted" };
        const id = agentIds.agent.parse(agentId);
        if (!id.ok) return { error: "not_found" };
        return this.ctx.storage.transactionSync(() => {
          try {
            const previous = this.directory.read(this.grant(), id.value);
            const renamed = this.directory.rename(this.grant(), id.value, {
              name,
            });
            if (previous?.name !== renamed.name) this.bump();
            return {
              agentId: renamed.agentId,
              createdBy: renamed.createdBy,
              name: renamed.name,
              avatar: this.avatars.read(renamed.agentId),
            };
          } catch (cause) {
            if (cause instanceof DirectoryError && cause.code === "not_found")
              return { error: "not_found" } as const;
            if (cause instanceof DirectoryError && cause.code === "name_taken")
              return { error: "name_taken" } as const;
            throw cause;
          }
        });
      },
    );
  }

  /** Owner or self avatar change; the Agent wears it in every App and list. */
  setAvatar(
    agentId: string,
    avatar: Avatar,
    principal: TenantPrincipal,
  ): AgentEntry | Readonly<{ error: "not_found" | "not_granted" }> {
    return doorOperation(
      "agents.directory.setAvatar",
      (): AgentEntry | Readonly<{ error: "not_found" | "not_granted" }> => {
        if (
          principal.actor.kind === "agent"
            ? principal.actor.agentId !== agentId
            : !oysterPrincipalIsOwner(principal)
        )
          return { error: "not_granted" };
        const id = agentIds.agent.parse(agentId);
        if (!id.ok) return { error: "not_found" };
        const chosen = agentAvatarSchema.parse(avatar);
        return this.ctx.storage.transactionSync(() => {
          const agent = this.directory.read(this.grant(), id.value);
          if (agent === null) return { error: "not_found" } as const;
          if (!isDeepStrictEqual(this.avatars.read(agent.agentId), chosen)) {
            this.avatars.write(agent.agentId, chosen);
            this.bump();
          }
          return {
            agentId: agent.agentId,
            createdBy: agent.createdBy,
            name: agent.name,
            avatar: this.avatars.read(agent.agentId),
          };
        });
      },
    );
  }

  /** An Agent as its create answers it: the pending policy revision to approve, if any. */
  #withPolicy(
    agent: DirectoryAgent,
  ): AgentEntry & { policyRevision: string | null } {
    const stored = this.storedPolicy(agent.agentId);
    return {
      agentId: agent.agentId,
      createdBy: agent.createdBy,
      name: agent.name,
      avatar: this.avatars.read(agent.agentId),
      policyRevision: stored?.status === "pending" ? stored.revision : null,
    };
  }

  /**
   * An owner's or an Agent's create. The starter's request ids are this
   * Oyster's own: a create that names one is refused, so no other creator's
   * Agent can be taken for the starter.
   */
  create(
    name: string,
    requestId: string,
    principal: TenantPrincipal,
    actor: AgentPolicyActor,
    avatar?: Avatar,
    createdBy: string | null = null,
  ): AgentEntry & { policyRevision: string | null } {
    return this.#createAgent(
      { name, requestId, avatar, createdBy, starter: false },
      principal,
      actor,
    );
  }

  /** The one create; only the starter's own create may use its request ids. */
  #createAgent(
    input: Readonly<{
      name: string;
      requestId: string;
      avatar?: Avatar | undefined;
      createdBy: string | null;
      starter: boolean;
    }>,
    principal: TenantPrincipal,
    actor: AgentPolicyActor,
  ): AgentEntry & { policyRevision: string | null } {
    const { name, requestId, avatar, createdBy } = input;
    return doorOperation(
      "agents.directory.create",
      () => {
        if (!input.starter && isStarterRequestId(requestId))
          throw new AgentCreateRefused(
            "request_conflict",
            "This request id belongs to the starter Agent",
          );
        if (!oysterPrincipalIsOwner(principal))
          throw new DoorError("actor_not_allowed");
        if (
          createdBy !== null &&
          (!this.has(createdBy) ||
            this.readCreator(createdBy) !== oysterPrincipalId(principal))
        )
          throw new AgentCreateRefused(
            "no_creator",
            "Agent is outside this credential owner's scope",
          );
        return this.ctx.storage.transactionSync(() => {
          const { agent, fact } = this.directory.create(
            {
              ...this.grant(),
              provenance: { actor: oysterPrincipalId(principal) },
            },
            { name, requestId, configuration: "none", createdBy },
          );
          if (fact !== null) {
            if (avatar !== undefined) this.avatars.write(agent.agentId, avatar);
            this.bump();
            this.writePolicy(agent.agentId, {
              status: "pending",
              level: "write",
              revision: `${agent.agentId}:${String(this.revision())}`,
              actingInstallation: actor,
            });
          }
          return this.#withPolicy(agent);
        });
      },
      {
        preserve: (cause) =>
          (cause instanceof DirectoryError && cause.code !== "partial_init") ||
          cause instanceof AgentCreateRefused,
      },
    );
  }

  private writePolicy(agentId: string, policy: StoredPolicy): void {
    const encoded = Schema.encodeSync(
      Schema.fromJsonString(storedPolicySchema),
    )(policy);
    this.ctx.storage.sql.exec(
      "INSERT INTO app_tool_policies(agent_id,policy) VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET policy=excluded.policy",
      agentId,
      encoded,
    );
  }
  private storedPolicy(agentId: string): StoredPolicy | null {
    if (!this.has(agentId)) return null;
    return this.readPolicy(
      "SELECT policy FROM app_tool_policies WHERE agent_id=?",
      agentId,
    );
  }
  private readPolicy(query: string, id: string): StoredPolicy | null {
    const row = this.ctx.storage.sql.exec(query, id).toArray()[0];
    if (row === undefined) return null;
    const stored = Schema.decodeUnknownSync(
      Schema.Struct({ policy: Schema.String }),
    )(row);
    const parsed = Schema.decodeUnknownOption(
      Schema.fromJsonString(storedPolicySchema),
      { onExcessProperty: "error" },
    )(stored.policy);
    return parsed._tag === "Some" ? parsed.value : null;
  }
  /** Current revision for the direct owner's compare-and-swap request. */
  policyRevision(agentId: string): string | null {
    return doorOperation("agents.directory.policyRevision", () => {
      const stored = this.storedPolicy(agentId);
      return stored === null
        ? null
        : stored.status === "pending"
          ? stored.revision
          : stored.policy.revision;
    });
  }
  /** Whether this Agent's App-tool policy still awaits the owner's approval. */
  policyStatus(
    agentId: string,
  ): Readonly<{ status: "pending" | "approved"; revision: string }> | null {
    return doorOperation(
      "agents.directory.policyStatus",
      (): Readonly<{
        status: "pending" | "approved";
        revision: string;
      }> | null => {
        const stored = this.storedPolicy(agentId);
        if (stored === null) return null;
        return stored.status === "pending"
          ? { status: "pending", revision: stored.revision }
          : { status: "approved", revision: stored.policy.revision };
      },
    );
  }
  private async currentMember(tenantId: TenantId, memberId: string) {
    if (this.env.TENANCY !== undefined)
      return this.env.TENANCY.memberById(tenantId, memberId);
    // KEYS is always present on StandaloneAgentEnv (via StandaloneComputerEnv).
    if (this.env.TENANTS === undefined) return null;
    let configured: StandaloneTenancyEnv = {
      TENANTS: this.env.TENANTS,
      KEYS: this.env.KEYS,
      REGISTRY: this.env.REGISTRY,
      OYSTER_ORIGIN: this.env.OYSTER_ORIGIN,
      OYSTER_OWNER_KEY: this.env.OYSTER_OWNER_KEY,
    };
    if (this.env.OYSTER_OWNER_NAME !== undefined)
      configured = {
        ...configured,
        OYSTER_OWNER_NAME: this.env.OYSTER_OWNER_NAME,
      };
    const pending = (this.composedTenancy ??= standaloneTenancy(configured));
    const composed = await pending.catch((cause: unknown) => {
      if (this.composedTenancy === pending) this.composedTenancy = undefined;
      throw cause;
    });
    const owner = await composed.owner();
    if (
      owner === null ||
      tenantId !== composed.tenantId ||
      owner.actor.memberId !== memberId
    )
      return null;
    return composed.tenancy.memberById(tenantId, memberId);
  }

  /** Approval stays revoked after any membership authority revision. */
  async appToolPolicy(
    actor: Extract<HostActor, { kind: "agent" }>,
    tenantId: TenantId = defaultTenant,
  ): Promise<AppToolPolicy | null> {
    return doorOperation("agents.directory.appToolPolicy", async () => {
      const stored = this.storedPolicy(actor.agentId);
      if (stored?.status !== "approved") return null;
      const current = await this.currentMember(
        tenantId,
        stored.policy.grantedBy,
      );
      return current !== null &&
        oysterPrincipalIsOwner(current) &&
        oysterPrincipalId(current) === stored.policy.grantedBy &&
        current.membershipVersion === stored.membershipVersion
        ? stored.policy
        : null;
    });
  }
  /** Only direct human approval records an authenticated canonical grantor. */
  async approveAppToolPolicy(
    agentId: string,
    principal: TenantPrincipal,
    level: AppToolPolicy["level"],
    expectedRevision: string | null,
    actor: AgentPolicyActor,
    tenantId: TenantId,
  ): Promise<Awaited<ReturnType<OysterAgents["approveAppToolPolicy"]>>> {
    return doorOperation("agents.directory.approveAppToolPolicy", async () => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!this.has(agentId)) return { error: "not_found" };
      const member =
        actor === "owner-direct"
          ? await this.currentMember(tenantId, oysterPrincipalId(principal))
          : null;
      if (
        actor === "owner-direct" &&
        (member === null ||
          !oysterPrincipalIsOwner(member) ||
          !Schema.is(approverVersionSchema)(member.membershipVersion) ||
          oysterPrincipalId(member) !== oysterPrincipalId(principal))
      )
        return { error: "not_granted" };
      return this.ctx.storage.transactionSync(() => {
        const current = this.storedPolicy(agentId);
        const revision =
          current === null
            ? null
            : current.status === "pending"
              ? current.revision
              : current.policy.revision;
        if (revision !== expectedRevision)
          return { error: "revision_conflict" };
        this.bump();
        const nextRevision = `${agentId}:${String(this.revision())}`;
        if (actor !== "owner-direct" || member === null) {
          this.writePolicy(agentId, {
            status: "pending",
            level,
            revision: nextRevision,
            actingInstallation: actor,
          });
          return { status: "pending", revision: nextRevision };
        }
        const policy = {
          level,
          revision: nextRevision,
          grantedBy: oysterPrincipalId(member),
        };
        this.writePolicy(agentId, {
          status: "approved",
          policy,
          membershipVersion: member.membershipVersion,
          actingInstallation: actor,
        });
        return policy;
      });
    });
  }

  /**
   * Attach one hosted extension to an Agent. Only a current owner attaches;
   * the row records that owner and membership version, and the Instance the
   * caller found for an enabled extension installation.
   */
  async attachExtension(
    agentId: string,
    target: Readonly<{ installationId: string; instanceId: string }>,
    principal: TenantPrincipal,
    tenantId: TenantId,
  ): Promise<
    | Readonly<{ installationId: string; attachedBy: string }>
    | Readonly<{ error: "not_found" | "not_granted" }>
  > {
    return doorOperation("agents.directory.attachExtension", async () => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!this.has(agentId)) return { error: "not_found" };
      const member = await this.currentMember(
        tenantId,
        oysterPrincipalId(principal),
      );
      if (
        member === null ||
        !oysterPrincipalIsOwner(member) ||
        !Schema.is(approverVersionSchema)(member.membershipVersion) ||
        oysterPrincipalId(member) !== oysterPrincipalId(principal)
      )
        return { error: "not_granted" };
      const attachedBy = oysterPrincipalId(member);
      const membershipVersion = member.membershipVersion;
      this.ctx.storage.transactionSync(() => {
        this.extensionAttachments.attach(agentId, {
          ...target,
          attachedBy,
          membershipVersion,
        });
        this.bump();
      });
      return { installationId: target.installationId, attachedBy };
    });
  }

  /** Detach one hosted extension; detaching only ever removes authority. */
  detachExtension(
    agentId: string,
    installationId: string,
    principal: TenantPrincipal,
  ): "detached" | "absent" | Readonly<{ error: "not_found" | "not_granted" }> {
    return doorOperation(
      "agents.directory.detachExtension",
      ():
        | "detached"
        | "absent"
        | Readonly<{ error: "not_found" | "not_granted" }> => {
        if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
        if (!this.has(agentId)) return { error: "not_found" };
        return this.ctx.storage.transactionSync(() => {
          if (!this.extensionAttachments.detach(agentId, installationId))
            return "absent";
          this.bump();
          return "detached";
        });
      },
    );
  }

  /** The Agent's attachments whose grantor is still the same current owner. */
  async extensionAttachmentsFor(
    agentId: string,
    tenantId: TenantId = defaultTenant,
  ): Promise<
    readonly Readonly<{ installationId: string; instanceId: string }>[]
  > {
    return doorOperation(
      "agents.directory.extensionAttachmentsFor",
      async () => {
        if (!this.has(agentId)) return [];
        const current = new Map<string, number | null>();
        const attached = [];
        for (const row of this.extensionAttachments.list(agentId)) {
          if (!current.has(row.attachedBy)) {
            const member = await this.currentMember(tenantId, row.attachedBy);
            current.set(
              row.attachedBy,
              member !== null &&
                oysterPrincipalIsOwner(member) &&
                oysterPrincipalId(member) === row.attachedBy
                ? member.membershipVersion
                : null,
            );
          }
          if (current.get(row.attachedBy) === row.membershipVersion)
            attached.push({
              installationId: row.installationId,
              instanceId: row.instanceId,
            });
        }
        return attached;
      },
    );
  }

  visit(agentId: string, sessionId: string): void {
    doorOperation("agents.directory.visit", () => {
      this.ctx.storage.sql.exec(
        "INSERT INTO visits(agent_id, session_id, visited_at) VALUES(?,?,?) ON CONFLICT(agent_id, session_id) DO UPDATE SET visited_at=excluded.visited_at",
        agentId,
        sessionId,
        Date.now(),
      );
      this.bump();
    });
  }

  visits(): readonly Readonly<{
    agentId: string;
    sessionId: string;
    visitedAt: number;
  }>[] {
    return doorOperation("agents.directory.visits", () => {
      return this.ctx.storage.sql
        .exec("SELECT agent_id, session_id, visited_at FROM visits")
        .toArray()
        .map((row) => {
          const decoded = Schema.decodeUnknownSync(visitRow)(row);
          return {
            agentId: decoded.agent_id,
            sessionId: decoded.session_id,
            visitedAt: decoded.visited_at,
          };
        });
    });
  }

  /** Grows on every directory change (a new agent, a visit). */
  revision(): number {
    return doorOperation("agents.directory.revision", () => {
      const row = this.ctx.storage.sql
        .exec("SELECT value FROM counters WHERE name='revision'")
        .toArray()[0];
      return row === undefined
        ? 0
        : Schema.decodeUnknownSync(counterRow)(row).value;
    });
  }

  private bump(): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO counters(name, value) VALUES('revision', 1) ON CONFLICT(name) DO UPDATE SET value=value+1",
    );
  }
}

/** Where an authorization server returns the owner after a sign-in. */
const mcpCallbackUrl = (origin: string) =>
  new URL("/api/connections/callback", origin).href;

const decodeJsonSecret = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
);

/** Every string leaf of one parsed JSON value. */
function jsonStrings(value: Schema.Json, into: string[]): void {
  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value))
    return;
  if (Predicate.isString(value)) {
    into.push(value);
    return;
  }
  // An array's values are its items; an object's are its fields.
  for (const item of Object.values<Schema.Json>(value)) jsonStrings(item, into);
}

/**
 * The strings one sealed secret can print: the secret itself and, for a JSON
 * bundle (an OAuth token set, a Cloudflare key), each string inside it. Over-
 * matching a non-secret field only masks it. Vault never stores a value
 * under eight code units, so shorter strings are not values to find.
 */
function secretStrings(secret: string): string[] {
  const strings = [secret];
  const parsed = decodeJsonSecret(secret);
  if (Option.isSome(parsed)) jsonStrings(parsed.value, strings);
  return strings.filter((value) => value.length >= 8);
}

/** The directory's Durable Object storage as the credential store's key-value port. */
const credentialStorage = (
  storage: DurableObjectStorage,
): CredentialStorage => ({
  get: (key) => storage.get<StoredCredential>(key),
  put: (key, value) => storage.put(key, value),
  delete: (key) => storage.delete(key),
  list: async (prefix) =>
    new Map(await storage.list<StoredCredential>({ prefix })),
});

const everyOperation: OysterAgent["sessionOperations"] = [
  "agent.read",
  "agent.send",
  "agent.manage",
];

/**
 * The ordinary create's steps, wherever they run: the Agent, then its policy
 * directory pin, then an owner's direct App tool approval.
 */
async function createOwnedAgent(
  env: Pick<StandaloneAgentsEnv, "AGENTS">,
  pin: Readonly<{ directoryName: string; tenantId: TenantId }>,
  steps: Readonly<{
    create(): Promise<AgentEntry & { policyRevision: string | null }>;
    approve(
      agentId: string,
      revision: string,
    ): Promise<Awaited<ReturnType<OysterAgents["approveAppToolPolicy"]>>>;
  }>,
  actor: AgentPolicyActor,
): Promise<AgentEntry> {
  const entry = await steps.create();
  await withDoorFailures(() =>
    env.AGENTS.getByName(entry.agentId).usePolicyDirectory(pin),
  );
  // Best-effort: a stale membership lookup leaves the Agent pending rather
  // than failing its creation. Grove's "Allow App tools" control recovers it
  // through the same approval path.
  if (actor === "owner-direct" && entry.policyRevision !== null)
    await steps.approve(entry.agentId, entry.policyRevision);
  return entry;
}

const starterRequesterSchema = Schema.fromJsonString(
  Schema.Struct({ tenantId: tenantIdSchema, memberId: Schema.NonEmptyString }),
);
/** Who asked for the starter, as the directory recorded it; null when unreadable. */
function decodeStarterRequester(stored: string) {
  const decoded = Schema.decodeUnknownOption(starterRequesterSchema)(stored);
  return decoded._tag === "None" ? null : decoded.value;
}

/** The `agents` adapter over a Worker's agent bindings. */
export function standaloneAgents(
  env: StandaloneAgentsEnv,
  scope?: TenantScope,
): OysterAgents {
  const directoryName =
    scope === undefined ? "agents" : scope.durableName("agents");
  const directory = () =>
    scope === undefined
      ? env.AGENT_DIRECTORY.getByName(directoryName)
      : agentDirectoryForScope(env, scope);
  const toAgent = (entry: AgentEntry): OysterAgent => ({
    agentId: entry.agentId,
    name: entry.name,
    avatar: entry.avatar,
    hosting: "hosted",
    sessionOperations: everyOperation,
  });
  const created = async (
    name: string,
    requestId: string,
    principal: TenantPrincipal,
    actor: AgentPolicyActor,
    avatar?: Avatar,
  ) => {
    const tenantId = scope?.tenantId ?? defaultTenant;
    const entry = await createOwnedAgent(
      env,
      { directoryName, tenantId },
      {
        create: () =>
          withDoorFailures(() =>
            directory().create(name, requestId, principal, actor, avatar),
          ),
        approve: (agentId, revision) =>
          withDoorFailures(() =>
            directory().approveAppToolPolicy(
              agentId,
              principal,
              "write",
              revision,
              actor,
              tenantId,
            ),
          ),
      },
      actor,
    );
    return toAgent(entry);
  };
  const computers = async (principal: TenantPrincipal) => {
    if (!oysterPrincipalIsOwner(principal))
      throw new Error("Only the owner can choose a Computer");
    const registry = env.REGISTRY.getByName(
      scope?.durableName("registry") ?? "registry",
    );
    return (
      await standaloneComputerChoices(registry, principal.actor.memberId)
    ).map((computer) => ({ ...computer, createdAt: 0 }));
  };
  return {
    computers,
    attachComputer: (agentId, computerId, requestId, principal) =>
      chooseAgentComputer(
        { agentId, computerId, requestId },
        {
          choices: () => computers(principal),
          read: async () => {
            const result = await withDoorFailures(() =>
              directory().readAgentComputers(
                agentId,
                principal,
                scope?.tenantId ?? defaultTenant,
              ),
            );
            return result.kind === "ok" ? result.projection : null;
          },
          attach: async (input) => {
            const result = await withDoorFailures(() =>
              directory().attachComputer(
                input,
                principal,
                scope?.tenantId ?? defaultTenant,
              ),
            );
            return result.kind === "ok"
              ? result
              : {
                  kind: "refused",
                  reason:
                    result.error === "not_found"
                      ? "not_found"
                      : result.error === "not_granted"
                        ? "not_granted"
                        : "request_conflict",
                };
          },
        },
      ),
    list: async (options) =>
      (await withDoorFailures(() => directory().list(options))).map(toAgent),
    setArchived: async (agentId, archived, principal) => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const agent = env.AGENTS.getByName(agentId);
      const pin = await withDoorFailures(() => agent.policyDirectory());
      if (
        pin?.directoryName !== directoryName ||
        pin.tenantId !== (scope?.tenantId ?? defaultTenant)
      )
        return { error: "not_found" };
      return withDoorFailures(() => agent.setArchived(archived));
    },
    create: created,
    offerStarter: (principal) =>
      withDoorFailures(() =>
        directory().offerStarter(principal, scope?.tenantId ?? defaultTenant),
      ).catch((cause: unknown) => {
        // The directory read outlives a failed offer; the next read offers again.
        doorFailureAt(cause, "agents.starter");
        return "unavailable" as const;
      }),
    rename: async (agentId, name, principal) => {
      const result = await withDoorFailures(() =>
        directory().rename(agentId, name, principal),
      );
      return "error" in result ? result : toAgent(result);
    },
    setAvatar: async (agentId, avatar, principal) => {
      const result = await withDoorFailures(() =>
        directory().setAvatar(agentId, avatar, principal),
      );
      return "error" in result ? result : toAgent(result);
    },
    readModelChoice: async (agentId) =>
      (await withDoorFailures(() => directory().has(agentId)))
        ? withDoorFailures(() =>
            env.AGENTS.getByName(agentId).readModelChoice(),
          )
        : null,
    decodeModelChoice: (json) => {
      const parsed = Schema.decodeUnknownOption(
        Schema.fromJsonString(agentModelChoiceSchema),
        { onExcessProperty: "error" },
      )(json);
      return parsed._tag === "None" ? null : parsed.value;
    },
    readInstructions: async (agentId, principal) => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const file = await withDoorFailures(() =>
        env.AGENTS.getByName(agentId).readInstructions(
          JSON.stringify(principal),
        ),
      );
      if ("error" in file) return file;
      if (file.home === null && env.OYSTER_COMPUTER_ID) {
        const status = await withDoorFailures(() =>
          directory().starterStatus(),
        );
        if (
          (status.state === "seeding" || status.state === "queued") &&
          status.agentId === agentId
        )
          return {
            agentId,
            ...file,
            homeRepair: {
              computerId: env.OYSTER_COMPUTER_ID,
              state: "pending",
            },
          };
        if (status.state === "failed" && status.agentId === agentId) {
          return {
            agentId,
            ...file,
            homeRepair: {
              computerId: env.OYSTER_COMPUTER_ID,
              state: "failed",
              reason: status.reason,
              at: status.at,
            },
          };
        }
      }
      return { agentId, ...file };
    },
    setInstructions: async (agentId, edit, principal) => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const result = await withDoorFailures(() =>
        env.AGENTS.getByName(agentId).replaceInstructions(
          JSON.stringify(principal),
          edit.expectedContent,
          edit.content,
        ),
      );
      return "error" in result ? result : { agentId, ...result };
    },
    setModelChoice: async (agentId, choice, principal) => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const pinned = await withDoorFailures(() =>
        env.AGENTS.getByName(agentId).policyDirectory(),
      );
      if (
        pinned?.directoryName !== directoryName ||
        pinned.tenantId !== (scope?.tenantId ?? defaultTenant)
      )
        return { error: "not_found" };
      return withDoorFailures(() =>
        env.AGENTS.getByName(agentId).setModelChoice(choice),
      );
    },
    setup: async () => {
      const account = cloudflareAccountReady(env);
      const gateway =
        configuredProviderEgress(env).baseUrl("ai-gateway") !== null;
      const keys = await withDoorFailures(() => directory().listModelKeys());
      const stored = keys.length > 0;
      return {
        completion: await withDoorFailures(() => directory().setupCompletion()),
        defaultChoice: await resolveDefaultChoice({
          workersAi: account,
          gateway,
          keys,
        }),
        models: account || gateway || stored ? "ready" : "missing",
        media: account ? "ready" : "missing",
      };
    },
    modelKeys: () => withDoorFailures(() => directory().listModelKeys()),
    sealModelKey: (input) =>
      withDoorFailures(() => directory().sealModelKey(input)),
    removeModelKey: (keyId) =>
      withDoorFailures(() => directory().removeModelKey(keyId)),
    vault: (command) => directory().vault(command),
    policyStatus: async (agentId) =>
      withDoorFailures(() => directory().policyStatus(agentId)),
    appToolPolicy: (actor) =>
      withDoorFailures(() =>
        directory().appToolPolicy(actor, scope?.tenantId ?? defaultTenant),
      ),
    policyRevision: (agentId) =>
      withDoorFailures(() => directory().policyRevision(agentId)),
    approveAppToolPolicy: async (
      agentId,
      principal,
      level,
      expectedRevision,
      actor,
    ) => {
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const pinned = await withDoorFailures(() =>
        env.AGENTS.getByName(agentId).policyDirectory(),
      );
      if (
        pinned?.directoryName !== directoryName ||
        pinned.tenantId !== (scope?.tenantId ?? defaultTenant)
      )
        return { error: "not_found" };
      return withDoorFailures(() =>
        directory().approveAppToolPolicy(
          agentId,
          principal,
          level,
          expectedRevision,
          actor,
          scope?.tenantId ?? defaultTenant,
        ),
      );
    },
    extensionAttachments: async (agentId) => {
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return null;
      return (
        await withDoorFailures(() =>
          directory().extensionAttachmentsFor(
            agentId,
            scope?.tenantId ?? defaultTenant,
          ),
        )
      ).map(({ installationId }) => ({ installationId }));
    },
    extensionChoices: async (agentId) => {
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return null;
      const agent = env.AGENTS.getByName(agentId);
      const pinned = await withDoorFailures(() => agent.policyDirectory());
      if (
        pinned?.directoryName !== directoryName ||
        pinned.tenantId !== (scope?.tenantId ?? defaultTenant)
      )
        return null;
      return extensionChoices(
        agentId,
        await withDoorFailures(() => agent.extensionCandidates()),
        await withDoorFailures(() =>
          directory().extensionAttachmentsFor(
            agentId,
            scope?.tenantId ?? defaultTenant,
          ),
        ),
      );
    },
    attachExtension: async (agentId, installationId, principal) => {
      if (!oysterPrincipalIsOwner(principal)) return { error: "not_granted" };
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return { error: "not_found" };
      const agent = env.AGENTS.getByName(agentId);
      const pinned = await withDoorFailures(() => agent.policyDirectory());
      if (
        pinned?.directoryName !== directoryName ||
        pinned.tenantId !== (scope?.tenantId ?? defaultTenant)
      )
        return { error: "not_found" };
      const target = await withDoorFailures(() =>
        agent.extensionInstallation(installationId),
      );
      if (target === null) return { error: "not_extension" };
      return withDoorFailures(() =>
        directory().attachExtension(
          agentId,
          target,
          principal,
          scope?.tenantId ?? defaultTenant,
        ),
      );
    },
    detachExtension: (agentId, installationId, principal) =>
      withDoorFailures(() =>
        directory().detachExtension(agentId, installationId, principal),
      ),
    connections: () => directory().connections(),
    addConnection: (input) => directory().addConnection(input),
    grantConnection: (connectionId, agentId, access) =>
      directory().grantConnection(connectionId, agentId, access),
    ungrantConnection: (connectionId, agentId) =>
      directory().ungrantConnection(connectionId, agentId),
    removeConnection: (connectionId) =>
      directory().removeConnection(connectionId),
    connectionTools: (connectionId) =>
      directory().connectionTools(connectionId),
    connectionReads: (connectionId) =>
      directory().connectionReads(connectionId),
    confirmConnectionReads: (connectionId, names) =>
      directory().confirmConnectionReads(connectionId, names),
    completeMcpConnection: (query) => directory().completeMcpConnection(query),
    mcpCallbackUrl: () => mcpCallbackUrl(env.OYSTER_ORIGIN),
    fetch: async (agentId, request) => {
      const home = await withDoorFailures(() => directory().agentHome(agentId));
      if (home?.kind === "machine") {
        const refusal = new MachineLinkRefused("actor_not_allowed");
        return Response.json({ error: refusal.reason }, { status: 409 });
      }
      return home?.kind === "hosted"
        ? await env.AGENTS.getByName(agentId).fetch(request)
        : null;
    },
    inbox: async () => {
      const [agents, visits, directoryRevision] = await Promise.all([
        withDoorFailures(() => directory().list()),
        withDoorFailures(() => directory().visits()),
        withDoorFailures(() => directory().revision()),
      ]);
      const visited = new Map(
        visits.map((visit) => [
          `${visit.agentId}\u0000${visit.sessionId}`,
          visit.visitedAt,
        ]),
      );
      const items: OysterInboxItem[] = [];
      // Each agent's revision only grows, so their sum with the directory's does too.
      let revision = directoryRevision;
      const inboxes = await Promise.all(
        agents.map(async (agent) => {
          const agentHost: Pick<StandaloneAgentBase, "inboxRows"> =
            env.AGENTS.getByName(agent.agentId);
          return { agent, own: await agentHost.inboxRows() };
        }),
      );
      for (const { agent, own } of inboxes) {
        revision += own.revision;
        for (const row of own.rows) {
          const visitedAt = visited.get(
            `${agent.agentId}\u0000${row.sessionId}`,
          );
          if (row.state === "unavailable" || visitedAt === undefined)
            items.push({ ...row, agentId: agent.agentId });
          else items.push({ ...row, agentId: agent.agentId, visitedAt });
        }
      }
      return { items, revision };
    },
    revision: async () => {
      const [agents, directoryRevision] = await Promise.all([
        withDoorFailures(() => directory().list()),
        withDoorFailures(() => directory().revision()),
      ]);
      const revisions = await Promise.all(
        agents.map((agent) =>
          withDoorFailures(() =>
            env.AGENTS.getByName(agent.agentId).revision(),
          ),
        ),
      );
      return revisions.reduce(
        (total, revision) => total + revision,
        directoryRevision,
      );
    },
    visit: async (agentId, sessionId) => {
      if (!(await withDoorFailures(() => directory().has(agentId))))
        return false;
      await withDoorFailures(() => directory().visit(agentId, sessionId));
      return true;
    },
  };
}

const agentTarget = z.strictObject({
  agentId: z.string(),
  sessionId: z.string(),
});
const agentBindingArgs = {
  INBOX: {
    page: z.tuple([
      z.strictObject({ after: z.string().nullable().optional() }).optional(),
    ]),
    visit: z.tuple([agentTarget]),
  },
  AGENTS: {
    list: z.tuple([z.strictObject({}).optional()]),
    send: z.tuple([
      agentTarget.extend({
        requestId: z
          .string()
          .min(1)
          .max(256)
          .refine((value) => new TextEncoder().encode(value).byteLength <= 256),
        text: z.string(),
        delivery: z.literal("followUp"),
      }),
    ]),
  },
};

const inboxPageSchema = Schema.Struct({
  items: Schema.Array(memberInboxItemSchema),
  next: Schema.Null,
  cursor: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});
const inboxVisitSchema = Schema.Struct({ visited: Schema.Literal(true) });
const decodeInboxPage = Schema.decodeUnknownSync(inboxPageSchema, {
  onExcessProperty: "error",
});
const decodeInboxVisit = Schema.decodeUnknownSync(inboxVisitSchema, {
  onExcessProperty: "error",
});
const decodeAgentAccepted = Schema.decodeUnknownSync(AcceptedSchema, {
  onExcessProperty: "error",
});
/** Ids and display names only, as Hub's `agent.list` returns. */
const agentListSchema = Schema.Struct({
  agents: Schema.Array(
    Schema.Struct({ agentId: Schema.String, name: Schema.String }),
  ),
});
const decodeAgentList = Schema.decodeUnknownSync(agentListSchema, {
  onExcessProperty: "error",
});

/** Shared packet codecs; the Instance alone admits the current frame's operations. */
export const agentFrameMethods = {
  INBOX: {
    page: {
      decodeArgs: (raw) => agentBindingArgs.INBOX.page.parse(raw),
      decodeResult: decodeInboxPage,
      requiredOperations: () => ["page"],
    },
    visit: {
      decodeArgs: (raw) => agentBindingArgs.INBOX.visit.parse(raw),
      decodeResult: decodeInboxVisit,
      requiredOperations: () => ["visit"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentBindingArgs.INBOX.visit.parse(raw)[0].agentId,
      }),
    },
  },
  AGENTS: {
    list: {
      decodeArgs: (raw) => agentBindingArgs.AGENTS.list.parse(raw),
      decodeResult: decodeAgentList,
      requiredOperations: () => ["list"],
    },
    schedules: {
      decodeArgs: (raw) => agentScheduleBindingArgs.schedules.parse(raw),
      decodeResult: Schema.decodeUnknownSync(agentSchedulePageSchema, {
        onExcessProperty: "error",
      }),
      requiredOperations: () => ["schedules"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentScheduleBindingArgs.schedules.parse(raw)[0].agentId,
      }),
    },
    pauseSchedule: {
      decodeArgs: (raw) => agentScheduleBindingArgs.pauseSchedule.parse(raw),
      decodeResult: Schema.decodeUnknownSync(
        agentScheduleControlReceiptSchema,
        {
          onExcessProperty: "error",
        },
      ),
      requiredOperations: () => ["pauseSchedule"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentScheduleBindingArgs.pauseSchedule.parse(raw)[0].agentId,
      }),
    },
    resumeSchedule: {
      decodeArgs: (raw) => agentScheduleBindingArgs.resumeSchedule.parse(raw),
      decodeResult: Schema.decodeUnknownSync(
        agentScheduleControlReceiptSchema,
        {
          onExcessProperty: "error",
        },
      ),
      requiredOperations: () => ["resumeSchedule"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentScheduleBindingArgs.resumeSchedule.parse(raw)[0].agentId,
      }),
    },
    deleteSchedule: {
      decodeArgs: (raw) => agentScheduleBindingArgs.deleteSchedule.parse(raw),
      decodeResult: Schema.decodeUnknownSync(
        agentScheduleControlReceiptSchema,
        {
          onExcessProperty: "error",
        },
      ),
      requiredOperations: () => ["deleteSchedule"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentScheduleBindingArgs.deleteSchedule.parse(raw)[0].agentId,
      }),
    },
    send: {
      decodeArgs: (raw) => agentBindingArgs.AGENTS.send.parse(raw),
      decodeResult: decodeAgentAccepted,
      requiredOperations: () => ["send"],
      requestedResource: (raw) => ({
        kind: "agent",
        id: agentBindingArgs.AGENTS.send.parse(raw)[0].agentId,
      }),
    },
  },
} satisfies FrameBindingMethods<OysterJson>;

/** Provider effects are admitted by the originating Instance's live frame. */
export async function dispatchAgentBinding(
  env: StandaloneAgentsEnv,
  scope: TenantScope,
  frame: InvocationFrame,
  props: FrameBindingProps,
  method: string,
  args: readonly unknown[],
  admitted: Installation,
): Promise<OysterJson> {
  frame.signal.throwIfAborted();
  if (frame.facts.selection.owner.kind !== "installation")
    throw new AppInstanceError("revoked");
  const installationId = frame.facts.selection.owner.id;
  const directory = agentDirectoryForScope(env, scope);
  let result:
    | { items: readonly OysterInboxItem[]; next: null; cursor: number }
    | { visited: true }
    | AgentSchedulePage
    | AgentScheduleControlReceipt
    | Schema.Schema.Type<typeof agentListSchema>
    | Pick<
        Awaited<ReturnType<StandaloneAgentBase["sendFromApp"]>>,
        "status" | "commandId"
      >;
  if (props.binding === "INBOX" && method === "page") {
    agentBindingArgs.INBOX.page.parse(args);
    const read = admitted.authority.approvedGrants.find(
      (grant) => grant.capability === "agent.read",
    );
    if (read === undefined) throw new AppInstanceError("binding_not_granted");
    const ceiling = agentCeiling(read.resources);
    const inbox = await standaloneAgents(env, scope).inbox();
    result =
      ceiling === "all"
        ? { items: inbox.items, next: null, cursor: inbox.revision }
        : {
            items: inbox.items.filter(
              (item) => "agentId" in item && ceiling.has(item.agentId),
            ),
            next: null,
            // The global revision also moves for Agents outside the selection;
            // with no scoped change stream, a narrowed App sees neither it nor their rows.
            cursor: 0,
          };
  } else if (props.binding === "INBOX" && method === "visit") {
    const [input] = agentBindingArgs.INBOX.visit.parse(args);
    if (!(await withDoorFailures(() => directory.has(input.agentId))))
      throw new Error("No such agent");
    frame.signal.throwIfAborted();
    await withDoorFailures(() =>
      directory.visit(input.agentId, input.sessionId),
    );
    result = { visited: true };
  } else if (props.binding === "AGENTS" && method === "list") {
    agentBindingArgs.AGENTS.list.parse(args);
    const listable = admitted.authority.approvedGrants.find(
      (grant) => grant.capability === "agent.list",
    );
    if (listable === undefined)
      throw new AppInstanceError("binding_not_granted");
    const ceiling = agentCeiling(listable.resources);
    result = {
      agents: (await withDoorFailures(() => directory.list()))
        .filter(({ agentId }) => ceiling === "all" || ceiling.has(agentId))
        .map(({ agentId, name }) => ({ agentId, name })),
    };
  } else if (props.binding === "AGENTS" && method === "send") {
    const [input] = agentBindingArgs.AGENTS.send.parse(args);
    if (!(await withDoorFailures(() => directory.has(input.agentId))))
      throw new Error("No such agent");
    const home = await withDoorFailures(() =>
      directory.agentHome(input.agentId),
    );
    if (home?.kind === "machine")
      throw new MachineLinkRefused("actor_not_allowed");
    if (home === null) throw new AppInstanceError("revoked");
    frame.signal.throwIfAborted();
    const accepted = await env.AGENTS.getByName(input.agentId).sendFromApp(
      installationId,
      input.sessionId,
      {
        requestId: input.requestId,
        text: input.text,
        delivery: input.delivery,
      },
    );
    result = { status: accepted.status, commandId: accepted.commandId };
  } else if (
    props.binding === "AGENTS" &&
    (method === "schedules" ||
      method === "pauseSchedule" ||
      method === "resumeSchedule" ||
      method === "deleteSchedule")
  ) {
    const [input] = agentScheduleBindingArgs[method].parse(args);
    if (!(await withDoorFailures(() => directory.has(input.agentId))))
      throw new Error("No such agent");
    const home = await withDoorFailures(() =>
      directory.agentHome(input.agentId),
    );
    if (home?.kind === "machine")
      throw new MachineLinkRefused("actor_not_allowed");
    if (home === null) throw new AppInstanceError("revoked");
    frame.signal.throwIfAborted();
    const agent = env.AGENTS.getByName(input.agentId);
    const pin = {
      directoryName: scope.durableName("agents"),
      tenantId: scope.tenantId,
    };
    if (method === "schedules") {
      result = await agent.readSchedules(
        pin,
        agentScheduleBindingArgs.schedules.parse(args)[0],
      );
    } else {
      result = await agent.controlSchedule(
        pin,
        agentScheduleBindingArgs[method].parse(args)[0],
        method === "pauseSchedule"
          ? "pause"
          : method === "resumeSchedule"
            ? "resume"
            : "delete",
      );
    }
  } else {
    throw new AppInstanceError("revoked");
  }
  frame.signal.throwIfAborted();
  return Schema.decodeUnknownSync(
    Schema.Union([
      inboxPageSchema,
      inboxVisitSchema,
      AcceptedSchema,
      agentListSchema,
      agentSchedulePageSchema,
      agentScheduleControlReceiptSchema,
    ]),
    { onExcessProperty: "error" },
  )(result);
}
