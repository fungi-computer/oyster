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
  appsFork: false,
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
class Tab extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  show(visibilityState: DocumentVisibilityState) {
    this.visibilityState = visibilityState;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}
const running = Schema.decodeUnknownSync(oysterAppConfigSchema)({
  ...next,
  releaseId: current.releaseId,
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
  watchShellRelease(current, read, available, controller.signal, new Tab());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(available).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(available).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(current.releaseId).toBe("rel_running");
  controller.abort();
});
it("does not offer an update for a changed identity or after the page stops", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue({ ...next, appId: "app_other" });
  const available = vi.fn();
  const controller = new AbortController();
  watchShellRelease(current, read, available, controller.signal, new Tab());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(available).not.toHaveBeenCalled();
  controller.abort();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(read).toHaveBeenCalledOnce();
});
it("asks once a minute in view, nothing while hidden, and once on return", async () => {
  vi.useFakeTimers();
  const tab = new Tab();
  const read = vi.fn().mockResolvedValue(running);
  const controller = new AbortController();
  watchShellRelease(current, read, vi.fn(), controller.signal, tab);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(read).toHaveBeenCalledTimes(60);
  tab.show("hidden");
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(read).toHaveBeenCalledTimes(60);
  tab.show("visible");
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(61);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(62);
  controller.abort();
  tab.show("visible");
  await vi.advanceTimersByTimeAsync(180_000);
  expect(read).toHaveBeenCalledTimes(62);
});
it("does not start asking again when the tab is hidden during a check", async () => {
  vi.useFakeTimers();
  const tab = new Tab();
  let answer: ((config: typeof running) => void) | undefined;
  const read = vi.fn(
    () =>
      new Promise<typeof running>((resolve) => {
        answer = resolve;
      }),
  );
  const controller = new AbortController();
  watchShellRelease(current, read, vi.fn(), controller.signal, tab);
  await vi.advanceTimersByTimeAsync(60_000);
  tab.show("hidden");
  answer?.(running);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(read).toHaveBeenCalledOnce();
  controller.abort();
});
