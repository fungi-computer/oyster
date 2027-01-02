import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createBrowser,
  CloudBrowserBudgetFull,
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  CloudBrowserUpstreamError,
  type BrowserMeter,
  type BrowserLine,
  type BrowserSessions,
  type LeaseOwner,
} from "../../src/browser/index.js";
import { browserProvider as provider } from "./provider.fixture.js";

const owner: LeaseOwner = {
  teamId: "team-a",
  agentId: "agent-a",
  sessionId: "session-a",
};
const signal = new AbortController().signal;
afterEach(() => vi.useRealTimers());
const closeSchema = z.object({
  leaseId: z.string(),
  closed: z.literal(true),
  provider: z.enum(["closed", "closing"]),
});
const openSchema = z.object({ leaseId: z.string() });

function settlingMeter() {
  const settled: string[] = [];
  const meter: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold: () => Promise.resolve(),
    start: () => Promise.resolve(),
    release: () => Promise.resolve(),
    settle: ({ executionId }) => {
      settled.push(executionId);
      return Promise.resolve();
    },
  };
  return { meter, settled };
}

function browserOver(sessions: BrowserSessions, meter: BrowserMeter) {
  return createBrowser(
    { sessions, quickReads: null, meter: () => meter, report: () => undefined },
    { maxLifetimeMs: 60_000, idleTimeoutMs: 30_000 },
  );
}

