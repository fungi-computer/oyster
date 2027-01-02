import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createBrowser,
  liveView,
  liveViewPaths,
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  type BrowserEvent,
  type BrowserMeter,
  type LeaseOwner,
} from "../../src/browser/index.js";
import { browserProvider } from "./provider.fixture.js";

const owner: LeaseOwner = {
  teamId: "team-a",
  agentId: "agent-a",
  sessionId: "session-a",
};
const signal = new AbortController().signal;
const minute = 60_000;
const holdMs = 30 * minute;
const openSchema = z.object({ leaseId: z.string() });

type Hold = {
  state: "reserved" | "started" | "settled" | "released";
  startedAt: number;
  elapsedMs: number;
};

/**
 * A Team's credit in browser milliseconds, with Billing's own state rules: a
 * hold needs free credit, only a held execution starts, and only one that
 * never started can be released. Breaking a rule throws, as Billing refuses.
 */
function ledger(credit: number) {
  const holds = new Map<string, Hold>();
  const script: {
    -readonly [Step in keyof BrowserMeter]?: BrowserMeter[Step];
  } = {};
  const open = () =>
    [...holds.values()].filter(
      ({ state }) => state === "reserved" || state === "started",
    );
  const used = () =>
    [...holds.values()].reduce((sum, { elapsedMs }) => sum + elapsedMs, 0);
  const own: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold: ({ executionId, maxMs }) => {
      if (credit - used() - open().length * holdMs < maxMs)
        return Promise.reject(
          new CloudBrowserCreditDenied({ teamId: owner.teamId }),
        );
      holds.set(executionId, {
        state: "reserved",
        startedAt: Date.now(),
        elapsedMs: 0,
      });
      return Promise.resolve();
    },
    start: ({ executionId }) => {
      const hold = holds.get(executionId);
      if (hold?.state !== "reserved")
        return Promise.reject(new Error("start without a hold"));
      hold.state = "started";
      return Promise.resolve();
    },
    settle: ({ executionId, elapsedMs, maxMs }) => {
      const hold = holds.get(executionId);
      if (hold?.state !== "started")
        return Promise.reject(new Error("settled twice or never started"));
      hold.state = "settled";
      hold.elapsedMs = Math.min(elapsedMs, maxMs);
      return Promise.resolve();
    },
    release: ({ executionId }) => {
      const hold = holds.get(executionId);
      if (hold === undefined) return Promise.resolve();
      if (hold.state !== "reserved")
        return Promise.reject(new Error("released after its start"));
      hold.state = "released";
      return Promise.resolve();
    },
  };
  const meter: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold: (input) => (script.hold ?? own.hold)(input),
    start: (input) => (script.start ?? own.start)(input),
    settle: (input) => (script.settle ?? own.settle)(input),
    release: (input) => (script.release ?? own.release)(input),
  };
  return {
    meter,
    own,
    script,
    holds,
    used,
    open,
    addCredit: (ms: number) => (credit += ms),
  };
}

function fixture(credit = 100 * holdMs) {
  const provider = browserProvider();
  const team = ledger(credit);
  const reports: BrowserEvent[] = [];
  const browser = createBrowser(
    {
      sessions: provider.sessions,
      quickReads: null,
      meter: () => team.meter,
      report: (event) => reports.push(event),
    },
    { maxLifetimeMs: holdMs, idleTimeoutMs: 20 * minute },
  );
  const open = async () =>
    openSchema.parse(
      await browser.call(owner, { kind: "open", url: null }, signal),
    ).leaseId;
  const use = (leaseId: string) =>
    browser.call(owner, { kind: "snapshot", leaseId }, signal);
  const close = (leaseId: string) =>
    browser.call(owner, { kind: "close", leaseId }, signal);
  /** Keep using the browser for `minutes`, once a minute. */
  const work = async (leaseId: string, minutes: number) => {
    for (let passed = 0; passed < minutes; passed += 1) {
      await vi.advanceTimersByTimeAsync(minute);
      await use(leaseId);
    }
  };
  return { browser, provider, team, reports, open, use, close, work };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => vi.useRealTimers());

