import { callInputRefusal } from "./apps/method-input.js";
import { installationTimeoutMessage } from "@fungi.computer/nacre/app-permissions";
import * as Schema from "effect/Schema";
import { BootGateError, bootFailureSchema } from "./boot-gate.js";
import type { AppInstanceErrorCode } from "./index.js";
import type { InstanceFailure } from "./host.js";
import type { appBackendRefusalSchema } from "@fungi.computer/agar/backend";
import type * as z from "zod";

const conflicts: ReadonlySet<string> = new Set([
  "conflicting_owner_state",
  "preempted",
  "stale_authority",
  "instance_release_mismatch",
  "release_no_longer_matches_instance",
  "state_schema_migration_unsupported",
]);

/** The retained HTTP meaning of a known Instance refusal, never generic failed. */
export function instanceRefusalStatus(code: AppInstanceErrorCode): number {
  if (bootFailureSchema.safeParse(code).success) return 422;
  return conflicts.has(code) ? 409 : 403;
}

/** The host-authored settlement for an installation that changed nothing. */
export const installationNotAppliedMessage =
  "The new release was not applied: Oyster could not prepare it. The previous release is still installed; install again to retry.";

/** The host-authored settlement for a committed release whose backend would not start. */
export const installationNotActivatedMessage =
  "The new release was selected, but its backend did not start. Install again to retry activation.";

/** The host-authored settlement when what an update adds could not be worked out. */
const runningReleaseUnavailableMessage =
  "Nothing changed: Oyster could not read the App's current version, so it cannot tell what this update adds. Try again.";

/** The host-authored settlement for a version only the owner can approve. */
export const needsConsentMessage =
  "Nothing changed: this version asks for access that only you can approve. If the App is already installed, it keeps running its current version; open Oyster to review the update.";

/** Whether a settled install is waiting for the owner rather than failed. */
export async function isWaitingForOwner(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  const body = Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({ error: Schema.Literal("needs_consent") }),
    ),
  )(await response.clone().text());
  return body._tag === "Some";
}

/** Only closed host-authored reasons produce a caller-facing message. */
export function instanceRefusalBody(code: string, requestId?: string) {
  const reference =
    requestId === undefined ? "" : ` Internal error, ref ${requestId}.`;
  if (code === "installation_execution_failed")
    return {
      error: code,
      message: `Oyster could not complete the update.${reference} Retry to check its current state.`,
    };
  const timeout = installationTimeoutMessage(code);
  if (timeout !== null) return { error: code, message: timeout };
  if (code === "installation_not_applied")
    return { error: code, message: installationNotAppliedMessage + reference };
  if (code === "installation_not_activated")
    return {
      error: code,
      message: installationNotActivatedMessage + reference,
    };
  if (code === "running_release_unavailable")
    return { error: code, message: runningReleaseUnavailableMessage };
  if (code === "needs_consent")
    return { error: code, message: needsConsentMessage };
  const boot = bootFailureSchema.safeParse(code);
  return boot.success
    ? { error: boot.data, message: new BootGateError(boot.data).message }
    : { error: code };
}

/**
 * The HTTP answer for a refused or failed Instance operation. A failed
 * execution always states its reason and log reference in the closed body
 * App pages decode; it was logged once where it was first classified.
 */
export function instanceRefusal(failure: InstanceFailure): Response {
  if (failure.code === "failed") {
    const { reason, ref, approval, where, size } = failure;
    if (size !== undefined) return callInputRefusal(size);
    // An access decision, not a host outage: 403 names what is missing.
    const status =
      reason === "not_offered"
        ? 501
        : reason === "permission_changed" || reason === "approval_required"
          ? 403
          : reason === "internal" || reason === "binding_reply_invalid"
            ? 500
            : 502;
    const body: z.input<typeof appBackendRefusalSchema> = {
      error: "App execution unavailable",
      reason,
      ref,
      ...(approval !== undefined && { approval }),
      ...(where !== undefined && { where }),
    };
    return Response.json(body, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { code } = failure;
  return Response.json(instanceRefusalBody(code), {
    status: instanceRefusalStatus(code),
  });
}
