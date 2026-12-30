import { requestFailureResponse } from "./request-failure.js";
import { correlationKey } from "@fungi.computer/cairn";
import * as z from "zod";
import {
  databaseUnavailableMessage,
  doorFailureSchema,
  reportFailureAt,
  type AppFailureWire,
  type DoorFailure,
} from "@fungi.computer/agar/failure";
export { doorFailureSchema } from "@fungi.computer/agar/failure";
export type { DoorFailure } from "@fungi.computer/agar/failure";
import { describeFailureChain } from "@fungi.computer/puffball/failure-facts";
import { HTTPException } from "hono/http-exception";
import type { ErrorHandler } from "hono";
import { routePath } from "hono/route";

/** One of the closed host door refusal codes. */
export type DoorErrorCode = DoorFailure["code"];
/** Host logging adapter. Called once at the first owned boundary. */
export type DoorFailureReporter = (
  failure: DoorFailure,
  cause: unknown,
) => void;

function asFailure(failure: DoorFailure): AppFailureWire {
  return {
    reason: failure.code,
    retryable:
      failure.code === "unavailable" ||
      failure.code === "database_unavailable" ||
      failure.code === "connection_lost" ||
      failure.code === "timeout" ||
      failure.code === "refused",
    ref: failure.ref,
    stage: failure.stage,
  };
}
function asDoor(failure: AppFailureWire): DoorFailure {
  return doorFailureSchema.parse({
    code: failure.reason,
    ref: failure.ref,
    stage: failure.stage ?? null,
  });
}

// RPC keeps only Error.message. The door's own bounded envelope carries the
// code, reference and reporting stage through each hop, never cause text; a
// 256-character stage plus escaping, UUID, code and JSON syntax fits in 2 KiB.
// Built on first use: idle host isolates keep no failure schemas alive.
const doorWireSchema = z.lazy(() => {
  const door = doorFailureSchema.unwrap();
  return z
    .string()
    .max(2048)
    .transform((text, context) => {
      try {
        return z.json().parse(JSON.parse(text));
      } catch {
        context.addIssue({ code: "custom", message: "Invalid door JSON" });
        return z.NEVER;
      }
    })
    .pipe(
      z.strictObject({
        code: z.templateLiteral(["door:", door.shape.code]),
        ref: door.shape.ref,
        stage: door.shape.stage,
      }),
    );
});
function doorErrorCodeOf(wire: `door:${DoorErrorCode}`): DoorErrorCode {
  return doorFailureSchema
    .unwrap()
    .shape.code.parse(wire.slice("door:".length));
}

/** A door adapter over Agar's bounded, report-once failure transport. */
export class DoorError extends Error {
  readonly failure: DoorFailure;
  constructor(
    readonly code: DoorErrorCode,
    metadata: Pick<DoorFailure, "ref" | "stage"> = {
      ref: correlationKey(),
      stage: null,
    },
  ) {
    const failure = doorFailureSchema.parse({ code, ...metadata });
    super(JSON.stringify({ ...failure, code: `door:${failure.code}` }));
    this.failure = failure;
    this.name = "DoorError";
  }
}

/**
 * Decode a door refusal from its own host envelope. An App's failure envelope
 * never states a door code: Agar's App-reachable encoder refuses them.
 */
export function decodeDoorFailure(cause: unknown): DoorFailure | null {
  if (!(cause instanceof Error)) return null;
  const parsed = doorWireSchema.safeParse(cause.message);
  return parsed.success
    ? { ...parsed.data, code: doorErrorCodeOf(parsed.data.code) }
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
  const failure =
    decoded === null
      ? { reason: "unavailable" as const, retryable: true }
      : asFailure(decoded);
  return asDoor(
    reportFailureAt(failure, cause, stage, (record, original) => {
      report(asDoor(record), original);
    }),
  );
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
      error: "You're not signed in, or your sign-in ended. Sign in again",
    },
    unknown: {
      status: 503,
      category: "unavailable",
      error: "The Agent could not read its Home because of an internal error",
    },
    connection_lost: {
      status: 503,
      category: "unavailable",
      error: "The connection to the Agent was lost. Try again",
    },
    timeout: {
      status: 503,
      category: "unavailable",
      error: "The Agent took too long to answer. Try again",
    },
    refused: {
      status: 503,
      category: "unavailable",
      error: "The Agent refused the connection. Try again",
    },
    denied: {
      status: deniedStatus,
      category: "denied",
      error: "This App cannot use that Computer",
    },
    lease_expired: {
      status: deniedStatus,
      category: "denied",
      error: "Access to this Computer expired. Refresh and try again",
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
      error: "Apps aren't set up to run here yet",
    },
    unavailable: {
      status: 503,
      category: "unavailable",
      error: "The service is unavailable. Try again",
    },
    database_unavailable: {
      status: 503,
      category: "unavailable",
      error: databaseUnavailableMessage,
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
  // A reference is public only after a boundary has actually reported it. An
  // outage of our database says all there is to say without one.
  const body =
    diagnostic?.stage == null || code === "database_unavailable"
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
      ref,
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