describe("a browser lives as long as its Team has credit", () => {
  it("stays open for hours, with holds that follow each other and add up exactly", async () => {
    const f = fixture();
    const leaseId = await f.open();
    await f.work(leaseId, 200);
    expect(f.provider.releaseCalls).toEqual([]);
    expect(f.team.open()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_234);
    await f.close(leaseId);
    expect(f.team.open()).toEqual([]);
    expect(f.team.used()).toBe(200 * minute + 1_234);
    // Each hold starts where the one before it was settled.
    let next = 0;
    for (const hold of f.team.holds.values()) {
      expect(hold.state).toBe("settled");
      expect(hold.startedAt).toBe(next);
      next = hold.startedAt + hold.elapsedMs;
    }
    expect(f.team.holds.size).toBe(7);
    expect(f.reports).toEqual([]);
  });

  it("keeps a browser that a person drives after a handoff", async () => {
    const f = fixture();
    const leaseId = await f.open();
    f.browser.handoff(owner, leaseId, null);
    for (let passed = 0; passed < 45; passed += 1) {
      await vi.advanceTimersByTimeAsync(minute);
      await f.browser.member(
        owner.teamId,
        leaseId,
        { kind: "type", text: "a" },
        signal,
        null,
      );
    }
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      null,
    );
    await f.close(leaseId);
    expect(f.team.used()).toBe(45 * minute);
    expect(f.team.open()).toEqual([]);
  });

  it("closes an unused browser after 20 minutes without waiting for another call", async () => {
    const f = fixture();
    const leaseId = await f.open();
    await vi.advanceTimersByTimeAsync(20 * minute);
    expect(f.provider.releaseCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
    expect(f.team.used()).toBe(20 * minute);
    expect(f.team.open()).toEqual([]);
    await expect(f.use(leaseId)).rejects.toBeInstanceOf(
      CloudBrowserLeaseNotFound,
    );
  });

  it("does nothing to another Team's lease that is due, however it is asked", async () => {
    const f = fixture();
    const leaseId = await f.open();
    await f.work(leaseId, 25);
    vi.clearAllTimers();
    vi.setSystemTime(40 * minute);
    await expect(
      f.browser.member("team-b", leaseId, { kind: "resume" }, signal, null),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    // No renewal, settlement or close happened in the owner's name.
    expect(f.team.holds.size).toBe(1);
    expect(f.team.used()).toBe(0);
    expect(f.provider.releaseCalls).toEqual([]);
  });

  it("renews on the next call when the timer was lost, without an unbilled gap", async () => {
    const f = fixture();
    const leaseId = await f.open();
    await f.work(leaseId, 25);
    vi.clearAllTimers();
    vi.setSystemTime(40 * minute);
    await f.use(leaseId);
    await f.close(leaseId);
    expect(f.team.used()).toBe(40 * minute);
    expect(f.team.open()).toEqual([]);
  });

  it("does not mistake a renewal that just began for a failed one", async () => {
    const f = fixture();
    const leaseId = await f.open();
    await f.work(leaseId, 25);
    const answer = Promise.withResolvers<undefined>();
    f.team.script.hold = async (input) => {
      await answer.promise;
      await f.team.own.hold(input);
    };
    // The host was asleep past the hold's end: its timer and the next call
    // both find the renewal due.
    vi.setSystemTime(40 * minute);
    vi.advanceTimersToNextTimer();
    await f.use(leaseId);
    answer.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await f.close(leaseId);
    expect(f.team.open()).toEqual([]);
    expect(f.reports).toEqual([]);
  });

  it("stops paying when the provider ends the browser itself", async () => {
    const f = fixture();
    const leaseId = await f.open();
    // The provider's side drops the connection: its session is gone.
    await vi.advanceTimersByTimeAsync(5 * minute);
    f.provider.dropConnections();
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(f.team.used()).toBe(5 * minute);
    expect(f.team.open()).toEqual([]);
    await expect(f.use(leaseId)).rejects.toBeInstanceOf(
      CloudBrowserLeaseNotFound,
    );
  });
});

describe("a browser closes when its Team runs out of credit", () => {
  it("names the reason, settles exactly the time used and leaves no hold", async () => {
    const f = fixture(holdMs + 5 * minute);
    const leaseId = await f.open();
    await f.work(leaseId, 28);
    await vi.advanceTimersByTimeAsync(minute);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
    expect(f.team.used()).toBe(29 * minute);
    expect(f.team.open()).toEqual([]);
    await expect(f.use(leaseId)).rejects.toMatchObject({
      _tag: "CloudBrowserCreditDenied",
      closed: true,
    });
    // With credit again the Agent simply opens a new one.
    f.team.addCredit(holdMs);
    await f.close(await f.open());
    expect(f.team.open()).toEqual([]);
  });

  it("tells the person in the live view", async () => {
    const f = fixture(holdMs);
    const leaseId = await f.open();
    f.browser.handoff(owner, leaseId, null);
    const view = liveView(
      (action, actionSignal) =>
        f.browser.member(owner.teamId, leaseId, action, actionSignal, null),
      liveViewPaths("/base"),
      () => undefined,
    );
    await vi.advanceTimersByTimeAsync(15 * minute);
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "type", text: "a" },
      signal,
      null,
    );
    await vi.advanceTimersByTimeAsync(14 * minute);
    expect((await view.frame(signal)).status).toBe(402);
    expect(await (await view.page(signal)).text()).toContain(
      "closed because the Team ran out of credit",
    );
  });
});

