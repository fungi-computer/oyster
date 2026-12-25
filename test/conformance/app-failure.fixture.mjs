import { z } from "zod";

import { selectionOf } from "@fungi.computer/oyster";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import {
  createOyster,
  parseRelease,
  verifyRelease,
} from "@fungi.computer/oyster/host";
import { r2ArtifactStore } from "@fungi.computer/oyster/cloudflare";
import { defaultTenant } from "@fungi.computer/oyster/tenant";
import { approvedInstallation } from "@fungi.computer/oyster/testing";
import {
  ownerKeyAuth,
  oysterWorkerHost,
  registryOwnerSessions,
} from "@fungi.computer/oyster/workers";

export {
  OysterRegistry,
  OysterInstance,
  OysterBinding,
  OysterInstallationExecutor,
} from "@fungi.computer/oyster/workers";

const { Response, URL } = globalThis;

/** Real Registry, Instance, native facet, host HTTP and page bridge. */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ ready: true });
    const registry = env.REGISTRY.getByName("registry");
    const auth = ownerKeyAuth(
      env.OYSTER_OWNER_KEY,
      "owner",
      registryOwnerSessions(() => registry),
    );
    if (url.pathname === "/__failure/setup" && request.method === "POST") {
      if ((await auth.authenticate(request)).kind !== "admitted")
        return new Response("Unauthorized", { status: 401 });
      const input = z
        .strictObject({ release: z.unknown() })
        .parse(await request.json());
      const release = parseRelease(input.release);
      const verified = await verifyRelease(
        r2ArtifactStore(env.RELEASES),
        release,
      );
      if (verified.declaration === null)
        throw new Error("Probe declaration missing");
      const installation = await approvedInstallation({
        installationId: "failure-probe",
        instanceId: instanceIds.instance.generate(),
        release,
        declaration: verified.declaration,
      });
      const committed = await registry.compareAndPut(
        installation,
        0,
        await registry.generation(),
      );
      if (!committed.ok) throw new Error("Probe installation changed");
      const applied = await env.INSTANCES.getByName(
        selectionOf(installation).instanceId,
      ).apply(
        { ...selectionOf(installation), status: installation.status },
        release,
        undefined,
        { tenantId: defaultTenant, origin: env.OYSTER_ORIGIN },
      );
      if (!applied.ok) throw new Error("Probe backend did not boot");
      return Response.json({ installationId: installation.installationId });
    }
    return createOyster(oysterWorkerHost(env, auth)).fetch(request);
  },
};
