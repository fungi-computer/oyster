import {
  webhookControlInputSchema,
  webhookControlReplySchema,
} from "@fungi.computer/workflows-wire";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { z } from "zod";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  armedWorkflowTriggerSchema,
  workflowTriggerTargetSchema,
  type createTeamWorkflowRuns,
  type WebhookBacklog,
  type createTeamWorkflowTriggers,
  type WorkflowInstallationAuthority,
  type WorkflowTriggerTarget,
} from "@fungi.computer/braid/runtime";
import {
  workflowWebhookCustody,
  workflowWebhookKeys002,
  workflowWebhookVerifierSchema,
  type WorkflowWebhookVerifier,
} from "./webhook-custody.js";
import {
  workflowWebhookIngress,
  type WebhookAdmission,
} from "./webhook-ingress.js";
import { credentialMigration002 } from "./credential-migration-002.js";

const ids = defineIdFamily({
  family: "workflow-webhooks",
  version: 1,
  kinds: { binding: { prefix: "workflow_hook" } },
});
const cargoSchema = z.strictObject({
  binding: armedWorkflowTriggerSchema,
  eventId: z.string().min(1).max(256),
  body: z.json(),
  headers: z.partialRecord(
    z.enum(["content-type", "x-github-event"]),
    z.string().max(1024),
  ),
});
const bindingId = z.string().min(1).max(256);
/** An event normally starts within seconds; five minutes is falling behind. */
const backlogMilliseconds = 5 * 60 * 1000;
export const workflowWebhookCommandSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    target: workflowTriggerTargetSchema,
    computerId: bindingId,
    verifier: workflowWebhookVerifierSchema,
  }),
  z.strictObject({
    operation: z.enum(["rotate", "retirePrevious", "revoke"]),
    bindingId,
  }),
  z.strictObject({ operation: z.literal("list"), after: bindingId.optional() }),
]);

/**
 * Dispatch the hosts' decoded closed control contract. Hosts decode before
 * resolving installation dependencies; only they supply the current pin and
 * their captured target.
 */
export async function workflowWebhookControlResponse<Principal>(
  webhooks: ReturnType<typeof createWorkflowWebhooks<Principal>>,
  principal: Principal,
  command: z.output<typeof workflowWebhookCommandSchema>,
  authorize: (
    target: WorkflowTriggerTarget,
    computerId: string,
  ) => Promise<{
    target: WorkflowTriggerTarget;
    authority: WorkflowInstallationAuthority;
  }>,
): Promise<Response> {
  if (command.operation === "create") {
    const { target, authority } = await authorize(
      command.target,
      command.computerId,
    );
    return Response.json(
      await webhooks.create(
        principal,
        target,
        command.computerId,
        authority,
        command.verifier,
      ),
      { headers: { "cache-control": "no-store" } },
    );
  }
  const result =
    command.operation === "list"
      ? await webhooks.list(principal, command.after)
      : await webhooks[command.operation](principal, command.bindingId);
  return Response.json(result, { headers: { "cache-control": "no-store" } });
}

/** Host-attested caller facts, never fields accepted from App arguments. */
export type WorkflowWebhookCaller = Readonly<{
  memberId: string | null;
  workflow: boolean;
  installationId: string;
  computerId: string | null;
}>;

/**
 * Host-owned composition: custody verifies, Braid reserves/maps/starts, and the
 * host's ordinary idempotent launch ensures its recorded engine instance.
 * No separate intake state machine or run/settlement store exists here.
 */
