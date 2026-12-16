import { requestFailureResponse } from "./request-failure.js";
import { correlationKey } from "@fungi.computer/cairn";
import * as Schema from "effect/Schema";
import { describeFailureChain } from "@fungi.computer/puffball/failure-facts";
import { HTTPException } from "hono/http-exception";
import type { ErrorHandler } from "hono";
import { routePath } from "hono/route";

/** A host door's closed refusal vocabulary and diagnostic identity. */
export const doorFailureSchema = Schema.Struct({
  code: Schema.Literals([
    "invalid_principal",
    "wrong_team",
    "actor_not_allowed",
    "suspended",
    "app_rail_unconfigured",
    "unavailable",
  ]),
  ref: Schema.String.check(Schema.isUUID(4)),
  // Null means the producer has not yet reported this failure.
  stage: Schema.NullOr(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  ),
});
/** The safe failure record; original causes stay with the reporting host. */
export type DoorFailure = typeof doorFailureSchema.Type;
/** One of the closed host door refusal codes. */
export type DoorErrorCode = DoorFailure["code"];
/** Host logging adapter. Called once, at the first boundary, with the original cause. */
export type DoorFailureReporter = (
  failure: DoorFailure,
  cause: unknown,
) => void;

const wireSchema = Schema.fromJsonString(
  Schema.Struct({
    ...doorFailureSchema.fields,
    code: Schema.TemplateLiteralParser([
      "door:",
      doorFailureSchema.fields.code,
    ]),
  }),
);
const readWire = Schema.decodeUnknownOption(wireSchema, {
  onExcessProperty: "error",
});
const writeWire = Schema.encodeSync(wireSchema);

/**
 * RPC retains only Error.message. The bounded envelope carries the same code,
 * reference and reporting stage through each hop; it never includes cause text.
 */
export class DoorError extends Error {
  /** The same canonical record for RPC result values and thrown errors. */
  readonly failure: DoorFailure;
  constructor(
    readonly code: DoorErrorCode,
    metadata: Pick<DoorFailure, "ref" | "stage"> = {
      ref: correlationKey(),
      stage: null,
    },
  ) {
    super(writeWire({ ...metadata, code: ["door:", code] }));
    this.failure = { code, ref: metadata.ref, stage: metadata.stage };
    this.name = "DoorError";
  }
}

/** Decode only the representation the owned RPC producer emits. */
export function decodeDoorFailure(cause: unknown): DoorFailure | null {
  // A 256-character stage plus escaping, UUID, code and JSON syntax fits in 2 KiB.
  if (!(cause instanceof Error) || cause.message.length > 2048) return null;
  const parsed = readWire(cause.message);
  return parsed._tag === "Some"
    ? { ...parsed.value, code: parsed.value.code[1] }
    : null;
}

/** Read a refusal code after RPC drops the Error subclass and its properties. */
export function doorErrorCode(cause: unknown): DoorErrorCode | null {
  return decodeDoorFailure(cause)?.code ?? null;
}

/** Domain refusals keep their owning module's current transport contract. */
export type DoorOperationOptions = Readonly<{
  /** Supply the host's structured cause logger. */
  report?: DoorFailureReporter;
  /** Preserve expected domain refusals; storage failures must still be sealed. */
  preserve?: (cause: unknown) => boolean;
}>;

/** Invoke a producer operation, sealing synchronous throws and Promise rejections once. */
export function doorOperation<T>(
  stage: string,
  operation: () => Promise<T>,
  options?: DoorOperationOptions,
): Promise<T>;
export function doorOperation<T>(
  stage: string,
  operation: () => T,
  options?: DoorOperationOptions,
): T;
export function doorOperation<T>(
  stage: string,
  operation: () => T | Promise<T>,
  options: DoorOperationOptions = {},
): T | Promise<T> {
  const seal = (cause: unknown): never => {
    if (options.preserve?.(cause) === true) throw cause;
    throw doorFailureAt(cause, stage, options.report ?? reportDoorFailure);
  };
  try {
    const result = operation();
    return result instanceof Promise
      ? Promise.resolve<T>(result).catch(seal)
      : result;
  } catch (cause) {
    return seal(cause);
  }
}

/** Keep RPC representation handling at the host's binding adapter. */
export async function withDoorFailures<T>(
  operation: () => T,
): Promise<Awaited<T>> {
  try {
    return await operation();
  } catch (cause) {
    const decoded = decodeDoorFailure(cause);
    if (decoded === null) throw cause;
    throw new DoorError(decoded.code, decoded);
  }
}

