import { readSessionWork } from "@fungi.computer/agar/inbox";
import { createDesktopSettingsGate } from "@fungi.computer/nacre";
import { WorkbenchHost } from "@fungi.computer/nacre/workbench-host";
import { createAppForks } from "./app-forks.js";
import { observeDesktopGill } from "./gill-observation.js";
import { inboxChanges } from "./capabilities.js";
import { rowAtWork, watchesInbox, watchShellWork } from "./inbox-changes.js";
import { watchStorageKey } from "./storage-events.js";
import {
  announceAppUpdates,
  announceShellRelease,
} from "./app-update-notice.js";
import { watchShellRelease } from "./shell-release.js";
import { showStorageRefusal } from "./storage-notice.js";
import { OysterAgentBrowserHost } from "./agent-browser.js";
import { createShellAppAccess } from "./app-access.js";
import { createSettingsWindowHost } from "./settings-window-host.js";
import { createWindowLaunchTracker } from "./window-launch.js";
import { computerTargetUrl } from "../computer-target.js";
import { computerSlots } from "../computer.js";
import {
  childInstallationAddress,
  childMatchesLaunch,
  sharedRead,
} from "./child-selection.js";
import {
  createGillClient,
  gillThumbnailQuery,
  readGillThumbnail,
} from "@fungi.computer/gills";
import { addressKey } from "@fungi.computer/nacre/app-directory";
import { createRoot } from "react-dom/client";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Button } from "@fungi.computer/caps/components/button";
import {
  AppError,
  readHostRefusal,
  type AppPermissions,
  type AppSetup,
  readAppFailure,
} from "@fungi.computer/agar";
import { frameFocusRaiser } from "@fungi.computer/agar/host";
import { appRightStates } from "./app-rights.js";
import { createOysterAppPermissionsPort } from "./app-permissions-port.js";
import type { WorkbenchSetupPort } from "@fungi.computer/nacre/workbench";
import { windowShellReservedChordsForUserAgent } from "@fungi.computer/nacre/command-host";
import { keyWire } from "@fungi.computer/ear-tag/keys";
import { oysterKeyVocabulary } from "../keys.js";
import {
  appOpenRequestSchema,
  workbenchGillRequestSchema,
  workbenchGillMediaRequestSchema,
  type WorkbenchHostControls,
  type WorkbenchResolvedChild,
  type WorkbenchHostServices,
} from "@fungi.computer/nacre/workbench";
import {
  importShellModule,
  type ShellPlatformControls,
} from "@fungi.computer/nacre/shell-module";
import {
  workbenchDirectorySchema,
  workbenchComputerDirectorySchema,
  type WorkbenchDirectory,
} from "@fungi.computer/nacre/workbench-directory";
import {
  appSandbox,
  applyOysterPageTheme,
  connectOysterApp,
  mountOysterPage,
  oysterAppCapabilities,
  oysterShellHandles,
  readOysterPageConfig,
} from "./mount.js";
import { oysterAppConfigSchema, type OysterAppConfig } from "../page-config.js";
import * as S from "effect/Schema";

const launchSchema = S.Struct({
  windowId: S.NonEmptyString,
  appId: S.NonEmptyString,
  releaseId: S.NonEmptyString,
  surfaceId: S.NonEmptyString,
  href: S.NonEmptyString,
  title: S.optional(S.String),
  openRequest: S.NullOr(appOpenRequestSchema),
});
const unavailable = (action: string) =>
  new AppError(`This Oyster does not offer ${action}`, {
    code: "HOST_UNSUPPORTED",
    retryable: false,
  });
async function json(path: string) {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw await readHostRefusal(response, "Oyster");
  return S.decodeUnknownSync(S.Json)(await response.json());
}
/**
 * The shell's latest directory read. It is metadata only: whether this host
 * offers its owner's fleet as window context (fixed for a host) and which
 * installation declares a desktop Gill. Every route it leads to re-admits.
 */
