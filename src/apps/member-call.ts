import {
  AppFailureCodec,
  type AppFailureReason,
} from "@fungi.computer/agar/failure";
import {
  appRoleOfCallTarget,
  type AppCallRole,
} from "@fungi.computer/puffball/app";
import type { HostPrincipal } from "@fungi.computer/nacre/app-permissions";
import { admits, type GateFacts } from "./gate.js";
import { appCallOperation } from "./operations.js";

/** A verified, stored selection. Hosts supply facts; this owner decides the deputy's authority. */
export type MemberAppCallSelection<T> = Readonly<{
  id: string;
  releaseId: string;
  facts: Omit<GateFacts, "principal">;
  value: T;
}>;

/** Reads never install an App or approve a permission. Every read resolves live membership. */
export type MemberAppCallPort<T> = Readonly<{
  principal: HostPrincipal;
  callerPins?: Readonly<{ releaseId: string; authorityVersion: number }>;
  /** Re-attest membership and caller; resolve candidate targets only after the pair is admitted. */
  read(includeTargets: boolean): Promise<
    Readonly<{
      principal: HostPrincipal | null;
      caller: MemberAppCallSelection<T> | null;
      targets: readonly MemberAppCallSelection<T>[];
    }>
  >;
  /** Admit the chosen target through the host's ordinary member path, then recheck before dispatch. */
  execute(
    target: T,
    recheck: () => Promise<Response | null>,
  ): Promise<Response>;
}>;

type MemberAppCallRefusal =
  | "app_call_member_only"
  | "app_call_not_allowed"
  | "stale_authority"
  | "Not found";
const refused = (status: 403 | 404 | 409, error: MemberAppCallRefusal) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );

const fence = <T>(selection: MemberAppCallSelection<T>) => ({
  id: selection.id,
  releaseId: selection.releaseId,
  instanceId: selection.facts.installation.instanceId,
  version: selection.facts.installation.authority.authorityVersion,
  digest: selection.facts.installation.artifactDigest,
  operations: selection.facts.declaredOperations.digest,
});
const sameFence = <T>(
  expected: ReturnType<typeof fence<T>>,
  current: MemberAppCallSelection<T>,
) => {
  const actual = fence(current);
  return (
    actual.id === expected.id &&
    actual.releaseId === expected.releaseId &&
    actual.instanceId === expected.instanceId &&
    actual.version === expected.version &&
    actual.digest === expected.digest &&
    actual.operations === expected.operations
  );
};

/** What a call for a job nobody holds says. */
const unfilled = {
  repositories: "app_repositories_unfilled",
  store: "app_store_unfilled",
} as const satisfies Record<AppCallRole, AppFailureReason>;

/** Whether this member may use one exact declared and install-approved deputy operation. */
export function admitsMemberAppCall(
  facts: GateFacts,
  appId: string,
  method: string,
): boolean {
  return (
    facts.principal.actor.kind === "member" &&
    facts.declaration.calls?.some(
      (call) => call.appId === appId && call.methods.includes(method),
    ) === true &&
    admits(facts, {
      kind: "capability-route",
      capability: "apps.call",
      operation: appCallOperation(appId, method),
      effect: "write",
    }).kind === "admitted"
  );
}

/** A host issues a handle only when at least one declared pair is currently approved. */
export function hasMemberAppCalls(facts: GateFacts): boolean {
  return (
    facts.declaration.calls?.some((call) =>
      call.methods.some((method) =>
        admitsMemberAppCall(facts, call.appId, method),
      ),
    ) === true
  );
}

/** The one member-only, declared AND approved App-call deputy for Hub and Oyster. */
export async function callMemberApp<T>(
  port: MemberAppCallPort<T>,
  appId: string,
  method: string,
): Promise<Response> {
  const allows = (selection: MemberAppCallSelection<T>) =>
    admitsMemberAppCall(
      { ...selection.facts, principal: port.principal },
      appId,
      method,
    );
  const admitted = await port.read(false);
  const actor = port.principal.actor;
  const role = port.principal.role;
  if (
    actor.kind !== "member" ||
    role === null ||
    admitted.principal?.actor.kind !== "member" ||
    admitted.principal.actor.memberId !== actor.memberId ||
    admitted.principal.role !== role
  )
    return refused(403, "app_call_member_only");
  const caller = admitted.caller;
  if (caller?.facts.installation.status !== "enabled")
    return refused(404, "Not found");
  if (
    port.callerPins !== undefined &&
    (caller.releaseId !== port.callerPins.releaseId ||
      caller.facts.installation.authority.authorityVersion !==
        port.callerPins.authorityVersion)
  )
    return refused(403, "app_call_not_allowed");
  if (!allows(caller)) return refused(403, "app_call_not_allowed");
  const callerFence = fence(caller);
  const targets = (await port.read(true)).targets.filter(
    (target) => target.facts.installation.status === "enabled",
  );
  const target = targets[0];
  const job = appRoleOfCallTarget(appId);
  if (targets.length !== 1 || target === undefined)
    return AppFailureCodec.toResponse({
      reason:
        targets.length === 0
          ? job === null
            ? "app_call_target_unavailable"
            : unfilled[job]
          : "app_call_target_ambiguous",
      retryable: false,
    });
  // Copy primitive pins before yielding: a storage adapter may replace its records.
  const targetFence = fence(target);
  const recheck = async (): Promise<Response | null> => {
    const current = await port.read(true);
    if (
      current.principal?.actor.kind !== "member" ||
      current.principal.actor.memberId !== actor.memberId ||
      current.principal.role !== role
    )
      return refused(403, "app_call_member_only");
    if (
      current.caller?.facts.installation.status !== "enabled" ||
      !sameFence(callerFence, current.caller) ||
      !allows(current.caller)
    )
      return refused(403, "app_call_not_allowed");
    const liveTargets = current.targets.filter(
      (entry) => entry.facts.installation.status === "enabled",
    );
    const liveTarget = liveTargets[0];
    if (
      liveTargets.length !== 1 ||
      liveTarget === undefined ||
      !sameFence(targetFence, liveTarget)
    )
      return refused(403, "stale_authority");
    return null;
  };
  const current = await recheck();
  if (current instanceof Response) return current;
  return port.execute(target.value, recheck);
}
