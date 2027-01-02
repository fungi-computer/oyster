import * as Effect from "effect/Effect";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import {
  CloudBrowserBudgetFull,
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  CloudBrowserLeasePaused,
  CloudBrowserUnavailable,
  CloudBrowserUpstreamError,
} from "./errors.js";
import {
  createLeaseRegistry,
  type LeaseOwner,
  type LeaseRegistry,
} from "./lease-registry.js";
import type {
  BinaryResult,
  CloudBrowserOperation,
  CloudBrowserOperationResult,
} from "./operations.js";
import {
  attachPage,
  hideInput,
  clickPage,
  navigatePage,
  pdfPage,
  pressPage,
  screenshotPage,
  scrollPage,
  snapshotPage,
  typePage,
  type Page,
} from "./page.js";
import type { QuickReads } from "./quick-reads.js";
import type { CdpClient } from "./cdp-client.js";
import type { BrowserSessions } from "./sessions.js";
import { assertCloudBrowserUrlAllowed } from "./url-policy.js";

/**
 * The agent browser: one host port in, one owner-checked lease door out.
 *
 * The host supplies the provider (`sessions`, optional `quickReads`), the
 * REQUIRED metering owner and a code-only event sink. The module owns every
 * decision a host must not be able to skip: the egress URL policy on every
 * agent-supplied URL, lease ownership, idle
 * reaping, and the billing order. A lease holds before the provider
 * session opens, starts once it is attached, releases a hold that never
 * opened and settles real elapsed time at close. A lease has no fixed
 * lifetime: before its hold ends the next one is held and the used one
 * settled, and a refused hold closes the browser. A Quick Read holds before
 * the provider call, settles the browser time the provider reports and
 * releases its hold when the read fails.
 */

/**
 * One metered execution (one hold of a lease, or a Quick Read), driven only by
 * `createBrowser`. `maxMs` is the execution's own ceiling: the hold covers it
 * and settlement never exceeds it.
 */
export type BrowserMeter = Readonly<{
  /** Whether credit could cover `maxMs`. Only reads: it holds and moves nothing. */
  covers: (input: Readonly<{ maxMs: number }>) => Promise<boolean>;
  /** Hold credit for `maxMs`; throws to refuse the execution. */
  hold: (
    input: Readonly<{ executionId: string; maxMs: number }>,
  ) => Promise<void>;
  /** The provider did the work; the hold can no longer be released. */
  start: (input: Readonly<{ executionId: string }>) => Promise<void>;
  /** Settle the real browser time used. */
  settle: (
    input: Readonly<{ executionId: string; elapsedMs: number; maxMs: number }>,
  ) => Promise<void>;
  /** Release a hold whose provider work never happened. */
  release: (input: Readonly<{ executionId: string }>) => Promise<void>;
}>;

/** Code-only observations; never a URL, page text, token or provider body. */
export type BrowserEvent = Readonly<{
  kind:
    | "capacity_wait"
    | "reap_close_failed"
    | "reap_settle_failed"
    | "settle_failed"
    | "renew_failed"
    | "renew_cleanup_failed"
    | "renew_abandoned"
    | "open_cleanup_failed"
    | "read_release_failed"
    | "teardown_failed"
    | "teardown_abandoned";
  teamId: string;
  executionId: string;
  cause: unknown;
}>;

/** The ONE host port for config, billing and provider egress. */
export type BrowserHost = Readonly<{
  sessions: BrowserSessions;
  /** Browser Run REST Quick Reads; `null` on a BROWSER binding. */
  quickReads: QuickReads | null;
  /** Required: every lease is metered by the owner the host names. */
  meter: (owner: LeaseOwner) => BrowserMeter;
  /** Receives code-only failure observations. */
  report: (event: BrowserEvent) => void;
}>;

/** How often a waiting Team's credit is checked, so none waits in vain. */
const waitingCreditCheckMs = 30_000;

