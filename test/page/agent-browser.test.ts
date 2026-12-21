// @vitest-environment jsdom
import {
  type AppRoot,
  type AppConnectMessage,
  type AppReadyMessage,
} from "@fungi.computer/agar";
import { connectApp } from "@fungi.computer/agar-browser";
import {
  agentSessionRead,
  agentSessionWrite,
} from "@fungi.computer/agar/agents";
import type { AppHost } from "@fungi.computer/agar/host";
import { afterEach, expect, it, vi } from "vitest";
import { Knapsack, type UiConnection } from "@fungi.computer/knapsack";
import { z } from "zod";
import { mountOysterPage } from "../../src/page/mount.js";
import type { OysterAppConfig } from "../../src/page-config.js";
import {
  discoverUiCommand,
  discoverUiCommands,
  fetchUiResponse,
  invokeUi,
  useNativeFetchRequest,
} from "./agent-browser.fixture.js";

let app: AppRoot | undefined;
let host: AppHost | undefined;
let connectionAbort: AbortController | undefined;
let pending: (Promise<AppRoot> | Promise<AppHost>)[] = [];
let browserUi: UiConnection | undefined;

afterEach(async () => {
  app?.dispose();
  host?.dispose();
  app = undefined;
  host = undefined;
  connectionAbort?.abort();
  connectionAbort = undefined;
  window.dispatchEvent(new Event("pagehide"));
  await Promise.allSettled(pending);
  await browserUi?.close();
  browserUi = undefined;
  pending = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
});

const acceptedTheme = {
  themeFailure: false,
  catchUpTheme: "mocha",
  expectedInitialTheme: "mocha",
  expectedReports: [],
};

