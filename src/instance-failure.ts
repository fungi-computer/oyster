import { correlationKey } from "@fungi.computer/cairn";
import { reportedFailure } from "./reported-failure.js";
import { reportFailureAt } from "@fungi.computer/agar/failure";
import { AppFailure } from "@fungi.computer/agar/failure-effect";
import { failureDiagnostic } from "./cause-class.js";
import { FrameFailureError } from "./frame-failure.js";
import type { InstanceFailure } from "./host.js";
import { AppInstanceError } from "./index.js";

/**
 * The App's own backend code failed. It is classified once, where the failure
 * came back through the guest facet; `report` writes that one log line with
 * the reference the person sees. The guest's text never becomes the reason.
 */
export function appBackendFailure(
  cause: unknown,
  stage: string,
  report: (ref: string) => void,
): AppFailure {
  const ref = correlationKey();
  const failure = reportFailureAt(
    { reason: "backend_error", retryable: false, ref, stage: null },
    cause,
    stage,
    () => {
      report(ref);
    },
  );
  return new AppFailure(failure, { cause });
}

/**
 * Settle one failed Instance operation: every failure states a reason and the
 * reference of its one log line. A host refusal keeps its code; the frame's
 * recorded failure and an App backend failure keep their reason; anything
 * else is our bug, reported here once as `internal`.
 */
export function instanceFailure(
  cause: unknown,
  stage: string,
): InstanceFailure {
  if (cause instanceof AppInstanceError)
    return {
      code: cause.code,
      causeClass: failureDiagnostic(cause).causeClass,
    };
  if (cause instanceof FrameFailureError) {
    const { failure, ref } = cause;
    console.error("AppInstance failure", {
      stage,
      code: failure.reason === "not_offered" ? "binding_unavailable" : "failed",
      reason: failure.reason,
      ref,
    });
    const failed = {
      code: "failed" as const,
      causeClass: failureDiagnostic(cause).causeClass,
      reason: failure.reason,
      ref,
    };
    if (failure.reason === "approval_required")
      return { ...failed, approval: failure.approval };
    if (failure.reason === "not_offered")
      return { ...failed, where: failure.where };
    if (
      failure.reason === "permission_changed" ||
      failure.reason === "read_only"
    )
      return {
        ...failed,
        where: { binding: failure.binding, method: failure.method, path: "" },
      };
    return {
      ...failed,
      where: {
        binding: failure.binding,
        method: failure.method,
        path: failure.path,
      },
    };
  }
  if (
    cause instanceof AppFailure &&
    cause.reason === "backend_error" &&
    cause.ref !== undefined
  )
    return {
      code: "failed",
      causeClass: failureDiagnostic(cause.cause).causeClass,
      reason: "backend_error",
      ref: cause.ref,
    };
  return reportedFailure("internal", cause, stage);
}
