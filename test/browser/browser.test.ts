import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { freePort } from "../standalone/free-port.js";
import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createBrowser,
  liveView,
  liveViewPaths,
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  CloudBrowserLeasePaused,
  CloudBrowserTimeout,
  CloudBrowserUnavailable,
  CloudBrowserUpstreamError,
  CloudBrowserUrlDenied,
  type BrowserEvent,
  type BrowserMemberAction,
  type BrowserMeter,
  type BrowserSessions,
  type LeaseOwner,
  type QuickReads,
} from "../../src/browser/index.js";
import {
  createCdpClient,
  type CdpSocket,
  type Json,
} from "../../src/browser/cdp-client.js";

const owner: LeaseOwner = {
  teamId: "team-a",
  agentId: "agent-a",
  sessionId: "agent-session-a",
};
const signal = new AbortController().signal;
const commandSchema = z.object({ id: z.number(), method: z.string() });

function fixture(
  options: Readonly<{
    connect?: BrowserSessions["connect"];
    attributes?: string[];
    /** One CDP answer that waits; the page also reports its load. */
    held?: Readonly<{ method: string; answer: Promise<Json> }>;
    holdError?: Error;
    acquireError?: Error;
    attachError?: string;
    startError?: Error;
    quickReads?: null;
    /**
     * Chrome for Testing 126 (miniflare's local browser): once the page
     * session enables Accessibility, a loaded page's renderer can stop
     * answering renderer-side commands, the snapshot's AX tree included.
     */
    accessibilityStallsRenderer?: boolean;
  }> = {},
) {
  let clock = 0;
  let providerNumber = 0;
  const order: string[] = [];
  const methods: string[] = [];
  const keys: unknown[] = [];
  const acquired: Parameters<BrowserSessions["create"]>[0][] = [];
  const held: Parameters<BrowserMeter["hold"]>[0][] = [];
  const started: string[] = [];
  const releasedHolds: string[] = [];
  const releasedSessions: string[] = [];
  const settled: Parameters<BrowserMeter["settle"]>[0][] = [];
  const reports: BrowserEvent[] = [];
  const meter: BrowserMeter = {
    covers: () => Promise.resolve(true),
    hold: (input) => {
      order.push("hold");
      held.push(input);
      if (options.holdError !== undefined)
        return Promise.reject(options.holdError);
      return Promise.resolve();
    },
    start: ({ executionId }) => {
      order.push("start");
      started.push(executionId);
      if (options.startError !== undefined)
        return Promise.reject(options.startError);
      return Promise.resolve();
    },
    release: ({ executionId }) => {
      order.push("meter.release");
      releasedHolds.push(executionId);
      return Promise.resolve();
    },
    settle: (input) => {
      order.push("settle");
      settled.push(input);
      return Promise.resolve();
    },
  };
  const sessions: BrowserSessions = {
    create: (input) => {
      acquired.push(input);
      order.push("acquire");
      if (options.acquireError !== undefined)
        return Promise.reject(options.acquireError);
      providerNumber += 1;
      return Promise.resolve(`provider-${String(providerNumber)}`);
    },
    connect: () => {
      const events = new EventTarget();
      const responses = new Map<string, Json>([
        [
          "Target.getTargets",
          { targetInfos: [{ targetId: "page-1", type: "page" }] },
        ],
        ["Target.attachToTarget", { sessionId: "cdp-session-1" }],
        ["Page.enable", {}],
        [
          "Accessibility.getFullAXTree",
          {
            nodes: options.attributes
              ? [
                  {
                    nodeId: "1",
                    backendDOMNodeId: 7,
                    role: { value: "textbox" },
                    name: { value: "Sign in" },
                    value: { value: "canary" },
                    childIds: ["2"],
                  },
                  {
                    nodeId: "2",
                    role: { value: "StaticText" },
                    name: { value: "canary" },
                  },
                ]
              : [],
          },
        ],
        [
          "DOM.describeNode",
          {
            node: { localName: "input", attributes: options.attributes ?? [] },
          },
        ],
        ["Input.dispatchKeyEvent", {}],
        ["Page.captureScreenshot", { data: "AQID" }],
        ["Page.printToPDF", { data: "AQID" }],
        ["Runtime.evaluate", { result: { type: "boolean", value: true } }],
        ["Input.insertText", {}],
        ["Page.navigate", { frameId: "frame-1" }],
        ["Page.getNavigationHistory", { currentIndex: 0, entries: [] }],
      ]);
      const socket: CdpSocket = {
        send: (data) => {
          const { id, method } = commandSchema.parse(JSON.parse(data));
          methods.push(method);
          if (method === "Input.dispatchKeyEvent")
            keys.push(
              z.object({ params: z.json() }).parse(JSON.parse(data)).params,
            );
          if (
            options.accessibilityStallsRenderer === true &&
            method === "Accessibility.getFullAXTree" &&
            methods.includes("Accessibility.enable")
          )
            return;
          const result = responses.get(method);
          if (result === undefined)
            throw new Error(`Unexpected CDP command: ${method}`);
          const response: Json =
            method === "Target.attachToTarget" &&
            options.attachError !== undefined
              ? { id, error: { code: -1, message: options.attachError } }
              : { id, result };
          const answer = (message: Json) => {
            events.dispatchEvent(
              new MessageEvent("message", { data: JSON.stringify(message) }),
            );
          };
          if (method === options.held?.method) {
            void options.held.answer.then((late) => {
              answer({ id, result: late });
            });
            return;
          }
          queueMicrotask(() => {
            answer(response);
            if (options.held !== undefined && method === "Page.navigate")
              answer({
                method: "Page.loadEventFired",
                params: {},
                sessionId: "cdp-session-1",
              });
          });
        },
        close: () => {
          events.dispatchEvent(new Event("close"));
        },
        addEventListener: (type, listener) => {
          events.addEventListener(type, listener);
        },
      };
      return Promise.resolve(createCdpClient(socket));
    },
    release: (sessionId) => {
      order.push("session.release");
      releasedSessions.push(sessionId);
      return Promise.resolve("closed");
    },
    confirmClosed: () => {
      throw new Error("createBrowser must not poll the provider");
    },
  };
  const markdown = vi.fn<QuickReads["markdown"]>((url) =>
    Promise.resolve({
      result: { url: url.href, text: "page", truncated: false },
      browserMs: null,
    }),
  );
  const unusedRead = () => {
    throw new Error("unexpected Quick Read");
  };
  const quickReads: QuickReads = {
    markdown,
    links: unusedRead,
    scrape: unusedRead,
    extract: unusedRead,
  };
  const browser = createBrowser(
    {
      sessions: options.connect
        ? { ...sessions, connect: options.connect }
        : sessions,
      quickReads: options.quickReads === null ? null : quickReads,
      meter: () => meter,
      report: (event) => reports.push(event),
    },
    {
      idleTimeoutMs: 1_000,
      maxLifetimeMs: 3_000,
      now: () => clock,
    },
  );
  return {
    browser,
    acquired,
    order,
    methods,
    keys,
    held,
    started,
    releasedHolds,
    releasedSessions,
    settled,
    reports,
    markdown,
    now: (value: number) => {
      clock = value;
    },
  };
}

