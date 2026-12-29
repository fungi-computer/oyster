import {
  AgentPageTransport,
  type AgentPagePort,
} from "@fungi.computer/agar/host";
import {
  computerManageRefusal,
  computerSlots,
  isComputerManageMethod,
} from "../computer.js";
import type { ComputerRequest } from "../computer-handles.js";
import { RpcTarget } from "@fungi.computer/capnweb";
import { compile, parse, pathToRegexp } from "path-to-regexp";
import * as Schema from "effect/Schema";
import {
  AppError,
  readHostRefusal,
  type CapabilityContract,
} from "@fungi.computer/agar";
import type {
  ComputerReadFilePort,
  AppHostLaunch,
} from "@fungi.computer/agar/host";
import { parseJsonValue } from "@fungi.computer/whistle/wire";
import type { CapabilityDescriptor } from "@fungi.computer/nacre/app-permissions";
import { computerTargetUrl } from "../computer-target.js";
import { muxUrlAllowed, type MuxWatch } from "../stream-mux-wire.js";
import { InboxChanges, inboxEventsPath } from "./inbox-changes.js";
import { pageProtocol, sharesEventStreams, streamMux } from "./stream-mux.js";

const queryInput = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
);
const capabilityInputSchema = Schema.Union([Schema.Json, Schema.Undefined]);
type CapabilityInput = Schema.Schema.Type<typeof capabilityInputSchema>;
/** Agar's opaque host handle, shared by the page's exported factory contracts. */
export type HostCapabilityHandle =
  AppHostLaunch["capabilities"][number]["handle"];

function resolveRoute(path: string, input: CapabilityInput) {
  const template = parse(path);
  const names = new Set(pathToRegexp(template).keys.map((key) => key.name));
  if (names.size === 0) return { path: compile(template)(), input };
  const fields = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json),
  )(input);
  const params = Object.fromEntries(
    Object.entries(fields)
      .filter(([name]) => names.has(name))
      .map(([name, value]) => [
        name,
        String(
          Schema.decodeUnknownSync(
            Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
          )(value),
        ),
      ]),
  );
  return {
    path: compile(template)(params),
    input: Object.fromEntries(
      Object.entries(fields).filter(([name]) => !names.has(name)),
    ),
  };
}

function query(input: CapabilityInput): string {
  if (input === undefined) return "";
  const entries = Object.entries(Schema.decodeUnknownSync(queryInput)(input));
  const params = new URLSearchParams(
    entries.map(([name, value]) => [name, String(value)]),
  );
  return params.size === 0 ? "" : `?${params.toString()}`;
}

/** Words for the statuses an Oyster route answers with a bare code. */
const oysterStatusWords = new Map([
  [404, "Oyster found nothing at that path."],
  [409, "That changed or already exists. Reload and try again."],
  [413, "That file is too large."],
]);

/** An Oyster route's own `{ error }` answer, which names no closed reason. */
function oysterUnstated(
  status: number,
  stated: string | undefined,
): AppError | undefined {
  // A sentence is shown as it is; a bare code is worded by its status.
  const message = stated?.includes(" ")
    ? stated
    : oysterStatusWords.get(status);
  if (message === undefined) return undefined;
  return new AppError(message, {
    code:
      status === 413
        ? "FILE_TOO_LARGE"
        : status === 404
          ? "INVALID_ARGUMENT"
          : "HOST_FAILURE",
    retryable: status >= 500,
  });
}

async function check(response: Response): Promise<void> {
  if (!response.ok)
    throw await readHostRefusal(response, "Oyster", oysterUnstated);
}

// Chromium can expose an empty stream for bodyless HTTP responses. Cap'n Web
// reconstructs Responses in the App; their constructor rejects a stream for
// 204/205/304, which would otherwise break the entire App RPC connection.
async function fetchResponse(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const response = await fetch(url, init);
  if (
    init.method === "HEAD" ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304
  ) {
    await response.body?.cancel();
    return new Response(null, response);
  }
  return response;
}

