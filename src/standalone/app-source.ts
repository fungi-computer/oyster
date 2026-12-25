import { memberAppForkRoutes } from "./member-app-forks.js";
import { owner, routes as routeTable, type Routes } from "../authorization.js";
import { bodyLimit } from "hono/body-limit";
import * as Schema from "effect/Schema";
import { AppInstanceError } from "../index.js";
import { projectAppCatalog } from "@fungi.computer/nacre/app-directory";
import {
  catalogFrameMethods,
  appForkInputSchema,
  appForkResultSchema,
} from "../catalog-frame.js";
import {
  parseTemplateSeedClaim,
  TEMPLATE_SEED_CLAIM_MAX_BYTES,
} from "../source/index.js";
import type { TenantScope } from "../tenant.js";
import type { OysterBindingResult } from "../workers.js";
import type { OysterEnv } from "../host.js";
import type { InvocationFrame } from "../invocation.js";
import type { StandaloneRegistry } from "./registry.js";

/** The standalone App source binding needs the Git-capable registry, by
 * identity: `worker.ts` exports `StandaloneRegistry` as the `REGISTRY`
 * binding's class, so this Instance's env sees that same object. */
export type AppSourceBindingEnv = Readonly<{
  REGISTRY: DurableObjectNamespace<StandaloneRegistry>;
  OYSTER_HOME_INSTALLATION?: string;
}>;

/** `catalogFrameMethods.APPS`'s descriptors already decode to
 * `OysterBindingResult` at their owner (`catalog-frame.ts`); no re-typing
 * is needed here. */
export const appSourceFrameMethods = catalogFrameMethods;

/** Serve `APPS.catalog`/`APPS.fork`; `fork` is admitted only for the tenant owner,
 * re-checked here (never trusted from a stale captured frame). */
export async function dispatchAppSourceBinding(
  env: AppSourceBindingEnv,
  scope: TenantScope,
  frame: InvocationFrame,
  method: string,
  args: readonly unknown[],
): Promise<OysterBindingResult> {
  const registry = env.REGISTRY.getByName(scope.durableName("registry"));
  if (method === "catalog")
    return projectAppCatalog(await registry.directory());
  if (method !== "fork") throw new AppInstanceError("revoked");
  if (
    frame.facts.subject.kind !== "call" ||
    frame.facts.subject.context.actor.kind !== "member" ||
    frame.facts.subject.context.role !== "owner"
  )
    throw new AppInstanceError("revoked");
  const [input] = Schema.decodeUnknownSync(Schema.Tuple([appForkInputSchema]))(
    args,
  );
  const installationId = frame.facts.selection.owner.id;
  const result = await registry.forkApp({
    teamId: scope.tenantId,
    memberId: frame.facts.subject.context.actor.memberId,
    platformAppId: input.platformAppId,
    installationId,
    repositoryPrefix: scope.repositoryPrefix(installationId),
    name: input.name,
  });
  return Schema.decodeUnknownSync(appForkResultSchema)(result);
}

/** The refusal a template-source Git exchange returns when this Oyster's
 * git storage cannot serve it. */
const templateSourceUnavailable = {
  code: "source_unavailable",
  error:
    "This Oyster's git storage is unavailable, so it cannot hold App sources. Starter Apps need a deployed Oyster.",
} as const;

/** Operator-only: seed one App's editable source template (`install-apps.mjs`).
 * Each route declares the owner requirement (`authorization.ts`).
 * The operator `git push`es the projected source to
 * `/api/apps/:appId/source.git`, then claims that head here. */
export function appSourceOwnerRoutes(
  env: AppSourceBindingEnv,
  scope: TenantScope,
): Routes<OysterEnv> {
  const routes = routeTable<OysterEnv>();
  const registry = () => env.REGISTRY.getByName(scope.durableName("registry"));
  routes.include(
    memberAppForkRoutes({
      scope,
      installationId: env.OYSTER_HOME_INSTALLATION,
      fork: (input) => registry().forkApp(input),
      forkable: (teamId) => registry().forkableApps(teamId),
    }),
  );
  routes.on(
    ["GET", "POST"],
    "/api/apps/:appId/source.git/:suffix{info/refs|git-upload-pack|git-receive-pack}",
    owner("direct-or-app"),
    async (context) => {
      try {
        return await registry().exchangeTemplateSource(
          context.req.param("appId"),
          context.req.param("suffix"),
          context.req.raw,
        );
      } catch {
        // Git storage this Oyster cannot reach (a local `oyster try` has no
        // Cloudflare Artifacts): a typed refusal Git prints, not a bare 500.
        return Response.json(templateSourceUnavailable, { status: 503 });
      }
    },
  );
  routes.put(
    "/api/apps/:appId/source",
    owner("direct-or-app"),
    async (context) => {
      const claim = parseTemplateSeedClaim(await context.req.text());
      if (claim === null) return context.json({ kind: "invalid" }, 400);
      const result = await registry().publishSource(
        context.req.param("appId"),
        claim,
        scope.tenantId,
      );
      const status =
        result.kind === "recorded" || result.kind === "existing"
          ? 200
          : result.kind === "conflict"
            ? 409
            : 503;
      return Response.json(result, { status });
    },
    {
      middleware: [
        bodyLimit({
          maxSize: TEMPLATE_SEED_CLAIM_MAX_BYTES,
          onError: (context) => context.json({ kind: "invalid" }, 413),
        }),
      ],
    },
  );
  return routes;
}
