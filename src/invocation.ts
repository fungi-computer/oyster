import {
  keyRepositoryScope,
  keyGrantedBy,
  repositoryScopeSupport,
  AppMethodRefused,
} from "./authorization.js";
import type { TenantId, TenantPrincipal } from "./tenant.js";
import type { OysterHost } from "./host.js";
import type { LiveOysterKey } from "./keys.js";
import type { VerifiedRelease } from "./release.js";
import type { Installation } from "@fungi.computer/nacre/app-permissions";
import { approvedBindingGrants, type InvocationGrants } from "./apps/gate.js";
import { appToolPolicySchema } from "./apps/tools.js";
import * as Schema from "effect/Schema";
import type { AppRegionEvent } from "@fungi.computer/puffball/backend";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { sha256DigestSchema } from "@fungi.computer/puffball/effect";
import {
  appBackendBindingKinds,
  appBackendBindingsSchema,
  appMethodCallContextSchema,
  type AppBackendBindingName,
  type AppMethodCallContext,
  type AppApi,
  type AppDeclaration,
} from "@fungi.computer/puffball/app";
import {
  actorLane,
  mayDefer,
  backgroundContext,
  backgroundPreemptionLimit,
  sealBackgroundOrigin,
  type BackgroundOrigin,
  backgroundRefusalCodeSchema,
  admitClaimedOrigin,
  backgroundOriginSchema,
  type ClaimedJobAdmission,
} from "@fungi.computer/puffball/background-replay";
import {
  appApiMethodNameSchema,
  emptyAppDeclaration,
} from "@fungi.computer/puffball/app";
import { AppInstanceError, selectionOf, selectionSchema } from "./index.js";
import {
  instanceIdSchema,
  type InstanceId,
} from "@fungi.computer/nacre/app-permissions";

/**
 * One App invocation may hold authority for at most the Hub grant's lifetime.
 * Its answer must leave before the proxy in front of a host gives up on a
 * silent request (Cloudflare: 125 s), and it leaves room for a 90 s command.
 */
export const APP_INVOCATION_CEILING_MS = 115_000;

const bindingName = Schema.String.pipe(
  Schema.refine((value): value is AppBackendBindingName =>
    Object.hasOwn(appBackendBindingKinds, value),
  ),
);
const grantsSchema = Schema.Array(
  Schema.Struct({
    binding: bindingName,
    operations: Schema.Array(Schema.NonEmptyString),
  }),
).pipe(
  Schema.check(
    Schema.makeFilter((grants) =>
      Schema.is(appBackendBindingsSchema)(
        grants.map((grant) => ({
          name: grant.binding,
          operations: grant.operations,
        })),
      ),
    ),
  ),
);
const appRegionEventKinds = ["connect", "message", "close", "alarm"] as const;
/** One kind of supervisor-delivered Region event. */
export type AppRegionEventKind = AppRegionEvent["kind"];

