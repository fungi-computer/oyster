import { appSourceForkRefusals } from "@fungi.computer/puffball/publisher";
import { appForkRequestSchema } from "@fungi.computer/agar/apps/fork";
import { sameOriginRequest } from "../request-origin.js";
import { owner, routes as routeTable } from "../authorization.js";
import { bodyLimit } from "hono/body-limit";
import * as Schema from "effect/Schema";
import type { TenantScope } from "../tenant.js";
import type { OysterEnv } from "../host.js";
import type { StandaloneRegistry } from "./registry.js";

/** The owner's browser door; all source selection, copying and retries remain in the registry's shared fork owner. */
export function memberAppForkRoutes(options: {
  scope: TenantScope;
  installationId: string | undefined;
  fork: StandaloneRegistry["forkApp"];
  forkable: StandaloneRegistry["forkableApps"];
}) {
  const routes = routeTable<OysterEnv>();
  routes.get("/api/apps/forkable", owner("direct"), async (context) => {
    context.header("Cache-Control", "private, no-store");
    return context.json({
      appIds: options.installationId
        ? await options.forkable(options.scope.tenantId)
        : [],
    });
  });
  routes.post(
    "/api/apps/forks",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "private, no-store");
      if (!sameOriginRequest(context.req.raw))
        return context.json(
          { error: "Fork requests must come from this Oyster." },
          403,
        );
      if (
        context.req
          .header("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() !== "application/json"
      )
        return context.json({ error: "Fork requests must use JSON." }, 415);
      const body = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Json),
      )(await context.req.text());
      if (body._tag === "None")
        return context.json(
          { error: "The App fork request is invalid JSON." },
          400,
        );
      const input = appForkRequestSchema.safeParse(body.value);
      if (!input.success)
        return context.json({ error: "The App fork request is invalid." }, 400);
      const installationId = options.installationId;
      if (!installationId)
        return context.json(
          { error: "This Oyster has no shell source repository configured." },
          503,
        );
      const result = await options.fork({
        teamId: options.scope.tenantId,
        memberId: principal.actor.memberId,
        platformAppId: input.data.platformAppId,
        installationId,
        repositoryPrefix: options.scope.repositoryPrefix(installationId),
        name: input.data.requestId,
      });
      return context.json(
        result,
        result.kind === "forked"
          ? 200
          : appSourceForkRefusals[result.code].status,
      );
    },
    { middleware: [bodyLimit({ maxSize: 4_096 })] },
  );
  return routes;
}
