import { Mycelium } from "@fungi.computer/mycelium";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import { describe, expect, it } from "vitest";
import {
  browserCapabilitySource,
  CloudBrowserLeaseNotFound,
  liveView,
  liveViewPaths,
  type BrowserMemberAction,
  type BrowserHandoffPorts,
} from "../../src/browser/index.js";

const signal = new AbortController().signal;
const paths = liveViewPaths("/agents/agent-a/cloud-browser/lease_1");

function recordingDoor(frame: Uint8Array | null = new Uint8Array([1, 2, 3])) {
  const actions: BrowserMemberAction[] = [];
  return {
    actions,
    door: (action: BrowserMemberAction) => {
      actions.push(action);
      return Promise.resolve(
        action.kind === "screenshot" && frame !== null
          ? {
              leaseId: "lease_1",
              bytes: frame,
              hideInput: true,
              contentType: "image/png",
            }
          : null,
      );
    },
  };
}

// A browser's same-origin JSON post; an empty value leaves that header out.
const request = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://oyster.test/input", {
    method: "POST",
    body,
    headers: Object.entries({
      "content-type": "application/json",
      origin: "https://oyster.test",
      "sec-fetch-site": "same-origin",
      ...headers,
    }).filter(([, value]) => value !== ""),
  });
const post = (body: Readonly<Record<string, string | number>>) =>
  request(JSON.stringify(body));

describe("the shared cloud-browser live view", () => {
  it("serves a page whose fetches are same-origin paths with no bearer or CDP URL", async () => {
    const { door } = recordingDoor();
    const response = await liveView(door, paths, () => undefined).page(signal);
    const html = await response.text();
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'",
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(html).toContain(paths.frame);
    expect(html).toContain(paths.input);
    expect(html).not.toMatch(/bearer|authorization|wss?:\/\//i);
  });

  it("serves a PNG frame and forwards click, type, scroll and resume", async () => {
    const { door, actions } = recordingDoor();
    const view = liveView(door, paths, () => undefined);
    const frame = await view.frame(signal);
    expect(frame.status).toBe(200);
    expect(frame.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await frame.arrayBuffer())]).toEqual([1, 2, 3]);
    const sent: readonly Readonly<Record<string, string | number>>[] = [
      { kind: "click", x: 10, y: 20 },
      { kind: "type", text: "hello" },
      { kind: "scroll", deltaY: 40 },
      { kind: "resume" },
    ];
    for (const action of sent)
      expect((await view.input(post(action), signal)).status).toBe(200);
    expect(actions).toEqual([
      { kind: "screenshot" },
      { kind: "click", x: 10, y: 20 },
      { kind: "type", text: "hello" },
      { kind: "scroll", deltaX: 0, deltaY: 40 },
      { kind: "resume" },
    ]);
  });

  it.each([
    ["an unknown action", '{"kind":"eval","code":"1"}'],
    ["an out-of-range click", '{"kind":"click","x":-1,"y":0}'],
    ["an extra field", '{"kind":"type","text":"a","url":"wss://x"}'],
    ["malformed JSON", "{"],
  ])("refuses %s without reaching the lease", async (_label, body) => {
    const { door, actions } = recordingDoor();
    const reports: unknown[] = [];
    const view = liveView(door, paths, (event) => reports.push(event));
    expect((await view.input(request(body), signal)).status).toBe(400);
    expect(actions).toEqual([]);
    expect(reports).toHaveLength(body === "{" ? 1 : 0);
  });

  it.each([
    ["a text/plain form post", { "content-type": "text/plain" }, 415],
    [
      "an urlencoded form post",
      { "content-type": "application/x-www-form-urlencoded" },
      415,
    ],
    ["another site's origin", { origin: "https://elsewhere.test" }, 403],
    ["a same-site sibling", { "sec-fetch-site": "same-site" }, 403],
    [
      "a cookie-bearing post that names no origin",
      { origin: "", "sec-fetch-site": "", cookie: "session=member" },
      403,
    ],
  ])(
    "refuses %s before reading the action",
    async (_label, headers, status) => {
      const { door, actions } = recordingDoor();
      const view = liveView(door, paths, () => undefined);
      const typed = request('{"kind":"type","text":"secret="}', headers);
      expect((await view.input(typed, signal)).status).toBe(status);
      expect(actions).toEqual([]);
    },
  );

  it("still takes a key caller's JSON that names no origin and sends no cookie", async () => {
    const { door, actions } = recordingDoor();
    const view = liveView(door, paths, () => undefined);
    const keyed = new Request("https://oyster.test/input", {
      method: "POST",
      body: '{"kind":"click","x":1,"y":1}',
      headers: { "content-type": "Application/JSON; charset=utf-8" },
    });
    expect((await view.input(keyed, signal)).status).toBe(200);
    expect(actions).toHaveLength(1);
  });

  it("answers 404 for a lease that is not paused or not the viewer's", async () => {
    const view = liveView(
      () => Promise.reject(new CloudBrowserLeaseNotFound({ leaseId: "x" })),
      paths,
      () => undefined,
    );
    expect((await view.frame(signal)).status).toBe(404);
    expect(
      (await view.input(post({ kind: "click", x: 1, y: 1 }), signal)).status,
    ).toBe(404);
  });
});

