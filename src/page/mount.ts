import { appToolPolicySchema } from "../apps/tools.js";
import { getTheme, subscribeTheme } from "@fungi.computer/stipe/theme";
import type { ComputerRequest } from "../computer-handles.js";
import {
  AppForkHost,
  appsFork,
  type AppForkPort,
} from "@fungi.computer/agar/apps/fork";
import { AppApprovalsHandle } from "../approval-handles.js";
import {
  appsCall,
  appsOpen,
  type AppOpenDestination,
} from "@fungi.computer/agar/apps";
import {
  legacyToastFor,
  parseAppSetup,
  reportCatchFailure,
} from "@fungi.computer/agar/host-contract";
import { createDesktopNotices } from "@fungi.computer/agar/notices";
import {
  createBrowserActionHandler,
  type AskToSave,
} from "@fungi.computer/nacre";
import { APP_SURFACE_DOCUMENT_TIMEOUT_MS } from "@fungi.computer/nacre/window-manager";
import { createAppSurfaceCommandHost } from "@fungi.computer/nacre/command-host";
// App page: mounts one installed App's sandboxed frame and gives it the
// capabilities this Oyster host provides. Bundled into `shellScript`.
import { RpcTarget, RpcStub } from "@fungi.computer/capnweb";
import { OysterAgentBrowserHost } from "./agent-browser.js";
export type { OysterAgentBrowserHost } from "./agent-browser.js";
import type { WhistleRuntime } from "@fungi.computer/whistle";
import { createPageLifetime } from "./lifetime.js";
import { createPageNotices } from "./page-notices.js";
import { createDirectAppAccess } from "./direct-app-access.js";
import { askToSaveInShell } from "./save-question.js";
import { createDirectAppHeader } from "./direct-app-header.js";
import { createDirectAppStatus } from "./direct-app-status.js";
import { computerTargetUrl } from "../computer-target.js";
import { terminalRefused } from "../computer-terminal.js";
import { terminalRefusalReasons } from "../terminal-access.js";
export type { OysterAppConfig } from "../page-config.js";
import * as Schema from "effect/Schema";
import {
  AppError,
  readAppFailure,
  createCapabilityRegistry,
  type AppPermissions,
  type AppSetup,
  type CapabilityDirectory,
} from "@fungi.computer/agar";
import {
  AppBackendHost,
  AppMethodsHost,
  AppCallsHost,
} from "@fungi.computer/agar/app-host";
import { appStorage } from "@fungi.computer/agar/storage";
import { approvals } from "@fungi.computer/agar/approvals";
import { oysterStorageHandle } from "./storage.js";
import {
  appBackend,
  appMethods,
  appRegion,
} from "@fungi.computer/agar/backend";
import { oysterRegionHost } from "./region.js";
import {
  computerList,
  computerPorts,
  computerInstrumentRead,
  computerInstrumentControl,
  computerFleetCreate,
  computerProcesses,
  computerReadFile,
  computerTerminal,
  computerWriteFile,
} from "@fungi.computer/agar/computer";
import {
  agentAvatar,
  agentRename,
  agentInstructions,
  agentToolPolicy,
  agentExtensions,
  appAgentSchema,
  appAgentToolPolicyStatusSchema,
  appAgentToolPolicyResultSchema,
  appAgentExtensionsSchema,
  appAgentExtensionsResultSchema,
  agentList,
  agentManage,
  agentSessionRead,
  agentSessionWrite,
} from "@fungi.computer/agar/agents";
import {
  channelsPersonalManage,
  channelsRead,
} from "@fungi.computer/agar/channels";
import { mediaGeneration } from "@fungi.computer/agar/media";
import { teamSettings } from "@fungi.computer/agar/settings";
import {
  OysterSettingsHandle,
  type SettingsWindowHost,
} from "./settings-handle.js";
export type {
  SettingsQuestions,
  SettingsWindowHost,
} from "./settings-handle.js";
import {
  MediaGeneration,
  mediaGenerationDescriptionSchema,
} from "@fungi.computer/agar/media-json";