/** Seal and report a failure once; later boundaries preserve its identity. */
export function doorFailureAt(
  cause: unknown,
  stage: string,
  report: DoorFailureReporter = reportDoorFailure,
): DoorError {
  const failure = reportAt(
    cause instanceof DoorError ? decodeDoorFailure(cause) : null,
    cause,
    stage,
    report,
  );
  return new DoorError(failure.code, failure);
}

function reportAt(
  decoded: DoorFailure | null,
  cause: unknown,
  stage: string,
  report: DoorFailureReporter,
): DoorFailure {
  if (decoded !== null && decoded.stage !== null) return decoded;
  const failure: DoorFailure = {
    code: decoded?.code ?? "unavailable",
    ref: decoded?.ref ?? correlationKey(),
    stage,
  };
  report(failure, cause);
  return failure;
}

/** Safe default sink for Oyster hosts; bindings may supply their structured logger. */
const reportDoorFailure: DoorFailureReporter = (failure, cause) => {
  console.error(
    JSON.stringify({
      event: "host_door_failed",
      ...failure,
      cause: describeFailureChain(cause),
    }),
  );
};

/** One public refusal classification, including concealment and safe copy. */
export type DoorFailureDescription = Readonly<{
  status: 403 | 404 | 503;
  category: "denied" | "not_found" | "suspended" | "unavailable";
  body: Readonly<{
    error: string;
    code: DoorErrorCode | "not_found";
    ref?: string;
  }>;
}>;

/** Adapt a decoded refusal into a host or resource's existing HTTP contract. */
export function describeDoorFailure(
  code: DoorErrorCode,
  deniedStatus: 403 | 404,
  diagnostic?: Pick<DoorFailure, "ref" | "stage">,
): DoorFailureDescription {
  const policy = {
    invalid_principal: {
      status: deniedStatus,
      category: "denied",
      error: "Invalid caller identity",
    },
    wrong_team: { status: 404, category: "not_found", error: "Not found" },
    actor_not_allowed: {
      status: deniedStatus,
      category: "denied",
      error: "Forbidden",
    },
    suspended: {
      status: deniedStatus,
      category: "suspended",
      error: "This Team is suspended",
    },
    app_rail_unconfigured: {
      status: 503,
      category: "unavailable",
      error: "App execution is not configured",
    },
    unavailable: {
      status: 503,
      category: "unavailable",
      error: "The service is unavailable. Try again",
    },
  } satisfies Record<
    DoorErrorCode,
    {
      status: 403 | 404 | 503;
      category: DoorFailureDescription["category"];
      error: string;
    }
  >;
  const selected = policy[code];
  if (selected.status === 404)
    return {
      status: 404,
      category: "not_found",
      body: { error: "Not found", code: "not_found" },
    };
  // A reference is public only after a boundary has actually reported it.
  const body =
    diagnostic?.stage == null
      ? { error: selected.error, code }
      : {
          error: `${selected.error}. Reference: ${diagnostic.ref}`,
          code,
          ref: diagnostic.ref,
        };
  return { status: selected.status, category: selected.category, body };
}

/**
 * One HTTP policy for host door failures. Hidden denials disclose neither their
 * code nor diagnostic identity; unexpected exceptions expose only a log reference.
 */
export async function doorFailureResponse(
  cause: unknown,
  boundary: Readonly<{
    deniedStatus: 403 | 404;
    /** Only an owned binding may assert RPC provenance. Local exceptions stay untrusted. */
    transport?: "rpc";
    stage: string;
    report?: DoorFailureReporter;
  }>,
): Promise<Response> {
  if (cause instanceof HTTPException) return cause.getResponse();
  const decoded =
    cause instanceof DoorError || boundary.transport === "rpc"
      ? decodeDoorFailure(cause)
      : null;
  if (decoded === null) {
    const ref = correlationKey();
    return requestFailureResponse(cause, {
      requestId: ref,
      report: (original) => {
        (boundary.report ?? reportDoorFailure)(
          { code: "unavailable", ref, stage: boundary.stage },
          original,
        );
      },
    });
  }
  const failure = reportAt(
    decoded,
    cause,
    boundary.stage,
    boundary.report ?? reportDoorFailure,
  );
  const description = describeDoorFailure(
    failure.code,
    boundary.deniedStatus,
    failure,
  );
  return Response.json(description.body, { status: description.status });
}

/** Oyster's HTTP door boundary; authentication still belongs to the route requirements. */
export const doorFailureHandler: ErrorHandler = (cause, context) =>
  doorFailureResponse(cause, {
    deniedStatus: 403,
    stage: `http.${context.req.method} ${routePath(context)}`,
  });
