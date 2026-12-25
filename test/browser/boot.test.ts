import { describe, expect, it, vi } from "vitest";
import {
  checkBootPage,
  type BootPageTarget,
  type BootPageTicket,
} from "../../src/browser/boot.js";
import { CloudBrowserBudgetFull } from "../../src/browser/errors.js";
import { bootPeer } from "./boot-peer.fixture.js";

const ORIGIN = "https://preview.example.test";
const RELEASE = "rel_boot01";
const PARENT = `${ORIGIN}/_boot/${RELEASE}/index.html`;
const CANDIDATE = `${ORIGIN}/_boot/${RELEASE}/candidate/index.html`;
const HEADER = "x-oyster-boot-token";
const TOKEN = "capability-token-not-for-pages";

function target(
  overrides: Partial<BootPageTarget & Pick<BootPageTicket, "deadlineAt">> = {},
): BootPageTarget {
  const { deadlineAt = Date.now() + 2_000, ...rest } = overrides;
  return {
    origin: ORIGIN,
    releaseId: RELEASE,
    openWithinMs: 2_000,
    begin: () =>
      Promise.resolve({
        capability: { header: HEADER, token: TOKEN },
        deadlineAt,
      }),
    ...rest,
  };
}

describe("the boot check opens only its own pinned candidate page", () => {
  it.each(["account", "boot"] as const)(
    "keeps %s capacity refusal distinct from provider failure",
    async (budget) => {
      const peer = bootPeer();
      const sessions = {
        ...peer.sessions,
        create: () =>
          Promise.reject(
            new CloudBrowserBudgetFull({ budget, retryAfterMs: 30_000 }),
          ),
      };
      await expect(checkBootPage(sessions, target())).resolves.toEqual({
        kind: "refused",
        code:
          budget === "account"
            ? "boot_browser_account_full"
            : "boot_browser_capacity_full",
      });
      expect(peer.created).toEqual([]);
    },
  );

  it("waits in the line until its deadline, then says every browser was in use", async () => {
    const peer = bootPeer();
    const sessions = {
      ...peer.sessions,
      line: {
        take: async (
          request: Readonly<{ onWait?: () => Promise<void> | void }>,
          signal: AbortSignal,
        ): Promise<string> => {
          await request.onWait?.();
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(new Error("Stopped", { cause: signal.reason }));
            });
          });
        },
        giveBack: () => Promise.resolve(),
      },
    };
    await expect(
      checkBootPage(sessions, target({ deadlineAt: Date.now() + 50 })),
    ).resolves.toEqual({
      kind: "refused",
      code: "boot_browser_account_full",
    });
    expect(peer.created).toEqual([]);
  });

  it("ignores a foreign Chromium context's page when judging its own boot", async () => {
    const peer = bootPeer({
      contextId: "staging-boot",
      onLoad: (emit) => {
        emit("Target.targetCreated", {
          targetInfo: {
            targetId: "foreign-pop",
            type: "page",
            browserContextId: "other",
          },
        });
      },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "mounted",
    });
    expect(peer.calls("Target.closeTarget")).toEqual([]);
    expect(peer.calls("Target.attachToTarget")[0]?.params).toEqual({
      targetId: "page-1",
      flatten: true,
    });
  });

  it("leaves page accessibility off, so a loaded page's renderer keeps answering the mount probe", async () => {
    // Measured on miniflare's Chrome 126 with Hello's page: with Accessibility
    // enabled, Page.getFrameTree never answered in 8 of 12 checks, and each
    // check burned its whole deadline as boot_timeout.
    const peer = bootPeer({ accessibilityStallsRenderer: true });
    const started = Date.now();
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "mounted",
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(peer.calls("Accessibility.enable")).toEqual([]);
  });

  it("builds the capability URL itself and pins the provider guardrail to that host", async () => {
    const peer = bootPeer();
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "mounted",
    });
    expect(peer.created).toEqual([
      expect.objectContaining({ allowedDomains: ["preview.example.test"] }),
    ]);
    expect(peer.calls("Page.navigate").map((frame) => frame.params)).toEqual([
      { url: PARENT },
    ]);
  });

  it("adds the capability token only to exact-origin requests, in the request gate", async () => {
    const paused = (requestId: string, url: string) => ({
      requestId,
      request: { url, method: "GET", headers: { accept: "*/*" } },
    });
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Fetch.requestPaused", paused("same", CANDIDATE));
        emit(
          "Fetch.requestPaused",
          paused("other-port", "https://preview.example.test:8443/x"),
        );
        emit(
          "Fetch.requestPaused",
          paused("other-scheme", "http://preview.example.test/x"),
        );
        emit(
          "Fetch.requestPaused",
          paused("foreign", "https://elsewhere.example/x"),
        );
      },
    });
    await checkBootPage(peer.sessions, target());
    expect(peer.calls("Network.setExtraHTTPHeaders")).toEqual([]);
    expect(
      peer.calls("Fetch.continueRequest").map((frame) => frame.params),
    ).toEqual([
      {
        requestId: "same",
        headers: [
          { name: "accept", value: "*/*" },
          { name: HEADER, value: TOKEN },
        ],
      },
    ]);
    expect(
      peer.calls("Fetch.failRequest").map((frame) => frame.params?.requestId),
    ).toEqual(["other-port", "other-scheme", "foreign"]);
    const carriers = peer.sent.filter((frame) =>
      JSON.stringify(frame).includes(TOKEN),
    );
    expect(carriers.map((frame) => frame.params?.requestId)).toEqual(["same"]);
  });

  it("adds the token only under this release's /_boot/ path; other same-origin paths go without it", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Fetch.requestPaused", {
          requestId: "api",
          request: { url: `${ORIGIN}/api/apps`, method: "GET", headers: {} },
        });
        emit("Fetch.requestPaused", {
          requestId: "other-release",
          request: {
            url: `${ORIGIN}/_boot/rel_other/index.html`,
            method: "GET",
            headers: {},
          },
        });
      },
    });
    await checkBootPage(peer.sessions, target());
    expect(
      peer.calls("Fetch.continueRequest").map((frame) => frame.params),
    ).toEqual([
      { requestId: "api", headers: [] },
      { requestId: "other-release", headers: [] },
    ]);
  });

  it.each([true, false])(
    "closes a browser-auto-attached popup unresumed (opener=%s)",
    async (opener) => {
      const peer = bootPeer({
        contextId: "staging-boot",
        popup: { contextId: "staging-boot", opener },
      });
      await expect(
        checkBootPage(peer.sessions, target()),
      ).resolves.toMatchObject({
        kind: "refused",
        code: "ui_mount_failed",
        diagnostics: { failedPredicate: "unexpected_candidate_request" },
      });
      expect(
        peer
          .calls("Target.setAutoAttach")
          .filter((frame) => frame.sessionId === undefined),
      ).toEqual([
        expect.objectContaining({
          params: {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true,
            filter: [{ type: "page" }],
          },
        }),
      ]);
      expect(
        peer.sent.findIndex(
          (frame) =>
            frame.method === "Target.setAutoAttach" &&
            frame.sessionId === undefined,
        ),
      ).toBeLessThan(
        peer.sent.findIndex((frame) => frame.method === "Page.navigate"),
      );
      expect(
        peer.calls("Target.closeTarget").map((frame) => frame.params),
      ).toEqual([{ targetId: "popup-paused" }]);
      expect(peer.order("popup-session")).not.toContain(
        "Runtime.runIfWaitingForDebugger",
      );
    },
  );

  it("releases a foreign context's auto-attached popup without judging or closing it", async () => {
    const peer = bootPeer({
      contextId: "staging-boot",
      popup: { contextId: "other" },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "mounted",
    });
    expect(peer.calls("Target.closeTarget")).toEqual([]);
    expect(peer.order("popup-session")).toContain(
      "Runtime.runIfWaitingForDebugger",
    );
    expect(
      peer.calls("Target.detachFromTarget").map((frame) => frame.params),
    ).toEqual([{ sessionId: "popup-session" }]);
  });

  it("closes a popup page immediately and refuses the candidate", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Target.targetCreated", {
          targetInfo: {
            targetId: "popup-1",
            type: "page",
            url: "https://elsewhere.example/",
            openerId: "page-1",
          },
        });
      },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toMatchObject(
      {
        kind: "refused",
        code: "ui_mount_failed",
        diagnostics: { failedPredicate: "unexpected_candidate_request" },
      },
    );
    expect(
      peer.calls("Target.closeTarget").map((frame) => frame.params),
    ).toEqual([{ targetId: "popup-1" }]);
    expect(peer.calls("Target.setDiscoverTargets")).toEqual([
      expect.objectContaining({ params: { discover: true } }),
    ]);
  });

  it("closes a noopener popup immediately and refuses the candidate", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Target.targetCreated", {
          targetInfo: {
            targetId: "popup-2",
            type: "page",
            url: "https://elsewhere.example/",
          },
        });
      },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toMatchObject(
      {
        kind: "refused",
        code: "ui_mount_failed",
        diagnostics: { failedPredicate: "unexpected_candidate_request" },
      },
    );
    expect(
      peer.calls("Target.closeTarget").map((frame) => frame.params),
    ).toEqual([{ targetId: "popup-2" }]);
  });

  it("closes an unexpected auto-attached worker without resuming it", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Target.attachedToTarget", {
          sessionId: "worker-session",
          targetInfo: {
            targetId: "worker-1",
            type: "service_worker",
            url: "about:blank",
          },
          waitingForDebugger: true,
        });
      },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toMatchObject(
      {
        kind: "refused",
        code: "ui_mount_failed",
        diagnostics: { failedPredicate: "unexpected_candidate_request" },
      },
    );
    expect(
      peer.calls("Target.closeTarget").map((frame) => frame.params),
    ).toEqual([{ targetId: "worker-1" }]);
  });

  it("bypasses service workers on the boot session", async () => {
    const peer = bootPeer();
    await checkBootPage(peer.sessions, target());
    expect(peer.calls("Network.setBypassServiceWorker")).toEqual([
      expect.objectContaining({
        params: { bypass: true },
        sessionId: "page-session",
      }),
    ]);
  });

  it("allows cleartext http only for a loopback origin", async () => {
    const remote = bootPeer();
    await expect(
      checkBootPage(
        remote.sessions,
        target({ origin: "http://preview.example.test" }),
      ),
    ).rejects.toThrow();
    expect(remote.created).toEqual([]);
    const loopback = bootPeer();
    await expect(
      checkBootPage(
        loopback.sessions,
        target({
          origin: "http://127.0.0.1:8787",
          deadlineAt: Date.now() + 200,
        }),
      ),
    ).resolves.toMatchObject({ kind: "refused" });
    expect(loopback.created).toEqual([
      expect.objectContaining({ allowedDomains: ["127.0.0.1"] }),
    ]);
  });

  it("refuses an origin that is not a bare http(s) origin, before any provider call", async () => {
    for (const origin of [
      "https://preview.example.test/other/",
      "file:///etc",
      "https://user:pw@preview.example.test",
    ]) {
      const peer = bootPeer();
      await expect(
        checkBootPage(peer.sessions, target({ origin })),
      ).rejects.toThrow();
      expect(peer.created).toEqual([]);
    }
  });

  it("lets same-origin requests through and fails every other origin in the browser", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Fetch.requestPaused", {
          requestId: "same",
          request: { url: CANDIDATE, method: "GET", headers: {} },
        });
        emit("Fetch.requestPaused", {
          requestId: "foreign",
          request: {
            url: "https://elsewhere.example/beacon",
            method: "GET",
            headers: {},
          },
        });
      },
    });
    const result = await checkBootPage(peer.sessions, target());
    expect(
      peer
        .calls("Fetch.continueRequest")
        .map((frame) => frame.params?.requestId),
    ).toEqual(["same"]);
    expect(
      peer.calls("Fetch.failRequest").map((frame) => frame.params),
    ).toEqual([{ requestId: "foreign", errorReason: "BlockedByClient" }]);
    expect(result).toMatchObject({
      kind: "refused",
      code: "ui_mount_failed",
      diagnostics: {
        failedPredicate: "unexpected_candidate_request",
        failedRequests: [
          { path: "out-of-scope", failureKind: "unexpected_candidate_request" },
        ],
      },
    });
  });
});