describe("cloudBrowser.handoff", () => {
  async function handoff(ports: BrowserHandoffPorts) {
    const background: Promise<void>[] = [];
    const paused: string[] = [];
    const closed: string[] = [];
    const source = browserCapabilitySource({
      waitUntil: (task) => {
        background.push(task);
      },
      reportCaughtError: () => {
        throw new Error("This browser fixture must clean up successfully");
      },
      identity: () => ({ teamId: "team-a", agentId: "agent-a" }),
      browser: {
        call: (_owner, op) => {
          if (op.kind !== "close")
            return Promise.reject(new Error("not driven in this test"));
          closed.push(op.leaseId);
          return Promise.resolve({
            leaseId: op.leaseId,
            closed: true,
            provider: "closed",
          });
        },
        handoff: (_owner, leaseId, memberId) => {
          expect(memberId).toBe("alice");
          paused.push(leaseId);
          return Promise.resolve();
        },
      },
      quickReads: false,
      saveFile: null,
      handoff: ports,
    });
    const session = {
      sessionId: "session-a",
      meta: { author: { kind: "member", id: "alice", name: "Alice" } },
    };
    const acquired = await source.acquire({
      signal,
      invalidate: () => undefined,
      session,
    });
    let result: unknown;
    const runtime = await Mycelium.make({
      modules: acquired.snapshot.modules,
      session,
      sandbox: directSandbox(async (bindings) => {
        result = await bindings.cloudBrowser?.handoff?.({
          leaseId: "lease_1",
          reason: "log in",
        });
        return null;
      }),
    });
    const lease = await runtime.acquire();
    try {
      const { Effect, Stream } = await import("effect").then((effect) => ({
        Effect: effect.Effect,
        Stream: effect.Stream,
      }));
      const prepared = await Effect.runPromise(
        lease.executeTool.prepare({
          type: "toolCall",
          id: "handoff",
          name: "execute",
          arguments: { code: "return null" },
        }),
      );
      await Effect.runPromise(Stream.runCollect(prepared.execute()));
    } finally {
      await lease.release();
      await runtime.close();
      await acquired.release();
      await Promise.all(background);
    }
    return { result, paused, closed };
  }

  it("pauses the lease and returns the host's view for a non-channel Session", async () => {
    const { result, paused, closed } = await handoff({
      channel: {
        isChannelSession: () => false,
        request: () => {
          throw new Error("A member's own Session is no conversation");
        },
      },
      viewPath: (owner, leaseId) =>
        liveViewPaths(`/agents/${owner.agentId}/cloud-browser/${leaseId}`).view,
    });
    expect(paused).toEqual(["lease_1"]);
    expect(closed).toEqual([]);
    expect(result).toEqual({
      paused: true,
      view: "/agents/agent-a/cloud-browser/lease_1/view",
    });
  });

  it("closes the lease and uses the conversation handoff for a channel Session", async () => {
    const asked: string[] = [];
    const { result, paused, closed } = await handoff({
      channel: {
        isChannelSession: () => true,
        request: (sessionId, reason) => {
          asked.push(sessionId, reason);
        },
      },
      viewPath: () => "unused",
    });
    expect(paused).toEqual([]);
    expect(closed).toEqual(["lease_1"]);
    expect(asked).toEqual(["session-a", "cloud browser: log in"]);
    expect(result).toEqual({ status: "handed_off" });
  });

  it("gives a host without a conversations owner the view", async () => {
    const { result } = await handoff({
      channel: null,
      viewPath: () => "/v",
    });
    expect(result).toEqual({ paused: true, view: "/v" });
  });
});

