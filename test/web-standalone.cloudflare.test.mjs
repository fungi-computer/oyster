/* global AbortController, Request, Response */
import { Mycelium } from "@fungi.computer/mycelium";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { standaloneWebSource } from "../src/standalone/web.ts";

const session = { sessionId: "session-one" };
const configuredEnv = {
  PARALLEL_API_KEY: "parallel-secret-key",
  AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  AI_GATEWAY_ID: "oyster-fixture",
  AI_GATEWAY_AUTH_TOKEN: "gateway-fixture-token",
};

/** Run `body(web)` against the real registered `web` module of a standalone host. */
async function withWeb(env, body) {
  const acquired = await standaloneWebSource(env).acquire({
    signal: new AbortController().signal,
    invalidate: () => undefined,
    session,
  });
  try {
    const runtime = await Mycelium.make({
      modules: acquired.snapshot.modules,
      session,
      sandbox: directSandbox(async (bindings) => {
        if (bindings.web === undefined)
          throw new Error("Expected the registered web module");
        return await body(bindings.web);
      }),
    });
    try {
      const lease = await runtime.acquire();
      try {
        const listing = lease.catalog.list({ namespace: "web", limit: 50 });
        const prepared = await Effect.runPromise(
          lease.executeTool.prepare({
            type: "toolCall",
            id: "web-call",
            name: "execute",
            arguments: { code: "return null" },
          }),
        );
        await Effect.runPromise(Stream.runCollect(prepared.execute()));
        return { listing };
      } finally {
        await lease.release();
      }
    } finally {
      await runtime.close();
    }
  } finally {
    await acquired.release();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("standalone web module", () => {
  it("offers web.fetch and web.search through tool discovery", async () => {
    const { listing } = await withWeb(configuredEnv, () => null);
    expect(listing.results.map((operation) => operation.path)).toEqual([
      "web.fetch",
      "web.search",
    ]);
  });

  it.each([
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost/",
    "http://[::1]/",
  ])("refuses %s without opening a connection", async (url) => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", network);
    let failure;
    await withWeb({}, async (web) => {
      failure = await web.fetch({ url }).then(
        () => undefined,
        (error) => error,
      );
      return null;
    });
    expect(String(failure?.message ?? failure)).toContain("disallowed_url");
    expect(network).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { PARALLEL_API_KEY: configuredEnv.PARALLEL_API_KEY },
    { ...configuredEnv, PARALLEL_API_KEY: "" },
    { ...configuredEnv, AI_GATEWAY_ID: "" },
  ])("offers only fetch without a configured search route: %j", async (env) => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", network);
    const { listing } = await withWeb(env, () => null);
    expect(listing.results.map((operation) => operation.path)).toEqual([
      "web.fetch",
    ]);
    expect(network).not.toHaveBeenCalled();
  });

  it("names known-address fetching when a configured search fails", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("busy", { status: 503 })),
    );
    let failure;
    await withWeb(configuredEnv, async (web) => {
      failure = await web.search({ objective: "ferns" }).then(
        () => undefined,
        (error) => error,
      );
      return null;
    });
    expect(failure).toMatchObject({
      message: expect.stringMatching(
        /HTTP 503.*web\.fetch of a known address still works/u,
      ),
    });
  });

  it("searches Parallel with the owner's key held by Veil, not the Agent", async () => {
    const calls = [];
    vi.stubGlobal("fetch", (input, init) => {
      const request = new Request(input, init);
      calls.push({
        url: request.url,
        apiKey: request.headers.get("x-api-key"),
        gatewayAuth: request.headers.get("cf-aig-authorization"),
      });
      return Promise.resolve(
        Response.json({
          results: [
            {
              url: "https://ferns.example/care",
              title: "Fern care",
              excerpts: ["Ferns like shade."],
            },
          ],
        }),
      );
    });
    let output;
    await withWeb(
      {
        PARALLEL_API_KEY: "parallel-secret-key",
        AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
        AI_GATEWAY_ID: "oyster-fixture",
        AI_GATEWAY_AUTH_TOKEN: "gateway-fixture-token",
      },
      async (web) => {
        output = await web.search({ objective: "fern care" });
        return null;
      },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/oyster-fixture/parallel/v1/search",
    );
    expect(calls[0].gatewayAuth).toBe("Bearer gateway-fixture-token");
    expect(JSON.stringify(output)).not.toContain("gateway-fixture-token");
    expect(calls[0].apiKey).toContain("parallel-secret-key");
    expect(JSON.stringify(output)).not.toContain("parallel-secret-key");
    expect(output.results[0]).toMatchObject({
      url: "https://ferns.example/care",
    });
  });
});
