import assert from "node:assert/strict";
import type { CapabilityDirectory } from "@fungi.computer/agar";
import { readComputerFile } from "@fungi.computer/agar/computer";
import {
  ComputerReadFileHost,
  type AppHostLaunch,
} from "@fungi.computer/agar/host";

/** Require every host leg to register Agar's shared readFile owner. */
export function assertReadFileContractHandle(
  handle: AppHostLaunch["capabilities"][number]["handle"] | undefined,
): asserts handle is ComputerReadFileHost {
  assert.ok(
    handle instanceof ComputerReadFileHost,
    "page must register Agar's shared computer.readFile handle",
  );
}

/** An actual page handle and server, with observations at their HTTP boundary. */
export type ReadFileContractHarness = {
  capabilities: CapabilityDirectory;
  requests: {
    query: URLSearchParams;
    cache: string | undefined;
    status: number;
    headers: Headers;
  }[];
};
/** Each case receives a fresh host with the requested preview service and authority. */
export type ReadFileContractCase = {
  name: string;
  preview: boolean;
  denied?: boolean;
  run(harness: ReadFileContractHarness): Promise<void>;
};
const resize = { width: 512, format: "webp" as const };
const original = new Uint8Array([1, 2, 3]);
/** Runner-neutral laws exercised through Agar's public file reader on both hosts. */
export const readFileContractCases: readonly ReadFileContractCase[] = [
  {
    name: "original bytes carry inert content headers",
    preview: true,
    async run(h) {
      const file = await readComputerFile(
        h.capabilities,
        { path: "/photo.png" },
        {},
      );
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), original);
      const request = h.requests[0];
      assert.ok(request);
      assert.equal(request.cache, "no-store");
      assert.equal(request.headers.get("Cache-Control"), "private, no-store");
      assert.equal(request.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(request.headers.get("Content-Security-Policy"), "sandbox");
    },
  },
  {
    name: "resize uses a flat query and preview caching",
    preview: true,
    async run(h) {
      const file = await readComputerFile(
        h.capabilities,
        { path: "/photo.png" },
        { resize },
      );
      assert.equal(file.type, "image/webp");
      assert.equal(await file.text(), "preview");
      const request = h.requests[0];
      assert.ok(request);
      assert.equal(request.query.get("width"), "512");
      assert.equal(request.query.get("format"), "webp");
      assert.equal(request.query.has("resize"), false);
      assert.equal(request.query.has("quality"), false);
      assert.equal(request.cache, "default");
    },
  },
  {
    name: "conditional preview returns 304 with the same etag",
    preview: true,
    async run(h) {
      await readComputerFile(
        h.capabilities,
        { path: "/photo.png" },
        { resize },
      );
      await readComputerFile(
        h.capabilities,
        { path: "/photo.png" },
        { resize },
      );
      const [first, second] = h.requests;
      assert.ok(first);
      assert.ok(first.headers.get("ETag"));
      assert.equal(second?.status, 304);
      assert.equal(second.headers.get("ETag"), first.headers.get("ETag"));
      assert.equal(
        second.headers.get("Cache-Control"),
        "private, max-age=0, must-revalidate",
      );
    },
  },
  {
    name: "oversized preview falls back once to original",
    preview: true,
    async run(h) {
      const file = await readComputerFile(
        h.capabilities,
        { path: "/large.png" },
        { resize },
      );
      assert.equal(file.size, 12 * 1024 * 1024 + 1);
      assert.deepEqual(
        h.requests.map((r) => r.status),
        [413, 200],
      );
      assert.deepEqual(
        h.requests.map((r) => r.cache),
        ["default", "no-store"],
      );
      assert.equal(h.requests[1]?.query.has("width"), false);
    },
  },
  {
    name: "missing preview service returns 503 then original",
    preview: false,
    async run(h) {
      const file = await readComputerFile(
        h.capabilities,
        { path: "/photo.png" },
        { resize },
      );
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), original);
      assert.deepEqual(
        h.requests.map((r) => r.status),
        [503, 200],
      );
      assert.equal(
        h.requests[0]?.headers.get("Cache-Control"),
        "private, no-store",
      );
    },
  },
  {
    name: "denied read reports CAPABILITY_DENIED",
    preview: true,
    denied: true,
    async run(h) {
      await assert.rejects(
        readComputerFile(h.capabilities, { path: "/photo.png" }, {}),
        { code: "CAPABILITY_DENIED" },
      );
    },
  },
];

/** Model Fetch's private cache: revalidate, observe 304, and reuse the stored body. */
export function readFileContractFetch(
  request: (url: string, init: RequestInit) => Response | Promise<Response>,
  observations: ReadFileContractHarness["requests"],
): typeof fetch {
  const cached = new Map<string, Response>();
  return async (input, init = {}) => {
    const url =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : input;
    const headers = new Headers(init.headers);
    const previous =
      String(init.cache) === "default" ? cached.get(url) : undefined;
    const etag = previous?.headers.get("ETag");
    if (etag) headers.set("If-None-Match", etag);
    const response = await request(url, { ...init, headers });
    observations.push({
      query: new URL(url, "https://host.test").searchParams,
      cache: init.cache,
      status: response.status,
      headers: response.headers,
    });
    if (response.status === 304 && previous) return previous.clone();
    if (String(init.cache) === "default" && response.ok)
      cached.set(url, response.clone());
    return response;
  };
}
