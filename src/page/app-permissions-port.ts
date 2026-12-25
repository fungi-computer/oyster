import {
  installationCommandIds,
  installationOperationSchema,
} from "../installation-operation.js";
import {
  observeInstallation,
  type InstallationCompletion,
} from "../installation-observer.js";
import {
  installationDeadlineMs,
  installationFailurePhase,
  type InstallationPhase,
} from "@fungi.computer/nacre/app-permissions";
import { instanceRefusalBody } from "../instance-refusal.js";
import * as Schema from "effect/Schema";
import {
  appPermissionPageSchema,
  permissionSaveSchema,
  updateDecisionRequestSchema,
  type AppPermissionsPort,
  type PermissionSubmission,
  type UpdateAnswer,
} from "@fungi.computer/nacre/app-permissions";

/** A settlement the host explains in its own words. */
const failureSchema = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.optionalKey(Schema.NonEmptyString),
    error: Schema.optionalKey(Schema.NonEmptyString),
  }),
);

const signedOut = "you're signed out. Sign in and try again";

function updateAnswer(
  operation: InstallationCompletion,
  onProgress: ((phase: InstallationPhase) => void) | undefined,
): UpdateAnswer {
  if (operation.state === "succeeded") {
    if (operation.installation === null)
      return {
        result: "unconfirmed",
        reason:
          "Oyster recorded completion but the selected version is no longer available. Retry to read the current permissions.",
      };
    onProgress?.("done");
    return { result: "accepted", reason: null };
  }
  if (operation.state === "refused") {
    const phase = installationFailurePhase(operation.code);
    if (phase !== undefined) onProgress?.(phase);
  }
  return {
    result: "refused",
    reason:
      operation.state === "refused"
        ? (instanceRefusalBody(operation.code, operation.requestId).message ??
          `Oyster refused the update: ${operation.code}`)
        : `Oyster lost the executor's acknowledgement (${operation.outcome}). Retry to check the selected version.`,
  };
}

/** Owner-direct transport over Oyster's existing generation/version/digest-fenced grant routes. */
export function createOysterAppPermissionsPort(): AppPermissionsPort {
  const submission = (status: number): PermissionSubmission => {
    if (status === 409) return "stale";
    if (status === 401) throw new Error(signedOut);
    if (status === 403) return "owner_required";
    if (status === 404) return "unavailable";
    return status >= 500 ? "unconfirmed" : "refused";
  };
  const path = (appKey: string) =>
    `/api/installations/${encodeURIComponent(appKey)}/grants`;
  const request = (url: string, init?: RequestInit) =>
    fetch(url, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init?.headers)),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      signal: init?.signal ?? AbortSignal.timeout(30_000),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
  const followUpdate = async (input: {
    appKey: string;
    requestId: string;
    releaseId: string;
    signal: AbortSignal;
    onProgress: ((phase: InstallationPhase) => void) | undefined;
    initial: unknown;
  }): Promise<UpdateAnswer> => {
    const decode = (encoded: unknown) => {
      const operation = installationOperationSchema.parse(encoded);
      if (
        operation.requestId !== input.requestId ||
        operation.requestedInstallationId !== input.appKey ||
        operation.release.releaseId !== input.releaseId
      )
        throw new Error(
          "Oyster returned a receipt for a different update request",
        );
      return operation;
    };
    const initial = decode(input.initial);
    const status = `/api/installations/${encodeURIComponent(input.appKey)}/status?requestId=${encodeURIComponent(input.requestId)}&waitMs=1000`;
    const operation = await observeInstallation({
      requestId: input.requestId,
      initial,
      signal: input.signal,
      onProgress: input.onProgress,
      read: async () => {
        const observed = await request(status, {
          signal: AbortSignal.any([input.signal, AbortSignal.timeout(30_000)]),
        });
        if (!observed.ok)
          throw new Error(
            `Oyster could not read update progress (HTTP ${String(observed.status)})`,
          );
        return decode(await observed.json());
      },
    });
    return updateAnswer(operation, input.onProgress);
  };
  return {
    read: async (appKey) => {
      const response = await request(path(appKey));
      if (response.status === 404) return "unavailable";
      if (response.status === 401) throw new Error(signedOut);
      if (response.status === 403)
        throw new Error("only an owner can see or change them");
      if (!response.ok)
        throw new Error(
          `Oyster answered with error ${String(response.status)}`,
        );
      return appPermissionPageSchema.parse(await response.json());
    },
    submit: async (appKey, pins, changes) => {
      const response = await request(path(appKey), {
        method: "PUT",
        body: JSON.stringify(
          permissionSaveSchema.parse({
            ...pins,
            command: { kind: "change-grants", changes },
          }),
        ),
      });
      return response.ok ? "accepted" : submission(response.status);
    },
    decide: async (appKey, pins, decision, onProgress) => {
      const requestId = installationCommandIds.request.generate();
      const signal = AbortSignal.timeout(installationDeadlineMs + 10_000);
      const response = await request(
        `/api/installations/${encodeURIComponent(appKey)}/update`,
        {
          method: "POST",
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          headers: { Prefer: "respond-async", "Idempotency-Key": requestId },
          body: JSON.stringify(
            updateDecisionRequestSchema.parse({
              storeGeneration: pins.storeGeneration,
              authorityVersion: pins.authorityVersion,
              ...decision,
            }),
          ),
        },
      );
      if (response.status === 202)
        return followUpdate({
          appKey,
          requestId,
          releaseId: decision.releaseId,
          signal,
          onProgress,
          initial: await response.json(),
        });
      if (response.ok) return { result: "accepted", reason: null };
      const failure = Schema.decodeUnknownOption(failureSchema)(
        await response.text(),
      );
      return {
        result: submission(response.status),
        reason:
          response.status === 409
            ? null
            : failure._tag === "Some"
              ? (failure.value.message ?? failure.value.error ?? null)
              : `Oyster did not answer the update request (HTTP ${String(response.status)}). Retry to read the current version. Reference ${requestId}.`,
      };
    },
  };
}