/**
 * How many App event streams a page opens as connections of their own. The
 * page's own storage, inbox and browser streams and one shared connection come
 * on top: the measured desktop with every starter App open holds four of an
 * HTTP/1.1 host's six, which leaves room for requests.
 */
const directStreamBudget = 1;
const directStreams = new Set<symbol>();

let sharedStreams: boolean | undefined;
/** Decided once from the connection this page really has to its host. */
function sharedStreamsOnThisPage(): boolean {
  sharedStreams ??= sharesEventStreams(pageProtocol());
  return sharedStreams;
}

/** The watch the shared connection makes for this stream request. */
function muxWatchOf(path: string, headers: Headers): MuxWatch {
  return {
    url: path,
    installation: headers.get("X-Oyster-Installation") ?? undefined,
    lastEventId: headers.get("last-event-id") ?? undefined,
  };
}

/** Count a dedicated event stream until its body ends, errors or is cancelled. */
function holdDirectStream(response: Response): Response {
  if (response.body === null || !response.ok) return response;
  const held = Symbol("direct event stream");
  directStreams.add(held);
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          directStreams.delete(held);
          controller.close();
        } else controller.enqueue(value);
      } catch (cause) {
        directStreams.delete(held);
        controller.error(cause);
      }
    },
    cancel(reason) {
      directStreams.delete(held);
      return reader.cancel(reason);
    },
  });
  return new Response(body, response);
}

/**
 * The desktop's inbox news. Its own stream rides the shared connection where
 * the browser counts connections; an App's inbox stream is used when there is one.
 */
export const inboxChanges = new InboxChanges((installation, signal) =>
  installation !== null && sharedStreamsOnThisPage()
    ? streamMux.open({ url: inboxEventsPath, installation }, signal)
    : fetch(inboxEventsPath, {
        headers:
          installation === null
            ? {}
            : { "X-Oyster-Installation": installation },
        credentials: "same-origin",
        cache: "no-store",
        signal,
      }),
);

