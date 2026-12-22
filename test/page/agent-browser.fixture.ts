import type { UiConnection } from "@fungi.computer/knapsack";
import { Mycelium, type MyceliumJsonValue } from "@fungi.computer/mycelium";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { vi } from "vitest";
import { z } from "zod";

/** Keep Node's actual Fetch semantics, without Vitest's DOM FormData adapter. */
export function useNativeFetchRequest(): void {
  // Vitest 4's JSDOM Request subclass spreads a Request used as RequestInit,
  // dropping its inherited method/headers. These fixtures use Node streams,
  // not DOM Blob/FormData; retain the native constructor underneath.
  vi.stubGlobal("Request", Object.getPrototypeOf(Request));
}

/** The caller's Request, held for as long as its response body is alive. */
const callers = new WeakMap<ReadableStream<Uint8Array>, Request>();

/**
 * Serve `request` at `url` from the in-memory UI host, and couple the response
 * to the caller's cancellation as native Fetch does. Node's Request follows its
 * init signal only through a weak reference, so a Request nobody holds can be
 * collected and never see the abort; the body keeps the caller's Request.
 */
export async function fetchUiResponse(
  ui: UiConnection,
  request: Request,
  url: URL,
) {
  const response = await ui.fetch(new Request(url, request));
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>(),
    { signal: request.signal },
  );
  if (body !== undefined) callers.set(body, request);
  return new Response(body, response);
}

/** Run the real Session-bound UI source through Mycelium's maintained test sandbox. */
export async function invokeUi(
  connection: UiConnection,
  sessionId: string,
  operation: "discover" | "execute" | "open_app" | "open_file",
  input: MyceliumJsonValue = {
    namespace: "stage",
    id: "set-scene",
  },
) {
  const runtime = await Mycelium.make({
    sources: [connection.source],
    session: { sessionId },
    sandbox: directSandbox(async (bindings) => {
      const method = bindings.ui?.[operation];
      if (method === undefined) throw new Error("UI operation missing");
      return method(
        operation === "discover"
          ? {}
          : operation === "execute"
            ? { command: input }
            : input,
      );
    }),
  });
  const lease = await runtime.acquire();
  try {
    const prepared = await Effect.runPromise(
      lease.executeTool.prepare({
        type: "toolCall",
        id: "page-ui-test",
        name: "execute",
        arguments: { code: "fixture" },
      }),
    );
    const parts = await Effect.runPromise(
      Stream.runCollect(prepared.execute()),
    );
    const text = parts[0]?.result.content[0];
    if (text?.type !== "text") throw new Error("UI result missing");
    return z.json().parse(JSON.parse(text.text));
  } finally {
    await lease.release();
    await runtime.close();
  }
}

/** Read the opaque, lifetime-bound keys actually advertised to this Session. */
export async function discoverUiCommands(
  connection: UiConnection,
  sessionId: string,
) {
  const discovery = await invokeUi(connection, sessionId, "discover");
  return z
    .object({
      status: z.literal("available"),
      commands: z.array(
        z.object({
          command: z.object({ namespace: z.string(), id: z.string() }),
          sourceId: z.string(),
        }),
      ),
    })
    .parse(discovery).commands;
}

/** Find a command in the Session's current discovery, not a guessed namespace. */
export async function discoverUiCommand(
  connection: UiConnection,
  sessionId: string,
  id: string,
) {
  const row = (await discoverUiCommands(connection, sessionId)).find(
    (row) => row.command.id === id,
  );
  if (row === undefined) throw new Error(`Command ${id} was not advertised`);
  return row.command;
}