it.each([false, true])(
  "closes browsers opened by a released run, including after Stop (%s)",
  async (stopped) => {
    const background: Promise<void>[] = [];
    const run = new AbortController();
    const opened: string[] = [];
    const closed: string[] = [];
    const source = browserCapabilitySource({
      waitUntil: (task) => {
        background.push(task);
      },
      reportCaughtError: () => {
        throw new Error("This browser fixture must clean up successfully");
      },
      identity: () => ({ teamId: "team-a", agentId: "agent-a" }),
      browser: {
        call: (_owner, op, callSignal) => {
          callSignal.throwIfAborted();
          if (op.kind === "open") {
            const leaseId = `lease_${String(opened.length + 1)}`;
            opened.push(leaseId);
            return Promise.resolve({ leaseId, url: null });
          }
          if (op.kind === "close") {
            closed.push(op.leaseId);
            return Promise.resolve({
              leaseId: op.leaseId,
              closed: true,
              provider: "closed",
            });
          }
          return Promise.reject(
            new Error("This proof only opens and closes browsers"),
          );
        },
        handoff: () => Promise.reject(new Error("No handoff in this proof")),
      },
      quickReads: false,
      saveFile: null,
      handoff: { channel: null, viewPath: () => "/unused" },
    });
    const session = { sessionId: "session-a" };
    const acquired = await source.acquire({
      signal: run.signal,
      invalidate: () => undefined,
      session,
    });
    const runtime = await Mycelium.make({
      modules: acquired.snapshot.modules,
      session,
      sandbox: directSandbox(async (bindings) => {
        await bindings.cloudBrowser?.open?.({});
        await bindings.cloudBrowser?.open?.({});
        return null;
      }),
    });
    const lease = await runtime.acquire();
    try {
      const { Effect, Stream } = await import("effect");
      const prepared = await Effect.runPromise(
        lease.executeTool.prepare({
          type: "toolCall",
          id: "open",
          name: "execute",
          arguments: { code: "return null" },
        }),
      );
      await Effect.runPromise(Stream.runCollect(prepared.execute()));
    } finally {
      if (stopped) run.abort();
      await lease.release();
      await runtime.close();
      await acquired.release();
      await Promise.all(background);
    }
    expect(opened).toHaveLength(2);
    expect(closed).toEqual(opened);
  },
);

it("starts masked and keeps a manual hidden control for remote sign-in", async () => {
  const { door } = recordingDoor();
  const page = await liveView(door, paths, () => undefined).page(signal);
  const html = await page.text();
  expect(html).toContain('id="text" type="password"');
  expect(html).toContain('id="hidden"');
  expect(html).toContain('response.headers.get("x-hide-input")');
});

it("admits only the five sign-in keys", async () => {
  const { door, actions } = recordingDoor();
  const view = liveView(door, paths, () => undefined);
  for (const key of ["Enter", "Tab", "Shift+Tab", "Backspace", "Escape"]) {
    expect(
      (await view.input(post({ kind: "press", key }), signal)).status,
    ).toBe(200);
    expect(actions.at(-1)).toEqual({ kind: "press", key });
  }
  expect(
    (await view.input(post({ kind: "press", key: "F12" }), signal)).status,
  ).toBe(400);
});

it("keeps typed data and parser diagnostics out of events and replies", async () => {
  const { door } = recordingDoor();
  const events: unknown[] = [];
  const view = liveView(door, paths, (...args) => events.push(args));
  const secret = "private-canary";
  for (const req of [post({ kind: "type", text: secret }), request(secret)]) {
    const response = await view.input(req, signal);
    expect(await response.text()).not.toContain(secret);
  }
  expect(events).toEqual([["input_body_unavailable"]]);
});
