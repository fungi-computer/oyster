import { supplierCauseSentence } from "@fungi.computer/mule";
import { ShiitakeError } from "@fungi.computer/session-wire";
import { ModelPreferenceSchema } from "@fungi.computer/session-wire/model-preference";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  isStandaloneModelKeyProvider as isStandaloneProvider,
  modelKeyProviderChoices,
  type StandaloneModelKeyProvider,
} from "./model-key-providers.js";
import * as Schema from "effect/Schema";

/**
 * A credential-source address, not credential material. `byok` names one of the
 * instance's sealed model keys by id; no other source carries a key id.
 */
export const agentModelChoiceSchema = Schema.Struct({
  keySource: Schema.Literals(["workers-ai", "ai-gateway", "byok"]),
  model: ModelPreferenceSchema,
  keyId: Schema.optional(Schema.NonEmptyString),
});
/** The Agent's model preference and source reference, never credential material. */
export type AgentModelChoice = typeof agentModelChoiceSchema.Type;

/** A replacement explained to the owner, separate from the stored preference. */
export type AgentModelRetirement = Readonly<{
  code: "model_retired";
  modelId: string;
  reason: "retired" | "missing";
}>;
/** The current admitted choice, with a fact when a stored choice was replaced. */
export type AgentModelChoiceView = AgentModelChoice &
  Readonly<{ retirement?: AgentModelRetirement }>;

/** Stable reason for rejecting a model or credential source before a run. */
export type AgentModelRefusal =
  | "invalid_model_choice"
  | "unsupported_key_source"
  | "key_source_mismatch"
  | "model_retired"
  | "model_unavailable"
  | "key_not_connected"
  | "key_removed";

const refusalMessages = {
  invalid_model_choice:
    "The model choice is invalid. Choose an available model.",
  unsupported_key_source:
    "This model's provider is not supported here. Choose another model.",
  key_source_mismatch:
    "This model does not use this Agent's provider. Choose a model from its connected provider.",
  model_retired: supplierCauseSentence({ kind: "model_retired" }),
  model_unavailable: "This model is unavailable. Choose an available model.",
  key_not_connected:
    "No model provider is connected. Connect one in Model keys in Settings, then try again.",
  key_removed:
    "This model's provider key was removed. Reconnect it in Model keys in Settings.",
} satisfies Readonly<Record<AgentModelRefusal, string>>;

export class AgentModelRefused extends ShiitakeError {
  constructor(readonly reason: AgentModelRefusal) {
    super("model", "rejected", refusalMessages[reason], undefined, {
      code: reason,
    });
    this.name = "AgentModelRefused";
  }
}

const key = "agent-model-choice";
/** Ordered Workers AI tool shortlist, verified live on 2026-12-16. Pi owns model metadata. */
export const workersAiToolModelIds = [
  "@cf/zai-org/glm-5.3",
  "@cf/openai/gpt-oss-120b",
] as const;

/** Host default exposed to the shell; the UI never supplies a model id of its own. */
export const workersAiDefaultChoice: AgentModelChoice = {
  keySource: "workers-ai",
  model: {
    providerId: "cloudflare-workers-ai",
    modelId: workersAiToolModelIds[0],
  },
};

// Provider-confirmed HTTP 410 / 5028 retirements. Catalog presence alone is not admission.
const retiredWorkersAiModels: ReadonlySet<string> = new Set([
  "@cf/moonshotai/kimi-k2.6",
  "@cf/deepseek-ai/deepseek-v4-flash-0731",
]);

async function admittedWorkersAiModel(id: string): Promise<Model<Api>> {
  if (retiredWorkersAiModels.has(id))
    throw new AgentModelRefused("model_retired");
  const { cloudflareWorkersAIProvider } =
    await import("@earendil-works/pi-ai/providers/cloudflare-workers-ai");
  const model = cloudflareWorkersAIProvider()
    .getModels()
    .find((model) => model.id === id);
  if (model === undefined) throw new AgentModelRefused("model_unavailable");
  return model;
}