async function open(
  f: ReturnType<typeof fixture>,
  who: LeaseOwner = owner,
): Promise<string> {
  return z
    .object({ leaseId: z.string().min(1) })
    .parse(await f.browser.call(who, { kind: "open", url: null }, signal))
    .leaseId;
}

describe("the one agent browser", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds before acquisition, starts after attachment, and returns a module id", async () => {
    const f = fixture();
    const leaseId = await open(f);
    expect(f.order).toEqual(["hold", "acquire", "start"]);
    expect(f.held).toEqual([{ executionId: leaseId, maxMs: 3_000 }]);
    expect(f.started).toEqual([leaseId]);
    expect(leaseId).not.toBe("provider-1");
    f.now(250);
    await f.browser.call(owner, { kind: "close", leaseId }, signal);
    expect(f.order).toEqual([
      "hold",
      "acquire",
      "start",
      "session.release",
      "settle",
    ]);
    expect(f.releasedSessions).toEqual(["provider-1"]);
    expect(f.settled).toEqual([
      { executionId: leaseId, elapsedMs: 250, maxMs: 3_000 },
    ]);
    expect(f.releasedHolds).toEqual([]);
    expect(f.reports).toEqual([]);
  });

  it("does not acquire a session when the hold is refused", async () => {
    const failure = new CloudBrowserCreditDenied({ teamId: "team-a" });
    const f = fixture({ holdError: failure });
    await expect(open(f)).rejects.toBe(failure);
    expect(f.order).toEqual(["hold"]);
  });

  it("releases the hold without starting when acquisition fails", async () => {
    const failure = new Error("provider unavailable");
    const f = fixture({ acquireError: failure });
    await expect(open(f)).rejects.toBe(failure);
    expect(f.order).toEqual(["hold", "acquire", "meter.release"]);
    expect(f.releasedHolds).toEqual(
      f.held.map(({ executionId }) => executionId),
    );
    expect(f.started).toEqual([]);
  });

  it("releases the session and hold when page attachment fails", async () => {
    const f = fixture({ attachError: "attachment refused" });
    await expect(open(f)).rejects.toBeInstanceOf(CloudBrowserUpstreamError);
    expect(f.order).toEqual([
      "hold",
      "acquire",
      "session.release",
      "meter.release",
    ]);
    expect(f.releasedSessions).toEqual(["provider-1"]);
    expect(f.releasedHolds).toEqual(
      f.held.map(({ executionId }) => executionId),
    );
    expect(f.started).toEqual([]);
  });

  it("releases the provider session when the meter cannot start", async () => {
    const failure = new Error("start refused");
    const f = fixture({ startError: failure });
    await expect(open(f)).rejects.toBe(failure);
    expect(f.order).toEqual(["hold", "acquire", "start", "session.release"]);
    expect(f.releasedSessions).toEqual(["provider-1"]);
  });

  it("closes an idle lease and settles it until the moment it became idle", async () => {
    const f = fixture();
    const leaseId = await open(f);
    f.now(1_400);
    await expect(
      f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    expect(f.order.slice(-2)).toEqual(["session.release", "settle"]);
    expect(f.releasedSessions).toEqual(["provider-1"]);
    expect(f.settled).toEqual([
      { executionId: leaseId, elapsedMs: 1_000, maxMs: 3_000 },
    ]);
  });

  it("snapshots without turning page accessibility on, so a loaded page keeps answering", async () => {
    // Measured on miniflare's Chrome 126 with Hello's page: with Accessibility
    // enabled, snapshot, evaluate and screenshot all stalled in 4 of 30 runs.
    const f = fixture({ accessibilityStallsRenderer: true });
    const leaseId = await open(f);
    await expect(
      f.browser.call(
        owner,
        { kind: "snapshot", leaseId },
        AbortSignal.timeout(hangLimitMs),
      ),
    ).resolves.toEqual({ leaseId, tree: "", truncated: false });
    expect(f.methods).not.toContain("Accessibility.enable");
  });

  describe.each([
    "http://127.0.0.1/",
    "file:///etc/passwd",
    "https://u:p@example.com",
  ])("egress refuses %s", (url) => {
    it("refuses open before credit or provider acquisition", async () => {
      const f = fixture();
      await expect(
        f.browser.call(owner, { kind: "open", url }, signal),
      ).rejects.toBeInstanceOf(CloudBrowserUrlDenied);
      expect(f.order).toEqual([]);
      expect(f.markdown).not.toHaveBeenCalled();
    });

    it("refuses navigate before sending a page command", async () => {
      const f = fixture();
      const leaseId = await open(f);
      const attachedMethods = [...f.methods];
      await expect(
        f.browser.call(owner, { kind: "navigate", leaseId, url }, signal),
      ).rejects.toBeInstanceOf(CloudBrowserUrlDenied);
      expect(f.order).toEqual(["hold", "acquire", "start"]);
      expect(f.methods).toEqual(attachedMethods);
      expect(f.markdown).not.toHaveBeenCalled();
    });

    it("refuses markdown before calling Quick Reads", async () => {
      const f = fixture();
      await expect(
        f.browser.call(
          owner,
          { kind: "markdown", input: { url, maxChars: 100 } },
          signal,
        ),
      ).rejects.toBeInstanceOf(CloudBrowserUrlDenied);
      expect(f.markdown).not.toHaveBeenCalled();
      expect(f.order).toEqual([]);
    });
  });

  it.each([
    { ...owner, teamId: "other-team" },
    { ...owner, agentId: "other-agent" },
    { ...owner, sessionId: "other-session" },
  ])("refuses another owner: %j", async (other) => {
    const f = fixture();
    const leaseId = await open(f);
    await expect(
      f.browser.call(other, { kind: "snapshot", leaseId }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    expect(f.settled).toEqual([]);
    expect(f.releasedSessions).toEqual([]);
  });

  it("pauses agent calls for handoff and allows only that Team's member to resume", async () => {
    const f = fixture();
    const leaseId = await open(f);
    f.browser.handoff(owner, leaseId, null);
    await expect(
      f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
    ).rejects.toBeInstanceOf(CloudBrowserLeasePaused);
    await expect(
      f.browser.member("other-team", leaseId, { kind: "resume" }, signal, null),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    await expect(
      f.browser.member(
        owner.teamId,
        leaseId,
        { kind: "type", text: "member input" },
        signal,
        null,
      ),
    ).resolves.toBeNull();
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      null,
    );
    await expect(
      f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
    ).resolves.toMatchObject({ leaseId, tree: "" });
  });

  it("refuses Done outside a handoff", async () => {
    const f = fixture();
    const leaseId = await open(f);
    await expect(
      f.browser.member(owner.teamId, leaseId, { kind: "resume" }, signal, null),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    await expect(
      f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
    ).resolves.toMatchObject({ leaseId, tree: "" });
  });

  it("refuses another Team's resume on an unpaused lease", async () => {
    const f = fixture();
    const leaseId = await open(f);
    await expect(
      f.browser.member("other-team", leaseId, { kind: "resume" }, signal, null),
    ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
  });

  const memberActions: readonly BrowserMemberAction[] = [
    { kind: "screenshot" },
    { kind: "click", x: 1, y: 2 },
    { kind: "type", text: "member input" },
    { kind: "scroll", deltaX: 0, deltaY: 1 },
  ];
  it.each(memberActions)(
    "refuses member $kind on an unpaused lease",
    async (action) => {
      const f = fixture();
      const leaseId = await open(f);
      await expect(
        f.browser.member(owner.teamId, leaseId, action, signal, null),
      ).rejects.toBeInstanceOf(CloudBrowserLeaseNotFound);
    },
  );

  it("has no Quick Reads on a host that supplies none", async () => {
    const f = fixture({ quickReads: null });
    expect(f.browser.quickReads).toBe(false);
    await expect(
      f.browser.call(
        owner,
        {
          kind: "markdown",
          input: { url: "https://1.1.1.1/", maxChars: 100 },
        },
        signal,
      ),
    ).rejects.toBeInstanceOf(CloudBrowserUnavailable);
    expect(f.order).toEqual([]);
  });

  it("retains the typed load deadline failure rather than returning navigation success", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const leaseId = await open(f);
    const navigation = f.browser.call(
      owner,
      {
        kind: "navigate",
        leaseId,
        url: "https://1.1.1.1/",
      },
      signal,
    );
    const assertion =
      expect(navigation).rejects.toBeInstanceOf(CloudBrowserTimeout);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(f.methods).not.toContain("Page.getNavigationHistory");
    await f.browser.call(owner, { kind: "close", leaseId }, signal);
  });
});

it.each([
  ["type", "password"],
  ["autocomplete", "current-password"],
  ["autocomplete", "section-a NEW-password"],
  ["autocomplete", "one-time-code"],
])("masks %s %s and its accessibility children", async (name, value) => {
  const f = fixture({ attributes: [name, value] });
  const leaseId = await open(f);
  expect(
    await f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
  ).toMatchObject({ tree: "textbox · Sign in · [hidden]" });
});

it("only the requester may use the handoff, including Done", async () => {
  const f = fixture();
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  await expect(
    f.browser.member(owner.teamId, leaseId, { kind: "resume" }, signal, "bob"),
  ).rejects.toThrow("another member");
  await expect(
    f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      "alice",
    ),
  ).resolves.toBeNull();
});

it("admits two live-view tabs for the initiating member until either presses Done", async () => {
  const f = fixture({ attributes: ["type", "text"] });
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  const viewAs = (memberId: string, teamId = owner.teamId) =>
    liveView(
      (action, abort) =>
        f.browser.member(teamId, leaseId, action, abort, memberId),
      liveViewPaths("/browser"),
      () => undefined,
    );
  const first = viewAs("alice");
  const second = viewAs("alice");
  const input = (body: Readonly<Record<string, string>>) =>
    new Request("https://example.test/input", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://example.test",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify(body),
    });
  const pages = await Promise.all([first.page(signal), second.page(signal)]);
  expect(pages.map((response) => response.status)).toEqual([200, 200]);
  const frames = await Promise.all([first.frame(signal), second.frame(signal)]);
  expect(frames.map((response) => response.status)).toEqual([200, 200]);
  const typing = await Promise.all([
    first.input(input({ kind: "type", text: "first" }), signal),
    second.input(input({ kind: "type", text: "second" }), signal),
  ]);
  expect(typing.map((response) => response.status)).toEqual([200, 200]);
  expect(
    f.methods.filter((method) => method === "Input.insertText"),
  ).toHaveLength(2);
  expect((await viewAs("bob").page(signal)).status).toBe(403);
  expect((await viewAs("alice", "other-team").page(signal)).status).toBe(404);
  await expect(
    f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
  ).rejects.toBeInstanceOf(CloudBrowserLeasePaused);
  expect((await second.input(input({ kind: "resume" }), signal)).status).toBe(
    200,
  );
  expect((await first.frame(signal)).status).toBe(404);
  expect(
    (await first.input(input({ kind: "type", text: "late" }), signal)).status,
  ).toBe(404);
  expect(
    await f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
  ).toMatchObject({ tree: "textbox · Sign in · [hidden]" });
  await f.browser.call(owner, { kind: "close", leaseId }, signal);
});