it("a funded Team opens ten browsers together, each held before provider creation", async () => {
  const fake = provider();
  const held = new Set<string>();
  const started = new Set<string>();
  const meter: BrowserMeter = {
    ...settlingMeter().meter,
    hold: ({ executionId }) => {
      held.add(executionId);
      return Promise.resolve();
    },
    start: ({ executionId }) => {
      started.add(executionId);
      return Promise.resolve();
    },
  };
  const sessions: BrowserSessions = {
    ...fake.sessions,
    create: (...args) => {
      expect(held.size).toBeGreaterThan(fake.acquired.length);
      return fake.sessions.create(...args);
    },
  };
  const browser = browserOver(sessions, meter);
  const opened = await Promise.allSettled(
    Array.from({ length: 10 }, () =>
      browser.call(owner, { kind: "open", url: null }, signal),
    ),
  );
  try {
    expect(
      opened.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(10);
    expect(fake.acquired).toHaveLength(10);
    expect(held.size).toBe(10);
    expect(started).toEqual(held);
  } finally {
    for (const result of opened) {
      if (result.status === "fulfilled") {
        const { leaseId } = openSchema.parse(result.value);
        await browser.call(owner, { kind: "close", leaseId }, signal);
      }
    }
  }
});

describe("provider teardown stays owned until the provider confirms it", () => {
  describe.each(["handoff", "member"] as const)("expiry through %s", (door) => {
    it.each(["closed", "refused"] as const)(
      "the next call reaps and settles once when the first DELETE is %s",
      async (firstRelease) => {
        let clock = 0;
        const fake = provider({ releases: [firstRelease, "closed"] });
        const settled: Parameters<BrowserMeter["settle"]>[0][] = [];
        const meter: BrowserMeter = {
          ...settlingMeter().meter,
          settle: (input) => {
            settled.push(input);
            return Promise.resolve();
          },
        };
        const browser = createBrowser(
          {
            sessions: fake.sessions,
            quickReads: null,
            meter: () => meter,
            report: () => undefined,
          },
          {
            maxLifetimeMs: 60_000,
            idleTimeoutMs: 30_000,
            now: () => clock,
          },
        );
        const { leaseId } = openSchema.parse(
          await browser.call(owner, { kind: "open", url: null }, signal),
        );
        if (door === "member") browser.handoff(owner, leaseId, null);
        clock = 30_001;
        if (door === "handoff")
          expect(() => {
            browser.handoff(owner, leaseId, null);
          }).toThrow(CloudBrowserLeaseNotFound);
        else
          await expect(
            browser.member(
              owner.teamId,
              leaseId,
              { kind: "resume" },
              signal,
              null,
            ),
          ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);

        await expect(
          browser.call(owner, { kind: "snapshot", leaseId }, signal),
        ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
        expect(fake.releaseCalls).toEqual(["provider-1"]);
        expect(settled).toEqual([
          { executionId: leaseId, elapsedMs: 30_000, maxMs: 60_000 },
        ]);

        // A later operation retries only the owed provider teardown and can
        // use the freed Team slot, without settling the expired lease again.
        await browser.call(owner, { kind: "open", url: null }, signal);
        expect(fake.releaseCalls).toEqual(
          firstRelease === "refused"
            ? ["provider-1", "provider-1"]
            : ["provider-1"],
        );
        expect(settled).toHaveLength(1);
      },
    );
  });

  it("a refused DELETE ends the lease and its bill, and the next call retries the teardown", async () => {
    const fake = provider({ releases: ["refused", "closed"] });
    const { meter, settled } = settlingMeter();
    const browser = browserOver(fake.sessions, meter);
    const { leaseId } = openSchema.parse(
      await browser.call(owner, { kind: "open", url: null }, signal),
    );
    await expect(
      browser.call(owner, { kind: "close", leaseId }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserUpstreamError);
    await expect(
      browser.call(owner, { kind: "snapshot", leaseId }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    expect(settled).toEqual([leaseId]);
    // The failed snapshot call retried the provider DELETE; it succeeded.
    expect(fake.releaseCalls).toEqual(["provider-1", "provider-1"]);
    await expect(
      browser.call(owner, { kind: "open", url: null }, signal),
    ).resolves.toBeDefined();
    expect(fake.releaseCalls).toEqual(["provider-1", "provider-1"]);
    expect(settled).toEqual([leaseId]);
  });

  it("a 'closing' acknowledgement is confirmed before the close reports the provider closed", async () => {
    const fake = provider({ releases: ["closing"], confirms: ["confirmed"] });
    const browser = browserOver(fake.sessions, settlingMeter().meter);
    const { leaseId } = openSchema.parse(
      await browser.call(owner, { kind: "open", url: null }, signal),
    );
    expect(
      closeSchema.parse(
        await browser.call(owner, { kind: "close", leaseId }, signal),
      ),
    ).toEqual({ leaseId, closed: true, provider: "closed" });
    expect(fake.confirmCalls).toEqual(["provider-1"]);
  });

  it("an unconfirmed 'closing' is reported as closing, never as closed, and retried later", async () => {
    const fake = provider({
      releases: ["closing", "closed"],
      confirms: ["unconfirmed"],
    });
    const browser = browserOver(fake.sessions, settlingMeter().meter);
    const { leaseId } = openSchema.parse(
      await browser.call(owner, { kind: "open", url: null }, signal),
    );
    expect(
      closeSchema.parse(
        await browser.call(owner, { kind: "close", leaseId }, signal),
      ),
    ).toEqual({ leaseId, closed: true, provider: "closing" });
    await browser.call(owner, { kind: "open", url: null }, signal);
    expect(fake.releaseCalls).toEqual(["provider-1", "provider-1"]);
  });
});

describe("an open failure stays owned", () => {
  it("a failed open does not prevent a later funded open", async () => {
    const fake = provider();
    const failing: BrowserMeter = {
      ...settlingMeter().meter,
      hold: () =>
        Promise.reject(
          new CloudBrowserUpstreamError({
            op: "billing.hold",
            status: null,
            message: "unavailable",
          }),
        ),
    };
    let meter = failing;
    const browser = createBrowser(
      {
        sessions: fake.sessions,
        quickReads: null,
        meter: () => meter,
        report: () => undefined,
      },
      { maxLifetimeMs: 60_000, idleTimeoutMs: 30_000 },
    );
    await expect(
      browser.call(owner, { kind: "open", url: null }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserUpstreamError);
    meter = settlingMeter().meter;
    await expect(
      browser.call(owner, { kind: "open", url: null }, signal),
    ).resolves.toBeDefined();
  });
});

describe("a lease bills from the provider session request", () => {
  it("counts the time spent acquiring the session", async () => {
    let clock = 10_000;
    const fake = provider();
    const elapsed: number[] = [];
    const meter: BrowserMeter = {
      ...settlingMeter().meter,
      settle: ({ elapsedMs }) => {
        elapsed.push(elapsedMs);
        return Promise.resolve();
      },
    };
    const browser = createBrowser(
      {
        sessions: {
          ...fake.sessions,
          create: (options, createSignal) => {
            clock += 1_500;
            return fake.sessions.create(options, createSignal);
          },
        },
        quickReads: null,
        meter: () => meter,
        report: () => undefined,
      },
      {
        maxLifetimeMs: 60_000,
        idleTimeoutMs: 30_000,
        now: () => clock,
      },
    );
    const { leaseId } = openSchema.parse(
      await browser.call(owner, { kind: "open", url: null }, signal),
    );
    clock += 500;
    await browser.call(owner, { kind: "close", leaseId }, signal);
    expect(elapsed).toEqual([2_000]);
  });
});

describe("a provider session that never connected is still owned", () => {
  it("keeps its id for teardown when the CDP connect fails, and releases the hold", async () => {
    const fake = provider({
      connectFails: true,
      releases: ["refused", "closed"],
    });
    const released: string[] = [];
    const meter: BrowserMeter = {
      ...settlingMeter().meter,
      release: ({ executionId }) => {
        released.push(executionId);
        return Promise.resolve();
      },
    };
    const browser = browserOver(fake.sessions, meter);
    await expect(
      browser.call(owner, { kind: "open", url: null }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserUpstreamError);
    expect(released).toHaveLength(1);
    expect(fake.releaseCalls).toEqual(["provider-1"]);
    // The refused DELETE is retried on the next call, until the provider takes it.
    await expect(
      browser.call(owner, { kind: "open", url: null }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserUpstreamError);
    expect(fake.releaseCalls.slice(0, 2)).toEqual(["provider-1", "provider-1"]);
  });
});

/** A shared host's line that keeps its caller waiting until `free` is called. */
function sharedLine() {
  let waiting = true;
  const take = vi.fn<BrowserLine["take"]>(async (request, stop) => {
    while (waiting) {
      stop.throwIfAborted();
      await request.onWait?.();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3_000);
        stop.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return "place";
  });
  const giveBack = vi.fn<BrowserLine["giveBack"]>().mockResolvedValue();
  return {
    line: { take, giveBack },
    free: () => {
      waiting = false;
    },
  };
}

it("waits without a time limit, holding no credit, then bills only the browser", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const fake = provider();
  const shared = sharedLine();
  const held = new Set<string>();
  const hold = vi.fn<BrowserMeter["hold"]>(({ executionId }) => {
    held.add(executionId);
    return Promise.resolve();
  });
  const settled: Parameters<BrowserMeter["settle"]>[0][] = [];
  const meter: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold,
    start: () => Promise.resolve(),
    release: ({ executionId }) => {
      held.delete(executionId);
      return Promise.resolve();
    },
    settle: (input) => {
      settled.push(input);
      return Promise.resolve();
    },
  };
  const onWait = vi.fn();
  const create = vi.fn(fake.sessions.create);
  const browser = browserOver(
    { ...fake.sessions, create, line: shared.line },
    meter,
  );
  const opening = browser.call(
    owner,
    { kind: "open", url: null },
    signal,
    onWait,
  );
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(create).not.toHaveBeenCalled();
  // Not even for a moment: a short hold could refuse the Team's other work.
  expect(hold).not.toHaveBeenCalled();
  expect(onWait).toHaveBeenCalledTimes(1);
  shared.free();
  await vi.advanceTimersByTimeAsync(3_000);
  const { leaseId } = openSchema.parse(await opening);
  expect(create.mock.calls[0]?.[0]).toMatchObject({ reservation: "place" });
  expect(held.size).toBe(1);
  await vi.advanceTimersByTimeAsync(5_000);
  await browser.call(owner, { kind: "close", leaseId }, signal);
  expect(settled).toMatchObject([{ elapsedMs: 5_000 }]);
});

it("leaves the line when the Team runs out of credit while it waits", async () => {
  vi.useFakeTimers();
  const fake = provider();
  const shared = sharedLine();
  const denied = new CloudBrowserCreditDenied({ teamId: owner.teamId });
  const covers = vi
    .fn<BrowserMeter["covers"]>()
    .mockResolvedValueOnce(true)
    .mockResolvedValue(false);
  const hold = vi.fn<BrowserMeter["hold"]>().mockRejectedValue(denied);
  const browser = browserOver(
    { ...fake.sessions, line: shared.line },
    { ...settlingMeter().meter, covers, hold },
  );
  const result = browser
    .call(owner, { kind: "open", url: null }, signal)
    .catch((cause: unknown) => cause);
  await vi.advanceTimersByTimeAsync(27_000);
  expect(covers).toHaveBeenCalledTimes(1);
  expect(hold).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await result).toBe(denied);
  expect(fake.acquired).toHaveLength(0);
});

it("gives a taken place back when the Team cannot pay for its turn", async () => {
  const fake = provider();
  const shared = sharedLine();
  shared.free();
  const denied = new CloudBrowserCreditDenied({ teamId: owner.teamId });
  const browser = browserOver(
    { ...fake.sessions, line: shared.line },
    { ...settlingMeter().meter, hold: () => Promise.reject(denied) },
  );
  await expect(
    browser.call(owner, { kind: "open", url: null }, signal),
  ).rejects.toBe(denied);
  expect(shared.line.giveBack).toHaveBeenCalledWith("place");
  expect(fake.acquired).toHaveLength(0);
});

it("gives the place and the credit back when the answer to the hold was lost", async () => {
  const fake = provider();
  const shared = sharedLine();
  shared.free();
  const held = new Set<string>();
  const lost = new Error("Lost answer");
  const browser = browserOver(
    { ...fake.sessions, line: shared.line },
    {
      ...settlingMeter().meter,
      hold: ({ executionId }) => {
        held.add(executionId);
        return Promise.reject(lost);
      },
      release: ({ executionId }) => {
        held.delete(executionId);
        return Promise.resolve();
      },
    },
  );
  await expect(
    browser.call(owner, { kind: "open", url: null }, signal),
  ).rejects.toBe(lost);
  expect(held.size).toBe(0);
  expect(shared.line.giveBack).toHaveBeenCalledWith("place");
});

it("asks for a turn again, at its old place, when the supplier itself is full", async () => {
  vi.useFakeTimers();
  const fake = provider();
  const shared = sharedLine();
  shared.free();
  const create = vi
    .fn<BrowserSessions["create"]>()
    .mockRejectedValueOnce(
      new CloudBrowserBudgetFull({ budget: "account", retryAfterMs: 30_000 }),
    )
    .mockImplementation(fake.sessions.create);
  const browser = browserOver(
    { ...fake.sessions, create, line: shared.line },
    settlingMeter().meter,
  );
  const opening = browser.call(owner, { kind: "open", url: null }, signal);
  await vi.advanceTimersByTimeAsync(30_000);
  openSchema.parse(await opening);
  const [first, second] = shared.line.take.mock.calls;
  expect(second?.[0].askedAt).toBe(first?.[0].askedAt);
});

it("Stop ends the wait without a later open", async () => {
  vi.useFakeTimers();
  const abort = new AbortController();
  const fake = provider();
  const shared = sharedLine();
  const browser = browserOver(
    { ...fake.sessions, line: shared.line },
    settlingMeter().meter,
  );
  const result = browser
    .call(owner, { kind: "open", url: null }, abort.signal)
    .catch((cause: unknown) => cause);
  await vi.advanceTimersByTimeAsync(1);
  abort.abort();
  expect(await result).toBe(abort.signal.reason);
  shared.free();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fake.acquired).toHaveLength(0);
});

it("closes a browser created after Stop before releasing its unused hold", async () => {
  const abort = new AbortController();
  let finish: () => void = () => undefined;
  const acquireGate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fake = provider({ acquireGate });
  const hold = vi.fn<BrowserMeter["hold"]>().mockResolvedValue(undefined);
  const release = vi.fn<BrowserMeter["release"]>().mockResolvedValue(undefined);
  const browser = browserOver(
    {
      ...fake.sessions,
      connect: (id, signal) => {
        signal.throwIfAborted();
        return fake.sessions.connect(id, signal);
      },
      release: (id, signal) => {
        signal.throwIfAborted();
        return fake.sessions.release(id, signal);
      },
    },
    { ...settlingMeter().meter, hold, release },
  );
  const opening = browser
    .call(owner, { kind: "open", url: null }, abort.signal)
    .catch((cause: unknown) => cause);
  await vi.waitFor(() => {
    expect(hold).toHaveBeenCalledTimes(1);
  });
  abort.abort();
  finish();
  expect(await opening).toBe(abort.signal.reason);
  expect(fake.acquired).toEqual(["provider-1"]);
  expect(fake.releaseCalls).toEqual(["provider-1"]);
  expect(release).toHaveBeenCalledTimes(1);
});