/** Host-admitted facts; shape decoding does not establish host authority. */
export const invocationFactsSchema = Schema.Struct({
  instanceId: instanceIdSchema,
  selection: selectionSchema,
  artifactDigest: sha256DigestSchema,
  subject: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("call"),
      context: appMethodCallContextSchema,
      /** Originating Session supplied by capability acquisition, never App arguments. */
      sessionId: Schema.optionalKey(
        Schema.String.pipe(
          Schema.check(Schema.isMinLength(1)),
          Schema.check(Schema.isMaxLength(256)),
        ),
      ),
      /** Captured Agent approval, supplied by the host after current policy admission. */
      agentPolicy: Schema.optionalKey(
        Schema.Struct({
          policyRevision: appToolPolicySchema.fields.revision,
          grantorMemberId: appToolPolicySchema.fields.grantedBy,
        }),
      ),
      /** Verified method metadata; raw fetch frames have no declared method. */
      method: Schema.optionalKey(
        Schema.Struct({
          name: appApiMethodNameSchema,
          effect: Schema.Literals(["read", "write", "external"]),
          /** The verified Release promises that this write may run beside others. */
          beside: Schema.optionalKey(Schema.Literal(true)),
        }),
      ),
      /** Host-marked, freshly admitted replay; never read from guest input. */
      replay: Schema.optionalKey(
        Schema.Struct({
          lane: Schema.NonEmptyString,
          epoch: Schema.Number.check(
            Schema.isInt(),
            Schema.isGreaterThan(0),
            Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
          ),
          admitted: Schema.Array(appApiMethodNameSchema).check(
            Schema.isMaxLength(256),
            Schema.makeFilter((names) => new Set(names).size === names.length),
          ),
        }),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("lifecycle"),
      name: Schema.Literal("onGitPush"),
      eventId: Schema.NonEmptyString,
      /** The verified Release promises that a push may run beside its calls. */
      beside: Schema.optionalKey(Schema.Literal(true)),
    }),
    Schema.Struct({
      kind: Schema.Literal("lifecycle"),
      name: Schema.Literal("onRegion"),
      /** The supervisor event; only a connect carries a host-stamped caller. */
      event: Schema.Literals(appRegionEventKinds),
      context: Schema.optionalKey(appMethodCallContextSchema),
    }),
    Schema.Struct({
      kind: Schema.Literal("lifecycle"),
      name: Schema.Literal("syncRefused"),
      memberId: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(256),
      ),
      code: Schema.Literals(backgroundRefusalCodeSchema.options),
    }),
  ]),
  grants: grantsSchema,
  deadlineAt: Schema.Number.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThan(0)),
  ),
  ancestry: Schema.Array(instanceIdSchema),
}).pipe(
  Schema.check(
    Schema.makeFilter(
      (facts) =>
        facts.instanceId === facts.selection.instanceId &&
        (facts.subject.kind !== "lifecycle" ||
          facts.subject.name !== "syncRefused" ||
          facts.grants.length === 0) &&
        (facts.subject.kind !== "lifecycle" ||
          facts.subject.name !== "onRegion" ||
          (facts.grants.length === 0 &&
            (facts.subject.event === "connect") ===
              (facts.subject.context !== undefined))) &&
        (facts.subject.kind !== "call" ||
          facts.subject.agentPolicy === undefined ||
          facts.subject.context.actor.kind === "agent") &&
        (facts.subject.kind !== "call" ||
          facts.subject.context.backgroundLane === undefined ||
          (facts.subject.method?.effect === "write" &&
            facts.subject.context.backgroundOrigin?.method ===
              facts.subject.method.name &&
            mayDefer(facts.subject.context, facts.ancestry))) &&
        facts.grants.some((grant) => grant.binding === "BACKGROUND") ===
          (facts.subject.kind === "call" &&
            facts.subject.replay !== undefined) &&
        (facts.subject.kind !== "call" ||
          facts.subject.replay === undefined ||
          (facts.subject.method?.effect === "write" &&
            facts.subject.context.backgroundLane === undefined &&
            mayDefer(facts.subject.context, facts.ancestry) &&
            facts.subject.replay.lane ===
              actorLane(facts.subject.context.actor))),
    ),
  ),
);
/** The immutable authority and attribution supplied at host admission. */
export type InvocationFacts = typeof invocationFactsSchema.Type;
/**
 * The host-attested caller a frame carries, if any: every call, and a Region
 * connect. Instance owners check its scope against their own binding.
 */
export function invocationCaller(
  facts: InvocationFacts,
): AppMethodCallContext | undefined {
  if (facts.subject.kind === "call") return facts.subject.context;
  return facts.subject.name === "onRegion" ? facts.subject.context : undefined;
}
/** Method name/effect taken from a verified API; raw backend requests have no method. */
export type InvocationMethod = NonNullable<
  Extract<InvocationFacts["subject"], { kind: "call" }>["method"]
>;
/** Captured policy identity; the Agent id remains on the canonical call actor. */
export type InvocationAgentPolicy = NonNullable<
  Extract<InvocationFacts["subject"], { kind: "call" }>["agentPolicy"]
>;
/** A live frame stays inside its Instance; host state and signals never cross RPC. */
export type InvocationFrame<Host = unknown> = Readonly<{
  frameId: string;
  facts: InvocationFacts;
  host: Host;
  signal: AbortSignal;
  /** A replay that left its member no more background work says so here. */
  endBackgroundJob: () => void;
}>;
/** One mutable origin latch on the host state of one invocation, never shared across frames. */
export type BackgroundFrameState = {
  /** This frame's one claimed-origin decision; never carried into another frame. */
  origin: "unchecked" | "admitted" | "refused";
};

/** Block replay capability effects before job-origin admission; storage permits claiming/settling. */
export function assertBackgroundBinding(
  frame: InvocationFrame<BackgroundFrameState>,
  binding: AppBackendBindingName,
): void {
  if (
    frame.signal.aborted ||
    (frame.facts.subject.kind === "call" &&
      frame.facts.subject.replay !== undefined &&
      binding !== "BACKGROUND" &&
      binding !== "APP_STORAGE" &&
      frame.host.origin !== "admitted")
  )
    throw new AppInstanceError("revoked");
}