import {
  registeredCapabilityHandle,
  type CapabilityRegistration,
} from "./capabilities.js";
import { oysterAppConfigSchema, type OysterAppConfig } from "../page-config.js";
import {
  createAgentPageHandle,
  AppOpenHost,
  ComputerReadFileHost,
  connectAppHost,
  type AppHost,
  type AppHostLaunch,
  type AppHostHandlers,
} from "@fungi.computer/agar/host";
import type { WhistleJsonValue } from "@fungi.computer/whistle";
import { parseJsonValue } from "@fungi.computer/whistle/wire";
import { TerminalCapability } from "./terminal.js";
import {
  ComputerFleetHandle,
  ComputerListHandle,
  ComputerWriteFileHandle,
  ComputerPortsHandle,
  ComputerInstrumentHandle,
  ComputerProcessesHandle,
} from "../computer-handles.js";

// Embedded maintained Caps styles, plus the shell's own styles in a host build.
declare const OYSTER_SHELL_STYLES: string;

function agentDirectory(
  capabilities: AppHostLaunch["capabilities"],
): CapabilityDirectory {
  const directory = createCapabilityRegistry();
  const read = capabilities.find(
    ({ id, version }) =>
      id === agentSessionRead.id && version === agentSessionRead.version,
  );
  const write = capabilities.find(
    ({ id, version }) =>
      id === agentSessionWrite.id && version === agentSessionWrite.version,
  );
  const manage = capabilities.find(
    ({ id, version }) =>
      id === agentManage.id && version === agentManage.version,
  );
  if (read !== undefined)
    directory.provide(
      agentSessionRead,
      agentSessionRead.schema.parse(new RpcStub(read.handle)),
    );
  if (write !== undefined)
    directory.provide(
      agentSessionWrite,
      agentSessionWrite.schema.parse(new RpcStub(write.handle)),
    );
  if (manage !== undefined)
    directory.provide(
      agentManage,
      agentManage.schema.parse(new RpcStub(manage.handle)),
    );
  return directory;
}

/** Current server-admitted configuration for one installed App page. */
async function answer(response: Response): Promise<WhistleJsonValue> {
  if (response.status === 401 || response.status === 403)
    throw new AppError("App permission was denied", {
      code: "CAPABILITY_DENIED",
      retryable: false,
    });
  if (!response.ok) throw await readAppFailure(response);
  return parseJsonValue(await response.json());
}

const boundedIdentity = appAgentSchema.fields.agentId;
const agentRef = Schema.Struct({ agentId: boundedIdentity });
const extensionRef = Schema.Struct({
  ...agentRef.fields,
  installationId: boundedIdentity,
});
const toolDecision = Schema.Struct({
  ...agentRef.fields,
  level: Schema.Literals(["read", "write"]),
  expectedRevision: Schema.NullOr(Schema.NonEmptyString),
});

async function agentSetting(
  request: ComputerRequest,
  method: string,
  input: Schema.Json,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const response = await request(method, input, { signal });
  if (response.status === 404 && (method === "status" || method === "list"))
    return null;
  if (method === "approve" && response.status === 409)
    return { error: "revision_conflict" };
  return answer(response);
}
class AgentPolicy extends RpcTarget {
  readonly #request: ComputerRequest;
  readonly #signal: AbortSignal;
  constructor(request: ComputerRequest, signal: AbortSignal) {
    super();
    this.#request = request;
    this.#signal = signal;
  }
  async status(input: typeof agentRef.Type) {
    const value = await agentSetting(
      this.#request,
      "status",
      Schema.decodeUnknownSync(agentRef)(input),
      this.#signal,
    );
    return value === null ? null : appAgentToolPolicyStatusSchema.parse(value);
  }
  async approve(input: typeof toolDecision.Type) {
    const value = await agentSetting(
      this.#request,
      "approve",
      Schema.decodeUnknownSync(toolDecision, { onExcessProperty: "error" })(
        input,
      ),
      this.#signal,
    );
    const approved = Schema.decodeUnknownOption(appToolPolicySchema)(value);
    return approved._tag === "Some"
      ? { status: "approved", revision: approved.value.revision }
      : appAgentToolPolicyResultSchema.parse(value);
  }
}
class AgentExtensions extends RpcTarget {
  readonly #request: ComputerRequest;
  readonly #signal: AbortSignal;
  constructor(request: ComputerRequest, signal: AbortSignal) {
    super();
    this.#request = request;
    this.#signal = signal;
  }
  async list(input: typeof agentRef.Type) {
    const value = await agentSetting(
      this.#request,
      "list",
      Schema.decodeUnknownSync(agentRef)(input),
      this.#signal,
    );
    return value === null ? null : appAgentExtensionsSchema.parse(value);
  }
  async #change(method: "attach" | "detach", input: typeof extensionRef.Type) {
    return appAgentExtensionsResultSchema.parse(
      await agentSetting(
        this.#request,
        method,
        Schema.decodeUnknownSync(extensionRef, { onExcessProperty: "error" })(
          input,
        ),
        this.#signal,
      ),
    );
  }
  attach(input: typeof extensionRef.Type) {
    return this.#change("attach", input);
  }
  detach(input: typeof extensionRef.Type) {
    return this.#change("detach", input);
  }
}

