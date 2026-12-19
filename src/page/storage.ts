import {
  AppStorageHost,
  type AppStorageRequestPort,
} from "@fungi.computer/agar/app-host";
import type { AppStorageWire } from "@fungi.computer/agar/storage";
import { storageEvents } from "./storage-events.js";

/** Adapt the page's existing shared subscription to one native event response. */
function openStorageEvents(
  installationId: string,
  key: string,
  signal: AbortSignal,
): Promise<Response> {
  const encoder = new TextEncoder();
  return new Promise((answer) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let answered = false;
    let stop: () => void = () => undefined;
    const cleanup = () => {
      stop();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      if (answered) controller?.close();
      else {
        answered = true;
        answer(new Response(null, { status: 499 }));
      }
    };
    const body = new ReadableStream<Uint8Array>({
      start: (opened) => {
        controller = opened;
      },
      cancel: cleanup,
    });
    stop = storageEvents.subscribe(installationId, key, (message) => {
      if (message.kind === "rejected") {
        cleanup();
        if (answered) controller?.error(new Error(message.code));
        else {
          answered = true;
          answer(
            Response.json(
              { kind: "rejected", code: message.code },
              { status: 403 },
            ),
          );
        }
        return;
      }
      controller?.enqueue(
        encoder.encode(
          message.kind === "ready"
            ? "event: ready\ndata: {}\n\n"
            : `event: changed\ndata: ${JSON.stringify(message.event)}\n\n`,
        ),
      );
      if (!answered) {
        answered = true;
        answer(
          new Response(body, {
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Compose the shared storage owner with Oyster's native workbench routes and one page event stream. */
export function oysterStorageHandle(
  installationId: string,
  signal?: AbortSignal,
): AppStorageWire {
  const base = `/api/workbench/storage/${encodeURIComponent(installationId)}/`;
  const request: AppStorageRequestPort = (request, options) => {
    const { signal } = options;
    if (request.operation === "events")
      return openStorageEvents(installationId, request.key, signal);
    const init: RequestInit = { ...options, redirect: "error" };
    let url = `${base}${request.operation}`;
    if (request.operation === "read") {
      init.method = "GET";
      url += `?${new URLSearchParams({ key: request.key })}`;
    } else {
      init.method = "POST";
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(request.input);
    }
    return fetch(url, init);
  };
  return new AppStorageHost(request, signal);
}
