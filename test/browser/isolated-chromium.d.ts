/** The maintained proof helper is JavaScript; this states the part these tests use. */
declare module "*/tooling/proof-runner/isolated-chromium.mjs" {
  import type { Browser, chromium, LaunchOptions } from "playwright";

  export function launchIsolatedChromium(
    browserType: typeof chromium,
    ports: readonly number[],
    options?: LaunchOptions & { exposePorts?: readonly number[] },
  ): Promise<Browser>;
}
