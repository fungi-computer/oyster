import { supportedAgentModels } from "../../src/standalone/agent-model-catalog.js";
import { agentModelSupportsTools } from "../../src/standalone/agent-model-providers.js";
import { describe, expect, it } from "vitest";
import {
  agentModelChoice,
  resolveDefaultChoice,
  selectAgentModel,
} from "../../src/standalone/agent-model-choice.js";
import { workersAiToolModelIds } from "../../src/standalone/agent-model-sources.js";

import { modelKeyProviderChoices } from "../../src/standalone/model-key-providers.js";

const none = { workersAi: false, gateway: false, keys: [] } as const;

describe("resolveDefaultChoice", () => {
  it("keeps Workers AI where a Cloudflare account answers", async () => {
    const choice = await resolveDefaultChoice({
      ...none,
      workersAi: true,
      keys: [{ keyId: "k1", provider: "anthropic" }],
    });
    expect(choice.keySource).toBe("workers-ai");
  });

  it("uses the Fungi gateway before a stored key", async () => {
    const choice = await resolveDefaultChoice({
      ...none,
      gateway: true,
      keys: [{ keyId: "k1", provider: "anthropic" }],
    });
    expect(choice).toMatchObject({
      keySource: "ai-gateway",
      model: { modelId: "openai/gpt-6-luna" },
    });
  });

  it("starts on the first stored key's catalog model, so a newly added key just works", async () => {
    const choice = await resolveDefaultChoice({
      ...none,
      keys: [
        { keyId: "compatible", provider: "openai-compatible" },
        { keyId: "k2", provider: "openai" },
      ],
    });
    expect(choice).toMatchObject({
      keySource: "byok",
      keyId: "k2",
      model: { providerId: "openai" },
    });
    expect(choice.model.modelId.length).toBeGreaterThan(0);
  });

  it("uses a stored Cloudflare key in a local trial and accepts its catalog choice", async () => {
    const choice = await resolveDefaultChoice({
      ...none,
      keys: [{ keyId: "cf", provider: "cloudflare-workers-ai" }],
    });
    expect(choice).toMatchObject({
      keySource: "byok",
      keyId: "cf",
      model: { providerId: "cloudflare-workers-ai" },
    });
    const saved: unknown[] = [];
    await agentModelChoice(
      {
        get: () => Promise.resolve(undefined),
        put: (_key, value) => {
          saved.push(value);
          return Promise.resolve();
        },
      },
      () => undefined,
    ).set(choice);
    expect(saved).toEqual([choice]);
  });

  it("falls back to the unreachable Workers AI default with nothing connected", async () => {
    expect((await resolveDefaultChoice(none)).keySource).toBe("workers-ai");
  });
});

describe("agentModelChoice default", () => {
  const empty = {
    get: () => Promise.resolve(undefined),
    put: () => Promise.resolve(),
  };
  it("resolves when read, and a saved choice always wins", async () => {
    const saved = {
      keySource: "workers-ai",
      model: {
        providerId: "cloudflare-workers-ai",
        modelId: "@cf/zai-org/glm-5.3",
      },
    } as const;
    const resolved = await agentModelChoice(
      empty,
      () => undefined,
      () =>
        resolveDefaultChoice({
          ...none,
          keys: [{ keyId: "k", provider: "anthropic" }],
        }),
    ).read();
    expect(resolved).toMatchObject({ keySource: "byok", keyId: "k" });
    const kept = await agentModelChoice(
      {
        ...empty,
        // The stored value arrives as JSON, the way the Durable Object returns it.
        get: () => Promise.resolve(JSON.parse(JSON.stringify(saved))),
      },
      () => undefined,
      () => resolveDefaultChoice({ ...none, gateway: true }),
    ).read();
    expect(kept).toEqual(saved);
  });
});

it("offers the full catalog with tool models first and newest releases first within each group", async () => {
  const models = await supportedAgentModels("cloudflare-workers-ai");
  expect(models.length).toBeGreaterThan(0);
  const first = models[0];
  if (first === undefined) throw new Error("No Cloudflare models");
  expect(models.slice(0, 3).map(({ id }) => id)).toEqual([
    "@cf/zai-org/glm-5.3",
    "@cf/openai/gpt-oss-120b",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
  ]);
  const selected = await selectAgentModel({
    keySource: "byok",
    keyId: "fixture",
    model: { providerId: "cloudflare-workers-ai", modelId: first.id },
  });
  expect(first).toEqual({
    id: selected.id,
    name: selected.name,
    input: selected.cost.input,
    output: selected.cost.output,
    tools: agentModelSupportsTools(selected),
  });
});

