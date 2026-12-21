/** Ordered Workers AI tool shortlist, verified live on 2026-12-16. Pi owns model metadata. */
export const workersAiToolModelIds = [
  "@cf/zai-org/glm-5.3",
  "@cf/openai/gpt-oss-120b",
] as const;

/** Host default exposed to the shell; the UI never supplies a model id of its own. */
export const workersAiDefaultChoice = {
  keySource: "workers-ai",
  model: {
    providerId: "cloudflare-workers-ai",
    modelId: workersAiToolModelIds[0],
  },
} as const;

/** The host's gateway route for Luna, without credentials. */
export const gatewayDefaultChoice = {
  keySource: "ai-gateway",
  model: { providerId: "openai", modelId: "openai/gpt-6-luna" },
} as const;

// Provider-confirmed HTTP 410 / 5028 retirements. Catalog presence alone is not admission.
export const retiredWorkersAiModels: ReadonlySet<string> = new Set([
  "@cf/moonshotai/kimi-k2.6",
  "@cf/deepseek-ai/deepseek-v4-flash-0731",
]);