export type BrowserLimits = Readonly<{
  /**
   * The longest one credit hold lives. An open browser is not bound by it: the
   * next hold replaces the current one for as long as the meter grants it.
   */
  maxLifetimeMs: number;
  /** An unused browser closes after this; Browser Run also gets it as keep-alive. */
  idleTimeoutMs: number;
  /** Per-navigation load deadline. */
  navigationTimeoutMs?: number;
  /** How long a close waits for the provider to confirm a "closing" ack. */
  closeConfirmMs?: number;
  /** Whole-call deadline of one Quick Read; also its billing ceiling. */
  quickReadTimeoutMs?: number;
  /** Clock for lease ages and billed time; `Date.now` by default. */
  now?: () => number;
}>;

/** What a Team member may do to a lease an Agent handed off. */
export type BrowserMemberAction =
  | Readonly<{ kind: "view" }>
  | Readonly<{
      kind: "press";
      key: "Enter" | "Tab" | "Shift+Tab" | "Backspace" | "Escape";
    }>
  | Readonly<{ kind: "screenshot" }>
  | Readonly<{ kind: "click"; x: number; y: number }>
  | Readonly<{ kind: "type"; text: string }>
  | Readonly<{ kind: "scroll"; deltaX: number; deltaY: number }>
  | Readonly<{ kind: "resume" }>;

export type Browser = Readonly<{
  /** Whether the stateless Quick Reads exist on this host. */
  quickReads: boolean;
  /** One agent call, bound to the exact (teamId, agentId, sessionId) owner. */
  call: (
    owner: LeaseOwner,
    op: CloudBrowserOperation,
    signal: AbortSignal,
    onCapacityWait?: () => void,
  ) => Promise<CloudBrowserOperationResult>;
  /** Pause the owner's lease until a Team member presses "Done". */
  handoff: (
    owner: LeaseOwner,
    leaseId: string,
    memberId: string | null,
  ) => void;
  /** A Team member's door into a paused lease (membership checked by the host). */
  member: (
    teamId: string,
    leaseId: string,
    action: BrowserMemberAction,
    signal: AbortSignal,
    memberId: string | null,
  ) => Promise<(BinaryResult & { hideInput: boolean }) | null>;
}>;

