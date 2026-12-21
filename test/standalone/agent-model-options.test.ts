import { availableAgentModels } from "../../src/standalone/agent-model-catalog.js";
import { agentModelSupportsTools } from "../../src/standalone/agent-model-providers.js";
import { modelKeyProviderChoices } from "../../src/standalone/model-key-providers.js";
import { expect, it } from "vitest";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import { defaultTenant } from "../../src/tenant.js";
import { resolveDefaultChoice } from "../../src/standalone/agent-model-choice.js";
import { workersAiDefaultChoice } from "../../src/standalone/agent-model-sources.js";
import { agentModelListSchema } from "@fungi.computer/shiitake/model-list";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";

class MenuAgent extends StandaloneAgentBase {
  protected hostFor(): never {
    return unavailable();
  }
  override policyDirectory() {
    return Promise.resolve({
      directoryName: "menu-test",
      tenantId: defaultTenant,
    });
  }
  override readModelChoice() {
    return Promise.resolve(workersAiDefaultChoice);
  }
  model() {
    return this.modelSource();
  }
}

const workers = ["@cf/zai-org/glm-5.3", "@cf/openai/gpt-oss-120b"];
for (const workersAi of [false, true])
  for (const gateway of [false, true])
    for (const byok of [false, true]) {
      it(`offers all runnable models: workers=${String(workersAi)} gateway=${String(gateway)} byok=${String(byok)}`, async () => {
        const env = Object.defineProperties(agentEnv(), {
          AI: { value: workersAi ? { fetch: unavailable } : undefined },
          AI_GATEWAY_ACCOUNT_ID: {
            value: workersAi || gateway ? "menu-proof-account" : undefined,
          },
          AI_GATEWAY_ID: { value: gateway ? "menu-proof-gateway" : undefined },
          AI_GATEWAY_AUTH_TOKEN: {
            value: gateway ? "menu-proof-token" : undefined,
          },
          AGENT_DIRECTORY: {
            value: {
              getByName: () => ({
                has: () => Promise.resolve(true),
                listModelKeys: () =>
                  Promise.resolve(
                    byok ? [{ keyId: "menu-key", provider: "openai" }] : [],
                  ),
              }),
            },
          },
        });
        const agent = new MenuAgent(
          agentDurableObjectState(() => 0),
          env,
        );
        const response = await agent.fetch(
          new Request("https://agent.test/models"),
        );
        expect(response.status).toBe(200);
        const models = agentModelListSchema.parse(await response.json());
        expect(
          models
            .filter((m) => m.providerId === "cloudflare-workers-ai")
            .map((m) => m.id)
            .sort(),
        ).toEqual(workersAi ? [...workers].sort() : []);
        expect(models.some((m) => m.id === "openai/gpt-6-luna")).toBe(gateway);
        const luna = models.filter(
          (model) => model.upstream === "openai/gpt-6-luna",
        );
        expect(luna).toHaveLength(gateway || byok ? 1 : 0);
        if (gateway || byok) expect(luna[0]?.name).toBe("GPT-6 Luna");
        expect(models.some((m) => m.id === "gpt-6-luna")).toBe(
          byok && !gateway,
        );
        if (!workersAi && !gateway && !byok) expect(models).toEqual([]);
        expect(new Set(models.map((m) => `${m.providerId}/${m.id}`)).size).toBe(
          models.length,
        );
      });
    }

it("defaults to gateway Luna when both hosted sources are ready", async () => {
  expect(
    await resolveDefaultChoice({ workersAi: true, gateway: true, keys: [] }),
  ).toMatchObject({
    keySource: "ai-gateway",
    model: { modelId: "openai/gpt-6-luna" },
  });
});

