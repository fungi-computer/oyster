import { AppFailureCodec } from "@fungi.computer/agar/failure";
import { failureCause } from "@fungi.computer/agar/errors";
import {
  AppBackendHost,
  AppMethodsHost,
  AppStorageHost,
} from "@fungi.computer/agar/app-host";
import * as Schema from "effect/Schema";
import assert from "node:assert/strict";
import {
  AppError,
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
  createComputerFile,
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
export function computerContractReply(url: URL, init: RequestInit): Response {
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
  if (path.endsWith("/processes/start")) {
    const { command } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ command: Schema.String })),
    )(init.body);
    return command === "conflict"
      ? Response.json({ error: "conflict" }, { status: 409 })
      : Response.json(computerContractProcess);
  }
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
        ? {
            computer: { computerId: "new", name: "Proof", size: "default" },
            internetAsAsked: true,
          }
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
      assert.equal(h.requests.at(-1)?.url.searchParams.has("exclusive"), false);
      await createComputerFile(
        directory,
        { path: "/four", content: new Blob(["proof"]) },
        {},
      );
      const created = h.requests.at(-1)?.url.searchParams;
      assert.equal(created?.get("path"), "/four");
      assert.equal(created.get("exclusive"), "true");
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
    name: "instrument read denies every control before dispatch",
    async run(h) {
      const read = handle(h, computerInstrumentRead.id);
      assert.ok(read instanceof ComputerInstrumentHandle);
      // An App can invoke a target's exported RPC methods without using the SDK's
      // read-only facade. Its slot still must deny controls with valid wire inputs.
      const controls = [
        { method: "start", invoke: () => read.start() },
        { method: "stop", invoke: () => read.stop() },
        {
          method: "setInternetAccess",
          invoke: () => read.setInternetAccess(true),
        },
        {
          method: "setInternetAccess",
          invoke: () => read.setInternetAccess(false),
        },
        {
          method: "detachLocal",
          invoke: () => read.detachLocal("local-abcdefghijklmnop"),
        },
      ];
      assert.deepEqual(
        [...new Set(controls.map(({ method }) => method))].sort(),
        Object.keys(computerSlots.instrumentControl.methods).sort(),
      );
      for (const control of controls) {
        await assert.rejects(control.invoke(), {
          code: "CAPABILITY_DENIED",
          retryable: false,
        });
      }
      assert.equal(h.requests.length, 0);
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
  computerSlots,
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
  for (const [id, owner] of owners) {
    const matches = handles.filter((entry) => entry.id === id);
    assert.equal(matches.length, 1, `page must register exactly one ${id}`);
    assert.ok(
      matches[0]?.handle instanceof owner,
      `page must register Oyster's shared ${id} handle`,
    );
  }
}

import {
  agentList,
  agentManage,
  agentSessionRead,
  agentSessionWrite,
  agentAvatar,
  agentRename,
  agentInstructions,
} from "@fungi.computer/agar/agents";
import { seededAvatar } from "@fungi.computer/sprite/avatar";

const subject = { agentId: "agent_one" };
const agentRecord = {
  ...subject,
  name: "One",
  avatar: seededAvatar(subject.agentId),
  hosting: "hosted" as const,
  sessionOperations: ["agent.read", "agent.send", "agent.manage"],
};
const instructions = {
  ...subject,
  home: { name: "Home" },
  content: "ok",
  bytes: 2,
  limit: 32000,
};

/** The two native directory shapes, observed through the actual page factories. */
export function agentPageFixture(enveloped: boolean) {
  const requests: { url: URL; init: RequestInit }[] = [];
  let malformed = false;
  let attachmentRefusal = false;
  return {
    refuseAttachment() {
      malformed = false;
      attachmentRefusal = true;
    },
    sendMalformedReplies() {
      malformed = true;
    },
    requests,
    fetch: async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input, "https://oyster.test");
      requests.push({ url, init });
      if (malformed) return Response.json({ unexpected: true });
      const path = url.pathname;
      if (path.endsWith("/agents") || path.endsWith("/archived-agents")) {
        if (init.method === "POST")
          assert.deepEqual(
            await new Request(url, init).json(),
            enveloped
              ? { name: "One" }
              : { name: "One", requestId: "create-one" },
          );
        if (init.method === "POST")
          return Response.json(
            enveloped ? { agent: agentRecord } : agentRecord,
          );
        return Response.json(
          enveloped ? { agents: [agentRecord] } : [agentRecord],
        );
      }
      if (path.endsWith("/agent-computers/agent_one") && attachmentRefusal)
        return AppFailureCodec.toResponse({
          reason: "computer_refused",
          detail: "That Computer is no longer available",
          retryable: true,
        });
      if (path.endsWith("/agent-computers/agent_one"))
        return Response.json({
          computerId: "studio",
          name: "Studio",
          createdAt: 1,
        });
      if (path.endsWith("/agent-computers"))
        return Response.json(enveloped ? { computers: [] } : null);
      if (path.endsWith("/agents/agent_one/archive"))
        return Response.json({ archived: true, revision: 1 });
      if (path.endsWith("/agents/agent_one/unarchive"))
        return Response.json({ archived: false, revision: 2 });
      if (path.endsWith("/agent-instructions/agent_one"))
        return Response.json(instructions);
      if (
        path.endsWith("/agent-names/agent_one") ||
        path.endsWith("/agent-avatars/agent_one")
      )
        return Response.json(agentRecord);
      if (path.endsWith("/sessions") || path.endsWith("/inbox"))
        return Response.json({ ok: true });
      throw new Error(`Unexpected Agent route ${path}`);
    },
  };
}

