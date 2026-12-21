import standalone, {
  StandaloneAgent as NativeAgent,
  AgentDirectory as NativeAgentDirectory,
  type StandaloneEnv,
} from "../../src/standalone/worker.js";
import { AgentModelRefused } from "../../src/standalone/agent-model-choice.js";
import { standaloneAgents } from "../../src/standalone/agents.js";
import { standaloneTenancy } from "../../src/standalone/tenancy.js";
import { oysterPrincipalIsOwner } from "../../src/authorization.js";
import { modelKeyBaseUrl } from "@fungi.computer/veil/model-keys";

export * from "../../src/standalone/worker.js";

/**
 * Catalog admission needs a validated key record and the key's provider base,
 * never a live provider secret.
 */
export class AgentDirectory extends NativeAgentDirectory {
  override async listModelKeys(): ReturnType<
    NativeAgentDirectory["listModelKeys"]
  > {
    return [
      ...(await super.listModelKeys()),
      {
        keyId: "model-proof-openai",
        provider: "openai",
        label: "Proof key",
        createdAt: 1,
        validatedAt: 1,
      },
    ];
  }

  override modelKey(
    keyId: string,
  ): ReturnType<NativeAgentDirectory["modelKey"]> {
    return keyId === "model-proof-openai"
      ? Promise.resolve({
          keyId,
          provider: "openai",
          label: "Proof key",
          createdAt: 1,
          validatedAt: 1,
        })
      : super.modelKey(keyId);
  }

  override modelKeyBaseUrl(
    keyId: string,
  ): ReturnType<NativeAgentDirectory["modelKeyBaseUrl"]> {
    return keyId === "model-proof-openai"
      ? Promise.resolve({ baseUrl: modelKeyBaseUrl("openai") })
      : super.modelKeyBaseUrl(keyId);
  }
}

/** The real Agent with a proof-only read of its acquired model door. */
export class StandaloneAgent extends NativeAgent {
  async probeModel() {
    const source = this.modelSource();
    try {
      const lease = await source.acquire({
        sessionId: "model-proof",
        preference: null,
        signal: new AbortController().signal,
      });
      try {
        return {
          choice: await this.readModelChoice(),
          provider: lease.model.provider,
          model: lease.model.id,
          preference: lease.preference,
        };
      } finally {
        await lease.release();
      }
    } catch (error) {
      if (error instanceof AgentModelRefused) return { error: error.reason };
      throw error;
    }
  }
}

export default {
  async fetch(
    request: Parameters<typeof standalone.fetch>[0],
    env: StandaloneEnv & {
      MODEL_PROOF: DurableObjectNamespace<StandaloneAgent>;
    },
    context: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/model-proof-create") {
      const canonical = new Request(
        "https://oyster.test/model-proof-create",
        request,
      );
      const authenticated = await (
        await standaloneTenancy(env)
      ).oyster.resolve(canonical);
      if (authenticated === null)
        return new Response("Unauthorized", { status: 401 });
      const admission = await authenticated.auth.authenticate(canonical);
      if (
        admission.kind !== "admitted" ||
        !oysterPrincipalIsOwner(admission.principal)
      )
        return new Response("Forbidden", { status: 403 });
      const name = url.searchParams.get("name");
      if (name !== "First" && name !== "Second")
        return new Response("Invalid proof Agent", { status: 400 });
      return Response.json(
        await standaloneAgents(env).create(
          name,
          `model-choice-${name.toLowerCase()}`,
          admission.principal,
          "owner-direct",
        ),
      );
    }
    if (url.pathname.startsWith("/model-proof/")) {
      if (
        request.headers.get("Authorization") !==
        `Bearer ${env.OYSTER_OWNER_KEY}`
      )
        return new Response("Forbidden", { status: 403 });
      const id = url.pathname.slice("/model-proof/".length);
      const result = await env.MODEL_PROOF.getByName(id).probeModel();
      return Response.json(result, { status: "error" in result ? 409 : 200 });
    }
    if (url.pathname.startsWith("/model-proof-models/")) {
      if (
        request.headers.get("Authorization") !==
        `Bearer ${env.OYSTER_OWNER_KEY}`
      )
        return new Response("Forbidden", { status: 403 });
      const id = url.pathname.slice("/model-proof-models/".length);
      return env.MODEL_PROOF.getByName(id).fetch(
        new Request("https://agent.invalid/models"),
      );
    }
    return standalone.fetch(request, env, context);
  },
};