it("can return a page address after Done even though the same field value is masked", async () => {
  const address = "https://1.1.1.1/continue?code=canary";
  const f = fixture({
    attributes: ["type", "text"],
    held: {
      method: "Page.getNavigationHistory",
      answer: Promise.resolve({
        currentIndex: 0,
        entries: [{ url: address, title: "Continue" }],
      }),
    },
  });
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  await f.browser.member(
    owner.teamId,
    leaseId,
    { kind: "resume" },
    signal,
    "alice",
  );
  expect(
    await f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
  ).toMatchObject({ tree: "textbox · Sign in · [hidden]" });
  expect(
    await f.browser.call(
      owner,
      { kind: "navigate", leaseId, url: "https://1.1.1.1/" },
      signal,
    ),
  ).toMatchObject({ url: address, title: "Continue" });
  await f.browser.call(owner, { kind: "close", leaseId }, signal);
});

it("delivers Enter and Tab down and up without recording input", async () => {
  const f = fixture();
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  for (const key of ["Enter", "Tab"] as const)
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "press", key },
      signal,
      "alice",
    );
  await f.browser.member(
    owner.teamId,
    leaseId,
    { kind: "type", text: "private-canary" },
    signal,
    "alice",
  );
  expect(JSON.stringify(f.reports)).not.toContain("private-canary");
  expect(f.keys).toMatchObject([
    { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13 },
    { type: "keyUp", key: "Enter" },
    { type: "keyDown", key: "Tab", windowsVirtualKeyCode: 9 },
    { type: "keyUp", key: "Tab" },
  ]);
});

