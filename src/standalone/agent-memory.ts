import type { CloudflareShiitakeOptions } from "@fungi.computer/shiitake/cloudflare";

/**
 * The memory an Oyster Agent runs in. `oyster try` alone names itself: it runs
 * the Worker on this machine, where no isolate limit applies. A deploy to a
 * Cloudflare account or to celld runs in an isolate.
 */
export function agentMemory(
  env: Readonly<{ OYSTER_COMPUTER_BACKEND?: "local" }>,
): NonNullable<CloudflareShiitakeOptions["memory"]> {
  return env.OYSTER_COMPUTER_BACKEND === "local" ? "machine" : "isolate";
}
