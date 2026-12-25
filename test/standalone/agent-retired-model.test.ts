import { expect, it } from "vitest";
import { z } from "zod";
import { defaultTenant } from "../../src/tenant.js";
import {
  StandaloneAgentBase,
  type AiBinding,
} from "../../src/standalone/agents.js";
import {
  agentModelChoice,
  type AgentModelChoiceView,
} from "../../src/standalone/agent-model-choice.js";

import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";

class WorkersAgent extends StandaloneAgentBase {
  protected hostFor(): never {
    return unavailable();
  }
  storedModel = "@cf/zai-org/glm-5.3";
  override readModelChoice(): Promise<AgentModelChoiceView> {
    return agentModelChoice(
      {
        get: () =>
          Promise.resolve(
            JSON.parse(
              JSON.stringify({
                keySource: "workers-ai",
                model: {
                  providerId: "cloudflare-workers-ai",
                  modelId: this.storedModel,
                },
              }),
            ),
          ),
        put: () => Promise.resolve(),
      },
      () => undefined,
    ).read();
  }
  model() {
    return this.modelSource();
  }
}

class SavedKeyAgent extends WorkersAgent {
  override policyDirectory() {
    return Promise.resolve({
      directoryName: "test-directory",
      tenantId: defaultTenant,
    });
  }
  override async readModelChoice(): Promise<AgentModelChoiceView> {
    return {
      ...(await super.readModelChoice()),
      keySource: "byok",
      keyId: "test-key",
    };
  }
}

// Supply the external AI binding or the saved key's directory. The Agent, transport, Pi adapter,
// SSE decoder and typed provider-status recorder are the production collaborators.
async function run(
  status: number,
  {
    allRetired = false,
    abort = false,
    previousModel,
    savedKey = false,
  }: {
    allRetired?: boolean;
    abort?: boolean;
    previousModel?: string;
    savedKey?: boolean;
  } = {},
) {
  const requests: string[] = [];
  const controller = new AbortController();
  const transport: NonNullable<AiBinding["fetch"]> = async (input, init) => {
    const body = z
      .object({ model: z.string() })
      .parse(await new Request(input, init).json());
    requests.push(body.model);
    if (abort) controller.abort();
    if (requests.length === 1 || allRetired)
      return Response.json(
        {
          errors: [
            {
              code: status === 410 ? 5028 : 5000,
              message: "provider-private-diagnostic",
            },
          ],
        },
        { status },
      );
    return new Response(
      'data: {"id":"proof","choices":[{"index":0,"delta":{"role":"assistant","content":"Working again"},"finish_reason":null}]}\n\ndata: {"id":"proof","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const env = Object.defineProperties(agentEnv(), {
    OYSTER_AI_GATEWAY: { value: "retirement-proof" },
    AI: { value: { fetch: transport } },
  });
  if (savedKey) {
    Object.defineProperty(env, "AGENT_DIRECTORY", {
      value: {
        getByName: () => ({
          modelKey: () =>
            Promise.resolve({ provider: "cloudflare-workers-ai" }),
          modelKeyBaseUrl: () =>
            Promise.resolve({ baseUrl: "https://provider.test/v1" }),
          sendModelKey: (_id: string, request: RequestInit) =>
            transport("https://provider.test/v1/chat/completions", request),
        }),
      },
    });
  }
  const Agent = savedKey ? SavedKeyAgent : WorkersAgent;
  const agent = new Agent(
    agentDurableObjectState(() => 0),
    env,
  );
  if (previousModel !== undefined) agent.storedModel = previousModel;
  const lease = await agent.model().acquire({
    sessionId: "retired-proof",
    preference:
      previousModel === undefined
        ? null
        : { providerId: "cloudflare-workers-ai", modelId: previousModel },
    signal: controller.signal,
  });
  try {
    if (!lease.stream) throw new Error("Missing stream");
    const stream = await lease.stream(
      lease.model,
      { messages: [{ role: "user", content: "Hello", timestamp: 1 }] },
      { maxRetries: 0 },
    );
    const events = [];
    for await (const event of stream) events.push(event);
    const result = await stream.result();
    return {
      requests,
      preference: lease.preference,
      result,
      events,
      // Without host words the shared run owner says the classified cause.
      reason: lease.failureReason?.(result) ?? result.errorMessage,
      retryable: lease.retryable(result),
    };
  } finally {
    await lease.release();
  }
}

