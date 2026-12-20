import { afterEach, expect, it, vi } from "vitest";
import { watchDesktopInstallation } from "../../src/page/desktop-installation.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits through preparation and re-enters when it settles", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        apps: [],
        roles: {},
        installing: [
          {
            installationId: "tourtois",
            displayName: "Tourtois",
            state: "installing",
          },
        ],
      }),
    )
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ apps: [], roles: {} }));
  vi.stubGlobal("fetch", fetch);
  const enter = vi.fn();
  const stop = watchDesktopInstallation("tourtois", enter, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(enter).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(enter).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(enter).toHaveBeenCalledOnce();
  stop();
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not navigate after the page stops while a read is in flight", async () => {
  const resolvers: ((response: Response) => void)[] = [];
  const pending = new Promise<Response>((resolve) => {
    resolvers.push(resolve);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => pending),
  );
  const enter = vi.fn();
  const stop = watchDesktopInstallation("tourtois", enter, vi.fn());
  stop();
  const resolve = resolvers[0];
  if (!resolve) throw new Error("Missing pending request");
  resolve(Response.json({ apps: [], roles: {} }));
  await pending;
  await Promise.resolve();
  expect(enter).not.toHaveBeenCalled();
});

it("backs off unavailable reads and stops with a retryable failure", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const enter = vi.fn();
  const failed = vi.fn();
  const stop = watchDesktopInstallation("tourtois", enter, failed);
  await vi.advanceTimersByTimeAsync(4000);
  expect(fetch.mock.calls.length).toBeLessThanOrEqual(3);
  await vi.advanceTimersByTimeAsync(300000);
  expect(failed).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledWith(
    "We couldn't check your desktop. Please try again.",
  );
  expect(enter).not.toHaveBeenCalled();
  const reads = fetch.mock.calls.length;
  expect(reads).toBeLessThanOrEqual(20);
  await vi.advanceTimersByTimeAsync(300000);
  expect(fetch).toHaveBeenCalledTimes(reads);
  stop();
});

it.each(["failed", "needs-runtime"])(
  "does not reopen a desktop whose installation reports %s",
  async (state) => {
    vi.useFakeTimers();
    const fetch = vi.fn(() =>
      Promise.resolve(
        Response.json({
          apps: [],
          roles: {},
          installing: [
            {
              installationId: "tourtois",
              displayName: "Tourtois",
              state,
            },
          ],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const enter = vi.fn();
    const failed = vi.fn();
    const stop = watchDesktopInstallation("tourtois", enter, failed);
    await vi.advanceTimersByTimeAsync(300000);
    expect(failed).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledWith(
      "Your desktop could not be prepared. Please try again.",
    );
    expect(enter).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    stop();
  },
);

it("stops a desktop that never finishes preparing", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        Response.json({
          apps: [],
          roles: {},
          installing: [
            {
              installationId: "tourtois",
              displayName: "Tourtois",
              state: "installing",
            },
          ],
        }),
      ),
    ),
  );
  const enter = vi.fn();
  const failed = vi.fn();
  const stop = watchDesktopInstallation("tourtois", enter, failed);
  await vi.advanceTimersByTimeAsync(300000);
  expect(failed).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledWith(
    "Your desktop is taking longer than expected. Please try again.",
  );
  expect(enter).not.toHaveBeenCalled();
  stop();
});
