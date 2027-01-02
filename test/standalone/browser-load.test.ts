import { beforeEach, describe, expect, it } from "vitest";
import type { BrowserBinding } from "../../src/browser/index.js";
import { loadLazily } from "../../src/lazy-import.js";
import {
  standaloneBrowserLiveView,
  standaloneBrowserSource,
} from "../../src/standalone/browser.js";

const load = { count: 0, fail: false };
const loadBrowser = () => {
  load.count += 1;
  return loadLazily(
    () =>
      load.fail
        ? Promise.reject(new Error("missing chunk"))
        : import("../../src/browser/index.js"),
    "Oyster's cloud browser",
  );
};

const binding: BrowserBinding = {
  fetch: () => Promise.resolve(new Response(null, { status: 503 })),
};
const identity = () => ({ teamId: "https://oyster.test", agentId: "agent" });
const ask = (part: string, method = "GET") =>
  standaloneBrowserLiveView(
    binding,
    identity,
    loadBrowser,
  )(new Request(`https://oyster.test/cloud-browser/lease/${part}`, { method }));
const failure = {
  code: "module_load_failed",
  message: "Oyster's cloud browser failed to load",
};

beforeEach(() => {
  load.count = 0;
  load.fail = false;
});

describe("the standalone browser loads on first use", () => {
  it.each([
    ["other", "GET"],
    ["view", "POST"],
    ["input", "GET"],
  ])("answers %s %s with 404 and loads nothing", async (part, method) => {
    const response = await ask(part, method);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no_browser" });
    expect(load.count).toBe(0);
  });

  it("recovers after a failed load and checks the requested lease", async () => {
    load.fail = true;
    await expect(ask("view")).rejects.toMatchObject(failure);
    load.fail = false;
    expect((await ask("view")).status).toBe(404);
    expect(load.count).toBe(2);
  });

  it("names a failed load and offers the tools on the next acquisition", async () => {
    const source = standaloneBrowserSource(
      binding,
      identity,
      () => Promise.reject(new Error("No save in this test")),
      () => undefined,
      loadBrowser,
    );
    const context = {
      signal: new AbortController().signal,
      invalidate: () => {
        throw new Error("This fixed browser source must not invalidate");
      },
      session: { sessionId: "session" },
    };
    load.fail = true;
    await expect(source.acquire(context)).rejects.toMatchObject(failure);
    load.fail = false;
    const acquired = await source.acquire(context);
    expect(acquired.snapshot.modules).toHaveLength(1);
    await acquired.release();
  });
});
