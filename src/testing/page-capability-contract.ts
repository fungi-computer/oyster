import * as Schema from "effect/Schema";
import assert from "node:assert/strict";
import {
  createCapabilityRegistry,
  type CapabilityDirectory,
} from "@fungi.computer/agar";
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

import {
  listComputerFiles,
  writeComputerFile,
  computerList,
  computerWriteFile,
  computerPorts,
  computerProcesses,
  computerInstrumentRead,
  computerInstrumentControl,
  computerFleetCreate,
} from "@fungi.computer/agar/computer";

/** Page handles under test and the native HTTP requests they produced. */
export type ComputerContractHarness = {
  handles: AppHostLaunch["capabilities"];
  requests: { url: URL; init: RequestInit }[];
  logs: boolean;
};
/** A law applied unchanged to both hosts' real page factories. */
export type ComputerContractCase = {
  name: string;
  run(h: ComputerContractHarness): Promise<void>;
};
const computerContractProcess = {
  id: "process-one",
  command: "echo proof",
  cwd: null,
  port: null,
  startedAt: 1,
  endedAt: null,
  endedReason: null,
  exitCode: null,
  state: "running",
  sync: "unknown",
};
/** Native route fixture for page-to-wire laws; file route laws also use real servers. */
export function computerContractReply(url: URL): Response {
  const path = url.pathname;
  if (path.endsWith("/list"))
    return Response.json({ path: "/", entries: [], nextOffset: null });
  if (
    path.endsWith("/mkdir") ||
    path.endsWith("/content") ||
    path.endsWith("/writeBytes")
  )
    return new Response(null, { status: 204 });
  if (path.endsWith("/replace") || path.endsWith("/replaceFile"))
    return Response.json({ error: "conflict" }, { status: 409 });
  if (path.endsWith("/expose"))
    return Response.json({ port: 3000, exposed: true });
  if (path.endsWith("/unexpose"))
    return Response.json({ port: 3000, removed: true });
  if (path.endsWith("/ports")) return Response.json({ ports: [] });
  if (path.endsWith("/processes/start"))
    return Response.json(computerContractProcess);
  if (path.endsWith("/processes/kill"))
    return Response.json({ process: computerContractProcess, signalled: true });
  if (path.endsWith("/processes/logs"))
    return Response.json({
      process: computerContractProcess,
      lines: ["proof"],
      truncated: false,
    });
  if (path.endsWith("/processes")) return Response.json({ processes: [] });
  if (path.endsWith("/usage")) return Response.json({ kind: "unmetered" });
  if (path.endsWith("/instrument"))
    return Response.json({
      computerId: "computer-one",
      name: "Proof",
      size: null,
      rates: [],
      runtime: { state: "running" },
      backends: [],
      internet: null,
    });
  if (path.endsWith("/instrument/start") || path.endsWith("/instrument/stop"))
    return Response.json({ state: "running" });
  if (path.endsWith("/internet-access"))
    return Response.json({ enabled: true, effective: true, blockedBy: null });
  if (path.endsWith("/detach") || path.endsWith("/detach-local"))
    return Response.json({ detached: true });
  if (path.endsWith("/offers"))
    return Response.json([{ id: "default", hourlyUsd: null }]);
  if (path.endsWith("/create") || path === "/computers")
    return Response.json(
      path === "/computers"
        ? { computer: { computerId: "new", name: "Proof", size: "default" } }
        : {
            kind: "created",
            computer: { computerId: "new", name: "Proof", size: "default" },
          },
    );
  throw new Error(`Unexpected contract route: ${path}`);
}
function handle(h: ComputerContractHarness, id: string) {
  const offered = h.handles.find((entry) => entry.id === id);
  assert.ok(offered, `missing ${id}`);
  return offered.handle;
}
function requestBody(
  request: ComputerContractHarness["requests"][number] | undefined,
): Schema.Json {
  assert.ok(request);
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    request.init.body,
  );
}

