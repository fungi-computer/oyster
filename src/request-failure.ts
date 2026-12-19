import { correlationKey } from "@fungi.computer/cairn";
import { AppFailureCodec } from "@fungi.computer/agar/failure";
import { HTTPException } from "hono/http-exception";
import { LazyImportError } from "./lazy-import.js";
export { LazyImportError } from "./lazy-import.js";

/**
 * A request failure whose public body is owned by the host, never its cause.
 * An unhandled one is our bug: it carries the ref of its one log line.
 */
export type RequestFailure = Readonly<
  | { status: 503; body: { error: LazyImportError["code"]; message: string } }
  | { status: 500; ref: string }
>;

/** Hosts adapt correlation and logging; the failure decision stays here. */
export type RequestFailureOptions = Readonly<{
  /** Include the host's correlation id when it provides one. */
  requestId?: string | null;
  /** The ref an unhandled failure is reported and shown under; fresh if absent. */
  ref?: string;
  /** Report this failure once with the host's context and the original cause. */
  report?: (cause: unknown, failure: RequestFailure) => void | Promise<void>;
}>;

/** Report once and serialize only the owner's public failure body. */
async function failureResponse(
  cause: unknown,
  failure: RequestFailure,
  options: RequestFailureOptions,
): Promise<Response> {
  if (options.report === undefined)
    console.error("Oyster request failure", cause, failure);
  else await options.report(cause, failure);
  const headers = { "Cache-Control": "no-store" };
  if (failure.status === 500) {
    // The stated App failure body pages decode: reason and the logged ref.
    const response = AppFailureCodec.toResponse({
      reason: "internal",
      retryable: false,
      ref: failure.ref,
      stage: "request",
    });
    response.headers.set("Cache-Control", headers["Cache-Control"]);
    return response;
  }
  return Response.json(
    options.requestId === undefined
      ? failure.body
      : { ...failure.body, requestId: options.requestId },
    { status: failure.status, headers },
  );
}

/** Recognize host-owned failures without consuming another module's domain error. */
function knownFailureResponse(
  cause: unknown,
  options: RequestFailureOptions,
): Response | Promise<Response> | undefined {
  if (cause instanceof HTTPException) return cause.getResponse();
  if (cause instanceof LazyImportError)
    return failureResponse(
      cause,
      {
        status: 503,
        body: { error: cause.code, message: cause.message },
      },
      options,
    );
  return undefined;
}

/** Preserve intentional responses; name known failures and keep unknown text private. */
export async function requestFailureResponse(
  cause: unknown,
  options: RequestFailureOptions = {},
): Promise<Response> {
  return (
    knownFailureResponse(cause, options) ??
    failureResponse(
      cause,
      { status: 500, ref: options.ref ?? correlationKey() },
      options,
    )
  );
}

/** Handle known pre-host failures; leave other domain errors to the surrounding host. */
export async function serveRequest(
  run: () => Promise<Response>,
  options: RequestFailureOptions = {},
): Promise<Response> {
  try {
    return await run();
  } catch (cause) {
    const response = knownFailureResponse(cause, options);
    if (response === undefined) throw cause;
    return response;
  }
}