describe("the boot check reports what the page did", () => {
  it("captures console errors, page errors, failed requests and the final URL path", async () => {
    const peer = bootPeer({
      onLoad: (emit) => {
        emit("Runtime.consoleAPICalled", {
          type: "error",
          args: [{ type: "string", value: "Candidate failed to load" }],
        });
        emit("Runtime.consoleAPICalled", {
          type: "log",
          args: [{ type: "string", value: "just a log" }],
        });
        emit("Runtime.exceptionThrown", {
          exceptionDetails: {
            text: "Uncaught",
            exception: { description: "Error: Candidate module threw" },
          },
        });
        emit("Network.requestWillBeSent", {
          requestId: "asset",
          request: {
            url: `${ORIGIN}/_boot/${RELEASE}/candidate/assets/main.js`,
          },
        });
        emit("Network.responseReceived", {
          requestId: "asset",
          response: {
            url: `${ORIGIN}/_boot/${RELEASE}/candidate/assets/main.js`,
            status: 404,
          },
        });
      },
    });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "refused",
      code: "ui_mount_failed",
      diagnostics: {
        failedPredicate: "page_error",
        finalUrlPath: `/_boot/${RELEASE}/index.html`,
        consoleErrors: ["Candidate failed to load"],
        pageErrors: ["Error: Candidate module threw"],
        failedRequests: [
          {
            path: `/_boot/${RELEASE}/candidate/assets/main.js`,
            status: 404,
            failureKind: "response_status",
          },
        ],
        droppedCount: 0,
      },
    });
  });

  it("reports candidate_not_mounted when the probe never sees content by the deadline", async () => {
    const peer = bootPeer({ mounted: false });
    await expect(
      checkBootPage(peer.sessions, target({ deadlineAt: Date.now() + 300 })),
    ).resolves.toMatchObject({
      kind: "refused",
      code: "ui_mount_failed",
      diagnostics: { failedPredicate: "candidate_not_mounted" },
    });
  });

  it("probes the candidate frame in an isolated world", async () => {
    const peer = bootPeer();
    await checkBootPage(peer.sessions, target());
    expect(
      peer.calls("Page.createIsolatedWorld").map((frame) => frame.params),
    ).toEqual([expect.objectContaining({ frameId: "candidate" })]);
    expect(peer.calls("Runtime.evaluate")[0]?.params).toMatchObject({
      contextId: 7,
      returnByValue: true,
    });
  });

  it("reports the host's own boot page failing to load as unavailable, never as the candidate's failure", async () => {
    // The pinned parent page is the host's: a DNS, TLS or connection failure
    // on it says nothing about the candidate, which cannot navigate the top
    // page, and must not become the Release's recorded verdict.
    const peer = bootPeer({ navigateError: "net::ERR_NAME_NOT_RESOLVED" });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "refused",
      code: "boot_runner_unavailable",
    });
    expect(peer.released).toEqual(["boot-provider-1"]);
  });

  it("reports a page still loading at the deadline as not checked, never as a mount failure", async () => {
    // A slow provider can leave too little of the deadline for the page to
    // finish loading: that is inconclusive, and must not be recorded as the
    // Release's verdict.
    const peer = bootPeer({ neverLoads: true });
    await expect(
      checkBootPage(peer.sessions, target({ deadlineAt: Date.now() + 300 })),
    ).resolves.toEqual({ kind: "refused", code: "boot_timeout" });
    expect(peer.released).toEqual(["boot-provider-1"]);
  });

  it.each(["Page.navigate", "Page.getNavigationHistory"])(
    "reports a provider that drops the browser during %s as unavailable, never as a mount failure",
    async (dropsAt) => {
      // Losing the CDP connection says nothing about the candidate: it is
      // inconclusive, so it must never become the Release's recorded verdict.
      const peer = bootPeer({ dropsAt });
      await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
        kind: "refused",
        code: "boot_runner_unavailable",
      });
      expect(peer.released).toEqual(["boot-provider-1"]);
    },
  );
});