/** Computer laws retain the App contract while checking each host's native wire. */
export const computerContractCases: readonly ComputerContractCase[] = [
  {
    name: "list validates pagination before dispatch",
    async run(h) {
      const list = computerList.schema.parse(handle(h, computerList.id));
      const directory = createCapabilityRegistry();
      directory.provide(computerList, list);
      assert.deepEqual(
        await listComputerFiles(directory, { path: "/", limit: 1, offset: 0 }),
        {
          path: "/",
          entries: [],
          nextOffset: null,
        },
      );
      const before = h.requests.length;
      for (const [limit, offset] of [
        [0, 0],
        [257, 0],
        [1, -1],
        [1.5, 0],
      ] as const)
        await assert.rejects(async () =>
          list.list({ path: "/", limit, offset }),
        );
      assert.equal(h.requests.length, before);
    },
  },
  {
    name: "write opens at most two uploads and releases closed handles",
    async run(h) {
      const writer = computerWriteFile.schema.parse(
        handle(h, computerWriteFile.id),
      );
      const one = await writer.open({ path: "/one" });
      const two = await writer.open({ path: "/two" });
      try {
        await assert.rejects(async () => writer.open({ path: "/three" }));
      } finally {
        await one.close();
        await two.close();
      }
      const directory = createCapabilityRegistry();
      directory.provide(computerWriteFile, writer);
      await writeComputerFile(
        directory,
        { path: "/three", content: new Blob(["proof"]) },
        {},
      );
      assert.equal(h.requests.at(-1)?.url.searchParams.get("path"), "/three");
    },
  },
  {
    name: "write rejects oversized bytes before dispatch and releases the slot",
    async run(h) {
      const writer = computerWriteFile.schema.parse(
        handle(h, computerWriteFile.id),
      );
      const write = await writer.open({ path: "/oversized" });
      const before = h.requests.length;
      try {
        await assert.rejects(
          write.write(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(32 * 1024 * 1024 + 1));
                controller.close();
              },
            }),
          ),
          /32 MiB/,
        );
      } finally {
        await write.close();
      }
      assert.equal(h.requests.length, before);
      const next = await writer.open({ path: "/next" });
      await next.close();
    },
  },
  {
    name: "write mkdir and replace preserve the conflict outcome",
    async run(h) {
      const writer = computerWriteFile.schema.parse(
        handle(h, computerWriteFile.id),
      );
      await writer.mkdir({ path: "/folder" });
      assert.deepEqual(
        await writer.replace({
          path: "/file",
          expectedContent: "old",
          content: "new",
        }),
        { kind: "conflict" },
      );
    },
  },
  {
    name: "ports map bare ports into native bodies",
    async run(h) {
      const ports = computerPorts.schema.parse(handle(h, computerPorts.id));
      assert.deepEqual(await ports.list(), { ports: [] });
      assert.deepEqual(await ports.expose(3000), { port: 3000, exposed: true });
      assert.deepEqual(requestBody(h.requests.at(-1)), {
        port: 3000,
      });
      assert.deepEqual(await ports.unexpose(3000), {
        port: 3000,
        removed: true,
      });
    },
  },
  {
    name: "process start uses an idempotency header and kill maps the id",
    async run(h) {
      const processes = computerProcesses.schema.parse(
        handle(h, computerProcesses.id),
      );
      await processes.start({
        command: "echo proof",
        requestId: "proof-request",
      });
      const start = h.requests.at(-1);
      assert.ok(start);
      assert.equal(
        new Headers(start.init.headers).get("Idempotency-Key"),
        "proof-request",
      );
      assert.deepEqual(requestBody(start), {
        command: "echo proof",
      });
      assert.deepEqual(await processes.list(), { processes: [] });
      await processes.kill("process-one");
      assert.deepEqual(requestBody(h.requests.at(-1)), {
        id: "process-one",
      });
    },
  },
  {
    name: "process start preserves the conflict error",
    async run(h) {
      const processes = computerProcesses.schema.parse(
        handle(h, computerProcesses.id),
      );
      await assert.rejects(
        processes.start({ command: "conflict", requestId: "conflict-proof" }),
        { code: "CONFLICT" },
      );
    },
  },
  {
    name: "logs return retained output or explicitly deny unavailable output",
    async run(h) {
      const processes = computerProcesses.schema.parse(
        handle(h, computerProcesses.id),
      );
      if (!h.logs) {
        await assert.rejects(processes.logs("process-one"), {
          code: "CAPABILITY_DENIED",
        });
        return;
      }
      assert.deepEqual((await processes.logs("process-one", 10)).lines, [
        "proof",
      ]);
      assert.equal(h.requests.at(-1)?.url.searchParams.get("lines"), "10");
    },
  },
  {
    name: "instrument read and controls retain their typed outcomes",
    async run(h) {
      const read = computerInstrumentRead.schema.parse(
        handle(h, computerInstrumentRead.id),
      );
      const control = computerInstrumentControl.schema.parse(
        handle(h, computerInstrumentControl.id),
      );
      assert.equal((await read.read()).computerId, "computer-one");
      assert.deepEqual(await read.usage(), { kind: "unmetered" });
      assert.deepEqual(await control.start(), { state: "running" });
      assert.deepEqual(await control.stop(), { state: "running" });
      assert.deepEqual(await control.setInternetAccess(true), {
        enabled: true,
        effective: true,
        blockedBy: null,
      });
      assert.deepEqual(await control.detachLocal("local-aaaaaaaaaaaaaaaa"), {
        detached: true,
      });
    },
  },
  {
    name: "fleet offers and create retain the App outcome",
    async run(h) {
      const fleet = computerFleetCreate.schema.parse(
        handle(h, computerFleetCreate.id),
      );
      assert.deepEqual(await fleet.offers(), [
        { id: "default", hourlyUsd: null },
      ]);
      assert.deepEqual(
        await fleet.create({
          name: "Proof",
          size: "default",
          internet: true,
          requestId: "create-proof",
        }),
        {
          kind: "created",
          computer: { computerId: "new", name: "Proof", size: "default" },
        },
      );
    },
  },
];

import {
  ComputerListHandle,
  ComputerWriteFileHandle,
  ComputerPortsHandle,
  ComputerProcessesHandle,
  ComputerInstrumentHandle,
  ComputerFleetHandle,
} from "@fungi.computer/oyster/computer";
/** Fail when either page registers a second owner for a moved Computer contract. */
export function assertComputerContractHandles(
  handles: AppHostLaunch["capabilities"],
): void {
  const owners = [
    [computerList.id, ComputerListHandle],
    [computerWriteFile.id, ComputerWriteFileHandle],
    [computerPorts.id, ComputerPortsHandle],
    [computerProcesses.id, ComputerProcessesHandle],
    [computerInstrumentRead.id, ComputerInstrumentHandle],
    [computerInstrumentControl.id, ComputerInstrumentHandle],
    [computerFleetCreate.id, ComputerFleetHandle],
  ] as const;
  for (const [id, owner] of owners)
    assert.ok(
      handle({ handles, requests: [], logs: false }, id) instanceof owner,
      `page must register Oyster's shared ${id} handle`,
    );
}
