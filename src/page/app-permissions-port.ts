import * as Schema from "effect/Schema";
import {
  appPermissionPageSchema,
  permissionSaveSchema,
  updateDecisionRequestSchema,
  type AppPermissionsPort,
  type PermissionSubmission,
} from "../apps/permissions.js";

/** A settlement the host explains in its own words. */
const failureSchema = Schema.fromJsonString(
  Schema.Struct({ message: Schema.NonEmptyString }),
);

const signedOut = "you're signed out. Sign in and try again";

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
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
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
    decide: async (appKey, pins, decision) => {
      const response = await request(
        `/api/installations/${encodeURIComponent(appKey)}/update`,
        {
          method: "POST",
          body: JSON.stringify(
            updateDecisionRequestSchema.parse({
              storeGeneration: pins.storeGeneration,
              authorityVersion: pins.authorityVersion,
              ...decision,
            }),
          ),
        },
      );
      if (response.ok) return { result: "accepted", reason: null };
      const failure = Schema.decodeUnknownOption(failureSchema)(
        await response.text(),
      );
      return {
        result: submission(response.status),
        reason: failure._tag === "Some" ? failure.value.message : null,
      };
    },
  };
}
