import { afterEach, expect, it, vi } from "vitest";
import { watchShellRelease } from "../../src/page/shell-release.js";
import { oysterAppConfigSchema } from "../../src/page-config.js";
import * as Schema from "effect/Schema";

const current = {
  installationId: "tourtois",
  appId: "app_tourtois",
  releaseId: "rel_running",
};
const next = Schema.decodeUnknownSync(oysterAppConfigSchema)({
  ...current,
  releaseId: "rel_next",
  workbench: true,
  shellModuleUrl: "/shell-next.js",
  storage: true,
  appsOpen: false,
  computerId: null,
  authorityVersion: 2,
  commands: [],
  icon: null,
  roles: ["shell"],
  uiUrl: "/ui/",
  backendUrl: "/backend",
  methodsUrl: "/methods",
  capabilities: [],
});
afterEach(() => vi.useRealTimers());
it("offers an admitted new shell once and leaves the running Release in place", async () => {
  vi.useFakeTimers();
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(next);
  const available = vi.fn();
  const controller = new AbortController();
  watchShellRelease(current, read, available, controller.signal);
  await vi.advanceTimersByTimeAsync(15000);
  expect(available).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15000);
  expect(available).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(current.releaseId).toBe("rel_running");
  controller.abort();
});
it("does not offer an update for a changed identity or after the page stops", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue({ ...next, appId: "app_other" });
  const available = vi.fn();
  const controller = new AbortController();
  watchShellRelease(current, read, available, controller.signal);
  await vi.advanceTimersByTimeAsync(15000);
  expect(available).not.toHaveBeenCalled();
  controller.abort();
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledOnce();
});
