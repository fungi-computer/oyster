import {
  appForkRequestSchema,
  forkableAppsSchema,
  readAppForkResponse,
  type AppForkPort,
} from "@fungi.computer/agar/apps/fork";
import type { Json } from "effect/Schema";
import { NetworkRequestError } from "@fungi.computer/agar/errors";

/** This Oyster's source owner, reached with the signed-in member's session. */
export const createAppForks = (
  json: (path: string) => Promise<Json>,
): AppForkPort => ({
  fork: async (raw) => {
    const input = appForkRequestSchema.parse(raw);
    const response = await fetch("/api/apps/forks", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Origin: window.location.origin,
      },
      body: JSON.stringify(input),
    }).catch((cause: unknown) => {
      throw cause instanceof TypeError
        ? new NetworkRequestError({ cause })
        : cause;
    });
    return readAppForkResponse(response);
  },
  forkable: async () =>
    forkableAppsSchema.parse(await json("/api/apps/forkable")).appIds,
});
