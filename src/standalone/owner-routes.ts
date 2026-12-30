import { withDoorFailures } from "../door-errors.js";
import { standaloneComputerApiRoutes } from "./computer-api.js";
/**
 * The standalone root's owner routes: App source seeding, builds, the Computer
 * fleet, Agent Computer attachment, website channels and Workflow webhook
 * controls. The Worker
 * and the authorization law both compose them from this one function.
 */
import type { OysterEnv, OysterHost } from "../host.js";
import type { Routes } from "../authorization.js";
import { defaultTenant, type TenantScope } from "../tenant.js";
import { agentDirectoryForScope } from "./agent-directory.js";
import type { StandaloneAgentsEnv } from "./agents.js";
import { standaloneAgentComputerRoutes } from "./agent-computers.js";
import { standaloneAutomationCauseRoutes } from "./automation-causes.js";
import {
  appSourceOwnerRoutes,
  type AppSourceBindingEnv,
} from "./app-source.js";
import { standaloneBuildRoutes } from "./builds.js";
import { trialStarterRoutes } from "./trial-starters.js";
import type { StandaloneComputerEnv } from "./computer.js";
import { standaloneComputerFleetRoutes } from "./computer-fleet.js";
import { standaloneWorkflowWebhookControls } from "./workflow-webhooks.js";
import {
  standaloneDiscordControl,
  standaloneDiscordRoutes,
} from "./discord-channels.js";
import {
  standaloneWebsiteControl,
  standaloneWebsiteRoutes,
} from "./website-channels.js";
import type { StandaloneWorkflowEnv } from "./workflows.js";

/** The bindings the standalone owner routes reach, resolved per request. */
export type StandaloneOwnerRoutesEnv = AppSourceBindingEnv &
  Pick<StandaloneAgentsEnv, "AGENTS" | "OYSTER_ORIGIN"> &
  Pick<StandaloneComputerEnv, "REGISTRY" | "COMPUTER"> &
  Pick<StandaloneAgentsEnv, "AGENT_DIRECTORY"> &
  Pick<StandaloneWorkflowEnv, "WORKFLOW_RUNS">;

/** Every owner route the standalone root adds to its tenant host. */
export function standaloneOwnerRoutes(
  env: StandaloneOwnerRoutesEnv,
  scope: TenantScope,
  hostFor: () => Promise<Pick<OysterHost, "installations">>,
): Routes<OysterEnv> {
  // A tenant's registry owns its installations, builds and Computer fleet.
  const registry = () => env.REGISTRY.getByName(scope.durableName("registry"));
  const directory = () => agentDirectoryForScope(env, scope);
  const owned = appSourceOwnerRoutes(env, scope)
    .include(standaloneBuildRoutes(registry))
    .include(trialStarterRoutes(registry))
    .include(
      standaloneComputerApiRoutes(registry, (id) => env.COMPUTER.getByName(id)),
    )
    .include(standaloneComputerFleetRoutes(registry, scope.origin))
    .include(
      standaloneAutomationCauseRoutes(async (agentId) => {
        if (!(await withDoorFailures(() => directory().has(agentId))))
          return null;
        return await env.AGENTS.getByName(agentId).automationCauses({
          directoryName: scope.durableName("agents"),
          tenantId: scope.tenantId,
        });
      }),
    )
    .include(
      standaloneAgentComputerRoutes({
        attach: (principal, command) =>
          withDoorFailures(() =>
            directory().attachComputer(command, principal, scope.tenantId),
          ),
        detach: (principal, command) =>
          withDoorFailures(() =>
            directory().detachComputer(command, principal, scope.tenantId),
          ),
        read: (principal, agentId) =>
          withDoorFailures(() =>
            directory().readAgentComputers(agentId, principal, scope.tenantId),
          ),
      }),
    )
    .include(standaloneWorkflowWebhookControls(env, hostFor));
  // A website is served from the default tenant's directory, which owns it.
  return scope.tenantId === defaultTenant
    ? owned
        .include(
          standaloneWebsiteRoutes(standaloneWebsiteControl(env, directory)),
        )
        .include(
          standaloneDiscordRoutes(standaloneDiscordControl(env, directory)),
        )
    : owned;
}