/** How a host checks one claimed origin: with its own key, or by asking the host that holds it. */
export type BackgroundOriginVerifier = (
  claims: Parameters<typeof admitClaimedOrigin>[1],
  origin: BackgroundOrigin,
) => Promise<ClaimedJobAdmission>;

/** The check of a host that holds the signing key. */
export const verifyBackgroundOrigin =
  (key: CryptoKey): BackgroundOriginVerifier =>
  (claims, origin) =>
    admitClaimedOrigin(key, claims, origin);

/** Consume this frame's one origin check before awaiting verification, then retain only its decision. */
export async function admitBackgroundFrame(
  verify: BackgroundOriginVerifier,
  frame: InvocationFrame<BackgroundFrameState>,
  raw: unknown,
): Promise<ClaimedJobAdmission> {
  assertBackgroundBinding(frame, "BACKGROUND");
  const subject = frame.facts.subject;
  if (
    subject.kind !== "call" ||
    subject.replay === undefined ||
    frame.host.origin !== "unchecked"
  )
    return { kind: "refused", code: "access_changed" };
  frame.host.origin = "refused";
  const origin = backgroundOriginSchema.safeParse(raw);
  if (!origin.success) return { kind: "refused", code: "access_changed" };
  const decision = await verify(
    {
      instanceId: frame.facts.instanceId,
      lane: subject.replay.lane,
      admitted: subject.replay.admitted,
    },
    origin.data,
  );
  assertBackgroundBinding(frame, "BACKGROUND");
  frame.host.origin = decision.kind;
  return decision;
}
/** The host's native guest-abort and frame-authority-close hooks. */
export type InvocationGatePorts<Host> = Readonly<{
  /**
   * Stop the shared guest at cohort drain or revocation, before the last close.
   * `unusable` is true when the next frame must not reuse this guest's isolate:
   * the stop cut live calls short (revocation, expiry, or a write preempting
   * replay), or one of the guest's calls had failed or run out of time.
   */
  abortGuest: (unusable: boolean) => Promise<void>;
  /**
   * Whether the host has given up on the current guest, after a failed call or
   * for a new budget. Its live calls finish; no frame joins them, and the guest
   * stops as unusable before the next one enters.
   */
  guestSpent?: () => boolean;
  /** Release the host resources belonging to this completed or revoked frame. */
  close: (frame: InvocationFrame<Host>) => Promise<void>;
  /** Host clock used to enforce the frame deadline; defaults to Date.now. */
  now?: () => number;
}>;
/** One invocation owner shared by Hub shards and standalone Instances. */
export type InvocationGate<Host> = Readonly<{
  /** Run one immutable frame; verified foreground reads may share until drain. */
  run: <A>(
    facts: InvocationFacts,
    host: Host,
    work: (frame: InvocationFrame<Host>) => Promise<A>,
  ) => Promise<A>;
  /** Resolve one live frame by its id, refusing a closed or unknown frame. */
  active: (frameId: string) => InvocationFrame<Host>;
  /** Close live authority, optionally restricted to frames of a selected run. */
  revoke: (
    reason?: Error,
    target?: Readonly<{ runId: string }>,
  ) => Promise<void>;
  /** Serialize supervisor metadata/erasure without opening guest authority. */
  exclusive: <A>(work: () => Promise<A>) => Promise<A>;
}>;
const frameIds = defineIdFamily({
  family: "app-invocation-frame",
  version: 1,
  kinds: { frame: { prefix: "app_frame" } },
});
/** Decode only identities minted from the invocation-frame ID family. */
export const invocationFrameIdSchema = Schema.String.check(
  Schema.makeFilter((value) => frameIds.frame.is(value)),
);

const parseFacts = Schema.decodeUnknownSync(invocationFactsSchema, {
  onExcessProperty: "error",
});