/** Pi's maintained catalog for each provider a key may be brought for. */
const piCatalogs = {
  "cloudflare-workers-ai": async () =>
    (await import("@earendil-works/pi-ai/providers/cloudflare-workers-ai"))
      .cloudflareWorkersAIProvider()
      .getModels(),
  anthropic: async () =>
    (await import("@earendil-works/pi-ai/providers/anthropic"))
      .anthropicProvider()
      .getModels(),
  openai: async () =>
    (await import("@earendil-works/pi-ai/providers/openai"))
      .openaiProvider()
      .getModels(),
  openrouter: async () =>
    (await import("@earendil-works/pi-ai/providers/openrouter"))
      .openrouterProvider()
      .getModels(),
  google: async () =>
    (await import("@earendil-works/pi-ai/providers/google"))
      .googleProvider()
      .getModels(),
  xai: async () =>
    (await import("@earendil-works/pi-ai/providers/xai"))
      .xaiProvider()
      .getModels(),
  groq: async () =>
    (await import("@earendil-works/pi-ai/providers/groq"))
      .groqProvider()
      .getModels(),
  mistral: async () =>
    (await import("@earendil-works/pi-ai/providers/mistral"))
      .mistralProvider()
      .getModels(),
  deepseek: async () =>
    (await import("@earendil-works/pi-ai/providers/deepseek"))
      .deepseekProvider()
      .getModels(),
  cerebras: async () =>
    (await import("@earendil-works/pi-ai/providers/cerebras"))
      .cerebrasProvider()
      .getModels(),
  together: async () =>
    (await import("@earendil-works/pi-ai/providers/together"))
      .togetherProvider()
      .getModels(),
  moonshotai: async () =>
    (await import("@earendil-works/pi-ai/providers/moonshotai"))
      .moonshotaiProvider()
      .getModels(),
} as const satisfies Readonly<
  Record<StandaloneModelKeyProvider, () => Promise<readonly Model<Api>[]>>
>;

function byokCatalog(
  provider: StandaloneModelKeyProvider,
): Promise<readonly Model<Api>[]> {
  return piCatalogs[provider]();
}

/**
 * Pi 1.10.0's Model/getModels contract has no tool-calling flag (reasoning and
 * supportsStrictMode are not capability flags). Until it does, keep this small
 * Agent shortlist beside the existing catalog, never copy names or prices.
 * Workers AI's shortlist is verified against the provider and pinned catalog.
 * Granite failed its first execute call. The other
 * entries are the providers' tool-capable Sonnet/Luna choices:
 * https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
 * https://platform.openai.com/docs/guides/function-calling
 * OpenRouter exposes that same Luna model. Other entries remain selectable as chat only;
 * this is an admission policy for Agents, not a claim they cannot chat.
 * Replace this fallback when Pi exposes its source's tool-calling flag.
 */
const agentToolModels = {
  "cloudflare-workers-ai": workersAiToolModelIds,
  anthropic: ["claude-sonnet-4-6"],
  openai: ["gpt-6-luna", "openai/gpt-6-luna"],
  openrouter: ["openai/gpt-6-luna"],
  // Each is the provider's documented function-calling flagship; none has
  // had a Grove write/read proof yet, unlike DeepSeek above.
  google: ["gemini-2.5-pro"],
  xai: ["grok-4.3"],
  groq: ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"],
  mistral: ["mistral-large-latest", "mistral-medium-latest"],
  deepseek: ["deepseek-v4-pro", "deepseek-flash"],
  cerebras: ["gpt-oss-120b"],
  // Together lists GLM-5.3 Flash with function calling; Pi 1.10 dropped GPT OSS.
  // https://docs.together.ai/docs/changelog (August 26, 2026)
  together: ["zai-org/GLM-5.3-Flash"],
  moonshotai: ["kimi-k3"],
} as const satisfies Readonly<
  Record<StandaloneModelKeyProvider, readonly string[]>
>;

export function agentModelSupportsTools(
  model: Pick<Model<Api>, "provider" | "id">,
): boolean {
  if (!isStandaloneProvider(model.provider)) return false;
  const admitted: readonly string[] = agentToolModels[model.provider];
  return admitted.includes(model.id);
}

/** A supported model and Pi's USD prices per million tokens, without credentials. */
export type SupportedAgentModel = Readonly<{
  id: string;
  name: string;
  input: number;
  output: number;
  tools: boolean;
}>;

/** The standalone host offers connected catalogs first, once per provider. */
export async function agentModelCatalogs(
  keys: readonly StandaloneModelKeyProvider[],
) {
  const { providerOrder } = await import("@fungi.computer/shiitake/model-list");
  const connected = new Set(keys);
  const compare = providerOrder(connected);
  const providers = [...modelKeyProviderChoices].sort((a, b) =>
    compare({ id: a.id, name: a.label }, { id: b.id, name: b.label }),
  );
  const catalogs = Object.fromEntries(
    await Promise.all(
      [...connected].map(
        async (provider) =>
          [provider, await supportedAgentModels(provider)] as const,
      ),
    ),
  );
  return { providers, catalogs };
}

/** Pi's full catalog: verified tools first, then chat only; newest first in each group. */
export async function supportedAgentModels(
  provider: StandaloneModelKeyProvider,
): Promise<readonly SupportedAgentModel[]> {
  const { modelOrder } = await import("@fungi.computer/shiitake/model-list");
  const newest = modelOrder(provider);
  return (await byokCatalog(provider))
    .map((model) => ({
      id: model.id,
      name: model.name,
      input: model.cost.input,
      output: model.cost.output,
      tools: agentModelSupportsTools(model),
    }))
    .sort((a, b) => Number(b.tools) - Number(a.tools) || newest(a, b));
}

