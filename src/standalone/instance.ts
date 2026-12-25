import type { AppGitPushFact } from "@fungi.computer/agar/git";
import { movesPublishedWorkflows } from "@fungi.computer/workflows-wire";
import { AppInstanceError } from "../index.js";
import { instanceSecretSealer } from "./model-key-vault.js";
import {
  oysterBindingEntrypoint,
  type OysterBindingTable,
} from "../workers.js";
import {
  OysterGitInstance,
  OysterWebhooks,
  eventsBindingFor,
  gitBindings,
  type HostRecipientEvent,
  type OysterGitWorkerEnv,
} from "../workers-git.js";
import {
  agentFrameMethods,
  dispatchAgentBinding,
  type StandaloneAgentsEnv,
} from "./agents.js";
import {
  computerFrameMethods,
  computerInvocation,
  standaloneFrameWorkspace,
  type StandaloneComputerEnv,
} from "./computer.js";
import {
  dispatchMediaBinding,
  mediaFrameMethods,
  type OysterMediaEnv,
} from "./media.js";
import {
  appSourceFrameMethods,
  dispatchAppSourceBinding,
  type AppSourceBindingEnv,
} from "./app-source.js";
import {
  workflowFrameMethods,
  dispatchWorkflowBinding,
  deliverWorkflowEvent,
  workflowEventRecipients,
  type WorkflowBindingEnv,
  type WorkflowEventEnv,
} from "./workflow-binding.js";
import {
  appsFrameMethods,
  dispatchAppsBuildsBinding,
} from "./app-builds-binding.js";

export type StandaloneInstanceEnv = OysterGitWorkerEnv &
  WorkflowBindingEnv &
  WorkflowEventEnv &
  StandaloneComputerEnv &
  StandaloneAgentsEnv &
  OysterMediaEnv &
  AppSourceBindingEnv;

/** Git and Events plus the declared Computer, Media, Workflow, Agent and App
 * source bindings. */
export const standaloneBindings: OysterBindingTable<StandaloneInstanceEnv> = {
  ...gitBindings,
  /** Catalog and fork are source operations; build, status and select
   * run on this Oyster's Computer and installations. */
  APPS: {
    methods: { ...appSourceFrameMethods.APPS, ...appsFrameMethods.APPS },
    // Builds run on the configured Computer, whichever one the caller selected.
    computerId: (context) => context.env.OYSTER_COMPUTER_ID,
    dispatch: (context, frame, props, method, args) =>
      Object.hasOwn(appSourceFrameMethods.APPS, method)
        ? dispatchAppSourceBinding(
            context.env,
            context.scope(),
            frame,
            method,
            args,
          )
        : dispatchAppsBuildsBinding(
            context.env,
            context.scope(),
            frame,
            props,
            method,
            args,
            context.backgroundHost,
          ),
  },
  COMPUTER: {
    methods: computerFrameMethods.COMPUTER,
    dispatch(context, frame, _props, method, args) {
      return computerInvocation(
        context.env,
        context.scope(),
        frame,
        method,
        args,
      );
    },
  },
  MEDIA: {
    methods: mediaFrameMethods.MEDIA,
    async dispatch(context, frame, props, method, args) {
      const workspace = await standaloneFrameWorkspace(
        context.env,
        context.scope(),
        frame,
      );
      return dispatchMediaBinding(
        context.env,
        frame,
        props,
        method,
        args,
        workspace,
        context.scope().tenantId,
      );
    },
  },
  WORKFLOWS: {
    methods: workflowFrameMethods.WORKFLOWS,
    dispatch: (context, frame, props, method, args) =>
      dispatchWorkflowBinding(context.env, frame, props, method, args),
  },
  INBOX: {
    methods: agentFrameMethods.INBOX,
    dispatch: (context, frame, props, method, args, admitted) =>
      dispatchAgentBinding(
        context.env,
        context.scope(),
        frame,
        props,
        method,
        args,
        admitted,
      ),
  },
  AGENTS: {
    methods: agentFrameMethods.AGENTS,
    dispatch: (context, frame, props, method, args, admitted) =>
      dispatchAgentBinding(
        context.env,
        context.scope(),
        frame,
        props,
        method,
        args,
        admitted,
      ),
  },
  /** The emit commits to the delivery owner; Workflows libraries receive it afterwards. */
  EVENTS: eventsBindingFor<StandaloneInstanceEnv>(async (context) => {
    const host = await context.backgroundHost();
    if (host === null) throw new AppInstanceError("revoked");
    return workflowEventRecipients(host.installations);
  }),
};

/** The standalone root's one guest binding entrypoint, over `standaloneBindings`. */
export class OysterBinding extends oysterBindingEntrypoint(
  standaloneBindings,
) {}

/** The standalone Instance serves `standaloneBindings`; its root names `hostFor`. */
export abstract class StandaloneInstance<
  Env extends StandaloneInstanceEnv = StandaloneInstanceEnv,
> extends OysterGitInstance<Env> {
  protected override readonly bindings: OysterBindingTable<Env> =
    standaloneBindings;
  protected override async acceptedGitPush(
    installationId: string,
    fact: AppGitPushFact,
  ): Promise<void> {
    if (movesPublishedWorkflows(fact))
      await this.env.WORKFLOW_RUNS.getByName(
        installationId,
      ).revalidatePublished();
  }
}

/**
 * The tenant's event delivery owner, whose host recipients are Workflows
 * libraries. A library that is down keeps its own row pending and retried, or
 * failed after the last retry; the emitting App's write has already returned.
 */
export class StandaloneEventDelivery extends OysterWebhooks<
  WorkflowEventEnv & Parameters<typeof instanceSecretSealer>[0]["env"]
> {
  protected override credentialSealer() {
    return instanceSecretSealer({
      owner: this.ctx.storage,
      ownerId: this.ctx.id.toString(),
      env: this.env,
    });
  }
  protected override deliverToRecipient(
    delivery: Readonly<{ recipient: string; event: HostRecipientEvent }>,
  ): Promise<void> {
    return deliverWorkflowEvent(this.env, delivery.recipient, delivery.event);
  }
}