it("reports only a masking flag with a sensitive frame", async () => {
  const f = fixture();
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  expect(
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "screenshot" },
      signal,
      "alice",
    ),
  ).toMatchObject({ hideInput: true });
});

it("explains the same-Team refusal on every live-view route", async () => {
  const f = fixture();
  const leaseId = await open(f);
  f.browser.handoff(owner, leaseId, "alice");
  const view = liveView(
    (action, abort) =>
      f.browser.member(owner.teamId, leaseId, action, abort, "bob"),
    liveViewPaths("/browser"),
    () => undefined,
  );
  const input = new Request("https://example.test/input", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "resume" }),
  });
  for (const response of [
    await view.page(signal),
    await view.frame(signal),
    await view.input(input, signal),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.text()).toBe(
      "This browser handoff is for another member.",
    );
  }
});

it("protects Chromium fields through Done and history, but exposes an echo after field removal", async () => {
  const port = await freePort();
  const browser = await launchIsolatedChromium(chromium, [], {
    exposePorts: [port],
    args: [`--remote-debugging-port=${String(port)}`],
  });
  try {
    const tab = await browser.newPage();
    const response = await fetch(
      `http://127.0.0.1:${String(port)}/json/version`,
    );
    const { webSocketDebuggerUrl } = z
      .object({ webSocketDebuggerUrl: z.url() })
      .parse(await response.json());
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => {
        resolve();
      });
      socket.addEventListener("error", () => {
        reject(new Error("Chromium connection failed"));
      });
    });
    const f = fixture({
      connect: () => Promise.resolve(createCdpClient(socket)),
    });
    const leaseId = await open(f);
    const snapshot = async () =>
      z
        .object({ tree: z.string() })
        .parse(
          await f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
        ).tree;
    await tab.setContent(`<button aria-labelledby="label otp"></button><span id="label">Confirm</span>
      <input autocomplete="cc-number"><input autocomplete="section-a CC-CSC">
      <input id="otp" autocomplete="one-time-code"><input><input type="password"><textarea></textarea><div contenteditable></div>`);
    const fields = tab.locator("input,textarea,div");
    const values = Array.from({ length: await fields.count() }, () =>
      crypto.randomUUID(),
    );
    for (const [index, value] of values.entries())
      await fields.nth(index).fill(value);
    const before = await snapshot();
    expect
      .soft(values.slice(0, 2).some((value) => before.includes(value)))
      .toBe(false);
    expect.soft(before.includes(z.string().parse(values[2]))).toBe(false);
    expect(before.includes(z.string().parse(values[3]))).toBe(true);
    // Chromium collapses field whitespace when deriving a button's name.
    // Check booleans only so a failure never prints the protected field text.
    const spaced = "AAA  BBB";
    await tab.locator("#otp").fill(spaced);
    expect(
      (await tab.getByRole("button").ariaSnapshot()).includes(
        spaced.replace(/ +/gu, " "),
      ),
    ).toBe(true);
    expect((await snapshot()).includes(spaced.replace(/ +/gu, " "))).toBe(
      false,
    );
    f.browser.handoff(owner, leaseId, "alice");
    await tab
      .locator("[type=password]")
      .evaluate((field) => field.setAttribute("type", "text"));
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      "alice",
    );
    const checkMasked = async () => {
      const tree = await snapshot();
      expect.soft(values.some((value) => tree.includes(value))).toBe(false);
      expect(tree.includes(spaced.replace(/ +/gu, " "))).toBe(false);
      expect(tree.includes("Confirm")).toBe(true);
    };
    await checkMasked();
    await tab.evaluate(
      'document.body.append(document.createElement("iframe")); location.hash="stay"',
    );
    await checkMasked();
    await tab.route("https://signin.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().endsWith("/first")
          ? '<input name="code">'
          : "<button onclick='history.back()'>Back</button>",
      }),
    );
    await tab.goto("https://signin.test/first");
    f.browser.handoff(owner, leaseId, "alice");
    const ordinary = crypto.randomUUID();
    await tab.locator("input").fill(ordinary);
    await tab.goto("https://signin.test/second");
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      "alice",
    );
    await tab.getByRole("button", { name: "Back" }).click();
    await tab.waitForURL("https://signin.test/first");
    expect((await tab.locator("input").inputValue()) === ordinary).toBe(true);
    expect((await snapshot()).includes(ordinary)).toBe(false);

    // Ordinary page text, not an address or capture: only the field disappears.
    await tab.goto("about:blank");
    await tab.setContent(
      `<input oninput="document.querySelector('p').textContent = 'Confirmed ' + this.value"><p></p>`,
    );
    f.browser.handoff(owner, leaseId, "alice");
    await tab.locator("input").focus();
    const echo = crypto.randomUUID();
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "type", text: echo },
      signal,
      "alice",
    );
    expect((await tab.locator("input").inputValue()) === echo).toBe(true);
    expect((await tab.locator("p").textContent()) === `Confirmed ${echo}`).toBe(
      true,
    );
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      "alice",
    );
    expect((await snapshot()).includes(echo)).toBe(false);
    await tab.locator("input").evaluate((field) => field.remove());
    expect(tab.url()).toBe("about:blank");
    const afterRemoval = await snapshot();
    expect(afterRemoval.includes("StaticText")).toBe(true);
    expect(afterRemoval.includes(`Confirmed ${echo}`)).toBe(true);
    await f.browser.call(owner, { kind: "close", leaseId }, signal);
  } finally {
    await browser.close();
  }
});