type Lease = Readonly<{
  owner: LeaseOwner;
  sessionId: string;
  client: CdpClient;
  page: Page;
}> & {
  /** The execution that pays for the browser now, and since when. */
  hold: Readonly<{ executionId: string; startedAt: number }>;
  /** When the renewal now in flight began. */
  renewingSince: number | null;
  /** History can restore filled fields, so Done protects the rest of the lease. */
  maskInputs: boolean;
  /** Why the latest renewal of this hold failed. */
  failure: Readonly<{ cause: unknown }> | null;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** Module-issued lease ids; provider session ids never reach the Agent. */
const leaseIds = defineIdFamily({
  family: "oyster-browser-lease",
  version: 1,
  kinds: { lease: { prefix: "lease" } },
});

/** One billing execution per Quick Read. */
const readIds = defineIdFamily({
  family: "oyster-browser-read",
  version: 1,
  kinds: { read: { prefix: "read" } },
});

/**
 * Hold credit for one use. A hold whose answer was lost may have been saved, so
 * any failure but a refusal gives it back; releasing an unknown id is harmless.
 */
async function holdCredit(
  meter: BrowserMeter,
  hold: Parameters<BrowserMeter["hold"]>[0],
  cleanup: (cause: unknown) => void,
): Promise<void> {
  try {
    await meter.hold(hold);
  } catch (error) {
    if (!(error instanceof CloudBrowserCreditDenied))
      await meter.release({ executionId: hold.executionId }).catch(cleanup);
    throw error;
  }
}

export function createBrowser(
  host: BrowserHost,
  limits: BrowserLimits,
): Browser {
  const now = limits.now ?? Date.now;
  const navigationTimeoutMs = limits.navigationTimeoutMs ?? 15_000;
  const quickReadTimeoutMs = limits.quickReadTimeoutMs ?? 30_000;
  const closeConfirmMs = limits.closeConfirmMs ?? 5_000;
  const maxTeardownAttempts = 5;
  const holdMs = limits.maxLifetimeMs;
  // For a 30-minute hold: renew one minute early, try again every ten seconds,
  // and keep the last ten seconds to close the browser while it is still paid.
  const renewLeadMs = holdMs / 30;
  const renewRetryMs = holdMs / 180;
  const registry: LeaseRegistry = createLeaseRegistry({
    idleTimeoutMs: limits.idleTimeoutMs,
    now,
  });
  const leases = new Map<string, Lease>();

  function lease(leaseId: string): Lease {
    const found = leases.get(leaseId);
    if (found === undefined) throw new CloudBrowserLeaseNotFound({ leaseId });
    return found;
  }

  function quickReads(): QuickReads {
    if (host.quickReads === null)
      throw new CloudBrowserUnavailable({ reason: "unconfigured" });
    return host.quickReads;
  }

  const allowed = (url: string, signal: AbortSignal) =>
    assertCloudBrowserUrlAllowed(url, { signal });

  /**
   * Provider sessions this module still owes a confirmed teardown. A lease
   * leaves the Agent's view and its bill closes at close or reap; the
   * provider session stays here until the provider confirms it ended.
   */
  const teardowns = new Map<string, { teamId: string; attempts: number }>();

  /**
   * Delete one provider session by id; confirm a "closing" ack before calling
   * it closed. Callers have already closed any CDP client of it.
   */
  async function tearDown(
    sessionId: string,
    teamId: string,
    signal: AbortSignal,
  ): Promise<"closed" | "closing"> {
    const keep = (): void => {
      const pending = teardowns.get(sessionId);
      const attempts = (pending?.attempts ?? 0) + 1;
      if (attempts > maxTeardownAttempts) {
        teardowns.delete(sessionId);
        // Browser Run has an idle backstop. Chromium does not: a context
        // abandoned here persists until Chromium restarts.
        host.report({
          kind: "teardown_abandoned",
          teamId,
          executionId: sessionId,
          cause: null,
        });
        return;
      }
      teardowns.set(sessionId, { teamId, attempts });
    };
    let acknowledged: "closed" | "closing";
    try {
      acknowledged = await host.sessions.release(sessionId, signal);
    } catch (error) {
      keep();
      throw error;
    }
    if (acknowledged === "closing")
      try {
        await host.sessions.confirmClosed(
          sessionId,
          Date.now() + closeConfirmMs,
        );
      } catch {
        keep();
        return "closing";
      }
    teardowns.delete(sessionId);
    return "closed";
  }

  /** Retry every owed teardown once; bounded by `maxTeardownAttempts` each. */
  async function retryTeardowns(signal: AbortSignal): Promise<void> {
    // Map iteration tolerates the deletes and in-place updates tearDown makes.
    for (const [sessionId, { teamId }] of teardowns)
      await tearDown(sessionId, teamId, signal).catch((cause: unknown) => {
        host.report({
          kind: "teardown_failed",
          teamId,
          executionId: sessionId,
          cause,
        });
      });
  }

  /** Cleanup outlives the call that found it due. */
  const cleanupSignal = () => AbortSignal.timeout(10_000);

  /** Settle one hold of a lease; a refused settlement is reported, not thrown. */
  async function settle(
    owner: LeaseOwner,
    executionId: string,
    elapsedMs: number,
    kind: BrowserEvent["kind"],
  ): Promise<void> {
    await host
      .meter(owner)
      .settle({
        executionId,
        elapsedMs: Math.max(0, elapsedMs),
        maxMs: holdMs,
      })
      .catch((cause: unknown) => {
        host.report({ kind, teamId: owner.teamId, executionId, cause });
      });
  }

  /**
   * End a lease the registry already released: it leaves the Agent's view,
   * its current hold is settled for the real time used (until `usedUntil`
   * when that is already known) even when the provider refuses the delete,
   * and the provider session stays owed in `teardowns` until confirmed. A
   * refused delete on close rethrows its typed error. Taking the lease out
   * first stops any renewal from replacing the hold settled here.
   */
  async function end(
    leaseId: string,
    signal: AbortSignal,
    failure: "reap" | "close",
    usedUntil?: number,
  ): Promise<"closed" | "closing"> {
    const open = leases.get(leaseId);
    if (open === undefined) return "closed";
    leases.delete(leaseId);
    clearTimeout(open.timer);
    const { owner, hold } = open;
    try {
      open.client.close();
      return await tearDown(open.sessionId, owner.teamId, signal);
    } catch (cause) {
      if (failure === "close") throw cause;
      host.report({
        kind: "reap_close_failed",
        teamId: owner.teamId,
        executionId: leaseId,
        cause,
      });
      return "closing";
    } finally {
      await settle(
        owner,
        hold.executionId,
        (usedUntil ?? now()) - hold.startedAt,
        failure === "reap" ? "reap_settle_failed" : "settle_failed",
      );
    }
  }

  const heldUntil = (open: Lease) => open.hold.startedAt + holdMs;

  /**
   * Hold the next period, then settle the used one up to the moment the new
   * hold takes over, so the two never overlap or leave a gap. The new hold
   * comes first: a refusal leaves the browser paid while it closes. A lease
   * that ended meanwhile keeps its old hold and gives the new one back.
   */
  async function renew(leaseId: string, open: Lease): Promise<void> {
    const { owner } = open;
    const executionId: string = leaseIds.lease.generate();
    const current = () => leases.get(leaseId) === open;
    let started = false;
    const giveBack = async () => {
      // A start whose answer was lost can only be settled, for no time.
      if (started) {
        await settle(owner, executionId, 0, "renew_cleanup_failed");
        return;
      }
      await host
        .meter(owner)
        .release({ executionId })
        .catch((cause: unknown) => {
          host.report({
            kind: "renew_cleanup_failed",
            teamId: owner.teamId,
            executionId,
            cause,
          });
        });
    };
    const takeHold = async () => {
      const meter = host.meter(owner);
      await meter.hold({ executionId, maxMs: holdMs });
      if (!current()) return;
      started = true;
      await meter.start({ executionId });
    };
    open.renewingSince = now();
    const refused = await takeHold().then(
      () => null,
      (cause: unknown) => ({ cause }),
    );
    open.renewingSince = null;
    if (refused !== null) {
      const { cause } = refused;
      if (cause instanceof CloudBrowserCreditDenied) {
        await closeUnpaid(leaseId, open, cause);
        return;
      }
      open.failure = refused;
      host.report({
        kind: "renew_failed",
        teamId: owner.teamId,
        executionId,
        cause,
      });
      await giveBack();
      return;
    }
    if (!current()) {
      await giveBack();
      return;
    }
    const used = open.hold;
    const startedAt = Math.min(now(), heldUntil(open));
    open.hold = { executionId, startedAt };
    open.failure = null;
    await settle(
      owner,
      used.executionId,
      startedAt - used.startedAt,
      "settle_failed",
    );
  }

  /** Close a browser nobody pays for any longer, and remember why. */
  async function closeUnpaid(
    leaseId: string,
    open: Lease,
    cause: unknown,
  ): Promise<void> {
    if (leases.get(leaseId) !== open) return;
    const { teamId } = open.owner;
    if (cause instanceof CloudBrowserCreditDenied)
      registry.refuse(
        leaseId,
        new CloudBrowserCreditDenied({ teamId, closed: true }),
      );
    else {
      registry.refuse(
        leaseId,
        new CloudBrowserUpstreamError({
          op: "billing.renew",
          status: null,
          message: "Billing did not renew the browser's hold in time",
          cause,
        }),
      );
      host.report({
        kind: "renew_abandoned",
        teamId,
        executionId: leaseId,
        cause,
      });
    }
    await end(leaseId, cleanupSignal(), "reap");
  }

  /** Close an idle lease, billed until the moment it became idle. */
  async function reapIdle(leaseId: string): Promise<void> {
    const idleAt = registry.idleAt(leaseId);
    registry.release(leaseId);
    await end(leaseId, cleanupSignal(), "reap", idleAt);
  }

  /** Do what one lease needs now: close it when idle, or renew its hold. */
  async function maintain(leaseId: string): Promise<void> {
    if (registry.expired().includes(leaseId)) {
      await reapIdle(leaseId);
      return;
    }
    const open = leases.get(leaseId);
    if (open === undefined) return;
    // The hold is ending, and its renewal failed or does not answer.
    const closing = () =>
      heldUntil(open) - now() <= renewRetryMs &&
      (open.renewingSince === null
        ? open.failure !== null
        : now() - open.renewingSince >= renewRetryMs);
    if (heldUntil(open) - now() <= renewLeadMs && !closing()) {
      // Armed first: a Billing call that never answers still meets its end.
      schedule(leaseId);
      if (open.renewingSince === null) await renew(leaseId, open);
    }
    if (closing()) await closeUnpaid(leaseId, open, open.failure?.cause);
    else schedule(leaseId);
  }

  /**
   * One timer per lease, for its idle end or its next renewal step. Each use
   * arms it again, because a timer dies with the request that armed it on some
   * hosts; `sweep` catches what a lost timer missed.
   */
  function schedule(leaseId: string): void {
    const open = leases.get(leaseId);
    const idleAt = registry.idleAt(leaseId);
    if (open === undefined || idleAt === undefined) return;
    clearTimeout(open.timer);
    const at = now();
    const left = heldUntil(open) - at;
    let renewal = left - renewLeadMs;
    if (renewal <= 0) {
      renewal = Math.min(renewRetryMs, left - renewRetryMs);
      // A renewal in flight has its own time to answer.
      if (open.renewingSince !== null)
        renewal = Math.max(
          left - renewRetryMs,
          open.renewingSince + renewRetryMs - at,
        );
    }
    open.timer = setTimeout(
      () => {
        maintain(leaseId).catch((cause: unknown) => {
          host.report({
            kind: "renew_failed",
            teamId: open.owner.teamId,
            executionId: leaseId,
            cause,
          });
        });
      },
      Math.max(1, Math.ceil(Math.min(renewal, idleAt - at + 1))),
    );
  }

  /**
   * One billed Quick Read: hold, call the provider under the module's own
   * deadline, then start and settle the browser time the provider reports
   * (the measured call time when it reports none). A failed read releases.
   */
  async function quickRead<Result>(
    owner: LeaseOwner,
    read: (
      reads: QuickReads,
      signal: AbortSignal,
    ) => Promise<Readonly<{ result: Result; browserMs: number | null }>>,
    signal: AbortSignal,
  ): Promise<Result> {
    const reads = quickReads();
    const executionId: string = readIds.read.generate();
    const meter = host.meter(owner);
    const cleanup = (cause: unknown) => {
      host.report({
        kind: "read_release_failed",
        teamId: owner.teamId,
        executionId,
        cause,
      });
    };
    await holdCredit(
      meter,
      { executionId, maxMs: quickReadTimeoutMs },
      cleanup,
    );
    const startedAt = now();
    let provided: Readonly<{ result: Result; browserMs: number | null }>;
    try {
      provided = await read(
        reads,
        AbortSignal.any([signal, AbortSignal.timeout(quickReadTimeoutMs)]),
      );
    } catch (error) {
      await meter.release({ executionId }).catch(cleanup);
      throw error;
    }
    await meter.start({ executionId });
    await meter.settle({
      executionId,
      elapsedMs: provided.browserMs ?? now() - startedAt,
      maxMs: quickReadTimeoutMs,
    });
    return provided.result;
  }

  const overdue = (leaseId: string): boolean => {
    const open = leases.get(leaseId);
    return open !== undefined && heldUntil(open) <= now();
  };

  /** Close every idle lease, and renew any whose timer was lost. */
  async function sweep(): Promise<void> {
    for (const leaseId of registry.expired()) await reapIdle(leaseId);
    for (const leaseId of leases.keys())
      if (overdue(leaseId)) await maintain(leaseId);
  }

  async function open(
    owner: LeaseOwner,
    rawUrl: string | null,
    signal: AbortSignal,
    onCapacityWait?: () => void,
  ): Promise<CloudBrowserOperationResult> {
    // Egress first: the provider never sees a URL the policy refused.
    const url = rawUrl === null ? null : await allowed(rawUrl, signal);
    const leaseId: string = leaseIds.lease.generate();
    const { page } = await acquireLease(owner, leaseId, signal, onCapacityWait);
    if (url === null) return { leaseId, url: null };
    try {
      const location = await navigatePage(page, url, navigationTimeoutMs);
      return { leaseId, url: location.url };
    } catch (error) {
      // A lease whose first page never loaded is not left running or unbilled.
      const reason = registry.refusal(leaseId) ?? error;
      registry.release(leaseId);
      await end(leaseId, signal, "reap");
      throw reason;
    }
  }

  /** Hold, acquire, attach and start one lease's provider session. */
  async function acquireLease(
    owner: LeaseOwner,
    leaseId: string,
    signal: AbortSignal,
    onCapacityWait?: () => void,
  ): Promise<Lease> {
    const meter = host.meter(owner);
    const cleanup = (cause: unknown) => {
      host.report({
        kind: "open_cleanup_failed",
        teamId: owner.teamId,
        executionId: leaseId,
        cause,
      });
    };
    const askedAt = now();
    let creditSeenAt: number | null = null;
    /** Say so once, and see at times that the Team can still pay for its turn. */
    const onWait = async () => {
      if (creditSeenAt !== null && now() - creditSeenAt < waitingCreditCheckMs)
        return;
      if (creditSeenAt === null) onCapacityWait?.();
      creditSeenAt = now();
      host.report({
        kind: "capacity_wait",
        teamId: owner.teamId,
        executionId: leaseId,
        cause: new CloudBrowserBudgetFull({
          budget: "account",
          retryAfterMs: waitingCreditCheckMs,
        }),
      });
      const executionId: string = leaseIds.lease.generate();
      try {
        // Only a read while the credit is there: a hold here, however short,
        // could refuse the Team's other work.
        if (await meter.covers({ maxMs: holdMs })) return;
        // The credit is gone. The ordinary hold says so, with everything
        // Billing does for a refused use, such as an automatic refill.
        await holdCredit(meter, { executionId, maxMs: holdMs }, cleanup);
      } catch (cause) {
        if (cause instanceof CloudBrowserCreditDenied) throw cause;
        cleanup(cause);
        return;
      }
      await meter.release({ executionId }).catch(cleanup);
    };
    // The provider bills from the session request, so the lease's billed
    // time starts here, before create, not once it is attached. Waiting for a
    // free browser comes before it and holds no credit.
    let openedAt: number;
    let holdId = leaseId;
    let sessionId: string;
    for (;;) {
      signal.throwIfAborted();
      const { line } = host.sessions;
      const reservation = await line?.take(
        { teamId: owner.teamId, askedAt, onWait },
        signal,
      );
      try {
        await holdCredit(
          meter,
          { executionId: holdId, maxMs: holdMs },
          cleanup,
        );
      } catch (error) {
        if (reservation !== undefined)
          await line?.giveBack(reservation).catch(cleanup);
        throw error;
      }
      openedAt = now();
      try {
        sessionId = await host.sessions.create(
          {
            keepAliveMs: limits.idleTimeoutMs,
            ...(reservation !== undefined && { reservation }),
          },
          signal,
        );
        break;
      } catch (error) {
        await meter.release({ executionId: holdId }).catch(cleanup);
        holdId = leaseIds.lease.generate();
        signal.throwIfAborted();
        // The supplier itself had no room: wait, then ask for a turn again.
        if (!(error instanceof CloudBrowserBudgetFull)) throw error;
        await onWait();
        await Effect.runPromise(Effect.sleep(Math.max(1, error.retryAfterMs)), {
          signal,
        });
      }
    }
    // From here the provider session exists: every failure hands its id to
    // the teardown owner, which retries until the provider confirms it.
    const abandon = async (client: CdpClient | null) => {
      client?.close();
      // Stop must cancel the caller, not the cleanup of an already-created browser.
      await tearDown(
        sessionId,
        owner.teamId,
        AbortSignal.timeout(closeConfirmMs),
      ).catch(cleanup);
    };
    let client: CdpClient;
    let page: Page;
    try {
      client = await host.sessions.connect(
        sessionId,
        AbortSignal.any([signal, AbortSignal.timeout(navigationTimeoutMs)]),
      );
    } catch (error) {
      await abandon(null);
      await meter.release({ executionId: holdId }).catch(cleanup);
      throw error;
    }
    try {
      page = await attachPage(client);
    } catch (error) {
      await abandon(client);
      await meter.release({ executionId: holdId }).catch(cleanup);
      throw error;
    }
    try {
      await meter.start({ executionId: holdId });
    } catch (error) {
      // The meter released its own hold; only the provider session remains.
      await abandon(client);
      throw error;
    }
    const opened: Lease = {
      owner,
      sessionId,
      client,
      page,
      hold: { executionId: holdId, startedAt: openedAt },
      renewingSince: null,
      maskInputs: false,
      failure: null,
      timer: undefined,
    };
    leases.set(leaseId, opened);
    registry.register(leaseId, owner);
    schedule(leaseId);
    // The provider can end a session itself (a crash or its own release). A
    // browser that is gone must not be paid for any longer.
    client.onClose(() => {
      if (leases.get(leaseId) !== opened) return;
      registry.release(leaseId);
      end(leaseId, cleanupSignal(), "reap").catch(cleanup);
    });
    return opened;
  }

  /**
   * What an Agent reads from its page, unless a handoff began meanwhile: the
   * answer could then hold what the member typed, read with the old mask.
   */
  async function unlessHandedOff<Result>(
    owner: LeaseOwner,
    leaseId: string,
    read: (open: Lease) => Promise<Result>,
  ): Promise<Result> {
    const open = lease(leaseId);
    const { maskInputs } = open;
    const result = await read(open);
    registry.touch(leaseId, owner);
    if (open.maskInputs !== maskInputs)
      throw new CloudBrowserLeasePaused({ leaseId });
    return result;
  }

  async function driven(
    owner: LeaseOwner,
    op: Exclude<
      CloudBrowserOperation,
      Readonly<{ kind: "markdown" | "links" | "scrape" | "extract" | "open" }>
    >,
    signal: AbortSignal,
  ): Promise<CloudBrowserOperationResult> {
    if (op.kind === "close") {
      registry.touch(op.leaseId, owner);
      registry.release(op.leaseId);
      const provider = await end(op.leaseId, signal, "close");
      return { leaseId: op.leaseId, closed: true, provider };
    }
    registry.touch(op.leaseId, owner);
    schedule(op.leaseId);
    const { page } = lease(op.leaseId);
    switch (op.kind) {
      case "navigate": {
        const url = await allowed(op.url, signal);
        // A handoff may have paused the lease while the address was checked.
        registry.touch(op.leaseId, owner);
        const location = await unlessHandedOff(owner, op.leaseId, () =>
          navigatePage(page, url, navigationTimeoutMs),
        );
        return {
          leaseId: op.leaseId,
          url: location.url,
          status: null,
          title: location.title,
        };
      }
      case "snapshot":
        return unlessHandedOff(owner, op.leaseId, ({ maskInputs }) =>
          snapshotPage(page, op.leaseId, signal, maskInputs),
        );
      case "click":
        await clickPage(page, op.x, op.y, signal);
        return { leaseId: op.leaseId };
      case "type":
        await typePage(page, op.text, signal);
        return { leaseId: op.leaseId };
      case "press":
        await pressPage(page, op.key, signal);
        return { leaseId: op.leaseId };
      case "scroll":
        await scrollPage(page, op.deltaX, op.deltaY, signal);
        return { leaseId: op.leaseId };
      case "screenshot":
        return unlessHandedOff(owner, op.leaseId, () =>
          screenshotPage(page, op.leaseId, signal),
        );
      case "pdf":
        return unlessHandedOff(owner, op.leaseId, () =>
          pdfPage(page, op.leaseId, signal),
        );
    }
  }

  return {
    quickReads: host.quickReads !== null,
    call: async (owner, op, signal, onCapacityWait) => {
      await retryTeardowns(signal);
      await sweep();
      switch (op.kind) {
        case "markdown": {
          const url = await allowed(op.input.url, signal);
          return quickRead(
            owner,
            (reads, bounded) => reads.markdown(url, op.input.maxChars, bounded),
            signal,
          );
        }
        case "links": {
          const url = await allowed(op.url, signal);
          return quickRead(
            owner,
            (reads, bounded) => reads.links(url, bounded),
            signal,
          );
        }
        case "scrape": {
          const url = await allowed(op.input.url, signal);
          return quickRead(
            owner,
            (reads, bounded) => reads.scrape(url, op.input.selectors, bounded),
            signal,
          );
        }
        case "extract": {
          const url = await allowed(op.input.url, signal);
          return quickRead(
            owner,
            (reads, bounded) => reads.extract(url, op.input.prompt, bounded),
            signal,
          );
        }
        case "open":
          return open(owner, op.url, signal, onCapacityWait);
        default:
          return driven(owner, op, signal).catch((cause: unknown) => {
            // The browser closed under this operation: say why.
            throw registry.refusal(op.leaseId) ?? cause;
          });
      }
    },
    handoff: (owner, leaseId, memberId) => {
      registry.touch(leaseId, owner);
      registry.pause(leaseId, memberId);
    },
    member: async (teamId, leaseId, action, signal, memberId) => {
      // Only the recipient may trigger renewal before the final admission check.
      const current = registry.get(leaseId);
      if (
        overdue(leaseId) &&
        current?.teamId === teamId &&
        current.recipient?.memberId === memberId
      )
        await maintain(leaseId);
      registry.touchAsMember(leaseId, teamId, memberId);
      schedule(leaseId);
      if (action.kind === "resume") {
        registry.resume(leaseId, teamId);
        lease(leaseId).maskInputs = true;
        return null;
      }
      if (action.kind === "view") return null;
      const { page } = lease(leaseId);
      switch (action.kind) {
        case "screenshot":
          return {
            ...(await screenshotPage(page, leaseId, signal)),
            hideInput: await hideInput(page, signal),
          };
        case "press":
          await pressPage(page, action.key, signal);
          return null;
        case "click":
          await clickPage(page, action.x, action.y, signal);
          return null;
        case "type":
          await typePage(page, action.text, signal);
          return null;
        case "scroll":
          await scrollPage(page, action.deltaX, action.deltaY, signal);
          return null;
      }
    },
  };
}