function immutableFacts(facts: InvocationFacts): InvocationFacts {
  Object.freeze(facts.selection.owner);
  Object.freeze(facts.selection);
  if (facts.subject.kind === "call") {
    Object.freeze(facts.subject.context.actor);
    if (facts.subject.context.repositoryScope !== undefined) {
      if (facts.subject.context.repositoryScope.kind === "selected")
        Object.freeze(facts.subject.context.repositoryScope.ids);
      Object.freeze(facts.subject.context.repositoryScope);
    }
    if (facts.subject.context.workflow) {
      Object.freeze(facts.subject.context.workflow.armedBy);
      Object.freeze(facts.subject.context.workflow);
    }
    Object.freeze(facts.subject.context);
    if (facts.subject.agentPolicy) Object.freeze(facts.subject.agentPolicy);
    if (facts.subject.method) Object.freeze(facts.subject.method);
    if (facts.subject.replay) Object.freeze(facts.subject.replay);
  }
  Object.freeze(facts.subject);
  for (const grant of facts.grants) {
    Object.freeze(grant.operations);
    Object.freeze(grant);
  }
  Object.freeze(facts.grants);
  Object.freeze(facts.ancestry);
  return Object.freeze(facts);
}

const concurrentReadFrames = 8;

/**
 * First-come permits over one guest: a waiting exclusive frame holds back
 * every frame queued after it, so a stream of reads never starves a write.
 */
function orderedPermits(total: number) {
  let available = total;
  const waiting: {
    requested: () => number;
    enter: (permits: number) => void;
  }[] = [];
  const admit = () => {
    for (let next = waiting[0]; next !== undefined; next = waiting[0]) {
      const count = next.requested();
      if (count > available) break;
      waiting.shift();
      available -= count;
      next.enter(count);
    }
  };
  return async <A>(
    requested: () => number,
    work: () => Promise<A>,
  ): Promise<A> => {
    const permits = await new Promise<number>((enter) => {
      waiting.push({ requested, enter });
      admit();
    });
    try {
      return await work();
    } catch (cause) {
      throw cause instanceof Error
        ? cause
        : new Error("App invocation failed", { cause });
    } finally {
      available += permits;
      admit();
    }
  };
}

/**
 * Foreground reads declared by the verified API share the guest, and so do the
 * saves and pushes whose verified Release promises that they may. Everything
 * else, and any replay in the background, runs alone.
 */
function sharesGuest({ subject }: InvocationFacts): boolean {
  if (subject.kind === "call")
    return (
      subject.replay === undefined &&
      (subject.method?.effect === "read" ||
        (subject.method?.effect === "write" && subject.method.beside === true))
    );
  return subject.name === "onGitPush" && subject.beside === true;
}

/** How a declared method enters its App: a save beside others only where it says so. */
export function methodFacts(
  name: string,
  declared: Pick<AppApi["methods"][string], "effect" | "runsBeside">,
): InvocationMethod {
  const method = { name, effect: declared.effect };
  return declared.runsBeside === true ? { ...method, beside: true } : method;
}

/** How a push enters its App: beside its calls only where the Release says so. */
export function gitPushSubject(
  declaration: Pick<AppDeclaration, "runsBeside"> | null,
  eventId: string,
): Extract<InvocationFacts["subject"], { name: "onGitPush" }> {
  const subject = { kind: "lifecycle", name: "onGitPush", eventId } as const;
  return declaration?.runsBeside?.includes("git.push") === true
    ? { ...subject, beside: true }
    : subject;
}

/**
 * One Instance shares up to eight verified foreground reads, and saves and
 * pushes its Release lets run beside them; all other work
 * runs alone in first-come order. Every finish fences its frame; the last live
 * frame stops the native guest before closing authority and releasing admission.
 * Binding checks alone cannot stop a timer mutating the facet's own SQLite.
 * Revocation stops every live frame. A replay gives way to verified writes, and
 * never to reads: one already running is cut short, and one still waiting is
 * turned away, both as `preempted`. After `backgroundPreemptionLimit` such
 * turns in one background job, the member's replays are no longer cut or turned
 * away until the job ends, so each remaining step waits only for the writes
 * already ahead of it. The count is dropped when the job ends, or
 * {@link APP_INVOCATION_CEILING_MS} after the last turn given up, so a job that
 * never ends gives way to writes again. A frame
 * that fails or runs out of time ends alone: the calls beside it finish, nothing
 * joins them, and the guest is replaced before the next frame.
 * Arrivals wait for a stopping guest. Once the opening deadline passes, new
 * reads queue exclusively so the current cohort cannot be prolonged forever.
 */