const typed = "member-typed-canary";
const overtaken = [
  [
    "snapshot",
    { kind: "snapshot" },
    "Accessibility.getFullAXTree",
    {
      nodes: [
        {
          nodeId: "1",
          backendDOMNodeId: 7,
          role: { value: "textbox" },
          name: { value: "Email" },
          value: { value: typed },
        },
      ],
    },
  ],
  [
    "screenshot",
    { kind: "screenshot" },
    "Page.captureScreenshot",
    { data: btoa(typed) },
  ],
  ["pdf", { kind: "pdf" }, "Page.printToPDF", { data: btoa(typed) }],
  [
    "navigate",
    { kind: "navigate", url: "https://93.184.216.34/" },
    "Page.getNavigationHistory",
    {
      currentIndex: 0,
      entries: [{ url: `https://signin.test/?email=${typed}`, title: typed }],
    },
  ],
] as const;

describe.each(overtaken)(
  "an Agent's %s that a handoff overtook",
  (_name, op, method, late) => {
    it.each(["still paused", "after Done"])(
      "returns nothing the member typed (%s)",
      async (moment) => {
        let answer: (value: Json) => void = () => undefined;
        const f = fixture({
          held: {
            method,
            answer: new Promise<Json>((resolve) => {
              answer = resolve;
            }),
          },
        });
        const leaseId = await open(f);
        const read = f.browser.call(owner, { ...op, leaseId }, signal).then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
        await vi.waitFor(() => {
          expect(f.methods).toContain(method);
        });
        f.browser.handoff(owner, leaseId, "alice");
        const member = (action: BrowserMemberAction) =>
          f.browser.member(owner.teamId, leaseId, action, signal, "alice");
        await member({ kind: "type", text: typed });
        if (moment === "after Done") await member({ kind: "resume" });
        answer(z.json().parse(late));
        const outcome = await read;
        // Never print the outcome: it could hold the typed text.
        expect("result" in outcome).toBe(false);
        expect(outcome).toMatchObject({
          error: { _tag: "CloudBrowserLeasePaused" },
        });
      },
    );
  },
);