/**
 * An Agent with no saved choice runs on a model its host can reach, chosen when
 * it runs: Workers AI where a Cloudflare account answers, then the Fungi
 * gateway, then the first stored provider key's catalog default. A key added
 * later just works; one removed moves the default on. Nothing is saved, so an
 * Agent's own choice always wins.
 */
export async function resolveDefaultChoice(
  ready: Readonly<{
    workersAi: boolean;
    gateway: boolean;
    keys: readonly Readonly<{ keyId: string; provider: string }>[];
  }>,
): Promise<AgentModelChoice> {
  if (ready.workersAi) return workersAiDefaultChoice;
  if (ready.gateway)
    return {
      keySource: "ai-gateway",
      model: { providerId: "openai", modelId: "openai/gpt-6-luna" },
    };
  for (const { keyId, provider } of ready.keys) {
    if (!isStandaloneProvider(provider)) continue;
    const catalog = (await byokCatalog(provider)).filter(
      agentModelSupportsTools,
    );
    const model =
      catalog.find((entry) => "default" in entry && entry.default === true) ??
      catalog[0];
    if (model !== undefined)
      return {
        keySource: "byok",
        keyId,
        model: { providerId: provider, modelId: model.id },
      };
  }
  return workersAiDefaultChoice;
}

/** Read the maintained Pi catalog; never accept a model from a different egress. */
export async function selectAgentModel(
  choice: AgentModelChoice,
): Promise<Model<Api>> {
  const { providerId, modelId, reasoning } = choice.model;
  if (choice.keySource === "byok") {
    // Only a catalogued provider's own models.
    if (!isStandaloneProvider(providerId))
      throw new AgentModelRefused("unsupported_key_source");
    const found =
      providerId === "cloudflare-workers-ai"
        ? await admittedWorkersAiModel(modelId)
        : (await byokCatalog(providerId)).find((item) => item.id === modelId);
    if (found === undefined || (reasoning !== undefined && !found.reasoning))
      throw new AgentModelRefused("model_unavailable");
    return found;
  }
  if (
    (choice.keySource === "workers-ai" &&
      providerId !== "cloudflare-workers-ai") ||
    (choice.keySource === "ai-gateway" &&
      (providerId !== "openai" || modelId !== "openai/gpt-6-luna"))
  )
    throw new AgentModelRefused("key_source_mismatch");
  // Pi's OpenAI provider is needed only when Luna is selected, not at boot.
  const model =
    choice.keySource === "workers-ai"
      ? await admittedWorkersAiModel(modelId)
      : (await import("@earendil-works/pi-ai/providers/openai"))
          .openaiProvider()
          .getModels()
          .find((item) => item.id === "gpt-6-luna");
  if (model === undefined || (reasoning !== undefined && !model.reasoning))
    throw new AgentModelRefused("model_unavailable");
  return model;
}

/** The Agent DO is the only durable owner. Absence is a new-format default, not an old-env reader. */
export function agentModelChoice(
  storage: Readonly<{
    get<T = unknown>(key: string): Promise<T | undefined>;
    put(key: string, value: AgentModelChoice): Promise<void>;
  }>,
  admit: (choice: AgentModelChoice) => void | Promise<void>,
  fallback: () => Promise<AgentModelChoice> = () =>
    Promise.resolve(workersAiDefaultChoice),
) {
  return {
    async read(): Promise<AgentModelChoiceView> {
      const stored = await storage.get(key);
      if (stored === undefined) return fallback();
      const choice = Schema.decodeUnknownSync(agentModelChoiceSchema, {
        onExcessProperty: "error",
      })(stored);
      if (choice.keySource !== "workers-ai") return choice;
      try {
        await admittedWorkersAiModel(choice.model.modelId);
        return choice;
      } catch (cause) {
        if (
          !(cause instanceof AgentModelRefused) ||
          (cause.reason !== "model_retired" &&
            cause.reason !== "model_unavailable")
        )
          throw cause;
        return {
          ...workersAiDefaultChoice,
          retirement: {
            code: "model_retired",
            modelId: choice.model.modelId,
            reason: cause.reason === "model_retired" ? "retired" : "missing",
          },
        };
      }
    },
    async set(input: AgentModelChoice): Promise<AgentModelChoice> {
      const parsed = Schema.decodeUnknownOption(agentModelChoiceSchema, {
        onExcessProperty: "error",
      })(input);
      if (parsed._tag === "None")
        throw new AgentModelRefused("invalid_model_choice");
      const choice = parsed.value;
      // A key id belongs to byok alone, and byok cannot run without one.
      if ((choice.keySource === "byok") !== (choice.keyId !== undefined))
        throw new AgentModelRefused("invalid_model_choice");
      await selectAgentModel(choice);
      await admit(choice);
      await storage.put(key, choice);
      return choice;
    },
  };
}
