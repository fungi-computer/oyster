import { expect, it, vi } from "vitest";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import type { AgentModelChoice } from "../../src/standalone/agent-model-choice.js";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";

class SavedGraniteAgent extends StandaloneAgentBase {
  protected hostFor(): never {
    return unavailable();
  }
  override readModelChoice(): Promise<AgentModelChoice> {
    return Promise.resolve({
      keySource: "workers-ai",
      model: {
        providerId: "cloudflare-workers-ai",
        modelId: "@cf/ibm-granite/granite-4.0-h-micro",
      },
    });
  }
  model() {
    return this.modelSource();
  }
}

/** One refused turn on the saved model, as its lease answers it. */
async function refusedTurn(
  body: Readonly<{ error?: Readonly<{ code: string; type: string }> }>,
) {
  const sent = vi.fn(() =>
    Promise.resolve(Response.json(body, { status: 400 })),
  );
  const env = Object.defineProperty(agentEnv(), "AI", {
    value: { fetch: sent },
  });
  const agent = new SavedGraniteAgent(
    agentDurableObjectState(() => 0),
    env,
  );
  const lease = await agent.model().acquire({
    sessionId: "session-tool-model",
    preference: null,
    signal: new AbortController().signal,
  });
  try {
    if (lease.stream === undefined) throw new Error("Missing model stream");
    const stream = await lease.stream(lease.model, {
      messages: [
        {
          role: "user",
          content: "Create a file and read it back",
          timestamp: 1,
        },
      ],
    });
    const result = await stream.result();
    expect(sent).toHaveBeenCalledOnce();
    return {
      result,
      model: lease.model.id,
      reason: lease.failureReason?.(result),
      retryable: lease.retryable(result),
    };
  } finally {
    await lease.release();
  }
}

it("keeps an admitted Workers AI choice outside the default shortlist and lets its provider answer", async () => {
  const { result, model, reason, retryable } = await refusedTurn({});
  expect(model).toBe("@cf/ibm-granite/granite-4.0-h-micro");
  expect(result.stopReason).toBe("error");
  expect(reason).toBeUndefined();
  expect(result.errorMessage).toBe(
    "The model provider rejected the request (400).",
  );
  expect(retryable).toBe(false);
  expect(result.content).toEqual([]);
  expect(result.modelFailure).toEqual({
    provider: "cloudflare-workers-ai",
    cause: { code: "provider_rejected", status: 400 },
  });
});

it("tells the shared run that the provider refused a picture", async () => {
  const { result } = await refusedTurn({
    error: { code: "image_parse_error", type: "invalid_request_error" },
  });
  expect(result.modelFailure?.cause).toEqual({
    code: "provider_rejected",
    status: 400,
    picture: true,
  });
});