export function createWorkflowWebhooks<Principal>(
  options: Omit<
    Parameters<typeof workflowWebhookCustody<Principal>>[0],
    "ready"
  > & {
    scope: Readonly<{ host: string; tenant: string }>;
    runs: Pick<
      ReturnType<typeof createTeamWorkflowRuns>,
      | "reserveWebhookDelivery"
      | "pendingWebhookDeliveries"
      | "webhookBacklogs"
      | "completeWebhookDelivery"
      | "nextWebhookWake"
      | "lastWebhookDelivery"
      | "graph"
    >;
    triggers: Pick<
      ReturnType<typeof createTeamWorkflowTriggers>,
      "arm" | "fire"
    >;
    launch: Parameters<typeof createTeamWorkflowTriggers>[0]["launch"];
    /** Recompute the native alarm from ALL host-owned wake sources. */
    wake(): Promise<void>;
    reportFailure(): void;
    /** Tells the operator that a webhook falls behind; nobody is refused. */
    reportBacklog(backlog: WebhookBacklog): void;
  },
) {
  // Migration 002 seals plaintext keys before any row is read or written.
  const ready = credentialMigration002({
    store: options,
    sealer: options.sealer,
    tables: [workflowWebhookKeys002],
  });
  const custody = workflowWebhookCustody({ ...options, ready });
  // Seal at composition too, so an idle store does not keep plaintext keys.
  void Effect.runPromise(Effect.result(Effect.tryPromise(ready))).then(
    (sealed) => {
      if (Result.isFailure(sealed)) options.reportFailure();
    },
  );
  let recovering = false;
  const backlogReported = new Map<string, number>();
  const reportBacklogs = () => {
    const at = options.now();
    for (const backlog of options.runs.webhookBacklogs(
      options.scope,
      backlogMilliseconds,
    )) {
      const last = backlogReported.get(backlog.bindingId);
      if (last !== undefined && at - last < backlogMilliseconds) continue;
      backlogReported.set(backlog.bindingId, at);
      options.reportBacklog(backlog);
    }
  };
  const nextWake = () => options.runs.nextWebhookWake(options.scope);
  const receive = workflowWebhookIngress({
    known: (bindingId) => custody.verification.isActive(bindingId),
    reportReadFailure: () => {
      options.reportFailure();
    },
    reportOwnerFailure: () => {
      options.reportFailure();
    },
    async deliver(delivery) {
      const verified = await custody.verification.verify(delivery);
      if (verified.status !== "ok")
        return { status: "refused", reason: "authentication_failed" };
      let text: string;
      try {
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: false,
        }).decode(delivery.body);
      } catch {
        return { status: "refused", reason: "invalid_payload" };
      }
      const decoded = Schema.decodeUnknownResult(
        Schema.fromJsonString(Schema.Json),
      )(text);
      if (decoded._tag === "Failure")
        return { status: "refused", reason: "invalid_payload" };
      const body = decoded.success;
      const headers = Object.fromEntries(
        ["content-type", "x-github-event"].flatMap((name) => {
          const value = delivery.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      );
      const cargo = cargoSchema.parse({
        binding: verified.binding,
        eventId: verified.senderEventId,
        body,
        headers,
      });
      const reserved = options.transactionSync(() => {
        if (!custody.verification.isActive(delivery.bindingId)) return null;
        return options.runs.reserveWebhookDelivery({
          scope: {
            installationId: cargo.binding.installationId,
            workflowId: cargo.binding.workflowId,
            commit: cargo.binding.commit,
            triggerId: cargo.binding.triggerId,
          },
          delivery: {
            ...options.scope,
            bindingId: delivery.bindingId,
            eventId: verified.eventId,
          },
          cargo: z.json().parse(cargo),
        });
      });
      if (reserved === null)
        return { status: "refused", reason: "binding_unavailable" };
      const accepted: WebhookAdmission = {
        status: "accepted",
        deliveryId: reserved.reservationId,
      };
      // Admission already committed. A lost wake acknowledgement cannot undo
      // it or prove refusal; the existing recovery owner retains this identity.
      try {
        await options.wake();
      } catch {
        options.reportFailure();
        return accepted;
      }
      return accepted;
    },
  });
  const webhooks = {
    receive,
    nextWake,
    async create(
      principal: Principal,
      target: WorkflowTriggerTarget,
      computerId: string,
      authority: WorkflowInstallationAuthority,
      verifier: WorkflowWebhookVerifier,
    ) {
      const creator = await options.owner(principal);
      if (creator === null) return { kind: "refused" as const };
      const armed = await options.triggers.arm(
        { armedBy: creator, armedVia: null },
        target,
        computerId,
        authority,
      );
      if (armed.kind !== "armed") return armed;
      if (armed.trigger.on !== "webhook") return { kind: "refused" as const };
      return (
        (await custody.rearm(principal, verifier, armed.binding)) ??
        custody.create(
          principal,
          ids.binding.generate(),
          verifier,
          armed.binding,
        )
      );
    },
    rotate: (principal: Principal, bindingId: string) =>
      custody.rotate(principal, bindingId),
    retirePrevious: (principal: Principal, bindingId: string) =>
      custody.retirePrevious(principal, bindingId),
    revoke: (principal: Principal, bindingId: string) =>
      custody.revoke(principal, bindingId),
    list: (principal: Principal, after: string | null = null) =>
      custody.list(principal, after),
    /** Owner-only App controls share custody and arming with the host HTTP controls. */
    async appControl(
      principal: Principal,
      raw: unknown,
      frame: WorkflowWebhookCaller & {
        authority(): Promise<WorkflowInstallationAuthority>;
        endpoint(bindingId: string): string;
      },
    ): Promise<z.output<typeof webhookControlReplySchema>> {
      const refused = {
        kind: "refused" as const,
        reason: "You do not have permission to manage workflow webhooks.",
      };
      if (frame.workflow)
        return {
          kind: "refused",
          reason:
            "Manage signing keys directly in the App, not from a workflow run.",
        };
      const ownerId = await options.owner(principal);
      if (
        frame.memberId === null ||
        ownerId === null ||
        ownerId !== frame.memberId
      )
        return refused;
      const command = webhookControlInputSchema.parse(raw);
      if (command.operation === "create") {
        if (frame.computerId === null)
          return {
            kind: "refused" as const,
            reason: "Choose a Computer before creating a webhook.",
          };
        const result = await webhooks.create(
          principal,
          { ...command.target, installationId: frame.installationId },
          frame.computerId,
          await frame.authority(),
          command.verifier,
        );
        return webhookControlReplySchema.parse(
          result.kind === "created" || result.kind === "kept"
            ? { ...result, url: frame.endpoint(result.bindingId) }
            : result,
        );
      }
      if (command.operation === "list") {
        const page = await custody.list(
          principal,
          command.after,
          frame.installationId,
        );
        return webhookControlReplySchema.parse({
          ...page,
          bindings: page.bindings.map((row) => ({
            ...row,
            url: frame.endpoint(row.bindingId),
            lastDelivery: options.runs.lastWebhookDelivery(
              options.scope,
              row.bindingId,
            ),
          })),
        });
      }
      const binding = await custody.binding(principal, command.bindingId);
      if (binding?.installationId !== frame.installationId)
        return {
          kind: "refused" as const,
          reason: "Webhook binding is not available in this installation.",
        };
      return webhookControlReplySchema.parse(
        await custody[command.operation](principal, command.bindingId),
      );
    },
    async recover() {
      if (recovering) return;
      recovering = true;
      try {
        for (const row of options.runs.pendingWebhookDeliveries(
          options.scope,
        )) {
          const outcome = await Effect.runPromise(
            Effect.result(
              Effect.tryPromise(async () => {
                if (row.kind === "launch") {
                  // Durable admission linearized before revocation; finish ensuring
                  // THAT existing run, never admit a fresh run from expired cargo.
                  const run = options.runs.graph.read(row.runId);
                  if (run === null)
                    throw new Error("Reserved Workflow run is missing");
                  await options.launch({
                    runId: row.runId,
                    planDigest: run.plan.planDigest,
                  });
                  const delivery = run.trigger?.webhookDelivery;
                  if (delivery === undefined)
                    throw new Error(
                      "Webhook run has no admitted delivery identity",
                    );
                  options.runs.completeWebhookDelivery(row.reservationId, {
                    eventId: delivery.eventId,
                    status: "started",
                    reason: null,
                  });
                } else {
                  const cargo = cargoSchema.parse(row.cargo);
                  const active = () =>
                    custody.verification.isActive(row.delivery.bindingId);
                  const fired = active()
                    ? await options.triggers.fire(
                        cargo.binding,
                        row.reservationId,
                        {
                          body: cargo.body,
                          headers: cargo.headers,
                          eventId: row.delivery.eventId,
                        },
                        {
                          admitBinding: active,
                          reservationId: row.reservationId,
                          webhookDelivery: {
                            deliveryId: row.reservationId,
                            eventId: cargo.eventId,
                            bindingId: row.delivery.bindingId,
                          },
                        },
                      )
                    : {
                        kind: "refused" as const,
                        reason:
                          "The webhook was revoked before its run started.",
                      };
                  options.runs.completeWebhookDelivery(row.reservationId, {
                    eventId: cargo.eventId,
                    status:
                      fired.kind === "refused"
                        ? "refused"
                        : fired.kind === "ignored"
                          ? "ignored"
                          : "started",
                    reason: fired.kind === "refused" ? fired.reason : null,
                  });
                }
              }),
            ),
          );
          if (Result.isFailure(outcome)) {
            // Leave the SAME reservation pending; do not expose error text or
            // mint a replacement request after a lost launch response.
            options.reportFailure();
          }
        }
        reportBacklogs();
      } finally {
        recovering = false;
        await options.wake();
      }
    },
  };
  return webhooks;
}