function oysterMethods(
  url: string,
  computerTarget?: string,
  signal?: AbortSignal,
) {
  return new AppMethodsHost({
    signal,
    resolve: (name) => ({
      url: computerTargetUrl(url + encodeURIComponent(name), computerTarget),
    }),
  });
}

const denied = () =>
  Promise.reject(
    new AppError("This Oyster host does not provide that action", {
      code: "CAPABILITY_DENIED",
      retryable: false,
    }),
  );

function terminalSelection(config: OysterAppConfig) {
  const descriptor = config.capabilities.find(
    (capability) =>
      capability.id === computerTerminal.id &&
      capability.version === computerTerminal.version,
  );
  const method = descriptor?.methods.open;
  return {
    computerId: config.computerId,
    terminalUrl:
      descriptor !== undefined && method?.kind === "transport"
        ? `${descriptor.base}${method.path}`
        : null,
  };
}

/** Read the server-admitted configuration this page was served with. */
export function readOysterPageConfig(): OysterAppConfig {
  const configElement = document.getElementById("oyster-config");
  if (configElement === null) throw new Error("Oyster page config is missing");
  return Schema.decodeUnknownSync(Schema.fromJsonString(oysterAppConfigSchema))(
    configElement.textContent,
  );
}

/** Apply this host's shared page styles and the person's color theme. */
export function applyOysterPageTheme(): void {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = getTheme() ?? (dark ? "mocha" : "latte");
  document.documentElement.dataset.theme = theme;
  const style = document.createElement("style");
  style.textContent = OYSTER_SHELL_STYLES;
  document.head.append(style);
}

/**
 * The home installation's own storage and methods, for the trusted shell the
 * host composes into this document. They reach the same admitted routes an
 * isolated App would, without a frame between the shell and its host.
 */
export function oysterShellHandles(config: OysterAppConfig) {
  return {
    storage: config.storage
      ? appStorage.schema.parse(oysterStorageHandle(config.installationId))
      : null,
    methods: appMethods.schema.parse(oysterMethods(config.methodsUrl)),
  };
}

async function readPageSetup(
  config: OysterAppConfig,
  signal: AbortSignal,
): Promise<AppSetup | undefined> {
  try {
    const response = await fetch(
      computerTargetUrl("/api/setup", config.computerId ?? undefined),
      {
        signal,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json" },
      },
    );
    if (!response.ok) throw await readAppFailure(response);
    return parseAppSetup(await response.json());
  } catch (cause) {
    reportCatchFailure("oyster_setup_facts_unavailable", cause);
    return undefined;
  }
}

/**
 * Mount one installed App's own page: its sandboxed frame, with the header and
 * status bar the App reports. Desktop chrome (menus, palette) belongs to the
 * trusted shell.
 */