it.each([
  {
    ...acceptedTheme,
    writable: true,
    closing: "pagehide",
    terminal: "exec-only",
  },
  {
    ...acceptedTheme,
    writable: true,
    closing: "disconnect",
    terminal: "ready",
  },
  {
    ...acceptedTheme,
    writable: false,
    closing: "pagehide",
    terminal: undefined,
  },
  {
    writable: true,
    closing: "pagehide",
    terminal: "exec-only",
    themeFailure: true,
    catchUpTheme: "x".repeat(513),
    expectedInitialTheme: "latte",
    expectedReports: [
      [expect.stringContaining('"operation":"oyster_app_theme_update_failed"')],
    ],
  },
])(
  "publishes setup ($terminal) and fences guest commands with unclassified backend handles (write=$writable, theme refused=$themeFailure) until $closing",
  async ({
    writable,
    closing,
    terminal,
    catchUpTheme,
    expectedInitialTheme,
    expectedReports,
  }) => {
    const logged = vi.spyOn(console, "error");
    useNativeFetchRequest();
    const write = new Request("https://fixture.invalid", {
      method: "POST",
      body: "{}",
    });
    expect(new Request(new URL(write.url), write).method).toBe("POST");
    const command = {
      id: "set-scene",
      title: "Set scene",
      category: "Stage",
      projections: { agent: {} },
    };
    const replacement = {
      ...command,
      id: "replace-scene",
      title: "Replace scene",
    };
    const config: OysterAppConfig = {
      workbench: false,
      shellModuleUrl: null,
      storage: false,
      appsOpen: false,
      computerId: "computer_stage",
      authorityVersion: 1,
      commands: [command, replacement],
      icon: null,
      roles: [],
      installationId: "stage",
      appId: "app_stage",
      releaseId: "release_stage",
      uiUrl: "/ui/stage/",
      backendUrl: "/backend/stage/",
      methodsUrl: "/methods/stage/",
      capabilities: (writable
        ? [agentSessionRead, agentSessionWrite]
        : [agentSessionRead]
      ).map((contract) => ({
        id: contract.id,
        version: contract.version,
        base: "/",
        methods: {
          open: {
            kind: "transport",
            method: contract.id === agentSessionRead.id ? "GET" : "ANY",
            path: "agents/:agentId",
          },
          openInbox: {
            kind: "transport",
            method: contract.id === agentSessionRead.id ? "GET" : "ANY",
            path: "member",
          },
        },
      })),
    };
    const configElement = document.createElement("script");
    configElement.id = "oyster-config";
    configElement.type = "application/json";
    configElement.textContent = JSON.stringify(config);
    const frame = document.createElement("iframe");
    frame.id = "oyster-app";
    document.body.append(configElement, frame);
    // JSDOM runs no App document; connectApp below plays the App inside the
    // frame's current Window, so the host's navigation must not replace it.
    Object.defineProperty(frame, "src", {
      configurable: true,
      set: () => undefined,
    });
    const child = frame.contentWindow;
    if (child === null) throw new Error("The test App frame is missing");
    const parent = window;
    // Vitest copies host globals onto its runner; keep the child's peer the
    // actual host Window, as it is in a browser, not that globals facade.
    Object.defineProperty(child, "parent", {
      value: parent,
      configurable: true,
    });

    vi.stubGlobal("OYSTER_SHELL_STYLES", "");
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const ui = Knapsack.ui({
      id: "page-ui",
      hasSession: (id) =>
        Promise.resolve(["session_stage", "session_second"].includes(id)),
    });
    browserUi = ui;
    const requests: Request[] = [];
    const setup =
      terminal === undefined
        ? undefined
        : {
            models: "missing",
            media: "missing",
            git: "unknown",
            terminal,
          };
    const admittedFetch: typeof globalThis.fetch = (input, init) => {
      const path = z.string().safeParse(input);
      const request = new Request(
        path.success ? new URL(path.data, parent.location.href) : input,
        init,
      );
      if (new URL(request.url).pathname === "/api/setup") {
        expect(new URL(request.url).searchParams.get("computerId")).toBe(
          config.computerId,
        );
        expect(request.headers.get("X-Oyster-Installation")).toBeNull();
        return Promise.resolve(
          setup === undefined
            ? Response.json({ error: "Owner only" }, { status: 403 })
            : Response.json(setup),
        );
      }
      expect(request.headers.get("X-Oyster-Installation")).toBe("stage");
      const url = new URL(request.url);
      expect(url.pathname.startsWith("/agents/agent_stage/browser/")).toBe(
        true,
      );
      requests.push(request);
      url.pathname = url.pathname.slice("/agents/agent_stage".length);
      return fetchUiResponse(ui, request, url);
    };
    vi.stubGlobal("fetch", admittedFetch);

    // JSDOM has real Windows but no transferable postMessage implementation.
    // Deliver native MessagePorts between those same Windows; Agar still owns
    // ready/connect parsing, peer identity, RPC and connection disposal.
    const postParent = vi
      .spyOn(parent, "postMessage")
      .mockImplementation((data: AppReadyMessage) => {
        parent.dispatchEvent(
          new MessageEvent("message", {
            data,
            origin: "null",
            source: child,
          }),
        );
      });
    const postChild = vi
      .spyOn(child, "postMessage")
      .mockImplementation(
        (
          data: AppConnectMessage,
          _origin?: string | WindowPostMessageOptions,
          transfer?: Transferable[],
        ) => {
          const event = new MessageEvent("message", {
            data,
            origin: parent.location.origin,
            source: parent,
          });
          Object.defineProperty(event, "ports", { value: transfer ?? [] });
          child.dispatchEvent(event);
        },
      );
    const listening = vi.spyOn(parent, "addEventListener");
    const mounting = mountOysterPage();
    pending = [mounting];
    await vi.waitFor(() => {
      expect(listening.mock.calls.some(([name]) => name === "message")).toBe(
        true,
      );
    });
    let connecting: Promise<AppRoot>;
    // The shell can change appearance while the App is still opening.
    // A shell can set any DOM attribute, but Agar bounds theme identities to
    // 512 characters. Exercise a real rejected update, without replacing RPC.
    parent.document.documentElement.dataset.theme = catchUpTheme;
    connectionAbort = new AbortController();
    vi.stubGlobal("window", child);
    try {
      connecting = connectApp({
        host: "parent",
        signal: connectionAbort.signal,
      });
    } finally {
      vi.stubGlobal("window", parent);
    }
    pending = [mounting, connecting];
    expect(postParent.mock.calls).toEqual([
      [{ type: "fungi.app.ready.v5", protocolVersion: 5 }, "*"],
      [{ type: "fungi.app.ready.v4", protocolVersion: 4 }, "*"],
      [{ type: "fungi.app.ready.v3", protocolVersion: 3 }, "*"],
      [{ type: "fungi.app.ready", protocolVersion: 2 }, "*"],
    ]);
    expect(postChild).toHaveBeenCalledOnce();
    expect(postChild.mock.calls[0]?.[0]).toMatchObject({ protocolVersion: 5 });
    [host, app] = await Promise.all([mounting, connecting]);
    expect(app.theme.get()).toBe(expectedInitialTheme);
    expect(
      logged.mock.calls.filter(([message]) => {
        const text = z.string().safeParse(message);
        return (
          text.success &&
          text.data.includes('"operation":"oyster_app_theme_update_failed"')
        );
      }),
    ).toEqual(expectedReports);
    logged.mockRestore();
    parent.document.documentElement.dataset.theme = "latte";
    await vi.waitFor(() => {
      expect(app?.theme.get()).toBe("latte");
    });
    parent.document.documentElement.dataset.theme = "mocha";
    await vi.waitFor(() => {
      expect(app?.theme.get()).toBe("mocha");
    });
    // The real standalone endpoint reports exec-only for a paired local Folder.
    // Shed consumes this App context to choose Commands instead of a PTY socket.
    expect(app.context.get().setup).toEqual(setup);
    const handler = vi.fn(() => "scene updated");
    const remove = await app.commands.register(command, handler);
    await app.ui.reportAgentSessionSelection({
      agentId: "agent_stage",
      sessionId: "session_stage",
    });
    if (!writable) {
      expect(requests).toHaveLength(0);
      return;
    }
    await vi.waitFor(() => {
      expect(
        requests.filter((request) => request.method === "GET"),
      ).toHaveLength(1);
    });
    const firstDiscovery = await discoverUiCommands(ui, "session_stage");
    expect(firstDiscovery).toMatchObject([{ command: { id: "set-scene" } }]);
    const firstKey = await discoverUiCommand(ui, "session_stage", "set-scene");
    // Oyster always supplies the unclassified app.backend/app.methods handles.
    // Discovery stays live, but PR1's guard refuses before guest dispatch.
    expect(
      await invokeUi(ui, "session_stage", "execute", firstKey),
    ).toMatchObject({
      status: "failed",
      error: { code: "human_confirmation_required" },
    });
    expect(handler).not.toHaveBeenCalled();
    remove();
    const replacementHandler = vi.fn(() => "scene replaced");
    await app.commands.register(replacement, replacementHandler);
    const replacementDiscovery = await discoverUiCommands(ui, "session_stage");
    expect(replacementDiscovery).toMatchObject([
      { command: { id: "replace-scene" } },
    ]);
    const replacementKey = await discoverUiCommand(
      ui,
      "session_stage",
      "replace-scene",
    );
    expect(await invokeUi(ui, "session_stage", "execute", firstKey)).toEqual({
      status: "missing",
    });
    await app.ui.reportAgentSessionSelection({
      agentId: "agent_stage",
      sessionId: "session_second",
    });
    await vi.waitFor(() => {
      expect(
        requests.filter((request) => request.method === "GET"),
      ).toHaveLength(2);
      expect(requests[0]?.signal.aborted).toBe(true);
    });
    expect(await invokeUi(ui, "session_stage", "discover")).toEqual({
      status: "unavailable",
      reason: "browser_not_connected",
    });
    expect(
      await invokeUi(ui, "session_second", "execute", replacementKey),
    ).toMatchObject({
      status: "failed",
      error: { code: "human_confirmation_required" },
    });
    expect(replacementHandler).not.toHaveBeenCalled();
    await app.ui.reportAgentSessionSelection(null);
    expect(await invokeUi(ui, "session_second", "discover")).toEqual({
      status: "unavailable",
      reason: "browser_not_connected",
    });
    expect(
      new Set(
        requests
          .filter((request) => request.method === "POST")
          .map((request) => new URL(request.url).pathname.split("/").at(-1)),
      ),
    ).toEqual(new Set(["claims", "results"]));
    await app.ui.reportAgentSessionSelection({
      agentId: "agent_stage",
      sessionId: "session_stage",
    });
    expect(await invokeUi(ui, "session_stage", "discover")).toMatchObject({
      status: "available",
      commands: [{ command: replacementKey }],
    });
    if (closing === "pagehide") parent.dispatchEvent(new Event("pagehide"));
    else await host.disconnect();
    await vi.waitFor(() => {
      expect(
        requests.filter((request) => request.method === "GET").at(-1)?.signal
          .aborted,
      ).toBe(true);
    });
    expect(await invokeUi(ui, "session_stage", "discover")).toEqual({
      status: "unavailable",
      reason: "browser_not_connected",
    });
  },
  // Measured 2026-10-25: the first case (it pays the file's cold jsdom frame,
  // Knapsack UI and Agar session setup) takes about 0.2 s idle and at most
  // 0.8 s with four times more busy processes than cores plus the whole Oyster
  // vitest suite; 48 runs eight-wide under that load peaked at 0.6 s. Batch
  // 2137 still timed it out at the 5 s default while its sibling cases ran at
  // normal loaded speed, so the gate can stall it far beyond what load here
  // reproduces. 15 s keeps a real hang failing well inside the file's budget.
  15_000,
);
