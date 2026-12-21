import type { Api, Model } from "@earendil-works/pi-ai";
import {
  isStandaloneModelKeyProvider as isStandaloneProvider,
  modelKeyProviderChoices,
  type StandaloneModelKeyProvider,
} from "./model-key-providers.js";
import {
  gatewayDefaultChoice,
  retiredWorkersAiModels,
  workersAiToolModelIds,
} from "./agent-model-sources.js";
import {
  byokCatalog,
  agentModelSupportsTools,
} from "./agent-model-providers.js";
import {
  selectAgentModel,
  type AgentModelChoice,
  type AgentModelReadiness,
} from "./agent-model-choice.js";

/** One row per Pi model; the configured gateway wins over a key for that model. */
export async function availableAgentModels(ready: AgentModelReadiness) {
  const entries = new Map<
    string,
    Readonly<{ choice: AgentModelChoice; model: Model<Api> }>
  >();
  const add = (choice: AgentModelChoice, model: Model<Api>) => {
    const id = JSON.stringify([model.provider, model.id]);
    if (!entries.has(id)) entries.set(id, { choice, model });
  };
  if (ready.gateway)
    add(gatewayDefaultChoice, await selectAgentModel(gatewayDefaultChoice));
  if (ready.workersAi)
    for (const id of workersAiToolModelIds) {
      const choice: AgentModelChoice = {
        keySource: "workers-ai",
        model: { providerId: "cloudflare-workers-ai", modelId: id },
      };
      add(choice, await selectAgentModel(choice));
    }
  for (const { keyId, provider } of ready.keys) {
    if (!isStandaloneProvider(provider)) continue;
    for (const model of await byokCatalog(provider)) {
      // The Agent runtime refuses chat-only models before inference. Settings
      // retains the full catalog, with its existing Tools/Other groups.
      if (
        provider !== "cloudflare-workers-ai" &&
        !agentModelSupportsTools(model)
      )
        continue;
      if (
        provider === "cloudflare-workers-ai" &&
        retiredWorkersAiModels.has(model.id)
      )
        continue;
      add(
        {
          keySource: "byok",
          keyId,
          model: { providerId: provider, modelId: model.id },
        },
        model,
      );
    }
  }
  return [...entries.values()];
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
