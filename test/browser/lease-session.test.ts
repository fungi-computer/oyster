import { fauxModel } from "@fungi.computer/mule/testing";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { memoryHost } from "@fungi.computer/shiitake/testing";
import {
  directSandbox,
  type DirectSandboxCallback,
} from "@fungi.computer/mycelium/testing";
import { expect, it, vi } from "vitest";
import {
  browserCapabilitySource,
  createBrowser,
  CloudBrowserBudgetFull,
  type BrowserHandoffPorts,
  type BrowserMeter,
} from "../../src/browser/index.js";
import { openResultSchema } from "../../src/browser/operations.js";
import { browserProvider } from "./provider.fixture.js";

async function sessionBrowser(
  script: Parameters<typeof browserProvider>[0] = {},
  releaseGate?: Promise<void>,
  isBusy?: () => boolean,
  channel: BrowserHandoffPorts["channel"] = null,
) {
  const provider = browserProvider(script);
  const held: string[] = [];
  const settled: string[] = [];
  const background: Promise<void>[] = [];
  const reports: unknown[] = [];
  const meter: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold: ({ executionId }) => {
      held.push(executionId);
      return Promise.resolve();
    },
    start: () => Promise.resolve(),
    release: () => Promise.resolve(),
    settle: ({ executionId }) => {
      settled.push(executionId);
      return Promise.resolve();
    },
  };
  const browser = createBrowser(
    {
      sessions: {
        ...provider.sessions,
        create: (options, signal) =>
          isBusy?.()
            ? Promise.reject(
                new CloudBrowserBudgetFull({
                  budget: "account",
                  retryAfterMs: 50,
                }),
              )
            : provider.sessions.create(options, signal),
        release: async (...args) => {
          await releaseGate;
          return provider.sessions.release(...args);
        },
      },
      quickReads: null,
      meter: () => meter,
      report: () => undefined,
    },
    { maxLifetimeMs: 30 * 60_000, idleTimeoutMs: 5 * 60_000 },
  );
  const source = browserCapabilitySource({
    identity: () => ({ teamId: "team-a", agentId: "agent-a" }),
    browser: {
      call: browser.call,
      handoff: (owner, leaseId) => {
        browser.handoff(owner, leaseId, null);
        return Promise.resolve();
      },
    },
    quickReads: false,
    saveFile: null,
    handoff: { channel, viewPath: () => "/browser/view" },
    waitUntil: (task: Promise<void>) => {
      background.push(task);
    },
    reportCaughtError: (cause: unknown) => {
      reports.push(cause);
    },
  });
  const faux = fauxModel([]);
  let action: DirectSandboxCallback = () => Promise.resolve(null);
  const host = await memoryHost({
    model: {
      acquire: () =>
        Promise.resolve({
          model: faux.model,
          stream: faux.stream,
          retryable: () => false,
          release: () => Promise.resolve(),
        }),
    },
    tools: {
      sources: [source],
      sandbox: directSandbox((bindings, signal) => action(bindings, signal)),
    },
  });
  return {
    host,
    browser,
    provider,
    held,
    settled,
    background,
    reports,
    turn: async (requestId: string, next: DirectSandboxCallback) => {
      action = next;
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("execute", { code: "return null" }), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage("Done."),
      ]);
      await host.agent.session("session-a").command({
        type: "prompt",
        delivery: "followUp",
        requestId,
        text: "Use the browser.",
      });
      return host.settle("session-a");
    },
  };
}

