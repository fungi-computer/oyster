import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { z } from "zod";

/** What one request may hold in memory; no sender or Team can raise it. */
const limits = {
  bodyBytes: 1024 * 1024,
  headerBytes: 32 * 1024,
  headerCount: 128,
  readMilliseconds: 10_000,
  /** Requests read at once; the next one waits its turn, it is not refused. */
  bodiesAtOnce: 32,
  /** So a flood at one address leaves room for a Team's other webhooks. */
  bodiesAtOncePerAddress: 8,
};
export type WebhookIngressLimits = typeof limits;
export type WebhookDelivery = Readonly<{
  bindingId: string;
  headers: Headers;
  body: Uint8Array;
}>;
export type WebhookAdmission =
  | Readonly<{ status: "accepted"; deliveryId: string }>
  | Readonly<{
      status: "refused";
      reason:
        "authentication_failed" | "binding_unavailable" | "invalid_payload";
    }>;

const failureResponse = (
  error: "refused" | "unavailable",
  reason = error === "unavailable" ? "service_unavailable" : "invalid_request",
) =>
  Response.json(
    { error, reason },
    {
      status: error === "refused" ? 403 : 503,
      headers: { "cache-control": "no-store" },
    },
  );
export const workflowWebhookRefusal = (
  error: "refused" | "unavailable" = "refused",
) => failureResponse(error);
const readFailureKind = (cause: unknown) =>
  cause instanceof Error && cause.name === "AbortError"
    ? "aborted"
    : "read_failed";

type ReadFailure = (kind: "aborted" | "read_failed") => void;

function headersWithinLimits(headers: Headers, limits: WebhookIngressLimits) {
  let count = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  headers.forEach((value, key) => {
    count++;
    bytes += encoder.encode(key).byteLength + encoder.encode(value).byteLength;
  });
  return count <= limits.headerCount && bytes <= limits.headerBytes;
}

/** null means the producer exhausted its byte or read-time allowance. */
async function readChunks(
  reader: ReadableStreamDefaultReader<unknown>,
  expired: Promise<null>,
  maximum: number,
) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await Promise.race([reader.read(), expired]);
    if (part === null) return null;
    if (part.done) return chunks;
    const chunk = z.instanceof(Uint8Array).parse(part.value);
    length += chunk.byteLength;
    if (length > maximum) return null;
    chunks.push(chunk);
  }
}

function joinChunks(chunks: readonly Uint8Array[]) {
  const body = new Uint8Array(
    chunks.reduce((length, chunk) => length + chunk.byteLength, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function readBoundedBody(
  request: Request,
  limits: WebhookIngressLimits,
  report: ReadFailure,
) {
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, limits.readMilliseconds);
  });
  let chunks: Uint8Array[] | null;
  try {
    chunks = await readChunks(reader, expired, limits.bodyBytes);
    if (chunks === null) {
      // Cancellation is not awaited: an untrusted producer can stall it.
      void reader.cancel().catch((cause: unknown) => {
        report(readFailureKind(cause));
      });
    }
  } catch (cause) {
    report(readFailureKind(cause));
    return null;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  return chunks === null ? null : joinChunks(chunks);
}

/**
 * The public representation boundary. A stranger who does not hold a webhook's
 * address is refused here, before a byte of the body is read; the private owner
 * then verifies the signature and durably admits. This port cannot read,
 * disclose or choose a key, actor or Computer. No rate or run count refuses the
 * sender of a known address.
 */
export function workflowWebhookIngress(options: {
  /** Tests shrink these; every host uses the same ones. */
  limits?: Partial<WebhookIngressLimits>;
  /** Whether the address names a webhook that is on; no key is opened. */
  known(bindingId: string): boolean;
  deliver(delivery: WebhookDelivery): Promise<WebhookAdmission>;
  /** Count a fixed failure category; never log producer-controlled error text. */
  reportReadFailure(kind: "aborted" | "read_failed"): void;
  /** Fixed operational counter only; private owner errors may contain secrets. */
  reportOwnerFailure(): void;
}) {
  const bounds = { ...limits, ...options.limits };
  const reading = Semaphore.makeUnsafe(bounds.bodiesAtOnce);
  const readingAt = new Map<string, Semaphore.Semaphore>();
  const read = (bindingId: string, request: Request) => {
    const address =
      readingAt.get(bindingId) ??
      Semaphore.makeUnsafe(bounds.bodiesAtOncePerAddress);
    readingAt.set(bindingId, address);
    return Effect.promise(() =>
      readBoundedBody(request, bounds, (kind) => {
        options.reportReadFailure(kind);
      }),
    ).pipe(
      (body) => reading.withPermit(body),
      (body) => address.withPermit(body),
      Effect.runPromise,
    );
  };
  return async (bindingId: string, request: Request): Promise<Response> => {
    try {
      if (request.method !== "POST") return workflowWebhookRefusal();
      if (!options.known(bindingId))
        return failureResponse("refused", "authentication_failed");
      if (!headersWithinLimits(request.headers, bounds))
        return workflowWebhookRefusal();
      const body = await read(bindingId, request);
      if (body === null) return workflowWebhookRefusal();
      const outcome = await options.deliver({
        bindingId,
        headers: request.headers,
        body,
      });
      return outcome.status === "refused"
        ? failureResponse("refused", outcome.reason)
        : Response.json(
            { accepted: true, deliveryId: outcome.deliveryId },
            { status: 202, headers: { "cache-control": "no-store" } },
          );
    } catch {
      options.reportOwnerFailure();
      return workflowWebhookRefusal("unavailable");
    }
  };
}