let lastDirectory: WorkbenchDirectory | undefined;
const directory = sharedRead(async () => {
  lastDirectory = workbenchDirectorySchema.parse(
    await json("/api/workbench/directory"),
  );
  return lastDirectory;
});
const knownDirectory = async () => lastDirectory ?? (await directory());
async function configuration(
  href: string,
  signal?: AbortSignal,
): Promise<OysterAppConfig> {
  const response = await fetch(href, {
    signal: signal ?? null,
    headers: { Accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok)
    throw new AppError(
      `The App configuration request failed (HTTP ${String(response.status)}).`,
      {
        code:
          response.status === 401 || response.status === 403
            ? "CAPABILITY_DENIED"
            : "APP_CONFIGURATION_FAILED",
        retryable: response.status >= 500,
      },
    );
  return S.decodeUnknownSync(oysterAppConfigSchema)(await response.json());
}
function resolveLaunch(
  raw: Parameters<WorkbenchHost["mount"]>[1],
): WorkbenchResolvedChild {
  const input = S.decodeUnknownSync(launchSchema, {
    onExcessProperty: "error",
  })(raw);
  const url = new URL(input.href, window.location.origin);
  if (url.origin !== window.location.origin || url.hash !== "")
    throw unavailable("that App address");
  const resolved: WorkbenchResolvedChild = {
    launch: {
      windowId: input.windowId,
      appId: input.appId,
      releaseId: input.releaseId,
      surfaceId: input.surfaceId,
      // Release/presentation fields are never authority. Retain only the
      // Computer hint; the owner/fleet admission below must accept it.
      href: computerTargetUrl(
        url.pathname,
        url.searchParams.get("computerId") ?? undefined,
      ),
      openRequest: input.openRequest,
    },
  };
  if (input.title === undefined) return resolved;
  return { ...resolved, title: input.title };
}
async function currentChild(launch: WorkbenchResolvedChild["launch"]) {
  const address = childInstallationAddress(launch.href, window.location.origin);
  if (address === null) throw unavailable("that App selection");
  const fleet = (await knownDirectory()).computerContext === "owner-fleet";
  const computerTarget = fleet
    ? (address.searchParams.get("computerId") ?? undefined)
    : undefined;
  // The App's own configuration is the one fresh read of what this address
  // serves; the launch must still name exactly that installation and Release.
  const config = await configuration(
    computerTargetUrl(address.pathname, computerTarget),
  );
  if (!childMatchesLaunch(launch, address.pathname, config, computerTarget))
    throw new AppError("The App selection changed during this request", {
      code: "SELECTION_CHANGED",
      retryable: false,
    });
  return { ...config, computerTarget };
}

/** A shell without Settings of its own: this host offers none. */
const noSettings: ShellPlatformControls = {
  controls: {
    sections: [],
    parseSettings: () => {
      throw unavailable("Settings");
    },
    openSettings: () => {
      throw unavailable("Settings");
    },
    subscribeSettingsClosed: () => () => undefined,
    subscribeChanges: () => () => undefined,
    attachDesktopSettings: () => () => undefined,
    requestAppAccess: () => Promise.reject(unavailable("App access requests")),
  } satisfies WorkbenchHostControls,
  suggestDesktopSettings: () => undefined,
  dispose: () => undefined,
};

/**
 * The home installation's page is this host's trusted shell: the picked shell
 * Release's own module renders in this top-level document with the host's
 * escalated permissions, and each App it opens mounts in its own sandboxed
 * frame inside that App's window. This host never bundles a shell.
 */
async function mountShell(config: OysterAppConfig): Promise<() => void> {
  const shellRoot = document.getElementById("oyster-shell");
  if (shellRoot === null) throw new Error("Oyster shell markup is missing");
  if (config.shellModuleUrl === null)
    throw new Error("This home shell Release ships no shell module");
  const shellModule = new URL(config.shellModuleUrl, window.location.origin);
  applyOysterPageTheme();
  const mountController = new AbortController();
  const mountSignal = mountController.signal;
  const agentBrowser = new OysterAgentBrowserHost(mountSignal);
  const own = oysterShellHandles(config);
  if (own.storage === null)
    throw new Error("The home shell must declare its desktop storage");
  // The picked shell brings its own code, styles and, optionally, the
  // Settings this host has none of; a shell without them gets none.
  const shell = await importShellModule(shellModule, window.location.origin);
  const settings = document.createElement("div");
  document.body.appendChild(settings);
  const platform: ShellPlatformControls =
    shell.mountPlatformControls === null
      ? noSettings
      : await shell.mountPlatformControls(settings, {
          teamId: window.location.origin,
          keysWire: keyWire(oysterKeyVocabulary),
          requestAppAccess: createShellAppAccess(directory),
        });
  const { host: settingsHost, controls } = createSettingsWindowHost(
    platform.controls,
  );
  const gillWatches = new Set<() => void>();
  const desktopGill = async (
    raw: Parameters<WorkbenchHostServices["requestGill"]>[0],
  ) => {
    const request = S.decodeUnknownSync(workbenchGillRequestSchema, {
      onExcessProperty: "error",
    })(raw);
    // The Gill route re-admits the installation, so the shell's latest read
    // is enough to name it; one more directory read per Gill is not needed.
    const app = (await knownDirectory()).apps.find(
      (item) =>
        item.surfaceId === request.surfaceId &&
        item.availability === "available",
    );
    const gill = app?.gills.find(
      (item) => item.id === request.viewId && item.desktop !== undefined,
    );
    if (
      app === undefined ||
      gill?.view !== "rows" ||
      app.installationId === null
    )
      throw unavailable("that desktop Gill");
    return { request, gill, installationId: app.installationId };
  };
  const appForks = createAppForks(json);
  const services: WorkbenchHostServices = {
    team: () =>
      Promise.resolve({
        team: {
          teamId: window.location.origin,
          name: "Oyster",
          handle: window.location.host,
        },
      }),
    directory: async () => S.decodeUnknownSync(S.Json)(await directory()),
    forkApp: appForks.fork,
    forkableApps: appForks.forkable,
    computers: async ({ limit, offset }) => {
      const current = await directory();
      if (current.computerContext === "owner-fleet")
        return workbenchComputerDirectorySchema.parse(
          await json(
            `/api/workbench/computers?${new URLSearchParams({
              limit: String(limit),
              offset: String(offset),
            })}`,
          ),
        );
      return {
        computers:
          current.computer !== undefined && offset === 0 && limit > 0
            ? [current.computer]
            : [],
        nextOffset: null,
      };
    },
    readGillMedia: async (input, signal) => {
      const request = S.decodeUnknownSync(workbenchGillMediaRequestSchema, {
        onExcessProperty: "error",
      })(input);
      const app = (await knownDirectory()).apps.find(
        (item) =>
          item.surfaceId === request.surfaceId &&
          item.availability === "available",
      );
      const installationId = app?.installationId;
      if (installationId === undefined || installationId === null)
        throw unavailable("that widget's App");
      const query = gillThumbnailQuery(request.path);
      // The App's own file route: the host checks its computer.readFile grant.
      const response = await fetch(
        computerTargetUrl(
          `${computerSlots.readFile.base}${computerSlots.readFile.methods.open.path}?${query}`,
          request.computerId,
        ),
        {
          headers: { "X-Oyster-Installation": installationId },
          credentials: "same-origin",
          signal,
        },
      );
      return readGillThumbnail(response, readAppFailure);
    },
    requestGill: async (input) => {
      const { request, gill, installationId } = await desktopGill(input);
      const selectors = {
        viewId: request.viewId,
        params: request.params,
        after: request.after,
        options: request.options,
      };
      const reply = await createGillClient({
        declaration: gill,
        endpoint: `/apps/${encodeURIComponent(installationId)}/gills`,
        fetch: (url, init) =>
          fetch(url, {
            ...init,
            credentials: "same-origin",
            cache: "no-store",
          }),
      }).request(selectors);
      if (watchesInbox(gill) && "rows" in reply)
        inboxChanges.shown(
          { installationId, viewId: gill.id },
          reply.rows.some(rowAtWork),
        );
      return reply;
    },
    watchGillChanges: async (input, onChanged) => {
      const { request, gill, installationId } = await desktopGill(input);
      if (request.options !== undefined || request.after !== undefined)
        throw unavailable("those observation selectors");
      if (gillWatches.size >= 24)
        throw new AppError("The desktop observation limit of 24 was reached", {
          code: "DESKTOP_OBSERVATION_LIMIT_REACHED",
          retryable: false,
        });
      const stop = observeDesktopGill(
        onChanged,
        () =>
          gill.watch !== undefined && "storage" in gill.watch
            ? watchStorageKey(installationId, gill.watch.storage, (code) => {
                showStorageRefusal(installationId, code);
              })
            : watchesInbox(gill)
              ? inboxChanges.watch({ installationId, viewId: gill.id })
              : null,
        window,
      );
      const close = () => {
        stop();
        gillWatches.delete(close);
      };
      gillWatches.add(close);
      return {
        close: () => {
          close();
          return Promise.resolve();
        },
      };
    },
    memberAvatar: () => Promise.resolve(null),
    agents: async () =>
      S.decodeUnknownSync(S.Json)(await json("/api/workbench/agents")),
    watchAgentWork: (onChange) =>
      watchShellWork(
        inboxChanges,
        () =>
          readSessionWork({
            baseUrl: "/member",
            fetch: (input, init) => window.fetch(input, init),
          }),
        (sessions) => {
          onChange(S.decodeUnknownSync(S.Json)(sessions));
        },
      ),
    suggestDesktopSettings: (surfaceId) => {
      platform.suggestDesktopSettings(surfaceId);
      return Promise.resolve();
    },
    dispose: () => undefined,
  };
  const workbench = new WorkbenchHost({
    hostWindow: window,
    resolveLaunch,
    services,
    reportAgentSessionSelection: () => undefined,
    platform: {
      controls,
      destinations: () => Promise.resolve([]),
      open: () => {
        throw unavailable("that platform destination");
      },
      takeAppOpenRequest: () => Promise.resolve(null),
    },
    prepareChild: async (launch) => {
      const childConfig = await currentChild(launch);
      const abort = new AbortController();
      const signal = AbortSignal.any([mountSignal, abort.signal]);
      return {
        commands: childConfig.commands,
        dispose: () => {
          abort.abort();
          return Promise.resolve();
        },
        mount: async (options) => {
          const frame = document.createElement("iframe");
          const raiseOnFocus = frameFocusRaiser(frame, window, () => {
            void options.events.onFocus?.(true);
          });
          frame.sandbox.value = appSandbox;
          // A frame permission, not a relaxation of the App's sandbox.
          frame.allowFullscreen = true;
          const admitDesktopSettings = createDesktopSettingsGate(frame, window);
          // Delegate Copy buttons to the App's opaque-origin frame; reading stays off.
          frame.allow = "clipboard-write";
          // connectOysterApp navigates the frame once it hears the App.
          frame.title = options.title ?? childConfig.appId;
          // The window's slot is the frame's only home: the shell sizes it
          // there, and it moves, clips and stacks with that window.
          options.container.appendChild(frame);
          let contextVersion = 1;
          let computerName = childConfig.computerName;
          // Absent facts mean an older or simpler host; Apps read that as unknown.
          let setupFacts = await readSetup(options.setup);
          let rightStates = await readRights(childConfig.installationId);
          // Set once the host connection exists; a permission answer republishes.
          let republish: () => Promise<void> = () => Promise.resolve();
          // reconfigure moves this forward, so a later restore
          // (setVisibility) never resends the window's first open request.
          const launchTracker = createWindowLaunchTracker({
            openRequest: launch.openRequest,
            computerId: childConfig.computerId,
          });
          // The Tourtois shell routes roles; the child never names a surface.
          const { onAppOpen, onAppRole } = options.events;
          const appOpen =
            onAppOpen && onAppRole
              ? { open: onAppOpen, role: onAppRole }
              : undefined;
          const host = await connectOysterApp({
            agentBrowser,
            agentCommands: options.commands.agentCommands,
            config: childConfig,
            computerTarget: childConfig.computerTarget,
            ...(appOpen && { appOpen }),
            appFork: {
              port: appForks,
              canFork: async () => (await currentChild(launch)).appsFork,
            },
            ...(options.events.onComputerCreated && {
              computerCreated: options.events.onComputerCreated,
            }),
            frame,
            signal,
            settingsHost,
            surfaceId: launch.surfaceId,
            openRequest: launch.openRequest,
            ...(setupFacts !== undefined && { setup: setupFacts }),
            ...(rightStates !== undefined && { permissions: rightStates }),
            // The shell's leader and window-focus chords cross the App's frame:
            // keys typed inside it never reach the shell document.
            reservedChords: windowShellReservedChordsForUserAgent(
              navigator.userAgent,
            ),
            handlers: {
              ...options.commands.handlers,
              onDisconnect: () => {
                abort.abort();
                frame.remove();
                void options.events.onAgentActivity?.(null);
                return Promise.resolve();
              },
              openNavigation: (input) =>
                options.events.onNavigation?.(input) ??
                Promise.reject(unavailable("file navigation")),
              openDesktopSettings: () => {
                admitDesktopSettings();
                return options.onDesktopSettings(launch.surfaceId);
              },
              ...(options.setup !== undefined && {
                openSetup: options.setup.open,
              }),
              requestAppPermissions: async (input) => {
                const outcome = await options.onPermissionRequest(input, {
                  computerId: launchTracker.current().computerId,
                });
                // The answer changes which rights this App holds.
                await republish().catch((cause: unknown) => {
                  console.error("host_facts_publish_failed", cause);
                });
                return outcome;
              },
              requestComputerChoice: () =>
                options.events.onComputerChoice?.() ??
                Promise.reject(unavailable("Computer choice")),
              // The App's report is a hint, never the proof: any guest can send
              // one with no click. Raise only for focus this page can see, a
              // few frames later because the browser moves activeElement after
              // the child's own focus event.
              // The check is not awaited: a hidden page pauses animation
              // frames, and the App's call must not wait on that.
              reportFocus: (focus) => {
                if (focus.surface !== null) raiseOnFocus();
                return Promise.resolve();
              },
              reportNavigation: (state) =>
                options.events.onNavigationState?.(state) ?? Promise.resolve(),
              reportStatus: (items) =>
                options.events.onStatusItems?.(items) ?? Promise.resolve(),
              reportAgentActivity: (activity) =>
                options.events.onAgentActivity?.(activity) ?? Promise.resolve(),
              reportAgentSessionSelection:
                options.events.onAgentSessionSelection,
              notify: (notice) =>
                options.events.onNotice?.(notice) ?? Promise.resolve(),
              clearNotice: () => Promise.resolve(),
            },
          });
          // Settings or a permission answer may have changed what is ready.
          const closed = () => abort.signal.aborted;
          const publishHostFacts = async (): Promise<void> => {
            if (closed()) return;
            const [setup, rights] = await Promise.all([
              readSetup(options.setup),
              readRights(childConfig.installationId),
            ]);
            if (closed()) return;
            setupFacts = setup ?? setupFacts;
            rightStates = rights ?? rightStates;
            const target = launchTracker.current();
            await host.updateContext({
              version: ++contextVersion,
              value: {
                computerId: target.computerId,
                computerName,
                focus: { editing: false, surface: null },
                visibility: frame.hidden ? "hidden" : "visible",
                openRequest: target.openRequest,
                ...(setupFacts !== undefined && { setup: setupFacts }),
                ...(rightStates !== undefined && { permissions: rightStates }),
              },
            });
          };
          republish = publishHostFacts;
          const stopSetup = options.setup?.subscribe(() => {
            void publishHostFacts().catch((cause: unknown) => {
              console.error("host_facts_publish_failed", cause);
            });
          });
          return {
            dispose: () => {
              stopSetup?.();
              abort.abort();
              void options.events.onAgentActivity?.(null);
              host.dispose();
              frame.remove();
            },
            requestClose: () => host.requestClose(),
            requestBack: () => host.requestBack(),
            requestForward: () => host.requestForward(),
            activateStatus: (action) => host.activateStatus(action),
            activateNavigation: (activation) =>
              host.activateNavigation(activation),
            setVisibility: (visibility) => {
              frame.hidden = visibility === "hidden";
              const target = launchTracker.current();
              return host.updateContext({
                version: ++contextVersion,
                value: {
                  computerId: target.computerId,
                  computerName,
                  focus: { editing: false, surface: null },
                  visibility,
                  openRequest: target.openRequest,
                  ...(setupFacts !== undefined && { setup: setupFacts }),
                  ...(rightStates !== undefined && {
                    permissions: rightStates,
                  }),
                },
              });
            },
            reconfigure: async (next) => {
              const fresh = await currentChild(next);
              const capabilities = await oysterAppCapabilities({
                config: fresh,
                computerTarget: fresh.computerTarget,
                signal,
                settingsHost,
                ...(appOpen && { appOpen }),
                ...(options.events.onComputerCreated && {
                  computerCreated: options.events.onComputerCreated,
                }),
              });
              await host.reconfigure({
                capabilities,
                context: {
                  version: ++contextVersion,
                  value: {
                    computerId: fresh.computerId,
                    computerName: fresh.computerName,
                    focus: { editing: false, surface: null },
                    visibility: frame.hidden ? "hidden" : "visible",
                    openRequest: next.openRequest,
                    ...(setupFacts !== undefined && { setup: setupFacts }),
                    ...(rightStates !== undefined && {
                      permissions: rightStates,
                    }),
                  },
                },
              });
              launchTracker.advance({
                openRequest: next.openRequest,
                computerId: fresh.computerId,
              });
              computerName = fresh.computerName;
            },
          };
        },
      };
    },
    log: (event, fields) => {
      console.error(event, fields);
    },
  });
  let closeReleaseNotice: (() => void) | undefined;
  const dispose = () => {
    mountController.abort();
    closeReleaseNotice?.();
    for (const close of gillWatches) close();
    workbench[Symbol.dispose]();
    platform.dispose();
    settings.remove();
  };
  try {
    const unmountShell = await shell.mountShell(shellRoot, {
      workbench,
      storage: own.storage,
      methods: own.methods,
    });
    watchShellRelease(
      config,
      (signal) =>
        configuration(
          `/apps/${encodeURIComponent(config.installationId)}/`,
          signal,
        ),
      () => {
        closeReleaseNotice = announceShellRelease();
      },
      mountSignal,
    );
    void announceAppUpdates(
      controls.sections?.includes("apps") === false
        ? undefined
        : (installationId) => {
            controls.openSettings(
              controls.parseSettings({
                category: "apps",
                appKey: addressKey({ kind: "installation", installationId }),
                section: "permissions",
              }),
              { restoreFocus: true },
            );
          },
    ).catch((cause: unknown) => {
      // The App's permissions still show the update; the desktop opens anyway.
      console.error("app_updates_unavailable", cause);
    });
    return () => {
      unmountShell();
      dispose();
    };
  } catch (cause) {
    dispose();
    throw cause;
  }
}

const start = async (): Promise<void> => {
  const config = readOysterPageConfig();
  if (!config.workbench) {
    await mountOysterPage();
    return;
  }
  // The shell and every App it opened leave with the page.
  window.addEventListener("pagehide", await mountShell(config), {
    once: true,
  });
};

start().catch((cause: unknown) => {
  // A shell that could not be fetched is the connection dropping mid-load:
  // say so, and offer the one thing that recovers it.
  const unreachable =
    cause instanceof Error && cause.name === "ShellModuleUnavailable";
  const message = unreachable
    ? navigator.onLine
      ? "The connection was interrupted while the desktop was loading."
      : "This device is offline."
    : cause instanceof Error
      ? cause.message
      : "Oyster home connection failed";
  document.body.dataset.oysterError = message;
  const notice = document.createElement("div");
  // The shell root fills the viewport; the notice must sit over it.
  notice.style.cssText =
    "position:fixed;inset:0;display:grid;place-content:center;padding:24px";
  document.body.appendChild(notice);
  createRoot(notice).render(
    <Alert
      tone="error"
      title={
        unreachable ? "Couldn't load Oyster" : "Oyster home could not open"
      }
      description={message}
      action={
        unreachable ? (
          <Button
            size="sm"
            onClick={() => {
              window.location.reload();
            }}
          >
            Reload
          </Button>
        ) : undefined
      }
    />,
  );
});

/** Setup facts are a courtesy to the App; a host that cannot read them says nothing. */
async function readSetup(
  port: WorkbenchSetupPort | undefined,
): Promise<AppSetup | undefined> {
  if (port === undefined) return undefined;
  try {
    return await port.read();
  } catch (cause) {
    console.error("setup_facts_unavailable", cause);
    return undefined;
  }
}

const appPermissionsPort = createOysterAppPermissionsPort();

/** This App's own grants as rights; a host that cannot read them says nothing. */
async function readRights(
  installationId: string,
): Promise<AppPermissions | undefined> {
  try {
    const page = await appPermissionsPort.read(installationId);
    return page === "unavailable" ? undefined : appRightStates(page);
  } catch (cause) {
    console.error("app_rights_unavailable", cause);
    return undefined;
  }
}