/** Both page factories must honor individual Agent grants, even when held together. */
export async function assertAgentPageContract(
  handles: AppHostLaunch["capabilities"],
  fixture: ReturnType<typeof agentPageFixture>,
  enveloped: boolean,
) {
  const get = (id: string) => {
    const entries = handles.filter((entry) => entry.id === id);
    assert.equal(entries.length, 1, id);
    return entries[0]?.handle;
  };
  const list = agentList.schema.parse(get(agentList.id));
  assert.deepEqual(await list.list(), [agentRecord]);
  const manage = agentManage.schema.parse(get(agentManage.id));
  assert.deepEqual(await manage.computers(), enveloped ? [] : null);
  assert.deepEqual(
    await manage.attachComputer({
      agentId: "agent_one",
      computerId: "studio",
      requestId: "home-one",
    }),
    { computerId: "studio", name: "Studio", createdAt: 1 },
  );
  const attached = fixture.requests.at(-1);
  assert.ok(attached);
  assert.equal(attached.init.method, "PUT");
  assert.deepEqual(requestBody(attached), {
    computerId: "studio",
    requestId: "home-one",
  });
  assert.deepEqual(
    await manage.create({ name: "One", requestId: "create-one" }),
    agentRecord,
  );
  const create = fixture.requests.at(-1);
  assert.ok(create);
  assert.deepEqual(
    requestBody(create),
    enveloped ? { name: "One" } : { name: "One", requestId: "create-one" },
  );
  if (enveloped)
    assert.equal(
      new Headers(create.init.headers).get("x-request-id"),
      "create-one",
    );
  for (const [change, operation] of [
    [(input: typeof subject) => manage.archive?.(input), "archive"],
    [(input: typeof subject) => manage.restore?.(input), "unarchive"],
  ] as const) {
    assert.deepEqual(await change(subject), { settled: true });
    const last = fixture.requests.at(-1);
    assert.equal(last?.url.pathname, `/agents/agent_one/${operation}`);
    assert.equal(last.init.method, "POST");
  }
  assert.deepEqual(await list.archived?.(), [agentRecord]);
  const archivedUrl = fixture.requests.at(-1)?.url;
  // The Hub asks with a query; Oyster has a path of its own, approved apart.
  if (enveloped)
    assert.equal(archivedUrl?.searchParams.get("archived"), "true");
  else assert.ok(archivedUrl?.pathname.endsWith("/archived-agents"));
  const read = agentSessionRead.schema.parse(get(agentSessionRead.id));
  const send = agentSessionWrite.schema.parse(get(agentSessionWrite.id));
  for (const [client, method] of [
    [read, "GET"],
    [send, "POST"],
    [manage, "POST"],
  ] as const) {
    const stream = await client.open(subject);
    const url = "https://agent-session.fungi.invalid/sessions";
    try {
      assert.equal(
        (
          await stream.fetch(
            new Request(url, { method, headers: { Authorization: "forged" } }),
          )
        ).status,
        200,
      );
      const last = fixture.requests.at(-1);
      assert.ok(last);
      assert.equal(last.url.pathname, "/agents/agent_one/sessions");
      assert.equal(last.init.method, method);
      assert.equal(new Headers(last.init.headers).has("authorization"), false);
      if (method === "GET") {
        const count = fixture.requests.length;
        await assert.rejects(
          stream.fetch(new Request(url, { method: "POST" })),
          { code: "CAPABILITY_DENIED" },
        );
        assert.equal(fixture.requests.length, count);
      }
    } finally {
      await stream.close();
    }
  }
  for (const client of [read, send]) {
    const inbox = await client.openInbox();
    try {
      assert.equal(
        (
          await inbox.fetch(
            new Request("https://agent-session.fungi.invalid/inbox"),
          )
        ).status,
        200,
      );
    } finally {
      await inbox.close();
    }
  }
  assert.deepEqual(
    await agentRename.schema
      .parse(get(agentRename.id))
      .rename({ ...subject, name: "One" }),
    agentRecord,
  );
  assert.deepEqual(
    await agentAvatar.schema
      .parse(get(agentAvatar.id))
      .setAvatar({ ...subject, avatar: agentRecord.avatar }),
    agentRecord,
  );
  const edits = agentInstructions.schema.parse(get(agentInstructions.id));
  assert.deepEqual(await edits.read(subject), instructions);
  assert.deepEqual(
    await edits.set({ ...subject, expectedContent: null, content: "ok" }),
    instructions,
  );
  assert.deepEqual(requestBody(fixture.requests.at(-1)), {
    expectedContent: null,
    content: "ok",
  });
  const count = fixture.requests.length;
  await assert.rejects(async () => await read.open({ agentId: ".." }), {
    code: "INVALID_ARGUMENT",
  });
  assert.equal(fixture.requests.length, count);
  await assert.rejects(
    manage.attachComputer({
      agentId: "..",
      computerId: "studio",
      requestId: "invalid-path",
    }),
    { code: "INVALID_ARGUMENT" },
  );
  assert.equal(fixture.requests.length, count);
  fixture.sendMalformedReplies();
  for (const call of [
    () => list.list(),
    () => manage.computers(),
    () => manage.create({ name: "One", requestId: "create-one" }),
    () => edits.read(subject),
  ]) {
    await assert.rejects(call(), {
      name: "AppError",
      code: "INVALID_ARGUMENT",
    });
  }
  fixture.refuseAttachment();
  await assert.rejects(
    manage.attachComputer({
      agentId: "agent_one",
      computerId: "studio",
      requestId: "home-refused",
    }),
    (cause: unknown) => {
      assert.equal(failureCause(cause), "That Computer is no longer available");
      return true;
    },
  );
}