export function createInvocationGate<Host>(
  ports: InvocationGatePorts<Host>,
): InvocationGate<Host> {
  type LiveFrame = {
    frame: InvocationFrame<Host>;
    controller: AbortController;
    closing?: Promise<void>;
  };
  const permits = orderedPermits(concurrentReadFrames);
  const now = ports.now ?? Date.now;
  let stopping: Promise<void> | undefined;
  let cohortDeadlineAt: number | undefined;
  let outlived = false;
  const live = new Map<string, LiveFrame>();
  const spent = () => outlived || ports.guestSpent?.() === true;
  const withPermits = <A>(
    shared: boolean,
    work: () => Promise<A>,
  ): Promise<A> =>
    permits(
      () =>
        shared &&
        !(spent() && live.size > 0) &&
        (cohortDeadlineAt === undefined || now() < cohortDeadlineAt)
          ? 1
          : concurrentReadFrames,
      async () => {
        for (;;) {
          if (stopping !== undefined) await stopping;
          else if (spent() && live.size === 0) await stopGuest(true);
          else return work();
        }
      },
    );
  const stopGuest = (cancelled: boolean): Promise<void> => {
    if (stopping !== undefined) return stopping;
    const unusable = cancelled || spent();
    outlived = false;
    let aborted: Promise<void>;
    try {
      aborted = ports.abortGuest(unusable);
    } catch (cause) {
      aborted = Promise.reject(
        cause instanceof Error
          ? cause
          : new Error("App guest stop failed", { cause }),
      );
    }
    const stopped = aborted.finally(() => {
      cohortDeadlineAt = undefined;
      stopping = undefined;
    });
    stopping = stopped;
    return stopped;
  };
  let writesWaiting = 0;
  /** Turns each member lane's unfinished background job has given to writes. */
  const preemptions = new Map<
    string,
    Readonly<{ turns: number; forgottenAt: number }>
  >();
  const replayLane = ({ subject }: InvocationFacts) =>
    subject.kind === "call" ? subject.replay?.lane : undefined;
  const turnsGiven = (lane: string) => {
    const given = preemptions.get(lane);
    if (given === undefined || given.forgottenAt <= now()) return 0;
    return given.turns;
  };
  const givesWay = (lane: string) =>
    turnsGiven(lane) < backgroundPreemptionLimit;
  const preempt = (lane: string) => {
    preemptions.set(lane, {
      turns: turnsGiven(lane) + 1,
      forgottenAt: now() + APP_INVOCATION_CEILING_MS,
    });
    return new AppInstanceError("preempted");
  };
  const finish = (state: LiveFrame, reason: Error): Promise<void> => {
    if (state.closing) return state.closing;
    state.controller.abort(reason);
    live.delete(state.frame.frameId);
    state.closing =
      live.size === 0
        ? stopGuest(false).finally(() => ports.close(state.frame))
        : ports.close(state.frame);
    return state.closing;
  };
  // The guest is shared: aborting it ends every live frame's guest work, and
  // each of those frames closes only after the guest abort has completed.
  const abortAll = (reason: Error): Promise<void> => {
    const states = [...live.values()];
    for (const state of states) {
      live.delete(state.frame.frameId);
      state.controller.abort(reason);
    }
    const guest = stopGuest(states.length > 0);
    for (const state of states)
      state.closing ??= guest.finally(() => ports.close(state.frame));
    return Promise.all([guest, ...states.map((state) => state.closing)]).then(
      () => undefined,
    );
  };
  const run = async <A>(
    input: InvocationFacts,
    host: Host,
    work: (frame: InvocationFrame<Host>) => Promise<A>,
  ): Promise<A> => {
    let facts: InvocationFacts;
    try {
      facts = immutableFacts(structuredClone(parseFacts(input)));
    } catch (cause) {
      throw new AppInstanceError("invalid_invocation_facts", { cause });
    }
    // This must happen before waiting: self-invocation already holds the permit.
    if (facts.ancestry.includes(facts.instanceId))
      throw new AppInstanceError("reentrant");
    const lane = replayLane(facts);
    let queuedWrite =
      facts.subject.kind === "call" &&
      lane === undefined &&
      facts.subject.method?.effect === "write";
    if (queuedWrite) writesWaiting += 1;
    try {
      if (facts.deadlineAt <= now()) throw new AppInstanceError("expired");
      // Only a verified write closes replay; Watchdog recovers its retained
      // claim. Reads wait for the current replay step under the same permit.
      if (queuedWrite) {
        // A replay runs alone, so it can only be the one live frame.
        const running = [...live.values()]
          .map(({ frame }) => replayLane(frame.facts))
          .find((replaying) => replaying !== undefined);
        if (running !== undefined && givesWay(running))
          await abortAll(preempt(running));
      }
      return await withPermits(sharesGuest(facts), async () => {
        if (lane !== undefined && writesWaiting > 0 && givesWay(lane))
          throw preempt(lane);
        if (queuedWrite) {
          writesWaiting -= 1;
          queuedWrite = false;
        }
        const { deadlineAt } = facts;
        if (deadlineAt <= now()) throw new AppInstanceError("expired");
        const frameId = frameIds.frame.generate();
        const controller = new AbortController();
        const frame = Object.freeze({
          frameId,
          facts,
          host,
          signal: controller.signal,
          endBackgroundJob: () => {
            if (lane !== undefined && !controller.signal.aborted)
              preemptions.delete(lane);
          },
        });
        const state: LiveFrame = { frame, controller };
        cohortDeadlineAt ??= deadlineAt;
        live.set(frameId, state);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stop: () => void = () => undefined;
        const revoked = new Promise<never>((_resolve, reject) => {
          const onAbort = () => {
            const reason: unknown = controller.signal.reason;
            reject(
              reason instanceof Error
                ? reason
                : new AppInstanceError("revoked"),
            );
          };
          controller.signal.addEventListener("abort", onAbort, {
            once: true,
          });
          stop = () => {
            controller.signal.removeEventListener("abort", onAbort);
          };
          timer = setTimeout(
            () => {
              // An expired frame's guest work may still be running. It has lost
              // its authority; the guest stops once the calls beside it end.
              // Each frame's own run awaits its close, so a failure reaches
              // that caller.
              outlived = true;
              void Promise.allSettled([
                finish(state, new AppInstanceError("expired")),
              ]);
            },
            Math.max(0, deadlineAt - now()),
          );
        });
        try {
          return await Promise.race([work(frame), revoked]);
        } finally {
          clearTimeout(timer);
          stop();
          await finish(state, new AppInstanceError("revoked"));
        }
      });
    } finally {
      if (queuedWrite) writesWaiting -= 1;
    }
  };
  return {
    run,
    exclusive: (work) => withPermits(false, work),
    active: (frameId) => {
      const state = live.get(frameId);
      if (
        state === undefined ||
        state.controller.signal.aborted ||
        state.frame.facts.deadlineAt <= now()
      )
        throw new AppInstanceError("revoked");
      return state.frame;
    },
    revoke: (reason = new AppInstanceError("revoked"), target) => {
      const matched = [...live.values()].some(
        ({ frame }) =>
          target === undefined ||
          (frame.facts.subject.kind === "call" &&
            frame.facts.subject.context.workflow?.runId === target.runId),
      );
      return matched ? abortAll(reason) : Promise.resolve();
    },
  };
}