export async function mountOysterPage(): Promise<AppHost> {
  const frame = document.getElementById("oyster-app");
  if (!(frame instanceof HTMLIFrameElement) || frame.contentWindow === null)
    throw new Error("Oyster App frame is missing");
  const config = readOysterPageConfig();
  const lifetime = createPageLifetime(window);
  applyOysterPageTheme();
  // The App's commands are still admitted against its Release declaration.
  const commands = createAppSurfaceCommandHost();
  const mount = commands.mount(config.installationId, config.commands);
  const agentBrowser = new OysterAgentBrowserHost(lifetime.signal);
  const appNoticeDoor = createDesktopNotices().app({
    id: config.installationId,
    label: config.appId,
    icon: config.icon ?? undefined,
  });
  const notices = createPageNotices();
  const ask = (request: (host: AppHost) => Promise<boolean>) => {
    connecting.then(request).catch((cause: unknown) => {
      console.error("App action failed", cause);
      // The cause can be the App's own text.
      notices.app({
        tone: "error",
        message: `${frame.title} could not do that: ${cause instanceof Error ? cause.message : "it stopped answering"}`,
      });
    });
  };
  const header = createDirectAppHeader(frame, {
    back: () => {
      ask((host) => host.requestBack());
    },
    forward: () => {
      ask((host) => host.requestForward());
    },
    activate: (activation) => {
      ask((host) => host.activateNavigation(activation));
    },
  });
  const status = createDirectAppStatus(
    frame,
    (action) => {
      ask((host) => host.activateStatus(action));
    },
    header.setOverflowContainer,
  );
  const access = createDirectAppAccess({
    installationId: config.installationId,
    computerId: config.computerId,
    frame,
    onFailure: (message) => {
      notices.host({ tone: "error", message });
    },
    onOpenChange: notices.hold,
  });
  lifetime.own(() => {
    commands.dispose();
    access.dispose();
    header.dispose();
    status.dispose();
    notices.dispose();
  });
  const connecting = connectOysterApp({
    config,
    setup: await readPageSetup(config, lifetime.signal),
    agentBrowser,
    agentCommands: mount.agentCommands,
    frame,
    signal: lifetime.signal,
    askToSave: access.askToSave,
    reservedChords: [],
    handlers: {
      ...mount.handlers,
      reportStatus: status.publish,
      reportNavigation: (navigation) => {
        status.keepForViews((navigation.views?.length ?? 0) > 0);
        return header.publish(navigation);
      },
      requestAppPermissions: access.request,
      openNavigation: denied,
      reportFocus: () => Promise.resolve(),
      reportAgentSessionSelection: () => Promise.resolve(),
      notify: (notice) => {
        const live = appNoticeDoor.report(notice);
        if (live !== undefined)
          notices.app(legacyToastFor(live, live.sourceLabel));
        return Promise.resolve();
      },
      clearNotice: () => Promise.resolve(),
      onDisconnect: () => {
        lifetime.dispose();
        return Promise.resolve();
      },
    },
  });
  return connecting;
}

/** One isolated App connection, with the slots this host admitted for it. */
export type OysterAppConnectionOptions = Readonly<{
  config: OysterAppConfig;
  /** The page-wide selected Session owner shared by all child mounts. */
  agentBrowser: OysterAgentBrowserHost;
  /** The existing command owner's live, mount-scoped Agent view. */
  agentCommands: Pick<WhistleRuntime, "snapshot" | "execute">;
  /** An independently admitted per-window target; absent on fixed/default hosts. */
  computerTarget?: string | undefined;
  frame: HTMLIFrameElement;
  signal: AbortSignal;
  handlers: AppHostHandlers;
  /** How this page asks about a save; a shell's own dialog layer by default. */
  askToSave?: AskToSave;
  /** Present only where a shell can route opens; used when the Release declares `apps.open`. */
  appOpen?: AppOpenDestination;
  /** Member source-fork routing when this host exposes the installed App source owner. */
  appFork?: {
    /** The host's existing source owner, reached as this member. */
    port: AppForkPort;
    /** Read this App's current fork permission before every call. */
    canFork: () => Promise<boolean>;
  };
  /** Tell the shell a Computer this window created, so it opens there. */
  computerCreated?: ((computerId: string) => Promise<void>) | undefined;
  /** What a desktop can ask its owner for a Settings App; absent on an App's own page. */
  settingsHost?: SettingsWindowHost;
  openRequest?: AppHostLaunch["context"]["value"]["openRequest"];
  surfaceId?: string;
  /** Host setup facts the App sees from its first message; absent on hosts with none. */
  setup?: AppSetup | undefined;
  /** Which declared rights this App holds, when the host can read its grants. */
  permissions?: AppPermissions | undefined;
  reservedChords: readonly import("@fungi.computer/agar/host").AppHostReservedChord[];
}>;
/** The App's own ready window: once its document loads, it announces itself for 10 s. */
const APP_CONNECT_TIMEOUT_MS = 10_000;

/** Resolve `work`, or reject with the signal's reason once it aborts. */
function untilAborted<A>(work: Promise<A>, signal: AbortSignal): Promise<A> {
  const stopped = () =>
    signal.reason instanceof Error
      ? signal.reason
      : new Error("App open was stopped", { cause: signal.reason });
  if (signal.aborted) return Promise.reject(stopped());
  return new Promise<A>((resolve, reject) => {
    const stop = () => {
      reject(stopped());
    };
    signal.addEventListener("abort", stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(
          cause instanceof Error
            ? cause
            : new Error("App open failed", { cause }),
        );
      },
    );
  });
}

