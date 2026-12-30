import type { OysterEnv } from "../host.js";
import { owner, routes, type Routes } from "../authorization.js";

/**
 * The owner's counts-only read of one Agent's live goals, loops and schedules
 * by the cause of the work each continues. Owner-direct, so no App reads it.
 */
export function standaloneAutomationCauseRoutes<Counts extends object>(
  read: (agentId: string) => Promise<Counts | null>,
): Routes<OysterEnv> {
  const table = routes<OysterEnv>();
  table.get(
    "/api/agents/:agentId/automation-causes",
    owner("direct"),
    async (context) => {
      context.header("Cache-Control", "no-store");
      const counts = await read(context.req.param("agentId"));
      return counts === null
        ? context.json({ error: "not_found" }, 404)
        : context.json(counts);
    },
  );
  return table;
}
