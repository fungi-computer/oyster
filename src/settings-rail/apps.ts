import { addressKey } from "@fungi.computer/nacre/app-directory";
import {
  workbenchDirectorySchema,
  type WorkbenchDirectory,
} from "@fungi.computer/nacre/workbench-directory";
import * as z from "zod";
import {
  appForkRequestSchema,
  forkableAppsSchema,
} from "@fungi.computer/agar/apps/fork";
import {
  appSourceForkRefusals,
  isAppSourceForkRefusal,
} from "@fungi.computer/puffball/publisher";
import {
  appPermissionPageSchema,
  permissionSaveSchema,
  updateDecisionRequestSchema,
  type PermissionSubmission,
} from "@fungi.computer/nacre/app-permissions";
import {
  appAccessRefusal,
  appPermissionActions,
} from "@fungi.computer/nacre/app-permissions/settings-actions";
import {
  answer,
  oysterPath,
  OysterRouteRefusal,
  type OysterAnswer,
  type OysterAnswerContext,
  type OysterCalls,
} from "./answer.js";

/** What this Oyster's own list of removed Apps says that Settings shows. */
const removedAppsSchema = z.object({
  apps: z.array(
    z.object({
      installationId: z.string(),
      name: z.string(),
      icon: z.string().nullable(),
    }),
  ),
});

/** What this Oyster's fork route says: the copy, or why it made none. */
const forkOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("forked"),
    appId: z.string(),
    repository: z.string(),
  }),
  z.object({
    kind: z.literal("refused"),
    code: z.string().refine(isAppSourceForkRefusal),
    message: z.string(),
  }),
]);

type Saved = Exclude<PermissionSubmission, "cancelled">;

const directoryOf = (oyster: OysterCalls) =>
  oyster.request(
    oysterPath`/api/workbench/directory`,
    workbenchDirectorySchema,
  );

const pageOf = (oyster: OysterCalls, installationId: string) =>
  oyster.request(
    oysterPath`/api/installations/${installationId}/grants`,
    appPermissionPageSchema,
  );

/** The installation behind a key from the App list; null once it is gone. */
const installationIn = (
  { apps }: Pick<WorkbenchDirectory, "apps">,
  appKey: string,
): string | null =>
  apps.find(({ address }) => addressKey(address) === appKey)?.installationId ??
  null;

const refusalText = {
  "own-access":
    "An App can't change its own access. Confirm this change in Oyster's window.",
  "host-approved":
    "Full access and Review approvals are confirmed in Oyster's own window.",
} as const;

/** The installation a change is for, once this App may make it. */
async function changeable(
  { oyster, caller }: Pick<OysterAnswerContext<unknown>, "oyster" | "caller">,
  appKey: string,
  asked: Omit<Parameters<typeof appAccessRefusal>[0], "self">,
): Promise<string | null> {
  const installationId = installationIn(await directoryOf(oyster), appKey);
  if (installationId === null) return null;
  const refusal = appAccessRefusal({
    ...asked,
    self: installationId === caller.installationId,
  });
  if (refusal !== null)
    throw new OysterRouteRefusal(403, refusalText[refusal], refusal);
  return installationId;
}

/** A refused save in the shared editor's words. */
function savedAs(cause: OysterRouteRefusal): Saved {
  if (cause.status === 409) return "stale";
  if (cause.status === 404) return "unavailable";
  if (cause.status === 403) return "owner_required";
  if (cause.status === 400 || cause.status === 422) return "refused";
  if (cause.status >= 500) return "unconfirmed";
  throw cause;
}

/** How this Oyster answers the App permissions page. */
export const appsAnswers: readonly OysterAnswer[] = [
  answer(appPermissionActions.list, ({ oyster }) => directoryOf(oyster)),
  answer(appPermissionActions.read, async ({ input, oyster }) => {
    const installationId = installationIn(
      await directoryOf(oyster),
      input.appKey,
    );
    if (installationId === null) return { kind: "unavailable" as const };
    return {
      kind: "permissions" as const,
      page: await pageOf(oyster, installationId),
    };
  }),
  answer(appPermissionActions.listRemoved, async ({ oyster }) => {
    const { apps } = await oyster.request(
      oysterPath`/api/installations/removed`,
      removedAppsSchema,
    );
    return {
      apps: apps.map(({ installationId, name, icon }) => ({
        appKey: addressKey({ kind: "installation", installationId }),
        name,
        icon,
        // Nothing is paid monthly on an Oyster.
        stoppingPayment: false,
      })),
    };
  }),
  answer(appPermissionActions.forkable, ({ oyster }) =>
    oyster.request(oysterPath`/api/apps/forkable`, forkableAppsSchema),
  ),
  answer(
    appPermissionActions.fork,
    async ({ input: { appKey }, oyster, requestId }) => {
      const app = (await directoryOf(oyster)).apps.find(
        ({ address }) => addressKey(address) === appKey,
      );
      if (app === undefined)
        throw new OysterRouteRefusal(404, "This App is no longer here.");
      const copy = await oyster.request(
        oysterPath`/api/apps/forks`,
        forkOutcomeSchema,
        {
          method: "POST",
          body: appForkRequestSchema.parse({
            platformAppId: app.appId,
            requestId,
          }),
          refusal: forkOutcomeSchema,
        },
      );
      if (copy.kind === "refused")
        throw new OysterRouteRefusal(
          appSourceForkRefusals[copy.code].status,
          copy.message,
          copy.code,
        );
      return { appId: copy.appId, repository: copy.repository };
    },
  ),
  answer(
    appPermissionActions.save,
    async ({ input: { appKey, pins, changes }, ...context }) => {
      const installationId = await changeable(context, appKey, { changes });
      if (installationId === null) return { result: "unavailable" };
      try {
        await context.oyster.request(
          oysterPath`/api/installations/${installationId}/grants`,
          z.unknown(),
          {
            method: "PUT",
            body: permissionSaveSchema.parse({
              ...pins,
              command: { kind: "change-grants", changes },
            }),
          },
        );
        return { result: "accepted" };
      } catch (cause) {
        if (!(cause instanceof OysterRouteRefusal)) throw cause;
        return { result: savedAs(cause) };
      }
    },
  ),
  answer(
    appPermissionActions.decideUpdate,
    async ({ input: { appKey, pins, decision }, ...context }) => {
      const installationId = await changeable(context, appKey, {});
      if (installationId === null)
        return { result: "unavailable", reason: null };
      if (decision.decision === "accept") {
        const { update } = await pageOf(context.oyster, installationId);
        // The answer is pinned to exactly the asks listed here by their digest.
        if (update?.asksDigest !== decision.asksDigest)
          return { result: "stale", reason: null };
        await changeable(context, appKey, { asks: update.asks });
      }
      try {
        // The route answers once the update is installed or refused.
        await context.oyster.request(
          oysterPath`/api/installations/${installationId}/update`,
          z.unknown(),
          {
            method: "POST",
            body: updateDecisionRequestSchema.parse({
              storeGeneration: pins.storeGeneration,
              authorityVersion: pins.authorityVersion,
              ...decision,
            }),
          },
        );
        return { result: "accepted", reason: null };
      } catch (cause) {
        if (!(cause instanceof OysterRouteRefusal)) throw cause;
        const result = savedAs(cause);
        return { result, reason: result === "stale" ? null : cause.message };
      }
    },
  ),
];