/**
 * Connect a child or home App using the same admitted Oyster slot handles.
 * The host navigates the App's frame (`config.uiUrl`) only once it listens for
 * the App's ready signal, so slow capability resolution on a cold Oyster can
 * never outlast that signal. Opening is bounded: the capabilities and the
 * document get the shared cold-document budget, and the handshake after the
 * document loads gets the App's own ready window.
 */
export async function connectOysterApp(
  options: OysterAppConnectionOptions,
): Promise<AppHost> {
  const { config, frame } = options;
  if (frame.contentWindow === null) throw new Error("App frame is unavailable");
  const deadline = new AbortController();
  const expire = () => {
    deadline.abort();
  };
  let timer = setTimeout(expire, APP_SURFACE_DOCUMENT_TIMEOUT_MS);
  const opening = AbortSignal.any([options.signal, deadline.signal]);
  const documentLoaded = () => {
    clearTimeout(timer);
    timer = setTimeout(expire, APP_CONNECT_TIMEOUT_MS);
  };
  try {
    return await openOysterApp(options, frame.contentWindow, opening, () => {
      frame.addEventListener("load", documentLoaded, { once: true });
      frame.src = config.uiUrl;
    });
  } catch (cause) {
    if (deadline.signal.aborted && !options.signal.aborted)
      throw new AppError("App did not open in time", {
        code: "TIMEOUT",
        retryable: true,
      });
    throw cause;
  } finally {
    clearTimeout(timer);
    frame.removeEventListener("load", documentLoaded);
  }
}

async function openOysterApp(
  options: OysterAppConnectionOptions,
  appWindow: Window,
  opening: AbortSignal,
  navigate: () => void,
): Promise<AppHost> {
  const { config, frame } = options;
  const capabilities = await untilAborted(
    oysterAppCapabilities(options),
    opening,
  );
  const agents = agentDirectory(capabilities);
  const releaseBrowser = options.agentBrowser.mount(
    frame,
    options.agentCommands,
    options.appOpen,
  );
  options.signal.addEventListener("abort", releaseBrowser, { once: true });
  const lifetime = createPageLifetime(window);
  let host: AppHost | undefined = undefined;
  let themeVersion = 1;
  const currentTheme = () =>
    getTheme() ??
    (window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "mocha"
      : "latte");
  const launchedTheme = currentTheme();
  const publishTheme = async () => {
    await host?.updateTheme({ version: ++themeVersion, value: currentTheme() });
  };
  lifetime.own(
    subscribeTheme(() => {
      void publishTheme().catch((cause: unknown) => {
        reportCatchFailure("oyster_app_theme_update_failed", cause);
      });
    }),
  );
  options.signal.addEventListener("abort", lifetime.dispose, { once: true });
  lifetime.own(() => {
    options.signal.removeEventListener("abort", lifetime.dispose);
  });
  const connecting = connectAppHost({
    appWindow,
    expectedAppOrigin: "null",
    hostWindow: window,
    signal: opening,
    launch: {
      identity: {
        appId: config.appId,
        releaseId: config.releaseId,
        surfaceId: options.surfaceId ?? config.installationId,
      },
      capabilities,
      context: {
        version: 1,
        value: {
          computerId: config.computerId,
          computerName: config.computerName,
          focus: { editing: false, surface: null },
          openRequest: options.openRequest ?? null,
          visibility: "visible",
          ...(options.setup !== undefined && { setup: options.setup }),
          ...(options.permissions !== undefined && {
            permissions: options.permissions,
          }),
        },
      },
      lifecycle: { version: 1, value: "connected" },
      reservedChords: { version: 0, value: options.reservedChords },
      theme: { version: themeVersion, value: launchedTheme },
    },
    handlers: {
      ...options.handlers,
      reportAgentSessionSelection: async (selection) => {
        await options.agentBrowser.report(frame, selection, agents);
        await options.handlers.reportAgentSessionSelection(selection);
      },
      onDisconnect: async () => {
        lifetime.dispose();
        releaseBrowser();
        await options.handlers.onDisconnect();
      },
      requestBrowserAction: createBrowserActionHandler({
        frame,
        hostWindow: window,
        signal: options.signal,
        askToSave: options.askToSave ?? askToSaveInShell,
        downloadFileUrl: (path) => {
          const descriptor = config.capabilities.find(
            (capability) =>
              capability.id === computerReadFile.id &&
              capability.version === computerReadFile.version,
          );
          const method = descriptor?.methods.open;
          if (descriptor === undefined || method?.kind !== "read")
            return Promise.resolve(null);
          const url = new URL(
            computerTargetUrl(
              `${descriptor.base}${method.path}`,
              options.computerTarget,
            ),
            window.location.href,
          );
          url.searchParams.set("path", path);
          url.searchParams.set("download", "true");
          return Promise.resolve(url.href);
        },
      }),
    },
  });
  navigate();
  const connected = await connecting.catch((cause: unknown) => {
    lifetime.dispose();
    releaseBrowser();
    throw cause;
  });
  host = connected;
  // A slow handshake may have missed changes before the host was available.
  if (currentTheme() !== launchedTheme)
    await publishTheme().catch((cause: unknown) => {
      reportCatchFailure("oyster_app_theme_update_failed", cause);
    });
  if (options.signal.aborted) connected.dispose();
  else
    options.signal.addEventListener(
      "abort",
      () => {
        connected.dispose();
      },
      { once: true },
    );
  return connected;
}