/** Verified selection, artifact and binding grants before caller attribution. */
export type InvocationAuthority = Omit<
  InvocationFacts,
  "subject" | "deadlineAt"
>;
/** The host supplies both deadlines; the frame cannot outlive either. */
export type InvocationDeadline = Readonly<{
  deadlineAt: number;
  grantExpiresAt: number;
}>;
/**
 * Project an Oyster-admitted principal into App attribution using its host's
 * tenant pin and fixed Computer context. Hub supplies Team scope separately.
 * Host admission reads the principal, never this projection.
 */
export function invocationCallerContext(
  principal: TenantPrincipal,
  computerId: string | null,
  tenant: TenantId,
): AppMethodCallContext {
  const { actor } = principal;
  const scope = { kind: "standalone", tenant } as const;
  if (!("role" in principal)) {
    const context = { scope, computerId, actor };
    return principal.repositoryScope === undefined
      ? context
      : { ...context, repositoryScope: principal.repositoryScope };
  }
  return principal.soleMember === true
    ? { scope, computerId, actor, role: principal.role, soleMember: true }
    : { scope, computerId, actor, role: principal.role };
}
/** Shared host-held caller/Workflow fact builders, never guest argument decoders. */
export const invocationFacts = {
  /** Combine host-admitted caller facts with the invocation and grant deadlines. */
  fromCaller: (
    authority: InvocationAuthority,
    context: AppMethodCallContext,
    deadline: InvocationDeadline,
    method?: InvocationMethod,
    sessionId?: string,
    agentPolicy?: InvocationAgentPolicy,
  ): InvocationFacts => {
    let subject: Extract<InvocationFacts["subject"], { kind: "call" }> = {
      kind: "call",
      context:
        context.repositoryScope === undefined
          ? context
          : {
              ...context,
              repositoryInstallationId: authority.selection.owner.id,
            },
    };
    if (method !== undefined) subject = { ...subject, method };
    if (sessionId !== undefined) subject = { ...subject, sessionId };
    if (agentPolicy !== undefined) subject = { ...subject, agentPolicy };
    return parseFacts({
      ...authority,
      subject,
      deadlineAt: Math.min(deadline.deadlineAt, deadline.grantExpiresAt),
    });
  },
  /** Keep a node's executing principal separate from its member's run ceiling. */
  fromWorkflowNode: async (
    authority: InvocationAuthority,
    input: AppMethodCallContext &
      Readonly<{
        grantorMemberId: string | null;
        idempotencyKey: string;
      }>,
    deadline: InvocationDeadline,
    ports: Pick<OysterHost, "keys"> &
      Readonly<{ declaration: AppDeclaration | null }>,
  ): Promise<InvocationFacts> => {
    if (
      input.grantorMemberId === null ||
      input.actor.kind === "agent" ||
      (input.actor.kind === "member" &&
        input.actor.memberId !== input.grantorMemberId) ||
      (input.workflow !== undefined &&
        (input.workflow.armedBy.kind !== "member" ||
          input.workflow.armedBy.memberId !== input.grantorMemberId))
    )
      throw new AppInstanceError("revoked");
    const context: AppMethodCallContext = {
      scope: input.scope,
      actor: input.actor,
      computerId: input.computerId,
      idempotencyKey: input.idempotencyKey,
    };
    if (input.role !== undefined && input.actor.kind === "member")
      context.role = input.role;
    if (input.workflow !== undefined) context.workflow = input.workflow;
    const current = await admittedKeyCallerContext(
      ports,
      context,
      ports.declaration,
      input.grantorMemberId,
    );
    return invocationFacts.fromCaller(authority, current, deadline);
  },
  /**
   * A Region event under the Instance's current authority: no binding grants,
   * and a caller only on a connect the host has just admitted.
   */
  fromRegion: (
    authority: Omit<InvocationAuthority, "grants">,
    event: AppRegionEventKind,
    deadline: InvocationDeadline,
    context?: AppMethodCallContext,
  ): InvocationFacts =>
    parseFacts({
      ...authority,
      grants: [],
      subject:
        context === undefined
          ? { kind: "lifecycle", name: "onRegion", event }
          : { kind: "lifecycle", name: "onRegion", event, context },
      deadlineAt: Math.min(deadline.deadlineAt, deadline.grantExpiresAt),
    }),
};