it("a real Session hands off without failing, then Done transfers cleanup to the next driving run", async () => {
  const f = await sessionBrowser();
  let leaseId = "";
  try {
    const first = await f.turn("open-and-handoff", async (bindings) => {
      const browser = bindings.cloudBrowser;
      if (!browser?.open || !browser.handoff)
        throw new Error("Browser operations missing");
      leaseId = openResultSchema.parse(await browser.open({})).leaseId;
      await browser.handoff({ leaseId, reason: "Log in" });
      return null;
    });
    expect(first.terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    await Promise.all(f.background);
    expect(f.provider.releaseCalls).toEqual([]);
    expect(f.reports).toEqual([]);
    await f.browser.member(
      "team-a",
      leaseId,
      { kind: "resume" },
      new AbortController().signal,
      null,
    );
    const second = await f.turn("drive-after-done", async (bindings) => {
      if (!bindings.cloudBrowser?.snapshot)
        throw new Error("Browser snapshot missing");
      await bindings.cloudBrowser.snapshot({ leaseId });
      return null;
    });
    expect(second.terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    await Promise.all(f.background);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
    expect(f.settled).toEqual([leaseId]);
    expect(f.reports).toEqual([]);
  } finally {
    await f.host.close();
  }
});

it.each(["closed", "refused"] as const)(
  "a visitor's handoff leaves no browser open or billed, then asks for a person (provider: %s)",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const asked: string[] = [];
    const f = await sessionBrowser(
      { releases: [outcome] },
      undefined,
      undefined,
      {
        isChannelSession: (sessionId) => sessionId === "session-a",
        request: (sessionId, reason) => {
          // The bill has ended before anybody is asked to come.
          asked.push(sessionId, reason, ...f.settled);
        },
      },
    );
    let leaseId = "";
    let handed: unknown;
    try {
      const turn = await f.turn("visitor-handoff", async (bindings) => {
        const browser = bindings.cloudBrowser;
        if (!browser?.open || !browser.handoff)
          throw new Error("Browser operations missing");
        leaseId = openResultSchema.parse(await browser.open({})).leaseId;
        handed = await browser.handoff({ leaseId, reason: "Log in" });
        return null;
      });
      expect(turn.terminals.at(-1)).toMatchObject({
        outcome: "completed",
        diagnostic: null,
      });
      expect(handed).toEqual({ status: "handed_off" });
      expect(asked).toEqual(["session-a", "cloud browser: Log in", leaseId]);
      await Promise.all(f.background);
      expect(f.provider.releaseCalls[0]).toBe("provider-1");
      // Nobody can drive it, and an hour later nothing more was held or billed.
      await expect(
        f.browser.member(
          "team-a",
          leaseId,
          { kind: "screenshot" },
          new AbortController().signal,
          null,
        ),
      ).rejects.toMatchObject({ _tag: "CloudBrowserLeaseNotFound" });
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(f.held).toEqual([leaseId]);
      expect(f.settled).toEqual([leaseId]);
    } finally {
      vi.useRealTimers();
      await f.host.close();
    }
  },
);

it("a visitor's handoff of a browser that isn't open asks nobody and leaves the open one alone", async () => {
  const asked: string[] = [];
  const f = await sessionBrowser({}, undefined, undefined, {
    isChannelSession: () => true,
    request: (sessionId) => {
      asked.push(sessionId);
    },
  });
  let refused: PromiseSettledResult<unknown> | undefined;
  let during: Readonly<{ settled: number; released: number }> | undefined;
  try {
    await f.turn("unknown-handoff", async (bindings) => {
      const browser = bindings.cloudBrowser;
      if (!browser?.open || !browser.handoff)
        throw new Error("Browser operations missing");
      await browser.open({});
      [refused] = await Promise.allSettled([
        browser.handoff({ leaseId: "lease_unknown", reason: "Log in" }),
      ]);
      during = {
        settled: f.settled.length,
        released: f.provider.releaseCalls.length,
      };
      return null;
    });
    expect(refused).toMatchObject({
      status: "rejected",
      reason: {
        cause: {
          message: "that leaseId is not open for this session; call open first",
        },
      },
    });
    expect(asked).toEqual([]);
    expect(during).toEqual({ settled: 0, released: 0 });
    await Promise.all(f.background);
    expect(f.held).toHaveLength(1);
    expect(f.reports).toEqual([]);
  } finally {
    await f.host.close();
  }
});

it("a real Session stays completed when Cloudflare refuses run-end cleanup, and reports it once", async () => {
  const f = await sessionBrowser({ releases: ["refused"] });
  try {
    const snapshot = await f.turn(
      "open-before-close-failure",
      async (bindings) => {
        if (!bindings.cloudBrowser?.open)
          throw new Error("Browser open missing");
        await bindings.cloudBrowser.open({});
        return null;
      },
    );
    expect(snapshot.terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    await Promise.all(f.background);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
    expect(f.reports).toHaveLength(1);
    expect(f.reports[0]).toMatchObject({
      _tag: "CloudBrowserUpstreamError",
      op: "close",
      status: 503,
    });
    expect(f.settled).toHaveLength(1);
  } finally {
    await f.host.close();
  }
});

it("a real Session settles quietly while slow browser cleanup continues in its host background", async () => {
  const gate = Promise.withResolvers<undefined>();
  const f = await sessionBrowser({}, gate.promise);
  const logs = [
    vi.spyOn(console, "log"),
    vi.spyOn(console, "warn"),
    vi.spyOn(console, "error"),
  ];
  try {
    const snapshot = await f.turn(
      "open-before-slow-close",
      async (bindings) => {
        if (!bindings.cloudBrowser?.open)
          throw new Error("Browser open missing");
        await bindings.cloudBrowser.open({});
        return null;
      },
    );
    expect(snapshot.terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    expect(f.background).toHaveLength(1);
    expect(f.provider.releaseCalls).toEqual([]);
    await f.host.reconcile();
    await f.host.close();
    gate.resolve(undefined);
    await Promise.all(f.background);
    expect(f.provider.releaseCalls).toEqual(["provider-1"]);
    expect(f.reports).toEqual([]);
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
      "shiitake_run_finalizer_hung",
    );
  } finally {
    gate.resolve(undefined);
    await Promise.all(f.background);
    await f.host.close();
    for (const log of logs) log.mockRestore();
  }
});

it("a real Session shows one browser-capacity wait in its live chat tool output before opening", async () => {
  let busy = true;
  const f = await sessionBrowser({}, undefined, () => busy);
  const running = f.turn("open-while-account-busy", async (bindings) => {
    if (!bindings.cloudBrowser?.open) throw new Error("Browser open missing");
    await bindings.cloudBrowser.open({});
    return null;
  });
  try {
    let shown = "";
    await vi.waitFor(async () => {
      const current = await f.host.agent.session("session-a").read();
      shown = current.toolOutput.map((output) => output.tail).join("\n");
      expect(shown).toContain("Waiting for a free browser.");
    });
    expect(shown.split("Waiting for a free browser.")).toHaveLength(2);
    expect(f.provider.acquired).toEqual([]);
    busy = false;
    expect((await running).terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    await Promise.all(f.background);
  } finally {
    busy = false;
    await running;
    await Promise.all(f.background);
    await f.host.close();
  }
});

it("a failed Agent close stays tracked so run end retries provider teardown", async () => {
  const f = await sessionBrowser({ releases: ["refused", "closed"] });
  let leaseId = "";
  try {
    const snapshot = await f.turn(
      "retry-close-at-run-end",
      async (bindings) => {
        const browser = bindings.cloudBrowser;
        if (!browser?.open || !browser.close)
          throw new Error("Browser operations missing");
        leaseId = openResultSchema.parse(await browser.open({})).leaseId;
        await expect(browser.close({ leaseId })).rejects.toMatchObject({
          namespace: "cloudBrowser",
          operation: "close",
        });
        return null;
      },
    );
    expect(snapshot.terminals.at(-1)).toMatchObject({
      outcome: "completed",
      diagnostic: null,
    });
    await Promise.all(f.background);
    expect(f.provider.releaseCalls).toEqual(["provider-1", "provider-1"]);
    expect(f.settled).toEqual([leaseId]);
    expect(f.reports).toEqual([]);
  } finally {
    await f.host.close();
  }
});