it("keeps Granite available as chat only, never as an Agent default", async () => {
  const models = await supportedAgentModels("cloudflare-workers-ai");
  expect(
    models.find((model) => model.id === "@cf/ibm-granite/granite-4.0-h-micro"),
  ).toMatchObject({ tools: false });
  const firstChat = models.findIndex((model) => !model.tools);
  expect(firstChat).toBeGreaterThan(0);
  expect(models.slice(firstChat).every((model) => !model.tools)).toBe(true);
  expect(models[0]?.tools).toBe(true);
  const choice = await resolveDefaultChoice({
    ...none,
    keys: [{ keyId: "cf", provider: "cloudflare-workers-ai" }],
  });
  expect(models.find((model) => model.id === choice.model.modelId)?.tools).toBe(
    true,
  );
});

it("gives every connectable provider a Pi catalog with at least one Agent tools model", async () => {
  expect(modelKeyProviderChoices.map((choice) => choice.id)).toEqual(
    expect.arrayContaining(["google", "xai", "groq", "mistral", "deepseek"]),
  );
  for (const { id } of modelKeyProviderChoices) {
    const models = await supportedAgentModels(id);
    const tools = models.find((model) => model.tools);
    if (tools === undefined) throw new Error(`${id} has no tools model`);
    const choice = await resolveDefaultChoice({
      ...none,
      keys: [{ keyId: "k", provider: id }],
    });
    expect(choice).toMatchObject({ keyId: "k", model: { providerId: id } });
    await selectAgentModel({
      keySource: "byok",
      keyId: "k",
      model: { providerId: id, modelId: tools.id },
    });
  }
});

it("defaults to the current tool model and admits both verified Workers AI replacements", async () => {
  const choice = await resolveDefaultChoice({ ...none, workersAi: true });
  expect(choice.model.modelId).toBe("@cf/zai-org/glm-5.3");
  const tools = (await supportedAgentModels("cloudflare-workers-ai")).filter(
    (model) => model.tools,
  );
  expect(tools.map((model) => model.id).sort()).toEqual([
    "@cf/openai/gpt-oss-120b",
    "@cf/zai-org/glm-5.3",
  ]);
});

it("refreshes a saved Workers AI model outside the tool shortlist", async () => {
  const choice = await agentModelChoice(
    {
      get: () =>
        Promise.resolve(
          JSON.parse(
            JSON.stringify({
              keySource: "workers-ai",
              model: {
                providerId: "cloudflare-workers-ai",
                modelId: "@cf/moonshotai/kimi-k2.6",
              },
            }),
          ),
        ),
      put: () => Promise.resolve(),
    },
    () => undefined,
  ).read();
  expect(choice.model.modelId).toBe("@cf/zai-org/glm-5.3");
});

// CI guard: compare every policy entry with the actual pinned Pi provider, not
// with the filtered UI catalog (which would silently drop a missing id).
it("every allowlisted Workers AI model exists in the pinned Pi catalog", async () => {
  const { cloudflareWorkersAIProvider } =
    await import("@earendil-works/pi-ai/providers/cloudflare-workers-ai");
  const catalog = cloudflareWorkersAIProvider().getModels();
  for (const id of workersAiToolModelIds)
    expect(
      catalog.find((model) => model.id === id),
      id,
    ).toBeDefined();
});

it("preserves every admitted Workers AI choice outside the default shortlist", async () => {
  const saved = {
    keySource: "workers-ai",
    model: {
      providerId: "cloudflare-workers-ai",
      modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    },
  } as const;
  const owner = agentModelChoice(
    {
      get: () => Promise.resolve(JSON.parse(JSON.stringify(saved))),
      put: () => Promise.resolve(),
    },
    () => undefined,
  );
  expect(await owner.read()).toEqual(saved);
});
it.each(["@cf/moonshotai/kimi-k2.6", "@cf/missing/catalog-model"])(
  "explains replacement of an unadmitted stored model %s",
  async (modelId) => {
    const owner = agentModelChoice(
      {
        get: () =>
          Promise.resolve(
            JSON.parse(
              JSON.stringify({
                keySource: "workers-ai",
                model: { providerId: "cloudflare-workers-ai", modelId },
              }),
            ),
          ),
        put: () => Promise.resolve(),
      },
      () => undefined,
    );
    expect(await owner.read()).toMatchObject({
      model: { modelId: "@cf/zai-org/glm-5.3" },
      retirement: { code: "model_retired", modelId },
    });
  },
);
it("refuses a provider-retired model even while it remains in Pi's catalog", async () => {
  await expect(
    selectAgentModel({
      keySource: "workers-ai",
      model: {
        providerId: "cloudflare-workers-ai",
        modelId: "@cf/moonshotai/kimi-k2.6",
      },
    }),
  ).rejects.toMatchObject({ reason: "model_retired" });
});