describe("a renewal that fails", () => {
  it("is tried again while the hold lasts, and the browser stays open", async () => {
    const f = fixture();
    const leaseId = await f.open();
    let failures = 2;
    f.team.script.hold = (input) =>
      failures-- > 0
        ? Promise.reject(new Error("Billing is away"))
        : f.team.own.hold(input);
    await f.work(leaseId, 35);
    expect(f.reports.map(({ kind }) => kind)).toEqual([
      "renew_failed",
      "renew_failed",
    ]);
    await f.close(leaseId);
    expect(f.team.used()).toBe(35 * minute);
    expect(f.team.open()).toEqual([]);
  });

  it("gives back a hold that could not start", async () => {
    const f = fixture();
    const leaseId = await f.open();
    let lost = true;
    f.team.script.start = async (input) => {
      await f.team.own.start(input);
      // Billing started it, but its answer never arrived.
      if (lost) {
        lost = false;
        throw new Error("Connection lost");
      }
    };
    await f.work(leaseId, 31);
    await f.close(leaseId);
    expect(f.team.used()).toBe(31 * minute);
    expect(f.team.open()).toEqual([]);
  });

  it.each(["refuses", "never answers"])(
    "closes the browser inside its last hold when Billing %s",
    async (outage) => {
      const f = fixture();
      const leaseId = await f.open();
      const late = Promise.withResolvers<undefined>();
      f.team.script.hold = async (input) => {
        if (outage === "refuses") throw new Error("Billing is away");
        await late.promise;
        await f.team.own.hold(input);
      };
      await f.work(leaseId, 29);
      await vi.advanceTimersByTimeAsync(minute);
      expect(f.provider.releaseCalls).toEqual(["provider-1"]);
      expect(f.team.used()).toBeGreaterThan(29 * minute);
      expect(f.team.used()).toBeLessThanOrEqual(holdMs);
      await expect(f.use(leaseId)).rejects.toMatchObject({
        op: "billing.renew",
      });
      // A hold granted too late is given back.
      late.resolve(undefined);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.team.open()).toEqual([]);
    },
  );
});

it.each(["hold", "start"] as const)(
  "a close during the renewal's %s bills the time once and leaves no hold",
  async (step) => {
    const f = fixture();
    const leaseId = await f.open();
    const answer = Promise.withResolvers<undefined>();
    let reached = false;
    f.team.script[step] = async (input: Readonly<{ executionId: string }>) => {
      reached = true;
      await answer.promise;
      await f.team.own[step]({ ...input, maxMs: holdMs });
    };
    await f.work(leaseId, 28);
    await vi.advanceTimersByTimeAsync(minute + 5_000);
    expect(reached).toBe(true);
    await f.close(leaseId);
    answer.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.team.used()).toBe(29 * minute + 5_000);
    expect(f.team.open()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(f.team.holds.size).toBe(2);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
  },
);
