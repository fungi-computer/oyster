import { correlationKey } from "@fungi.computer/cairn";
import { reportFailureAt } from "@fungi.computer/agar/failure";
import { failureDiagnostic } from "./cause-class.js";
import type { InstanceFailure } from "./host.js";

// Kept apart from the Instance's failure classifier: host routes the page
// bundle reaches import this without the Workers runtime behind frames.

/**
 * Report one failure the host classified itself, once, under a fresh
 * reference: `internal` is our bug, `backend_error` the App's own code.
 */
export function reportedFailure(
  reason: "internal" | "backend_error",
  cause: unknown,
  stage: string,
  /** The log line's subject and any bounded fields beside the cause. */
  line: Readonly<{
    subject: string;
    fields?: Readonly<Record<string, number>>;
  }> = { subject: "AppInstance failure" },
): Extract<InstanceFailure, { code: "failed" }> {
  const diagnostic = failureDiagnostic(cause);
  const ref = correlationKey();
  reportFailureAt(
    { reason, retryable: false, ref, stage: null },
    cause,
    stage,
    () => {
      console.error(line.subject, {
        ...line.fields,
        stage,
        code: "failed",
        reason,
        ref,
        ...diagnostic,
      });
    },
  );
  return { code: "failed", causeClass: diagnostic.causeClass, reason, ref };
}