function descriptorTransport(
  url: string,
  base: RequestInit,
  readOnly: boolean,
  signal?: AbortSignal,
) {
  return new AgentPageTransport(
    readOnly,
    async (incoming, init) => {
      if (base.method !== "ANY" && init.method !== base.method)
        throw new AppError("This transport does not admit that HTTP method", {
          code: "CAPABILITY_DENIED",
          retryable: false,
        });
      const target = new URL(url, "https://oyster.invalid");
      target.pathname = target.pathname.replace(/\/$/u, "") + incoming.pathname;
      for (const [name, value] of incoming.searchParams) {
        if (target.searchParams.has(name))
          throw new AppError(
            "A transport request cannot replace its handle arguments",
            { code: "INVALID_ARGUMENT", retryable: false },
          );
        target.searchParams.append(name, value);
      }
      const headers = new Headers(init.headers);
      new Headers(base.headers).forEach((value, name) => {
        headers.set(name, value);
      });
      const native = { ...base, ...init, headers };
      const path = target.pathname + target.search;
      if (
        init.method === "GET" &&
        (headers.get("accept") ?? "").includes("text/event-stream")
      ) {
        const shared =
          directStreams.size >= directStreamBudget &&
          muxUrlAllowed(path) &&
          sharedStreamsOnThisPage();
        const stream = shared
          ? await streamMux.open(
              muxWatchOf(path, headers),
              init.signal ?? new AbortController().signal,
            )
          : holdDirectStream(await fetchResponse(path, native));
        return target.pathname === inboxEventsPath
          ? inboxChanges.lend(stream)
          : stream;
      }
      return fetchResponse(path, native);
    },
    signal,
  );
}
function capabilityRequest(
  descriptor: CapabilityDescriptor,
  installationId: string,
  route: CapabilityDescriptor["methods"][string],
  raw: CapabilityInput,
  computerTarget?: string,
) {
  const resolved = resolveRoute(route.path, raw);
  const input = resolved.input;
  const headers = new Headers({ "X-Oyster-Installation": installationId });
  const url = `${descriptor.base}${resolved.path}`;
  const target = new URL(url, "https://oyster.invalid");
  if (target.origin !== "https://oyster.invalid" || target.pathname !== url)
    throw new AppError("Capability arguments change the route", {
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  const init: RequestInit = {
    method: route.method,
    headers,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  };
  if (route.kind === "json" && route.method !== "GET") {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(input);
    return { url: computerTargetUrl(url, computerTarget), init };
  }
  return {
    url: computerTargetUrl(`${url}${query(input)}`, computerTarget),
    init,
  };
}

async function jsonReply(url: string, init: RequestInit) {
  const response = await fetch(url, init);
  await check(response);
  if (response.status === 204) return undefined;
  return parseJsonValue(await response.json());
}

/** Bind a page-local JSON caller; cancellation never enters serialized input. */
export function capabilityJsonCaller(
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
) {
  return async (
    method: string,
    raw?: unknown,
    options?: { readonly signal?: AbortSignal },
  ) => {
    const input = Schema.decodeUnknownSync(capabilityInputSchema)(raw);
    const route = descriptor.methods[method];
    if (route?.kind !== "json")
      throw new AppError("This method is not a JSON capability method", {
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
    const { url, init } = capabilityRequest(
      descriptor,
      installationId,
      route,
      input,
      computerTarget,
    );
    return jsonReply(url, { ...init, signal: options?.signal });
  };
}

/** Local JSON calls carry cancellation separately from their serialized input. */
export type CapabilityJsonCaller = ReturnType<typeof capabilityJsonCaller>;

/** Open a browser transport using the page's admitted installation. */
function capabilityTransportOpener(
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
) {
  return (method: string, raw?: unknown): WebSocket => {
    const route = descriptor.methods[method];
    if (
      route?.kind !== "transport" ||
      (route.method !== "GET" && route.method !== "ANY")
    )
      throw new AppError("This method does not admit a WebSocket transport", {
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
    const { url } = capabilityRequest(
      descriptor,
      installationId,
      route,
      Schema.decodeUnknownSync(capabilityInputSchema)(raw),
      computerTarget,
    );
    const target = new URL(url, "https://oyster.invalid");
    // Browser WebSockets cannot send the installation header used by Fetch.
    target.searchParams.set("oysterInstallation", installationId);
    return new WebSocket(`${target.pathname}${target.search}`);
  };
}

/** Local factories may open only transports present in their descriptor. */
export type CapabilityTransportOpener = (
  method: string,
  input?: Schema.Json,
) => WebSocket;

/** Bind the admitted file route while retaining the shared handle's cache policy. */
function capabilityReadOpener(
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
): ComputerReadFilePort {
  return (query, options) => {
    const route = descriptor.methods.open;
    if (route?.kind !== "read")
      throw new AppError("Computer file read is unavailable", {
        code: "CAPABILITY_DENIED",
        retryable: false,
      });
    const { url, init } = capabilityRequest(
      descriptor,
      installationId,
      route,
      Object.fromEntries(query),
      computerTarget,
    );
    return fetchResponse(url, { ...init, ...options });
  };
}

/** Bind native capability requests to the admitted descriptor and pinned target. */
function capabilityNativeRequest(
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
): ComputerRequest {
  return async (method, input, options) => {
    const route = descriptor.methods[method];
    if (
      route === undefined &&
      descriptor.id === computerSlots.instrumentControl.id &&
      isComputerManageMethod(method)
    )
      return computerManageRefusal();
    if (route === undefined || route.kind === "transport")
      throw new AppError(
        `${descriptor.id} operation ${method} is unavailable`,
        {
          code: "CAPABILITY_DENIED",
          retryable: false,
        },
      );
    const { url, init } = capabilityRequest(
      descriptor,
      installationId,
      route,
      input,
      computerTarget,
    );
    const headers = new Headers(init.headers);
    new Headers(options?.headers).forEach((value, name) => {
      headers.set(name, value);
    });
    const request: RequestInit = { ...init, headers, signal: options?.signal };
    if (options?.body !== undefined) request.body = options.body;
    return fetchResponse(url, request);
  };
}

/** Build the App's RPC handle from its admitted descriptor and installation. */
export function capabilityHandle(
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
  mountSignal?: AbortSignal,
): HostCapabilityHandle {
  // Cap'n Web exposes prototype methods, never an instance's own properties.
  // Only input crosses RPC; AbortSignal options belong to the local caller.
  class CapabilityHandle extends RpcTarget {}
  Object.assign(
    CapabilityHandle.prototype,
    Object.fromEntries(
      Object.entries(descriptor.methods).map(([name, route]) => [
        name,
        async (raw: unknown) => {
          const input = Schema.decodeUnknownSync(capabilityInputSchema)(raw);
          const { url, init } = capabilityRequest(
            descriptor,
            installationId,
            route,
            input,
            computerTarget,
          );
          if (route.kind === "read" || route.kind === "write")
            throw new AppError(
              "File capabilities require their shared Computer handle",
              { code: "PROTOCOL", retryable: false },
            );
          if (route.kind === "transport")
            return descriptorTransport(
              url,
              init,
              route.method === "GET",
              mountSignal,
            );
          return jsonReply(url, init);
        },
      ]),
    ),
  );
  return new CapabilityHandle();
}

/** A supported contract may adapt local JSON calls into its App-facing handle. */
export type CapabilityRegistration = Readonly<{
  contract: CapabilityContract<unknown>;
  createHandle?: (
    call: CapabilityJsonCaller,
    transport: CapabilityTransportOpener,
    read: ComputerReadFilePort,
    request: ComputerRequest,
    openAgent: AgentPagePort["open"],
    openStream: CapabilityStreamOpener,
  ) => HostCapabilityHandle | Promise<HostCapabilityHandle>;
}>;

/**
 * Open one of the descriptor's read-only event-stream transports, or `null`
 * when the descriptor names none. Its streams share the page's stream mux.
 */
export type CapabilityStreamOpener = (
  method: string,
) => AgentPageTransport | null;

/** Create a registered handle, using the descriptor's ordinary RPC handle by default. */
export async function registeredCapabilityHandle(
  registration: CapabilityRegistration,
  descriptor: CapabilityDescriptor,
  installationId: string,
  computerTarget?: string,
  mountSignal?: AbortSignal,
): Promise<HostCapabilityHandle> {
  if (registration.createHandle === undefined)
    return capabilityHandle(
      descriptor,
      installationId,
      computerTarget,
      mountSignal,
    );
  return await registration.createHandle(
    capabilityJsonCaller(descriptor, installationId, computerTarget),
    capabilityTransportOpener(descriptor, installationId, computerTarget),
    capabilityReadOpener(descriptor, installationId, computerTarget),
    capabilityNativeRequest(descriptor, installationId, computerTarget),
    (agentId, readOnly, signal) => {
      const route =
        agentId === undefined
          ? descriptor.methods.openInbox
          : descriptor.methods.open;
      if (route?.kind !== "transport")
        throw new AppError("Agent connection is unavailable", {
          code: "CAPABILITY_DENIED",
          retryable: false,
        });
      const { url, init } = capabilityRequest(
        descriptor,
        installationId,
        route,
        agentId === undefined ? undefined : { agentId },
        computerTarget,
      );
      return descriptorTransport(url, init, readOnly, signal);
    },
    (method) => {
      const route = descriptor.methods[method];
      if (route?.kind !== "transport" || route.method !== "GET") return null;
      const { url, init } = capabilityRequest(
        descriptor,
        installationId,
        route,
        undefined,
        computerTarget,
      );
      return descriptorTransport(url, init, true, mountSignal);
    },
  );
}