it("selects a discovered Session model across sources without replacing the Agent default", async () => {
  let removed = false;
  let gatewayReady = true;
  const env = Object.defineProperties(agentEnv(), {
    AI: { value: { fetch: unavailable } },
    AI_GATEWAY_ACCOUNT_ID: { value: "menu-proof-account" },
    AI_GATEWAY_ID: { value: "menu-proof-gateway" },
    AI_GATEWAY_AUTH_TOKEN: {
      get: () => (gatewayReady ? "menu-proof-token" : undefined),
    },
    AGENT_DIRECTORY: {
      value: {
        getByName: () => ({
          has: () => Promise.resolve(true),
          listModelKeys: () =>
            Promise.resolve([
              { keyId: "menu-key", provider: "openai" },
              { keyId: "duplicate", provider: "openai" },
            ]),
          modelKey: () =>
            Promise.resolve(removed ? null : { provider: "openai" }),
          modelKeyBaseUrl: () =>
            Promise.resolve({ baseUrl: "https://provider.test/v1" }),
        }),
      },
    },
  });
  const agent = new MenuAgent(
    agentDurableObjectState(() => 0),
    env,
  );
  const input = {
    sessionId: "menu-selection",
    signal: new AbortController().signal,
  };
  const models = agentModelListSchema.parse(
    await (await agent.fetch(new Request("https://agent.test/models"))).json(),
  );
  expect(new Set(models.map((m) => `${m.providerId}/${m.id}`)).size).toBe(
    models.length,
  );
  for (const preference of [
    { providerId: "cloudflare-workers-ai", modelId: "@cf/openai/gpt-oss-120b" },
    { providerId: "openai", modelId: "openai/gpt-6-luna" },
    { providerId: "openai", modelId: "gpt-6-luna" },
  ]) {
    const lease = await agent.model().acquire({ ...input, preference });
    expect(lease.model.id).toBe(
      preference.providerId === "openai"
        ? "openai/gpt-6-luna"
        : preference.modelId,
    );
    await lease.release();
    expect(await agent.readModelChoice()).toEqual(workersAiDefaultChoice);
  }
  await expect(
    agent.model().acquire({
      ...input,
      preference: { providerId: "openai", modelId: "not-offered" },
    }),
  ).rejects.toMatchObject({ reason: "model_unavailable" });
  removed = true;
  // Removing BYOK custody does not affect the configured gateway route.
  const gatewayLease = await agent.model().acquire({
    ...input,
    preference: { providerId: "openai", modelId: "gpt-6-luna" },
  });
  expect(gatewayLease.model.id).toBe("openai/gpt-6-luna");
  await gatewayLease.release();
  gatewayReady = false;
  await expect(
    agent.model().acquire({
      ...input,
      preference: { providerId: "openai", modelId: "gpt-6-luna" },
    }),
  ).rejects.toMatchObject({ reason: "key_removed" });
});

it("every connected provider catalog fits the Agent discovery protocol", async () => {
  const entries = await availableAgentModels({
    workersAi: true,
    gateway: true,
    keys: modelKeyProviderChoices.map(({ id }) => ({
      keyId: `key-${id}`,
      provider: id,
    })),
  });
  expect(() =>
    agentModelListSchema.parse(
      entries.map(({ choice, model }) => ({
        providerId: choice.model.providerId,
        providerName: model.provider,
        id: choice.model.modelId,
        name: model.name,
        reasoning: [],
      })),
    ),
  ).not.toThrow();
});

it("offers runnable BYOK Agent models using the existing tool admission policy", async () => {
  const entries = await availableAgentModels({
    workersAi: false,
    gateway: false,
    keys: [{ keyId: "openai-proof", provider: "openai" }],
  });
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.every(({ model }) => agentModelSupportsTools(model))).toBe(
    true,
  );
});

it("uses one Luna row and its runnable route with duplicate OpenAI keys", async () => {
  for (const gateway of [false, true]) {
    const entries = await availableAgentModels({
      workersAi: false,
      gateway,
      keys: [
        { keyId: "first", provider: "openai" },
        { keyId: "second", provider: "openai" },
      ],
    });
    const luna = entries.filter(
      ({ model }) => model.provider === "openai" && model.id === "gpt-6-luna",
    );
    expect(luna).toHaveLength(1);
    expect(luna[0]?.choice).toMatchObject(
      gateway
        ? { keySource: "ai-gateway" }
        : { keySource: "byok", keyId: "first" },
    );
  }
});
