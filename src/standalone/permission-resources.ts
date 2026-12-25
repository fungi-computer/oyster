import type { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { workbenchComputerDirectorySchema } from "@fungi.computer/nacre/workbench-directory";
import type { OysterHost } from "../host.js";
import { oysterPrincipalIsOwner } from "../authorization.js";
import type { OysterAgents } from "../agents.js";
import {
  agentOptions,
  type ResourceOption,
} from "@fungi.computer/nacre/app-permissions";
import type { StandaloneRegistryRpc } from "./registry.js";

/** The existing owner picker includes its configured Computer as well as the fleet. */
export function standalonePermissionResources(
  registry: Pick<StandaloneRegistryRpc, "computerFleet">,
  agents: Pick<OysterAgents, "list">,
): NonNullable<OysterHost["permissionResources"]> {
  return async (principal) => {
    if (!oysterPrincipalIsOwner(principal))
      throw new HTTPException(403, { message: "Owner only" });
    const resources: ResourceOption[] = [
      ...agentOptions(
        await agents.list(),
        await agents.list({ archived: true }),
      ),
    ];
    // Follow the native picker cursor, as inventory.ids() does for inventory.
    // A transport failure refuses the read; it is never an empty directory.
    resources.push(
      ...(
        await standaloneComputerChoices(registry, principal.actor.memberId)
      ).map((computer) => ({
        kind: "computer" as const,
        id: computer.computerId,
        label: computer.name,
      })),
    );
    return resources;
  };
}

/** The configured Computer and real fleet, through the registry's current owner admission. */
export async function standaloneComputerChoices(
  registry: Pick<StandaloneRegistryRpc, "computerFleet">,
  memberId: string,
) {
  const computers: { computerId: string; name: string }[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: z.output<typeof workbenchComputerDirectorySchema> =
      workbenchComputerDirectorySchema.parse(
        await registry.computerFleet(memberId, {
          operation: "choices",
          page: { offset, limit: 100 },
        }),
      );
    computers.push(...page.computers);
    offset = page.nextOffset;
  }
  return computers;
}