export { oysterStorageHandle } from "./storage.js";
export { appSandbox } from "../app-sandbox.js";

/** Resolve only the slots admitted for this installation by its current host. */
export async function oysterAppCapabilities(
  options: Pick<
    OysterAppConnectionOptions,
    | "config"
    | "signal"
    | "appOpen"
    | "appFork"
    | "computerTarget"
    | "computerCreated"
    | "settingsHost"
  >,
): Promise<AppHostLaunch["capabilities"]> {
  const { config } = options;
  const contracts: readonly CapabilityRegistration[] = [
    {
      contract: computerList,
      createHandle: (_call, _transport, _read, request, _agent, openStream) =>
        new ComputerListHandle(request, () => openStream("changes")),
    },
    {
      contract: computerInstrumentRead,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerInstrumentHandle(request),
    },
    {
      contract: computerInstrumentControl,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerInstrumentHandle(request),
    },
    {
      contract: computerFleetCreate,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerFleetHandle(request, options.computerCreated),
    },
    {
      contract: computerPorts,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerPortsHandle(request),
    },
    {
      contract: computerProcesses,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerProcessesHandle(request),
    },
    {
      contract: computerReadFile,
      createHandle: (_call, _transport, read) =>
        new ComputerReadFileHost(read, options.signal),
    },
    {
      contract: computerWriteFile,
      createHandle: (_call, _transport, _read, request) =>
        new ComputerWriteFileHandle(request, options.signal),
    },
    {
      contract: computerTerminal,
      createHandle: (_call, transport) => {
        const selected = terminalSelection(config);
        if (selected.terminalUrl === null)
          throw new AppError("Computer terminal is unavailable", {
            code: "CAPABILITY_DENIED",
            retryable: false,
          });
        let leaseExpiresAt = 0;
        return new TerminalCapability((input) => transport("open", input), {
          computerId: config.computerId,
          installationId: config.installationId,
          terminalUrl: computerTargetUrl(
            selected.terminalUrl,
            options.computerTarget,
          ),
          hostWindow: window,
          mountSignal: options.signal,
          sessionScope: options.signal,
          ensureAccess: Object.assign(
            async (signal: AbortSignal) => {
              const response = await fetch(
                computerTargetUrl(
                  `/apps/${encodeURIComponent(config.installationId)}/`,
                  options.computerTarget,
                ),
                {
                  headers: { Accept: "application/json" },
                  credentials: "same-origin",
                  cache: "no-store",
                  redirect: "error",
                  signal,
                },
              );
              // Only a refused sign-in may say the sign-in ended.
              if (response.status === 401)
                throw terminalRefused(terminalRefusalReasons.signed_out);
              const current = Schema.decodeUnknownSync(oysterAppConfigSchema)(
                await answer(response),
              );
              if (
                current.installationId !== config.installationId ||
                current.releaseId !== config.releaseId ||
                current.authorityVersion !== config.authorityVersion
              )
                throw new AppError("App admission changed. Reopen the App.", {
                  code: "CAPABILITY_DENIED",
                  retryable: false,
                });
              leaseExpiresAt = Date.now() + 60_000;
              const selected = terminalSelection(current);
              return {
                ...selected,
                terminalUrl:
                  selected.terminalUrl === null
                    ? null
                    : computerTargetUrl(
                        selected.terminalUrl,
                        options.computerTarget,
                      ),
              };
            },
            { leaseExpiresAt: () => leaseExpiresAt },
          ),
        });
      },
    },
    {
      contract: teamSettings,
      createHandle: (call) =>
        new OysterSettingsHandle(call, options.signal, options.settingsHost),
    },
    { contract: channelsRead },
    { contract: channelsPersonalManage },
    {
      contract: approvals,
      createHandle: (_call, _transport, _read, request) =>
        new AppApprovalsHandle(request, options.signal),
    },
    ...[
      agentList,
      agentManage,
      agentSessionRead,
      agentSessionWrite,
      agentRename,
      agentAvatar,
      agentInstructions,
    ].map((contract): CapabilityRegistration => ({
      contract,
      createHandle: (_call, _transport, _read, request, open) =>
        createAgentPageHandle(contract.id, {
          signal: options.signal,
          directoryEnvelope: false,
          open,
          request: (method, input) =>
            request(method, input, { signal: options.signal }),
        }),
    })),
    {
      contract: agentToolPolicy,
      createHandle: (_call, _transport, _read, request) =>
        new AgentPolicy(request, options.signal),
    },
    {
      contract: agentExtensions,
      createHandle: (_call, _transport, _read, request) =>
        new AgentExtensions(request, options.signal),
    },
    {
      contract: mediaGeneration,
      createHandle: async (call) => {
        const description = Schema.decodeUnknownSync(
          mediaGenerationDescriptionSchema,
          {
            onExcessProperty: "error",
          },
        )(await call("describe"));
        return new MediaGeneration(call, description.computerId);
      },
    },
  ];
  const unknownCapabilities: string[] = [];
  const capabilities = await Promise.all(
    config.capabilities.flatMap(
      (descriptor): Promise<AppHostLaunch["capabilities"][number]>[] => {
        if (
          descriptor.id === appsCall.id &&
          descriptor.version === appsCall.version
        ) {
          const base = `/apps/${encodeURIComponent(config.installationId)}/calls/`;
          if (descriptor.base !== base)
            throw new AppError(
              "App call route does not match this installation",
              {
                code: "PROTOCOL",
                retryable: false,
              },
            );
          return [
            Promise.resolve({
              ...appsCall,
              handle: new AppCallsHost({
                signal: options.signal,
                resolve: (appId, method) =>
                  computerTargetUrl(
                    `${base}${encodeURIComponent(appId)}/${encodeURIComponent(method)}`,
                    options.computerTarget,
                  ),
              }),
            }),
          ];
        }
        const registration = contracts.find(
          ({ contract }) =>
            contract.id === descriptor.id &&
            contract.version === descriptor.version,
        );
        if (registration === undefined) {
          unknownCapabilities.push(
            `${descriptor.id}@${String(descriptor.version)}`,
          );
          return [];
        }
        return [
          registeredCapabilityHandle(
            registration,
            descriptor,
            config.installationId,
            options.computerTarget,
            options.signal,
          ).then((handle) => ({ ...registration.contract, handle })),
        ];
      },
    ),
  );
  if (unknownCapabilities.length > 0)
    document.body.dataset.oysterCapability = unknownCapabilities.join(", ");
  const resolved: AppHostLaunch["capabilities"][number][] = [
    {
      ...appBackend,
      handle: new AppBackendHost({
        signal: options.signal,
        resolve: () =>
          computerTargetUrl(config.backendUrl, options.computerTarget),
      }),
    },
    {
      ...appMethods,
      handle: oysterMethods(
        config.methodsUrl,
        options.computerTarget,
        options.signal,
      ),
    },
    ...capabilities,
    ...(config.regionUrl === undefined
      ? []
      : [{ ...appRegion, handle: oysterRegionHost(config.regionUrl) }]),
    ...(config.appsFork && options.appFork
      ? [
          {
            ...appsFork,
            handle: new AppForkHost(
              options.appFork.port,
              options.appFork.canFork,
            ),
          },
        ]
      : []),
    ...(config.appsOpen && options.appOpen
      ? [
          {
            ...appsOpen,
            handle: new AppOpenHost(options.appOpen, {
              signal: options.signal,
            }),
          },
        ]
      : []),
  ];
  if (config.storage)
    resolved.push({
      ...appStorage,
      handle: oysterStorageHandle(config.installationId, options.signal),
    });
  return resolved;
}