/** Authority comes from the admitted installation and its verified backend bytes. */
export function invocationAuthorityOf(
  installation: Installation,
  release: VerifiedRelease,
  ancestry: readonly InstanceId[] = [],
): InvocationAuthority {
  if (release.backend === null) throw new Error("Release has no backend");
  if (
    installation.status !== "enabled" ||
    installation.release.releaseId !== release.release.releaseId ||
    installation.release.artifact.artifactDigest !==
      release.release.artifact.artifactDigest
  )
    throw new Error("Invocation installation changed");
  return {
    instanceId: selectionOf(installation).instanceId,
    selection: selectionOf(installation),
    artifactDigest: release.backend.digest,
    grants: approvedBindingGrants(
      installation,
      release.declaration ?? emptyAppDeclaration,
    ),
    ancestry,
  };
}

/** Mint standalone facts only after host caller and Release admission. */
export function admittedCallerFacts(
  installation: Installation,
  release: VerifiedRelease,
  context: AppMethodCallContext,
  grants: InvocationGrants,
  ancestry: readonly InstanceId[] = [],
  sessionId?: string,
  agentPolicy?: InvocationAgentPolicy,
  method?: InvocationMethod,
  origin?: BackgroundOrigin,
): InvocationFacts {
  const deadlineAt = Date.now() + APP_INVOCATION_CEILING_MS;
  return invocationFacts.fromCaller(
    { ...invocationAuthorityOf(installation, release, ancestry), grants },
    method === undefined
      ? context
      : backgroundContext(context, ancestry, method, origin),
    { deadlineAt, grantExpiresAt: deadlineAt },
    method,
    sessionId,
    agentPolicy,
  );
}

/**
 * Mint a Region connect only after host caller and Release admission. The
 * Instance itself refuses a Release whose verified profile is not region.
 */
export function admittedRegionConnectFacts(
  installation: Installation,
  release: VerifiedRelease,
  context: AppMethodCallContext,
): InvocationFacts {
  const deadlineAt = Date.now() + APP_INVOCATION_CEILING_MS;
  const { instanceId, selection, artifactDigest, ancestry } =
    invocationAuthorityOf(installation, release);
  return invocationFacts.fromRegion(
    { instanceId, selection, artifactDigest, ancestry },
    "connect",
    { deadlineAt, grantExpiresAt: deadlineAt },
    context,
  );
}

