import { appBackendCallMaxBytes } from "@fungi.computer/agar/apps";
import {
  appBodyLimitHeaders,
  appBodySizeMessage,
} from "@fungi.computer/agar/errors";
import * as Schema from "effect/Schema";
import { automatedCallInputMaxBytes } from "./gate.js";

/** A streamed method body exceeds its caller's limit. */
export class AppMethodInputTooLarge extends Error {
  constructor(
    readonly bytes: number,
    readonly limit: number,
  ) {
    super("App method input exceeds its byte limit");
    this.name = "AppMethodInputTooLarge";
  }
}

/** The one answer to a call too large for its caller: both sizes, named. */
export function callInputRefusal({
  bytes,
  limit,
}: Readonly<{ bytes: number; limit: number }>): Response {
  return Response.json(
    {
      reason: "request_too_large",
      retryable: false,
      error: appBodySizeMessage("This App call", { bytes, limit }),
    },
    {
      status: 413,
      headers: { ...appBodyLimitHeaders(limit), "Cache-Control": "no-store" },
    },
  );
}

/**
 * The body of a call, held only up to the caller's limit. Past it the rest is
 * counted and dropped, so the refusal can say how big it was; counting stops at
 * the largest body any App call has.
 */
export async function readCallBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > maxBytes) throw new AppMethodInputTooLarge(declared, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stream: ReadableStream<Uint8Array> | null = request.body;
  const reader = stream?.getReader();
  while (reader !== undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total <= maxBytes) chunks.push(value);
    else if (total > appBackendCallMaxBytes) {
      await reader.cancel();
      break;
    }
  }
  if (total > maxBytes) throw new AppMethodInputTooLarge(total, maxBytes);
  const body = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Oyster's existing bounded JSON method decoder, shared by both hosts. */
export async function readAppMethodInput(
  request: Request,
  maxBytes = automatedCallInputMaxBytes,
): Promise<Schema.Json> {
  const body = await readCallBody(request, maxBytes);
  return Schema.decodeUnknownSync(Schema.Json)(await new Response(body).json());
}