describe("the boot check confirms its own teardown", () => {
  it("releases its dedicated session and confirms a 'closing' acknowledgement", async () => {
    const peer = bootPeer({ release: "closing", confirm: "confirmed" });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "mounted",
    });
    expect(peer.released).toEqual(["boot-provider-1"]);
    expect(peer.confirms).toEqual(["boot-provider-1"]);
  });

  it("refuses with boot_cleanup_failed when closure is not confirmed, even if it mounted", async () => {
    const peer = bootPeer({ release: "closing", confirm: "unconfirmed" });
    await expect(checkBootPage(peer.sessions, target())).resolves.toEqual({
      kind: "refused",
      code: "boot_cleanup_failed",
    });
  });
});

describe("the boot check bounds and gates every phase", () => {
  it("starts its own time once the browser is open, however long that took", async () => {
    // The first check on a machine downloads its browser; that is not the App.
    const peer = bootPeer();
    const opened = Promise.withResolvers<undefined>();
    let begun = false;
    const checking = checkBootPage(
      {
        ...peer.sessions,
        create: async (options, signal) => {
          await opened.promise;
          return peer.sessions.create(options, signal);
        },
      },
      target({
        begin: () => {
          begun = true;
          return Promise.resolve({
            capability: { header: HEADER, token: TOKEN },
            deadlineAt: Date.now() + 1_000,
          });
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(begun).toBe(false);
    opened.resolve(undefined);
    await expect(checking).resolves.toEqual({ kind: "mounted" });
    expect(peer.released).toEqual(["boot-provider-1"]);
  });

  it("gives up on a browser that does not open in its own time, and begins nothing", async () => {
    const peer = bootPeer();
    const stalled = {
      ...peer.sessions,
      create: (...[, signal]: Parameters<typeof peer.sessions.create>) =>
        new Promise<string>((_, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("stopped waiting"));
          });
        }),
    };
    await expect(
      checkBootPage(
        stalled,
        target({
          openWithinMs: 50,
          begin: () => Promise.reject(new Error("must not begin")),
        }),
      ),
    ).resolves.toEqual({ kind: "refused", code: "boot_runner_unavailable" });
  });

  it("closes the browser it opened when the check cannot begin", async () => {
    const peer = bootPeer();
    await expect(
      checkBootPage(
        peer.sessions,
        target({ begin: () => Promise.reject(new Error("no capability")) }),
      ),
    ).rejects.toThrow("no capability");
    expect(peer.released).toEqual(["boot-provider-1"]);
    expect(peer.sent).toEqual([]);
  });

  it("closes the browser with its full closing time when the check began too late", async () => {
    const peer = bootPeer({ release: "closing", confirm: "confirmed" });
    const closing: number[] = [];
    const sessions = {
      ...peer.sessions,
      confirmClosed: (sessionId: string, deadlineAt: number) => {
        closing.push(deadlineAt - Date.now());
        return peer.sessions.confirmClosed(sessionId, deadlineAt);
      },
    };
    await expect(
      checkBootPage(sessions, target({ deadlineAt: Date.now() - 5_000 })),
    ).resolves.toEqual({ kind: "refused", code: "boot_timeout" });
    expect(peer.released).toEqual(["boot-provider-1"]);
    expect(closing).toHaveLength(1);
    expect(closing[0]).toBeGreaterThan(500);
  });

  it("closes the browser and gives up when the check never begins", async () => {
    vi.useFakeTimers();
    try {
      const peer = bootPeer();
      const checking = checkBootPage(
        peer.sessions,
        target({ begin: () => new Promise<BootPageTicket>(() => undefined) }),
      );
      await vi.advanceTimersByTimeAsync(9_000);
      expect(peer.released).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(peer.released).toEqual(["boot-provider-1"]);
      await expect(checking).resolves.toEqual({
        kind: "refused",
        code: "boot_timeout",
      });
      expect(peer.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a stalled CDP connect by the boot deadline and still releases the created session", async () => {
    const peer = bootPeer({ stallConnect: true });
    await expect(
      checkBootPage(peer.sessions, target({ deadlineAt: Date.now() + 200 })),
    ).resolves.toEqual({ kind: "refused", code: "boot_timeout" });
    expect(peer.released).toEqual(["boot-provider-1"]);
    // A socket that arrives after the deadline is closed, never driven.
    peer.finishConnect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(peer.socketClosed()).toBe(true);
    expect(peer.sent).toEqual([]);
  });

  it("enables its request gate before the page navigates", async () => {
    const peer = bootPeer();
    await checkBootPage(peer.sessions, target());
    const page = peer.order("page-session");
    expect(page.indexOf("Fetch.enable")).toBeGreaterThanOrEqual(0);
    expect(page.indexOf("Fetch.enable")).toBeLessThan(
      page.indexOf("Page.navigate"),
    );
  });

  it("holds an in-scope child frame paused until its gate is in place, then gates its requests", async () => {
    // Not mounted: the check keeps observing while the child frame runs.
    const peer = bootPeer({
      mounted: false,
      child: CANDIDATE,
      onChildRun: (emit) => {
        emit("Fetch.requestPaused", {
          requestId: "child-same",
          request: {
            url: `${ORIGIN}/_boot/${RELEASE}/candidate/app.js`,
            method: "GET",
            headers: {},
          },
        });
        emit("Fetch.requestPaused", {
          requestId: "child-foreign",
          request: {
            url: "https://elsewhere.example/leak",
            method: "GET",
            headers: {},
          },
        });
      },
    });
    await checkBootPage(
      peer.sessions,
      target({ deadlineAt: Date.now() + 300 }),
    );
    expect(peer.calls("Target.setAutoAttach")[0]?.params).toMatchObject({
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    const child = peer.order("child-session");
    expect(child.indexOf("Fetch.enable")).toBeGreaterThanOrEqual(0);
    expect(child.indexOf("Fetch.enable")).toBeLessThan(
      child.indexOf("Network.setBypassServiceWorker"),
    );
    expect(child.indexOf("Network.setBypassServiceWorker")).toBeLessThan(
      child.indexOf("Runtime.runIfWaitingForDebugger"),
    );
    expect(child).not.toContain("Network.setExtraHTTPHeaders");
    const childFrames = peer.sent.filter(
      (frame) => frame.sessionId === "child-session",
    );
    const tokenCarriers = childFrames.filter((frame) =>
      JSON.stringify(frame).includes(TOKEN),
    );
    expect(tokenCarriers.map((frame) => frame.params?.requestId)).toEqual([
      "child-same",
    ]);
    expect(
      childFrames
        .filter((frame) => frame.method === "Fetch.failRequest")
        .map((frame) => frame.params?.requestId),
    ).toEqual(["child-foreign"]);
  });

  it("never resumes a child target from another origin, and reports it", async () => {
    const peer = bootPeer({ child: "https://elsewhere.example/frame.html" });
    await expect(checkBootPage(peer.sessions, target())).resolves.toMatchObject(
      {
        kind: "refused",
        code: "ui_mount_failed",
        diagnostics: { failedPredicate: "unexpected_candidate_request" },
      },
    );
    expect(
      peer.calls("Target.closeTarget").map((frame) => frame.params),
    ).toEqual([{ targetId: "frame-2" }]);
    expect(peer.order("child-session")).not.toContain(
      "Runtime.runIfWaitingForDebugger",
    );
  });
});