import { appBackend, appMethods } from "@fungi.computer/agar/backend";
import { appStorage } from "@fungi.computer/agar/storage";
const emptyStorage = {
  value: null,
  source: "none",
  team: null,
  member: null,
  canWriteTeam: false,
};

/** One ordinary backend, one declared method and one storage key for both page mounts. */
export function appPageFixture() {
  const requests: { url: URL; init: RequestInit }[] = [];
  const mount = new AbortController();
  return {
    requests,
    mount,
    fetch: async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input, "https://oyster.test");
      // Emulate a response racing page closure even when fetch ignores cancellation.
      if (init.body === '"closing"') mount.abort();
      requests.push({ url, init });
      if (init.body !== undefined && init.body !== null)
        assert.equal(await new Request(url, init).text(), init.body);
      if (url.pathname.includes("/storage/"))
        return Response.json({ kind: "accepted", value: emptyStorage });
      if (url.pathname.endsWith("/methods/notes.read"))
        return Response.json({ id: "notes" });
      if (url.pathname.endsWith("/invoke")) return Response.json({ ok: true });
      throw new Error(`Unexpected App path ${url.pathname}`);
    },
  };
}

/**
 * A port that throws once a watch is live (the selection changed, the host is
 * down) must answer with the typed refusal that ends the watch. A bare
 * rejection only makes the event stream reconnect forever. Both mounts hand
 * their native port to this one owner.
 */
async function assertThrownEventsPortEndsWatch() {
  const host = new AppStorageHost(() =>
    Promise.reject(
      new AppError("App storage selection changed", {
        code: "SELECTION_CHANGED",
        retryable: false,
      }),
    ),
  );
  const events = await host.openEvents("state");
  const refused = await events.fetch(
    new Request("https://app-storage.fungi.invalid/events"),
  );
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), {
    kind: "rejected",
    code: "unavailable",
  });
  await events.close();
  host[Symbol.dispose]();
}

/** No retained handle may invoke the host again once the page has closed. */
export async function assertAppPageContract(
  handles: AppHostLaunch["capabilities"],
  fixture: ReturnType<typeof appPageFixture>,
) {
  const get = (id: string) => {
    const entries = handles.filter((entry) => entry.id === id);
    assert.equal(entries.length, 1, id);
    return entries[0]?.handle;
  };
  assert.ok(get(appBackend.id) instanceof AppBackendHost);
  assert.ok(get(appMethods.id) instanceof AppMethodsHost);
  assert.ok(get(appStorage.id) instanceof AppStorageHost);
  const backend = appBackend.schema.parse(get(appBackend.id));
  const methods = appMethods.schema.parse(get(appMethods.id));
  const storage = appStorage.schema.parse(get(appStorage.id));
  const { requests, mount } = fixture;
  assert.deepEqual(await backend.request("{}"), { ok: true });
  assert.deepEqual(await methods.call("notes.read", '{"id":1}'), {
    id: "notes",
  });
  assert.deepEqual(await storage.read("state"), emptyStorage);
  assert.deepEqual(
    requests.map(({ url, init }) => new Request(url, init).method),
    ["PUT", "POST", "GET"],
  );
  for (const { init } of requests) {
    assert.equal("credentials" in init && init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.ok(init.redirect === "error" || init.redirect === "manual");
  }
  assert.equal(requests[0]?.init.body, "{}");
  assert.equal(requests[1]?.init.body, '{"id":1}');
  await assert.rejects(methods.call("../invoke", "{}"));
  assert.equal(requests.length, 3);
  await assertThrownEventsPortEndsWatch();
  await assert.rejects(backend.request('"closing"'), { name: "AbortError" });
  assert.equal(mount.signal.aborted, true);
  await assert.rejects(backend.request("{}"));
  await assert.rejects(methods.call("notes.read", "{}"));
  await assert.rejects(storage.read("state"));
  assert.equal(requests.length, 4);
}
