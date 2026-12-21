import type { Api, Model } from "@earendil-works/pi-ai";
import {
  isStandaloneModelKeyProvider as isStandaloneProvider,
  type StandaloneModelKeyProvider,
} from "./model-key-providers.js";
import { workersAiToolModelIds } from "./agent-model-sources.js";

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

export function byokCatalog(
  provider: StandaloneModelKeyProvider,
): Promise<readonly Model<Api>[]> {
  return piCatalogs[provider]();
}
