import { HTTPException } from "hono/http-exception";
import { LazyImportError } from "./lazy-import.js";
export { LazyImportError } from "./lazy-import.js";

/** A request failure whose public body is owned by the host, never its cause. */
export type RequestFailure = Readonly<
  | { status: 503; body: { error: LazyImportError["code"]; message: string } }
  | { status: 500; body: { error: "internal_error" } }
>;

/** Hosts adapt correlation and logging; the failure decision stays here. */
export type RequestFailureOptions = Readonly<{
  /** Include the host's correlation id when it provides one. */
  requestId?: string | null;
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
    console.error("Oyster request failure", cause);
  else await options.report(cause, failure);
  return Response.json(
    options.requestId === undefined
      ? failure.body
      : { ...failure.body, requestId: options.requestId },
    { status: failure.status, headers: { "Cache-Control": "no-store" } },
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
      { status: 500, body: { error: "internal_error" } },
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