it("refuses a navigation that a handoff overtook during its URL check", async () => {
  const f = fixture();
  const leaseId = await open(f);
  let asked = 0;
  vi.stubGlobal("fetch", () => {
    if (asked++ === 0) f.browser.handoff(owner, leaseId, "alice");
    return Promise.resolve(
      Response.json({
        Status: 0,
        Answer: [{ name: "signin.test", type: 1, data: "93.184.216.34" }],
      }),
    );
  });
  try {
    await expect(
      f.browser.call(
        owner,
        { kind: "navigate", leaseId, url: "https://signin.test/" },
        signal,
      ),
    ).rejects.toBeInstanceOf(CloudBrowserLeasePaused);
    expect(f.methods).not.toContain("Page.navigate");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reads a large real page with a long select before and after Done", async () => {
  const port = await freePort();
  const browser = await launchIsolatedChromium(chromium, [], {
    exposePorts: [port],
    args: [`--remote-debugging-port=${String(port)}`],
  });
  try {
    const tab = await browser.newPage();
    const response = await fetch(
      `http://127.0.0.1:${String(port)}/json/version`,
    );
    const { webSocketDebuggerUrl } = z
      .object({ webSocketDebuggerUrl: z.url() })
      .parse(await response.json());
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => {
        resolve();
      });
      socket.addEventListener("error", () => {
        reject(new Error("Chromium connection failed"));
      });
    });
    const f = fixture({
      connect: () => Promise.resolve(createCdpClient(socket)),
    });
    const leaseId = await open(f);
    const snapshot = async () =>
      z
        .object({ tree: z.string() })
        .parse(
          await f.browser.call(owner, { kind: "snapshot", leaseId }, signal),
        ).tree;
    const countries = Array.from(
      { length: 200 },
      (_, index) => `<option>Country number ${String(index)}</option>`,
    ).join("");
    const paragraph = `<p>An ordinary paragraph with <a href="#">a link</a> in it.</p>`;
    await tab.setContent(
      `<h1>Order page</h1><label>Country<select>${countries}</select></label>
      <input type="search" class="${"w-full ".repeat(300)}" value="garden shoes">
      <label>Password<input type="password"></label>` + paragraph.repeat(600),
    );
    expect(await snapshot()).toContain("Order page");
    // The view's own checkbox follows what the real page says has focus.
    const hidesInput = async () => {
      const view = await f.browser.member(
        owner.teamId,
        leaseId,
        { kind: "screenshot" },
        signal,
        "alice",
      );
      return view !== null && "hideInput" in view ? view.hideInput : null;
    };
    f.browser.handoff(owner, leaseId, "alice");
    await tab.locator("[type=search]").focus();
    expect(await hidesInput()).toBe(false);
    const password = crypto.randomUUID();
    await tab.locator("[type=password]").fill(password);
    expect(await hidesInput()).toBe(true);
    await f.browser.member(
      owner.teamId,
      leaseId,
      { kind: "resume" },
      signal,
      "alice",
    );
    const after = await snapshot();
    expect(after).toContain("Order page");
    expect(after).toContain("An ordinary paragraph with");
    expect(after.includes(password)).toBe(false);
    expect(after.includes("garden shoes")).toBe(false);
    expect(after.includes("Country number 0")).toBe(false);
    await f.browser.call(owner, { kind: "close", leaseId }, signal);
  } finally {
    await browser.close();
  }
});