/**
 * Project a host-held key into caller context, discarding captured member and
 * repository authority. A catalog may project an unavailable key; actual
 * invocations must admit its live key before using this context.
 */
export function keyCallerContext(
  context: AppMethodCallContext,
  key: LiveOysterKey | null,
): AppMethodCallContext {
  if (context.actor.kind !== "team-key") return context;
  const identity = { ...context };
  delete identity.role;
  delete identity.soleMember;
  delete identity.repositoryScope;
  delete identity.repositoryInstallationId;
  const repositoryScope = key === null ? undefined : keyRepositoryScope(key);
  return repositoryScope === undefined
    ? identity
    : { ...identity, repositoryScope };
}

/** Direct calls and Workflow nodes admit the same live key and selected Release. */
async function admittedKeyCallerContext(
  host: Pick<OysterHost, "keys">,
  context: AppMethodCallContext,
  declaration: AppDeclaration | null,
  grantorMemberId?: string,
): Promise<AppMethodCallContext> {
  if (context.actor.kind !== "team-key") return context;
  const key = (await host.keys?.live(context.actor.keyId)) ?? null;
  if (
    key === null ||
    (grantorMemberId !== undefined && !keyGrantedBy(key, grantorMemberId))
  )
    throw new AppInstanceError("revoked");
  const current = keyCallerContext(context, key);
  if (
    repositoryScopeSupport(declaration, current.repositoryScope) ===
    "unsupported"
  )
    throw new AppMethodRefused("repository_scope_unsupported");
  return current;
}

/** Seal the host-verified named method after its current admission checks. */
export async function admittedMethodCallerFacts(
  host: Pick<OysterHost, "backgroundOriginKey" | "keys">,
  installation: Installation,
  release: VerifiedRelease,
  context: AppMethodCallContext,
  grants: InvocationGrants,
  method: InvocationMethod,
  ancestry: readonly InstanceId[] = [],
  sessionId?: string,
  agentPolicy?: InvocationAgentPolicy,
): Promise<InvocationFacts> {
  if (release.api?.methods[method.name]?.effect !== method.effect)
    throw new Error("Invocation method is not verified by the Release");
  context = await admittedKeyCallerContext(host, context, release.declaration);
  let origin: BackgroundOrigin | undefined;
  if (method.effect === "write" && mayDefer(context, ancestry)) {
    if (host.backgroundOriginKey === undefined)
      throw new Error("Background origin key is not configured");
    origin = await sealBackgroundOrigin(await host.backgroundOriginKey(), {
      instanceId: selectionOf(installation).instanceId,
      lane: actorLane(context.actor),
      method: method.name,
    });
  }
  return admittedCallerFacts(
    installation,
    release,
    context,
    grants,
    ancestry,
    sessionId,
    agentPolicy,
    method,
    origin,
  );
}

/** The private header a host uses to hand an admitted Region connect to its Instance. */
export const regionAdmissionHeader = "x-fungi-region-admission";
const regionAdmissionSchema = Schema.fromJsonString(
  Schema.Struct({
    facts: invocationFactsSchema,
    limits: Schema.Struct({ cpuMs: Schema.Number, subRequests: Schema.Number }),
  }),
);
/** Host side: the admitted connect facts ride the Instance's own upgrade request. */
export function regionAdmissionRequest(
  request: Request,
  facts: InvocationFacts,
  limits: Readonly<{ cpuMs: number; subRequests: number }>,
): Request {
  if (
    facts.subject.kind !== "lifecycle" ||
    facts.subject.name !== "onRegion" ||
    facts.subject.event !== "connect"
  )
    throw new Error("Region admission needs connect facts");
  const headers = new Headers({ Upgrade: "websocket" });
  headers.set(
    regionAdmissionHeader,
    Schema.encodeSync(regionAdmissionSchema)({ facts, limits }),
  );
  // Only the upgrade and the host's admission cross; no browser header does.
  return new Request(request.url, { method: "GET", headers });
}
/** Instance side: read the host's admission; null when this is no Region connect. */
export function readRegionAdmission(request: Request): {
  facts: InvocationFacts;
  limits: Readonly<{ cpuMs: number; subRequests: number }>;
} | null {
  const header = request.headers.get(regionAdmissionHeader);
  if (header === null || request.headers.get("Upgrade") !== "websocket")
    return null;
  return Schema.decodeUnknownSync(regionAdmissionSchema)(header);
}