it("falls through a retired Workers AI model to the next tool model in the same run", async () => {
  const outcome = await run(410);
  expect(outcome.requests).toEqual([
    "@cf/zai-org/glm-5.3",
    "@cf/openai/gpt-oss-120b",
  ]);
  expect(outcome.result.stopReason).toBe("stop");
  expect(outcome.result.model).toBe("@cf/openai/gpt-oss-120b");
  expect(outcome.preference).toEqual({
    providerId: "cloudflare-workers-ai",
    modelId: "@cf/openai/gpt-oss-120b",
  });
  expect(outcome.result.content).toContainEqual({
    type: "text",
    text: "Working again",
  });
  expect(outcome.events.some((event) => event.type === "error")).toBe(false);
});

it("exhausts the shortlist once and preserves a safe typed retirement failure", async () => {
  const outcome = await run(410, { allRetired: true });
  expect(outcome.requests).toHaveLength(2);
  expect(outcome.result.modelFailure).toMatchObject({
    provider: "cloudflare-workers-ai",
    cause: { code: "model_retired", status: 410 },
  });
  expect(outcome.reason).toBe(
    "This model was retired by its provider. Pick another model.",
  );
  expect(outcome.retryable).toBe(false);
  expect(JSON.stringify(outcome.result)).not.toContain(
    "provider-private-diagnostic",
  );
});

it.each([400, 401, 429, 503])(
  "never switches models for HTTP %s",
  async (status) => {
    const outcome = await run(status);
    expect(outcome.requests).toHaveLength(1);
    expect(outcome.result.stopReason).toBe("error");
  },
);

it("does not start a fallback after cancellation", async () => {
  const outcome = await run(410, { abort: true });
  expect(outcome.requests).toHaveLength(1);
});

it("refreshes a retired Session preference before acquiring the current model", async () => {
  const outcome = await run(410, { previousModel: "@cf/moonshotai/kimi-k2.6" });
  expect(outcome.requests).toEqual([
    "@cf/zai-org/glm-5.3",
    "@cf/openai/gpt-oss-120b",
  ]);
  expect(outcome.result.stopReason).toBe("stop");
});

it.each([401, 403])(
  "directs a rejected saved key to Vault on HTTP %s",
  async (status) => {
    const outcome = await run(status, { savedKey: true });
    const expected = `The model provider rejected the key for this model (${String(status)}). If you added an API key, check it in Settings → Model keys.`;
    expect(outcome.result.errorMessage).toBe(expected);
    expect(outcome.reason).toBe(expected);
    expect(outcome.result.modelFailure?.cause).toEqual({
      code: "provider_rejected",
      status,
    });
    expect(outcome.retryable).toBe(false);
    expect(outcome.requests).toHaveLength(1);
    expect(JSON.stringify(outcome)).not.toContain(
      "provider-private-diagnostic",
    );
  },
);

it.each([
  [
    401,
    "The model provider rejected the key for this model (401). If you added an API key, check it in Settings → Model keys.",
  ],
  [
    403,
    "The model provider rejected the key for this model (403). If you added an API key, check it in Settings → Model keys.",
  ],
  [
    429,
    "Today's spending limit for this Oyster is used up. It resets at 00:00 UTC.",
  ],
] as const)(
  "keeps the Workers AI cause distinct on HTTP %s",
  async (status, message) => {
    const outcome = await run(status);
    expect(outcome.result.errorMessage).toBe(message);
    expect(outcome.reason).toBe(message);
    expect(JSON.stringify(outcome)).not.toContain(
      "provider-private-diagnostic",
    );
  },
);

it("keeps a payment refusal distinct from a rejected key", async () => {
  const outcome = await run(402, { savedKey: true });
  expect(outcome.result.modelFailure?.cause).toEqual({
    code: "provider_rejected",
    status: 402,
  });
  expect(outcome.reason).not.toContain("API key");
  expect(JSON.stringify(outcome)).not.toContain("provider-private-diagnostic");
});

it("keeps retry guidance for a saved key's rate limit", async () => {
  const outcome = await run(429, { savedKey: true });
  expect(outcome.retryable).toBe(true);
  expect(outcome.result.errorMessage).toContain("rate limiting");
  expect(outcome.reason).toBe(outcome.result.errorMessage);
});
