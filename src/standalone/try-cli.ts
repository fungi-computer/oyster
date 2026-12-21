import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import { correlationKey } from "@fungi.computer/cairn";
import oysterManifest from "../../package.json" with { type: "json" };
import {
  requireSupportedNode,
  supportedNodeRange,
} from "../build/node-runtime.js";
import {
  TryError,
  innermostError,
  failureReason,
  isNetworkFailure,
} from "./try-error.js";
// `oyster try`: one command from nothing to a running local Oyster with a
// Hello App. It scaffolds a small project (the standalone worker and wrangler
// config this package ships, plus a package.json), reuses the fetched runtime,
// starts Wrangler’s local runtime, installs the Hello
// App and opens the browser. Running it again in the same directory restarts
// the server after refreshing the generated project files and dependencies.
//
//   npx @fungi.computer/oyster try [directory] [--port 8787] [--no-open] [--verbose]
//
// Output goes through Lantern, the shared Fungi terminal kit: a wordmark, one
// progress log per real step, a success box and a next step for every failure. It
// is quiet by default; server output goes to a file under .oyster/
// and --verbose streams them instead. Piped output or CI gets plain lines.
import { spawn, type ChildProcess } from "node:child_process";
import {
  readTrialOwnManifest,
  trialProjectManifest,
  prepareTrialRuntime,
  type TrialOwnManifest,
} from "./trial-dependencies.js";
import { parseTrialArguments, trialRetryPackage } from "./trial-package.js";
import { startTrialComputer } from "./trial-computer.js";
import { secretServiceAbsent } from "./secret-service.js";
import {
  createTrialOwner,
  prepareTrialPrivateState,
  trialPathExists as exists,
} from "./try-custody.js";
import { randomBytes } from "node:crypto";
import { encode as encodeBase64Url } from "effect/encoding/Base64Url";
import { addAbortListener } from "node:events";
import { finished } from "node:stream/promises";
import { runGit } from "../build/local-build.js";
import {
  CleanupError,
  stopProcessGroup,
  awaitCleanup,
} from "../build/process-group.js";
import {
  BackgroundUiChecks,
  InstallationObservationError,
} from "../installation-client.js";
import { uiCheckProblem, type UiBootCheckOutcome } from "../boot-gate.js";
import { createWriteStream, type WriteStream } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  rename,
  readdir,
  rm,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import {
  createCredentialSealer,
  type CredentialKeyring,
} from "@fungi.computer/veil/credential-store";
import { basename, dirname, delimiter, join, resolve } from "node:path";
import process from "node:process";
import {
  isDeepStrictEqual,
  parseEnv,
  stripVTControlCharacters,
} from "node:util";
import { Cli } from "@fungi.computer/lantern";
import * as z from "zod";
import { installHelloApp } from "./hello-app.js";
import {
  desktopApp,
  installLocalStarter,
  localDesktopState,
  savedStarterIsOlder,
  localStarterInstalled,
  type DesktopReadiness,
  localModelSetup,
} from "./local-desktop.js";
import {
  standaloneAppSet,
  trialStarterOrder,
  type StarterApp,
} from "../starter-apps.js";
import { startSignInLink, type SignInLink } from "./sign-in-link.js";
import {
  reportTrialStarters,
  takeTrialRetries,
} from "./trial-starters-client.js";
import type { InstallingApp } from "@fungi.computer/nacre/workbench-directory";
import { setTimeout as sleep } from "node:timers/promises";

export const tryUsage =
  "Usage: oyster try [directory] [--port 8787] [--no-open] [--verbose] [--package <npm spec>]";

const tryHelp = `${tryUsage}

Creates ./my-oyster (or <directory>), reuses the downloaded Oyster, and starts it
on http://127.0.0.1:<port> and installs a Hello App from <directory>/hello-app,
a git repository you can edit. Commit an edit and run this again, from inside
that directory or by naming it, to restart with the current Oyster. Generated
configuration is refreshed; your app source and owner key are kept.
Press Ctrl-C to stop.

Options:
  --port <number>      port to listen on (default 8787)
  --no-open            do not open the browser
  --verbose            stream server output instead of saving it
                       under .oyster/
  --package <spec>     install Oyster from this npm spec instead of the version
                       that is running (a tarball path, for example)
  -h, --help           show this help
`;

const ownerKeyFile = ".oyster-owner";
const trialWorkerFile =
  "node_modules/@fungi.computer/oyster/dist/standalone/try-worker.js";
const logFile = join(".oyster", "wrangler.log");
const command = "npx @fungi.computer/oyster try";
/** Where a stranger learns to add a model key. */
const modelKeyGuideUrl = "https://docs.fungi.computer/models/your-own-key/";

const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const retryCommand = (directory: string, port: number) =>
  `${command} ${quote(directory)} --port ${String(port)}`;

/** Lantern owns rendering; Oyster owns the measured phase and its lifetime. */
async function timedTask<T>(
  ui: Cli,
  label: string,
  work: (update: (step: string) => void) => Promise<T>,
): Promise<T> {
  const started = performance.now();
  const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
  try {
    return await ui.task(label, async (update) => {
      let step = "";
      const heartbeat = () => {
        update(
          `${label}${step === "" ? "" : ` · ${step}`} · ${elapsed()} elapsed`,
        );
      };
      let timer = setInterval(heartbeat, 5000);
      try {
        const result = await work((next) => {
          if (step !== next) {
            step = next;
            clearInterval(timer);
            timer = setInterval(heartbeat, 5000);
          }
          update(`${label} · ${next}`);
        });
        update(`${label} · done in ${elapsed()}`);
        return result;
      } finally {
        clearInterval(timer);
      }
    });
  } catch (cause) {
    ui.step(
      `${label} · ${cause instanceof Error && cause.name === "AbortError" ? "stopped" : "failed"} after ${elapsed()}`,
    );
    throw cause;
  }
}

/** A desktop-only failure still permits sign-in for recovery. */
class DesktopSetupError extends TryError {
  constructor(cause: unknown) {
    super("desktop_setup_failed", "Tourtois preparation failed.", "", {
      cause,
    });
  }
}

/**
 * Streaming logs and interactive progress cannot share a terminal, so
 * --verbose prints plain lines.
 */
export function createTryCli(args: readonly string[]): Cli {
  return args.includes("--verbose")
    ? new Cli({ brand: "fungi", interactive: false })
    : new Cli({ brand: "fungi" });
}

/** The injectable effects of `oyster try`; tests replace them. */
export type TryEffects = Readonly<{
  startComputer: typeof startTrialComputer;
  /** Start Oyster and resolve once it answers; `stop` ends it. */
  startServer: (input: {
    directory: string;
    port: number;
    key: string;
    signal: AbortSignal;
    verbose: boolean;
    onProgress?: (step: string) => void;
    notice?: (message: string) => void;
  }) => Promise<{ stop: () => Promise<void>; exited: Promise<number | null> }>;
  /** Install the Hello App on the running Oyster. */
  installHello: typeof installHelloApp;
  /** Prepare Tourtois without changing an existing installation or its approval. */
  installDesktop: (input: {
    directory: string;
    packageStoreDirectory: string;
    url: string;
    key: string;
    signal: AbortSignal;
    firstRunUiCheck?: boolean;
    fresh?: boolean;
    beforeInstall?: () => Promise<void>;
    onProgress?: (step: string) => void;
    /** Report an App kept because its newer release could not be checked. */
    warn: (check: { app: string; reason: string }) => void;
    /** The installed desktop Release's recorded UI check. */
    onUiCheck?: (outcome: UiBootCheckOutcome) => void;
  }) => Promise<DesktopReadiness>;
  /** Build and install one more starter App; resolves once it is installed. */
  installStarter: (
    app: StarterApp,
    input: {
      url: string;
      key: string;
      packageStoreDirectory: string;
      signal: AbortSignal;
      warn: (check: { app: string; reason: string }) => void;
      /** The installed Release's recorded UI check. */
      onUiCheck?: (outcome: UiBootCheckOutcome) => void;
    },
  ) => Promise<"installed" | "already-installed" | "waiting">;
  /** Tell the Oyster which starter Apps are not ready yet. */
  reportStarters: (
    input: { url: string; key: string; signal: AbortSignal },
    installing: readonly InstallingApp[],
  ) => Promise<void>;
  /** The Apps the desktop asked to retry; each ask is handed out once. */
  takeRetries: (input: {
    url: string;
    key: string;
    signal: AbortSignal;
  }) => Promise<readonly string[]>;
  /** Whether a model is connected, so the start message can say what to do. */
  modelSetup: (input: {
    url: string;
    key: string;
    signal: AbortSignal;
  }) => Promise<"ready" | "missing" | "unknown">;
  /** A one-time page that signs the owner in without the key in a URL. */
  signInLink: (input: {
    oysterUrl: string;
    key: string;
    signal: AbortSignal;
  }) => Promise<SignInLink>;
  /** Open the browser. */
  open: (url: string, failed: () => void) => void;
  /** Check that the port is free. */
  portFree: (port: number) => Promise<boolean>;
}>;

/** Refresh only try-owned configuration; app sources and owner custody stay put. */
async function refreshProject(
  directory: string,
  own: TrialOwnManifest,
  signal: AbortSignal,
): Promise<void> {
  const manifest = trialProjectManifest(own);
  const examples = join(import.meta.dirname, "../../examples/standalone");
  const files = new Map<string, string>([
    ["worker.ts", await readFile(join(examples, "worker.ts"), "utf8")],
    [
      "wrangler.jsonc",
      await readFile(join(examples, "wrangler.jsonc"), "utf8"),
    ],
    ["package.json", JSON.stringify(manifest, null, 2) + "\n"],
  ]);
  for (const [name, content] of files) {
    signal.throwIfAborted();
    const path = join(directory, name);
    if ((await exists(path)) && (await readFile(path, "utf8")) === content)
      continue;
    await writeFile(path, content);
  }
  await prepareTrialRuntime(directory, signal);
  // These were generated by the superseded scaffold install. The fetched
  // runtime owns its integrity; the project no longer has an install transaction.
  await rm(join(directory, "package-lock.json"), { force: true });
  await rm(join(directory, ".oyster", "install.pending"), { force: true });
  await rm(join(directory, ".oyster", "install-cache"), {
    recursive: true,
    force: true,
  });
}

async function scaffold(
  directory: string,
  own: TrialOwnManifest,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  await mkdir(dirname(directory), { recursive: true });
  const stage = await mkdtemp(join(dirname(directory), ".oyster-try-"));
  try {
    await refreshProject(stage, own, signal);
    await writeFile(join(stage, ".gitignore"), "node_modules/\n");
    const key = Array.from(randomBytes(24), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    await createTrialOwner(stage, key);
    await prepareTrialPrivateState(stage);
    signal.throwIfAborted();
    await rename(stage, directory);
    return key;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(
      (cause: unknown) => {
        throw new CleanupError("Project staging cleanup failed", { cause });
      },
    );
  }
}

/** Write a child's output to a log file, and also to stderr when verbose. */
function captureOutput(
  child: ChildProcess,
  log: WriteStream,
  verbose: boolean,
) {
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false });
    if (verbose) stream?.pipe(process.stderr, { end: false });
  }
}

/**
 * Wrangler keeps running after a failed build, so a startup that will never
 * answer is only visible in its output. Resolves with its first error line.
 */
class StartupFailure {
  constructor(readonly line: string) {}
}

function firstWranglerError(child: ChildProcess): Promise<string> {
  return new Promise<string>((found) => {
    let seen = "";
    for (const stream of [child.stdout, child.stderr])
      stream?.setEncoding("utf8").on("data", (chunk: string) => {
        seen = (seen + chunk).slice(-4096);
        const line = stripVTControlCharacters(seen)
          .split("\n")
          .find((candidate) => candidate.includes("[ERROR]"));
        if (line !== undefined)
          found(line.slice(line.indexOf("[ERROR]") + "[ERROR]".length).trim());
      });
  });
}

const retryPollMs = 3_000;
const originFile = join(".oyster", "origin");

/**
 * Local data belongs to the origin it was seeded for. A project made for
 * another origin (an older `try` used https://oyster.test; another --port is
 * another origin) cannot be served, so its trial data is reset. The owner key,
 * Hello source and Git history are not data of the Oyster. Returns the origin
 * the data was reset from, or null.
 */
async function reconcileOrigin(
  directory: string,
  origin: string,
): Promise<string | null> {
  const marker = join(directory, originFile);
  const saved = (await exists(marker))
    ? (await readFile(marker, "utf8")).trim()
    : "https://oyster.test";
  const state = join(directory, ".wrangler", "state");
  const reset = saved !== origin && (await exists(state));
  if (reset) await rm(state, { recursive: true, force: true });
  await mkdir(join(directory, ".oyster"), { recursive: true });
  await writeFile(marker, `${origin}\n`);
  return reset ? saved : null;
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => {
      done(false);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => {
        done(true);
      });
    });
  });
}

class OccupiedTrialPort extends TryError {
  constructor(port: number, retry: (port: number) => string) {
    super(
      "port_unavailable",
      `Port ${String(port)} on 127.0.0.1 is already in use.`,
      `Another program is using this port. Choose another port with \`${retry(port === 65535 ? 8787 : port + 1)}\`.`,
    );
  }
}

async function waitUntilReady(
  url: string,
  launchId: string,
  child: ChildProcess,
  timeoutMs: number,
  signal: AbortSignal,
) {
  const deadline = Date.now() + timeoutMs;
  const stopped = () => child.exitCode !== null || child.signalCode !== null;
  while (Date.now() < deadline && !signal.aborted) {
    if (stopped()) return "exited";
    const response = await fetch(`${url}/login`, {
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    }).then(
      (answer) => answer,
      () => undefined,
    );
    await response?.body?.cancel();
    if (stopped()) return "exited";
    if (response !== undefined && response.status < 500) {
      if (response.headers.get("X-Oyster-Launch") !== launchId)
        return "occupied";
      if (response.status === 200) return "ready";
    }
    await new Promise((wake) => setTimeout(wake, 500));
  }
  return signal.aborted ? "exited" : "timeout";
}

const trialKeyringSchema = z.strictObject({
  activeKeyId: z.string(),
  keys: z.record(z.string(), z.string()),
});
const warnedCredentialFiles = new Set<string>();

/** One OS keychain entry, as `@napi-rs/keyring` exposes it. */
export type TrialKeychainEntry = Readonly<{
  getPassword(): Promise<string | null>;
  setPassword(value: string): Promise<void>;
}>;
/** Opens the entry for an account; `undefined` means this host has no keychain. */
export type TrialKeychain = (
  account: string,
) => Promise<TrialKeychainEntry | undefined>;

/**
 * The host's keychain, never the library's nonpersistent keyutils fallback.
 * A Linux session known to have no Secret Service permits a file; a locked or
 * broken keychain does not.
 */
const osKeychain: TrialKeychain = async (account) =>
  process.platform === "linux" && (await secretServiceAbsent())
    ? undefined
    : new (await import("@napi-rs/keyring")).AsyncEntry(
        "fungi-oyster-credentials",
        account,
        { linux: { store: "secret-service" } },
      );

/** Convert native dotenv input once, after private custody has retained the key. */
async function removeTrialCredentialBindings(directory: string): Promise<void> {
  for (const name of [".dev.vars", ".env", ".env.local"]) {
    const file = join(directory, name);
    if (!(await exists(file))) continue;
    const path = await realpath(file);
    const before = await readFile(path, "utf8");
    const values = parseEnv(before);
    const removed = [
      "OYSTER_CREDENTIAL_KEY",
      "OYSTER_CREDENTIAL_KEY_ID",
      "OYSTER_CREDENTIAL_PREVIOUS_KEYS",
    ];
    if (!removed.some((key) => Object.hasOwn(values, key))) continue;
    const kept = Object.fromEntries(
      Object.entries(values).filter(([key]) => !removed.includes(key)),
    );
    // Drop only the custody lines; comments and other settings keep their bytes.
    const next = before
      .split(/(?<=\n)/u)
      .filter(
        (line) =>
          !/^\s*(?:export\s+)?OYSTER_CREDENTIAL_(?:KEY|KEY_ID|PREVIOUS_KEYS)\s*=/u.test(
            line,
          ),
      )
      .join("");
    // Node owns decoding. Never rewrite a file whose other values would change.
    if (!isDeepStrictEqual(parseEnv(next), kept))
      throw new TryError(
        "credential_custody_failed",
        "Native secret settings cannot be migrated losslessly",
      );
    const stage = await mkdtemp(join(dirname(path), ".credential-migration-"));
    try {
      const temporary = join(stage, "vars");
      await writeFile(temporary, next, { mode: 0o600, flag: "wx" });
      if ((await readFile(path, "utf8")) !== before)
        throw new TryError(
          "credential_custody_failed",
          "Native secret settings changed during migration",
        );
      await rename(temporary, path);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
}

/** Keep the trial KEK outside its database and deliver it to the Worker over stdin. */
export async function prepareTryModelKeyCustody(
  directory: string,
  keychain: TrialKeychain = osKeychain,
  notice?: (message: string) => void,
): Promise<CredentialKeyring> {
  try {
    await prepareTrialPrivateState(directory);
    const native = await import("wrangler");
    const resolveKeyring = () => {
      const config = native.unstable_readConfig({
        config: join(directory, "wrangler.jsonc"),
      });
      const bindings = native.unstable_getVarsForDev(
        config.userConfigPath,
        undefined,
        config.vars,
        undefined,
        true,
        config.secrets,
      );
      const value = (name: string) => {
        const binding = bindings[name];
        if (binding === undefined) return undefined;
        if (binding.type !== "secret_text" && binding.type !== "plain_text")
          throw new TryError(
            "credential_custody_failed",
            "Invalid credential-key binding",
          );
        return binding.value;
      };
      const key = value("OYSTER_CREDENTIAL_KEY");
      if (key === undefined) return undefined;
      const id = value("OYSTER_CREDENTIAL_KEY_ID");
      const previous = z
        .record(z.string(), z.string())
        .parse(JSON.parse(value("OYSTER_CREDENTIAL_PREVIOUS_KEYS") ?? "{}"));
      // The old generated trial used `instance`; it is migration input only.
      return id === undefined
        ? { activeKeyId: "local", keys: { instance: key, local: key } }
        : { activeKeyId: id, keys: { ...previous, [id]: key } };
    };
    const validate = async (keyring: CredentialKeyring) => {
      await createCredentialSealer(keyring, "fungi.oyster.credentials.v1").seal(
        [],
        "Oyster credential custody check",
      );
      return keyring;
    };
    const account = await realpath(join(directory, ownerKeyFile));
    const path = join(dirname(account), "credential-keyring.json");
    const entry = await keychain(account);
    const saved = await entry?.getPassword();
    const file = (await exists(path))
      ? await readFile(path, "utf8")
      : undefined;
    const configured = resolveKeyring();
    // Disabled dotenv loading can hide an existing key; never mint a replacement over it.
    if (configured === undefined)
      for (const name of [".dev.vars", ".env", ".env.local"]) {
        const native = join(directory, name);
        if (
          (await exists(native)) &&
          Object.hasOwn(
            parseEnv(await readFile(native, "utf8")),
            "OYSTER_CREDENTIAL_KEY",
          )
        )
          throw new TryError(
            "credential_custody_failed",
            "An existing wrapping key is not loadable",
          );
      }
    const existing = saved ?? file;
    const keyring = await validate(
      existing === undefined
        ? (configured ?? {
            activeKeyId: "local",
            keys: {
              local: encodeBase64Url(
                crypto.getRandomValues(new Uint8Array(32)),
              ),
            },
          })
        : trialKeyringSchema.parse(JSON.parse(existing)),
    );
    if (configured !== undefined && !isDeepStrictEqual(configured, keyring))
      throw new TryError(
        "credential_custody_failed",
        "Native configuration and private custody disagree",
      );
    if (
      file !== undefined &&
      !isDeepStrictEqual(trialKeyringSchema.parse(JSON.parse(file)), keyring)
    )
      throw new TryError(
        "credential_custody_failed",
        "File and keychain custody disagree",
      );
    const encoded = JSON.stringify(keyring);
    if (existing === undefined) {
      // Exclusive creation also gives concurrent startup attempts one durable candidate.
      try {
        await writeFile(path, encoded, { mode: 0o600, flag: "wx" });
      } catch (cause) {
        if (!z.object({ code: z.literal("EEXIST") }).safeParse(cause).success)
          throw cause;
        throw new TryError(
          "credential_custody_failed",
          "Another startup is preparing credential custody",
          "",
          {
            cause,
          },
        );
      }
    }
    if (entry === undefined) {
      await chmod(path, 0o600);
      if (notice !== undefined && !warnedCredentialFiles.has(path)) {
        warnedCredentialFiles.add(path);
        notice(
          "Your system has no keychain. Oyster keeps the key that protects your model keys in this project's private files.",
        );
      }
    } else {
      if (saved == null) {
        const current = await entry.getPassword();
        if (current !== null && current !== encoded)
          throw new TryError(
            "credential_custody_failed",
            "Keychain changed during startup",
          );
        if (current === null) await entry.setPassword(encoded);
      }
      const retained = await entry.getPassword();
      if (
        retained === null ||
        !isDeepStrictEqual(
          trialKeyringSchema.parse(JSON.parse(retained)),
          keyring,
        )
      )
        throw new TryError(
          "credential_custody_failed",
          "Keychain did not retain the wrapping keys",
        );
      if (await exists(path)) await rm(path);
    }
    await removeTrialCredentialBindings(directory);
    return keyring;
  } catch (cause) {
    throw new TryError(
      "credential_custody_failed",
      "This Oyster could not prepare private model-key storage.",
      "Check the OS keychain and private credential-keyring.json, then restart the Oyster. Existing keys were not replaced.",
      { cause },
    );
  }
}

function startWrangler(
  input: {
    directory: string;
    port: number;
    key: string;
    verbose: boolean;
    signal: AbortSignal;
    onProgress?: (step: string) => void;
    notice?: (message: string) => void;
  },
  keychain: TrialKeychain,
) {
  return (async () => {
    input.signal.throwIfAborted();
    const workerHost = join(input.directory, trialWorkerFile);
    if (!(await exists(workerHost)))
      throw new TryError(
        "worker_missing",
        `The local Oyster worker is not installed in ${input.directory}.`,
        `Run \`${retryCommand(input.directory, input.port)}\` again to refresh the fetched runtime links.`,
      );
    input.onProgress?.("preparing private model-key storage");
    const credentialKeyring = await prepareTryModelKeyCustody(
      input.directory,
      keychain,
      input.notice,
    );
    await mkdir(join(input.directory, ".oyster"), { recursive: true });
    const log = join(input.directory, logFile);
    input.signal.throwIfAborted();
    const logStream = createWriteStream(log);
    const logClosed = Promise.allSettled([finished(logStream)]);
    const url = `http://127.0.0.1:${String(input.port)}`;
    const launchId = correlationKey();
    input.onProgress?.("launching the Worker");
    const child = spawn(process.execPath, [workerHost], {
      cwd: input.directory,
      detached: process.platform !== "win32",
      signal: input.signal,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    captureOutput(child, logStream, input.verbose);
    const startupError = firstWranglerError(child);
    const lifetime = new AbortController();
    const spawnError = new Promise<"spawn-error">((done) => {
      const failed = () => {
        done("spawn-error");
        lifetime.abort();
      };
      child.once("error", failed);
      child.stdin.once("error", failed);
    });
    child.stdin.end(
      JSON.stringify({
        directory: input.directory,
        port: input.port,
        key: input.key,
        launchId,
        credentialKeyring,
      }),
    );
    const exited = new Promise<number | null>((done) => {
      child.on("close", (code) => {
        lifetime.abort();
        done(code);
      });
    });
    let stopping: Promise<PromiseSettledResult<void>[]> | undefined;
    const beginStop = () =>
      (stopping ??= Promise.allSettled([
        (async () => {
          try {
            await stopProcessGroup(child);
            await exited;
          } finally {
            abortListener[Symbol.dispose]();
            logStream.end();
            await awaitCleanup(logClosed);
          }
        })(),
      ]));
    const stop = () => awaitCleanup(beginStop());
    const abortListener = addAbortListener(input.signal, () => {
      void beginStop();
    });
    try {
      input.onProgress?.("waiting for HTTP");
      const readiness = await Promise.race([
        startupError.then((line) => new StartupFailure(line)),
        waitUntilReady(
          url,
          launchId,
          child,
          120_000,
          AbortSignal.any([lifetime.signal, input.signal]),
        ),
        spawnError,
      ]);
      input.signal.throwIfAborted();
      if (readiness === "occupied")
        throw new OccupiedTrialPort(input.port, (port) =>
          retryCommand(input.directory, port),
        );
      if (readiness !== "ready") {
        const diagnostic =
          readiness instanceof StartupFailure
            ? `Oyster could not start: ${readiness.line}`
            : readiness === "spawn-error"
              ? "Oyster could not launch its server process."
              : readiness === "exited"
                ? `Oyster stopped before readiness (${child.signalCode === null ? `exit ${String(child.exitCode)}` : `signal ${child.signalCode}`}).`
                : "Oyster did not answer within 120 seconds.";
        throw new TryError(
          "server_start_failed",
          diagnostic,
          `Read ${log} for the server output.`,
        );
      }
      return { stop, exited };
    } catch (cause) {
      try {
        await stop();
      } catch (cleanup) {
        throw new AggregateError(
          [cause, cleanup],
          `${innermostError(cause).message} Cleanup also failed: ${innermostError(cleanup).message}`,
          { cause: cleanup },
        );
      }
      throw cause;
    }
  })();
}

function openBrowser(url: string, failed: () => void): void {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  let reported = false;
  const reportFailure = () => {
    if (reported) return;
    reported = true;
    failed();
  };
  child.once("error", reportFailure);
  child.once("close", (code) => {
    if (code !== 0) reportFailure();
  });
  child.unref();
}

function isTryCancellation(cause: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted &&
    (cause === signal.reason ||
      (cause instanceof Error && cause.name === "AbortError") ||
      cause instanceof InstallationObservationError)
  );
}

/** What `oyster try` asks of the starter Apps saved on a trial's Oyster. */
export type StarterInstalls = Readonly<{
  desktopState: typeof localDesktopState;
  installed: typeof localStarterInstalled;
  isOlder: typeof savedStarterIsOlder;
  install: typeof installLocalStarter;
}>;
const localStarterInstalls: StarterInstalls = {
  desktopState: localDesktopState,
  installed: localStarterInstalled,
  isOlder: savedStarterIsOlder,
  install: installLocalStarter,
};

/** The real trial effects; `keychain` holds the wrapping keys (the OS keychain by default). */
export const tryEffects = (
  keychain: TrialKeychain = osKeychain,
  starters: StarterInstalls = localStarterInstalls,
): TryEffects => ({
  startServer: (input) => startWrangler(input, keychain),
  installHello: installHelloApp,
  installDesktop: async ({ directory, fresh, ...input }) => {
    process.env.PATH = `${join(directory, "node_modules", ".bin")}${delimiter}${process.env.PATH ?? ""}`;
    // A fresh project has no installation to preserve. Its release can build
    // before HTTP is ready; saved installations still decide before any build.
    if (fresh !== true) {
      await input.beforeInstall?.();
      input.onProgress?.("checking the saved desktop");
      const saved = await starters.desktopState(input);
      if (saved !== "missing" && !(await starters.isOlder(desktopApp, input)))
        return saved;
    }
    await starters.install(desktopApp, input);
    const installed = await starters.desktopState(input);
    return installed === "missing" ? "unavailable" : installed;
  },
  installStarter: async (app, input) => {
    if (
      (await starters.installed({
        ...input,
        installationId: app.installationId,
      })) &&
      !(await starters.isOlder(app, input))
    )
      return "already-installed";
    return starters.install(app, input);
  },
  reportStarters: (input, installing) =>
    reportTrialStarters({ ...input, installing }),
  takeRetries: takeTrialRetries,
  modelSetup: localModelSetup,
  startComputer: startTrialComputer,
  signInLink: startSignInLink,
  open: openBrowser,
  portFree,
});
const realEffects = tryEffects();

export async function tryOyster(
  args: readonly string[],
  effects: TryEffects = realEffects,
  ui: Cli = createTryCli(args),
  callerSignal?: AbortSignal,
): Promise<void> {
  const { values, positionals } = parseTrialArguments(args);
  const started = performance.now();
  const verbose = values.verbose === true;
  const retryPackage = trialRetryPackage(values.package);
  if (values.help === true) {
    process.stdout.write(tryHelp);
    return;
  }
  if (positionals.length > 1) throw new TryError("invalid_arguments", tryUsage);
  ui.welcome("Oyster: your own Apps, running on this machine");
  const port = Number(values.port ?? "8787");
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new TryError(
      "invalid_arguments",
      "--port must be a number from 1 to 65535.",
      `For example: \`${command} --port 8788\`.`,
    );
  let directory = resolve(positionals[0] ?? "my-oyster");
  const retryAtPort = (chosenPort: number) =>
    retryCommand(directory, chosenPort) +
    (values["no-open"] === true ? " --no-open" : "") +
    (verbose ? " --verbose" : "") +
    (retryPackage === undefined ? "" : ` --package ${quote(retryPackage)}`);
  let retry = retryAtPort(port);
  const retryWithLogs = () => retry + (verbose ? "" : " --verbose");
  const cancellation = new AbortController();
  const signal =
    callerSignal === undefined
      ? cancellation.signal
      : AbortSignal.any([cancellation.signal, callerSignal]);
  const interrupt = () => {
    cancellation.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  let acquiredServer:
    Awaited<ReturnType<TryEffects["startServer"]>> | undefined;
  let closeComputer: (() => Promise<void>) | undefined;
  let stopChecks: (() => Promise<void>) | undefined;
  let settledStartup = false;
  let computerReady = false;
  let closeLink: (() => Promise<void>) | undefined;
  try {
    if (
      positionals[0] === undefined &&
      (await exists(join(process.cwd(), ownerKeyFile)))
    ) {
      directory = process.cwd();
      retry = retryAtPort(port);
    }
    signal.throwIfAborted();
    try {
      requireSupportedNode(
        process.versions.node,
        supportedNodeRange(oysterManifest),
      );
    } catch (cause) {
      throw new TryError(
        "unsupported_node",
        cause instanceof Error
          ? cause.message
          : "This Node version is not supported.",
        `Install a current Node from https://nodejs.org, then run \`${retry}\` again.`,
        { cause },
      );
    }
    if (!(await gitAvailable(signal)))
      throw new TryError(
        "git_unavailable",
        "Oyster builds the Hello App from a git commit, so it needs Git.",
        `Install Git from https://git-scm.com, then run \`${retry}\` again.`,
      );
    const task = <T>(
      label: string,
      work: (update: (step: string) => void) => Promise<T>,
    ) =>
      timedTask(ui, label, async (update) => {
        signal.throwIfAborted();
        const result = await work(update);
        signal.throwIfAborted();
        return result;
      });
    const keyPath = join(directory, ownerKeyFile);
    const fresh = !(await exists(keyPath));
    if (fresh) {
      const occupied = (await exists(directory))
        ? (await readdir(directory)).length > 0
        : false;
      if (occupied)
        throw new TryError(
          "project_occupied",
          `${directory} already has files and is not an Oyster made by \`oyster try\`.`,
          `Choose a new directory: \`${command} <directory>\`.`,
        );
    }
    const available = await effects.portFree(port);
    signal.throwIfAborted();
    if (!available) throw new OccupiedTrialPort(port, retryAtPort);
    let key: string;
    if (fresh) {
      const own = await readTrialOwnManifest();
      key = await task(`Creating ${basename(directory)}`, () =>
        scaffold(directory, own, signal),
      );
    } else {
      await prepareTrialPrivateState(directory);
      key = (await readFile(keyPath, "utf8")).trim();
      ui.info(`Restarting the Oyster in ${directory}`);
      await task("Refreshing Oyster project", async () =>
        refreshProject(directory, await readTrialOwnManifest(), signal),
      );
    }
    const url = `http://127.0.0.1:${String(port)}`;
    const resetFrom = await reconcileOrigin(directory, url);
    if (resetFrom !== null)
      ui.info(
        `This project's local data was made for ${resetFrom}, so it was reset for ${url}. Your owner key and Hello source are unchanged; the Apps reinstall below.`,
      );
    const preparation = new AbortController();
    const startupSignal = AbortSignal.any([signal, preparation.signal]);
    const failed = (cause: unknown): never => {
      if (!startupSignal.aborted) preparation.abort(cause);
      // A sibling's cancellation must retain failed cleanup and an admitted
      // installation's observation receipt, even after the first failure.
      if (
        cause instanceof CleanupError ||
        cause instanceof InstallationObservationError
      )
        throw cause;
      throw startupSignal.reason;
    };
    const exited = Promise.withResolvers<number | null>();
    const watchedExit = exited.promise;
    let serverFailure: TryError | undefined;
    const assertRunning = () => {
      signal.throwIfAborted();
      if (serverFailure !== undefined) throw serverFailure;
    };
    const setupTask = <T>(label: string, work: () => Promise<T>) => {
      assertRunning();
      return task(label, async () => {
        const result = await work();
        assertRunning();
        return result;
      });
    };
    const packageStoreDirectory = join(directory, ".oyster", "package-store");
    const unchecked = new Map<string, Set<string>>();
    const checkWarning = ({ app, reason }: { app: string; reason: string }) => {
      const apps = unchecked.get(reason) ?? new Set<string>();
      apps.add(app);
      unchecked.set(reason, apps);
    };
    const reportUnchecked = () => {
      for (const [reason, apps] of unchecked)
        ui.warn(
          `Couldn't check for newer Apps (${[...apps].join(", ")}): ${reason}; keeping the saved ones.`,
          "Run it again once you are online to check.",
        );
      unchecked.clear();
    };
    const notices: string[] = [];
    // An unproven screen check is said once, in plain words; never as a pass.
    const screenWarnings: string[] = [];
    // Hello and Tourtois are enabled before their screen check: a first run
    // never waits for the browser download. Each check finishes in the
    // background and an unproven screen is said once, whenever that happens.
    const checksAbort = new AbortController();
    const backgroundChecks = new BackgroundUiChecks({
      url,
      key,
      signal: AbortSignal.any([signal, checksAbort.signal]),
      report: (installationId, problem) => {
        const message = `${installationId === "hello" ? "Hello" : "Tourtois"} is installed, but ${problem}.`;
        if (!settledStartup) screenWarnings.push(message);
        else if (!checksAbort.signal.aborted) ui.warn(message, screenHint);
      },
    });
    stopChecks = async () => {
      checksAbort.abort();
      await backgroundChecks.done();
    };
    const firstRunCheck =
      (installationId: "hello" | "tourtois") =>
      (outcome: UiBootCheckOutcome) => {
        backgroundChecks.settle(installationId, outcome);
      };
    const screenCheck =
      (app: string, report: (message: string) => void) =>
      (outcome: UiBootCheckOutcome) => {
        const problem = uiCheckProblem(outcome);
        if (problem !== null) report(`${app} is installed, but ${problem}.`);
      };
    const screenHint =
      "Open the App to see it working; Oyster checks its screen again when you install a new version.";
    const reportDesktop = async (state: "installing" | "failed" | null) => {
      try {
        await effects.reportStarters(
          { url, key, signal: startupSignal },
          state === null
            ? []
            : [
                {
                  installationId: desktopApp.installationId,
                  displayName: desktopApp.displayName,
                  appId: desktopApp.appId,
                  state,
                },
              ],
        );
      } catch (cause) {
        startupSignal.throwIfAborted();
        reportCatchFailure("desktop.installation.report", cause);
        ui.warn(
          "Desktop setup progress is unavailable.",
          "Installation continues; reopen Oyster when it finishes.",
        );
      }
    };
    const serverPromise = task("Starting Oyster", async (update) => {
      const resource = await effects.startServer({
        directory,
        port,
        key,
        verbose,
        signal: startupSignal,
        onProgress: update,
        notice: (message) => notices.push(message),
      });
      acquiredServer = resource;
      void resource.exited.then((code) => {
        serverFailure = new TryError(
          "server_exited",
          "Oyster stopped unexpectedly during setup.",
          `Read ${join(directory, logFile)}, then run \`${retryWithLogs()}\`.`,
          { cause: { exitCode: code } },
        );
        exited.resolve(code);
        preparation.abort(serverFailure);
      });
      await reportDesktop("installing");
      return resource;
    }).catch((cause: unknown) => {
      if (
        isTryCancellation(cause, startupSignal) ||
        cause instanceof CleanupError
      )
        return failed(cause);
      if (cause instanceof OccupiedTrialPort)
        return failed(new OccupiedTrialPort(port, retryAtPort));
      return failed(
        new TryError(
          "server_start_failed",
          cause instanceof TryError
            ? cause.title
            : innermostError(cause).message,
          `Read ${join(directory, logFile)}, then run \`${retryWithLogs()}\`.`,
          { cause },
        ),
      );
    });
    const beforeInstall = async () => {
      await serverPromise;
      startupSignal.throwIfAborted();
    };
    const input = {
      directory,
      packageStoreDirectory,
      url,
      key,
      signal: startupSignal,
      beforeInstall,
      warn: checkWarning,
    };
    const helloPromise = task("Installing Hello", async (update) => {
      const status = await effects.installHello({
        ...input,
        onProgress: update,
        firstRunUiCheck: true,
        onUiCheck: firstRunCheck("hello"),
      });
      if (status < 200 || status >= 300)
        throw new TryError(
          "hello_install_failed",
          `Hello App installation returned HTTP ${String(status)}.`,
        );
      backgroundChecks.resume("hello");
    }).catch((cause: unknown) => {
      if (startupSignal.aborted || cause instanceof CleanupError)
        return failed(cause);
      return failed(
        new TryError(
          "hello_install_failed",
          innermostError(cause).message,
          `Keep your Hello source. Run \`${retryWithLogs()}\` and report the install error if it repeats.`,
          { cause },
        ),
      );
    });
    const desktopPromise = task("Installing Tourtois", async (update) => {
      const state = await effects.installDesktop({
        ...input,
        fresh: fresh || resetFrom !== null,
        onProgress: update,
        firstRunUiCheck: true,
        onUiCheck: firstRunCheck("tourtois"),
      });
      if (state === "ready") backgroundChecks.resume("tourtois");
      return state;
    })
      .catch((cause: unknown) => {
        if (startupSignal.aborted || cause instanceof CleanupError)
          return failed(cause);
        const failure = new DesktopSetupError(cause);
        ui.warn(
          `Tourtois, the desktop, could not be built (${innermostError(failure).message}). Oyster is available for recovery; the desktop is not ready.`,
          isNetworkFailure(innermostError(failure))
            ? `Check your connection, stop this trial with Ctrl-C, then run \`${retry}\` to retry the desktop.`
            : `Stop this trial with Ctrl-C, then run \`${retryWithLogs()}\` and report the desktop build error.`,
        );
        return "failed" as const;
      })
      .then(async (status) => {
        await serverPromise;
        await reportDesktop(status === "failed" ? "failed" : null);
        return status;
      });
    const computerPromise = task(
      "Starting the local Computer",
      async (update) => {
        try {
          update("warming the runtime");
          const computer = await effects.startComputer({
            directory,
            url,
            key,
            signal: startupSignal,
            beforeAttach: async (attachmentSignal) => {
              // Attachment reads installed App declarations. Warm the process
              // early, but withhold credentials until migration has settled.
              update("waiting for Hello and Tourtois");
              await Promise.all([serverPromise, helloPromise, desktopPromise]);
              attachmentSignal.throwIfAborted();
              startupSignal.throwIfAborted();
              update("attaching to the installed Apps");
            },
          });
          closeComputer = () => computer.stop();
          computerReady = true;
        } catch (cause) {
          if (startupSignal.aborted || cause instanceof CleanupError)
            return failed(cause);
          ui.warn(
            `The Computer runtime is unavailable (${innermostError(cause).message}).`,
            "Files remain available. Fix the runtime and restart oyster try to run commands.",
          );
        }
      },
    );
    // Every preparation owns scratch files or a child. Join all cleanup before
    // reporting a fatal failure or offering sign-in, even when a sibling fails.
    const settled = await Promise.allSettled([
      serverPromise,
      helloPromise,
      desktopPromise,
      computerPromise,
    ]);
    for (const result of settled)
      if (result.status === "rejected" && result.reason instanceof CleanupError)
        throw result.reason;
    for (const result of settled)
      if (
        signal.aborted &&
        result.status === "rejected" &&
        result.reason instanceof InstallationObservationError
      )
        throw result.reason;
    signal.throwIfAborted();
    for (const result of settled)
      if (result.status === "rejected") throw result.reason;
    assertRunning();
    for (const notice of notices)
      ui.warn(
        notice,
        "Keep those private files to yourself when sharing the project.",
      );
    for (const warning of screenWarnings) ui.warn(warning, screenHint);
    settledStartup = true;
    const desktop = await desktopPromise;
    const desktopReady = desktop === "ready";
    const accessUrl = new URL("/api/installations/tourtois/grants", url).href;
    if (desktop !== "ready" && desktop !== "failed")
      ui.warn(
        desktop === "approval-required"
          ? "Tourtois needs Shell approval."
          : desktop === "disabled"
            ? "Tourtois is disabled."
            : desktop === "deleted"
              ? "Tourtois was removed."
              : "Tourtois is unavailable; its shell entry did not become ready.",
        desktop === "deleted"
          ? `Sign in at ${url}/login, then open your Hello App at ${url}/apps/hello/. The desktop was not reinstalled.`
          : `Sign in, then review App access at ${accessUrl}. Your saved installation and approvals were not changed.`,
      );
    const link = await setupTask(
      desktopReady ? "Preparing desktop sign-in" : "Preparing recovery sign-in",
      async () => {
        const made = await effects.signInLink({ oysterUrl: url, key, signal });
        closeLink = made.close;
        signal.throwIfAborted();
        if (values["no-open"] !== true && process.stdout.isTTY)
          effects.open(made.url, () => {
            if (signal.aborted) return;
            ui.warn(
              "The browser did not open.",
              "Use the sign-in link printed here to open Oyster.",
            );
          });
        return made;
      },
    ).catch((cause: unknown) => {
      if (signal.aborted || cause instanceof CleanupError) throw cause;
      assertRunning();
      throw new TryError(
        "sign_in_failed",
        innermostError(cause).message,
        `Sign-in could not be prepared. Run \`${retryWithLogs()}\` again; your saved project is unchanged.`,
        { cause },
      );
    });
    assertRunning();
    ui.note(
      desktopReady ? "Oyster is running" : "Oyster needs desktop repair",
      [
        `Ready in ${((performance.now() - started) / 1000).toFixed(1)} s`,
        `Open (works once):  ${link.url}`,
        `Oyster:             ${url}`,
        `Owner key saved in: ${keyPath}`,
        `Hello App source:   ${join(directory, "hello-app")}`,
        `Sign in later by pasting that key at ${url}/login.`,
        "Press Ctrl-C to stop.",
      ],
    );
    // Agents answer with a model; say up front, once, what to do when none is.
    if ((await effects.modelSetup({ url, key, signal })) === "missing")
      ui.warn(
        "No model is connected yet, so Agents can't answer.",
        `Open Oyster, choose System Settings, then Vault, and add a model key. Guide: ${modelKeyGuideUrl}`,
      );
    // The rest of the starter Apps build here, two at a time, while the desktop
    // is already usable. Each reports one line; a failure never stops the rest.
    const starters = trialStarterOrder.map((id) => {
      const app = standaloneAppSet.find((item) => item.installationId === id);
      if (app === undefined)
        throw new TryError("starter_unavailable", `${id} is not a starter App`);
      return app;
    });
    const trialAbort = new AbortController();
    const trialSignal = AbortSignal.any([signal, trialAbort.signal]);
    void watchedExit.then(() => {
      checksAbort.abort();
      trialAbort.abort();
    });
    const stopped = () => trialSignal.aborted;
    // What the desktop shows for each starter App that is not ready yet.
    const pending = new Map<string, InstallingApp>();
    const trial = {
      url,
      key,
      packageStoreDirectory,
      signal: trialSignal,
      warn: checkWarning,
    };
    let publishing = Promise.resolve();
    const publish = () => {
      const installing = [...pending.values()];
      // Concurrent builds still publish their state transitions in order.
      publishing = publishing
        .then(() => effects.reportStarters(trial, installing))
        .then(undefined, (cause: unknown) => {
          if (!stopped())
            ui.warn(
              `The desktop could not be told which Apps are installing (${innermostError(cause).message}).`,
              "Installs continue; the desktop will not show their progress.",
            );
        });
      return publishing;
    };
    const failureReason = (cause: unknown) => {
      const failure = innermostError(cause);
      return {
        code: isNetworkFailure(failure)
          ? ("network" as const)
          : ("build_failed" as const),
        message: failure.message.slice(0, 200) || "The build failed.",
      };
    };
    const installOne = async (app: StarterApp) => {
      const name = app.installationId;
      pending.set(name, {
        installationId: name,
        displayName: app.displayName,
        appId: app.appId,
        state: "installing",
      });
      await publish();
      const settled = await effects
        .installStarter(app, {
          ...trial,
          onUiCheck: screenCheck(name, (message) => {
            if (!stopped()) ui.warn(message, screenHint);
          }),
        })
        .then(
          (result) => ({ kind: "done" as const, result }),
          (cause: unknown) => ({ kind: "failed" as const, cause }),
        );
      if (stopped()) return;
      if (settled.kind === "failed") {
        pending.set(name, {
          installationId: name,
          displayName: app.displayName,
          appId: app.appId,
          state: "failed",
          reason: failureReason(settled.cause),
        });
        ui.warn(
          `${name} couldn't be installed: ${innermostError(settled.cause).message}`,
          `Retry it from the desktop, or run \`${retry}\` again.`,
        );
      } else if (app.trial === "needs-runtime" && !computerReady) {
        pending.set(name, {
          installationId: name,
          displayName: app.displayName,
          appId: app.appId,
          state: "needs-runtime",
        });
        ui.info(`${name} installed: needs a Computer runtime (see ${name})`);
      } else {
        pending.delete(name);
        ui.info(
          settled.result === "already-installed"
            ? `${name} already installed`
            : settled.result === "waiting"
              ? `${name} has an update that asks for more access; open Oyster to review it`
              : `${name} ready`,
        );
      }
      await publish();
    };
    const background = desktopReady
      ? (async () => {
          ui.info(
            `Getting ${String(starters.length)} more Apps ready in the background.`,
          );
          // Every starter shows as getting ready from the start, so the
          // launcher does not grow tile by tile.
          for (const app of starters)
            pending.set(app.installationId, {
              installationId: app.installationId,
              displayName: app.displayName,
              appId: app.appId,
              state: "installing",
            });
          await publish();
          let next = 0;
          const installNext = async () => {
            while (!stopped()) {
              const app = starters[next++];
              if (app === undefined) return;
              await installOne(app);
            }
          };
          const installs = await Promise.allSettled([
            installNext(),
            installNext(),
          ]);
          for (const result of installs)
            if (result.status === "rejected") throw result.reason;
          reportUnchecked();
          // Then answer the desktop's retry asks until the trial stops.
          while (!stopped()) {
            const waited = await sleep(retryPollMs, undefined, {
              signal: trialSignal,
            }).then(
              () => true,
              () => false,
            );
            if (!waited) return;
            const asked = await effects.takeRetries(trial).then(
              (ids) => ids,
              (): readonly string[] => [],
            );
            for (const id of asked) {
              const app = starters.find((item) => item.installationId === id);
              if (app !== undefined && !stopped()) await installOne(app);
            }
          }
        })()
      : Promise.resolve().then(reportUnchecked);
    let stopListener: ReturnType<typeof addAbortListener> | undefined;
    try {
      const requested = new Promise<void>((done) => {
        stopListener = addAbortListener(signal, () => {
          done();
        });
      });
      const outcome = await Promise.race([
        requested.then(() => "interrupted" as const),
        watchedExit.then(() => "exited" as const),
      ]);
      if (outcome === "exited")
        throw new TryError(
          "server_exited",
          "Oyster stopped unexpectedly.",
          `Read ${join(directory, logFile)}, then run \`${retry}\` again.`,
        );
    } finally {
      stopListener?.[Symbol.dispose]();
      trialAbort.abort();
      await background;
    }
  } catch (cause) {
    if (!isTryCancellation(cause, signal)) {
      if (cause instanceof CleanupError) throw cause;
      throw TryError.from(
        cause,
        `Run \`${retryWithLogs()}\` again after fixing the reported cause.`,
      );
    }
    if (cause instanceof InstallationObservationError) ui.info(cause.message);
  } finally {
    try {
      const cleanup = async () => {
        const computerStopped = await Promise.allSettled([
          Promise.resolve().then(() => closeComputer?.()),
          // A pending first-run screen check ends with the server it asks.
          Promise.resolve().then(() => stopChecks?.()),
        ]);
        const outcomes = [
          ...computerStopped,
          ...(await Promise.allSettled([
            Promise.resolve().then(() => closeLink?.()),
            Promise.resolve().then(() => acquiredServer?.stop()),
          ])),
        ];
        const failures: unknown[] = [];
        for (const result of outcomes)
          if (result.status === "rejected") failures.push(result.reason);
        if (failures.length > 0)
          throw new TryError(
            "cleanup_failed",
            "Oyster cleanup did not complete.",
            `Check ${join(directory, logFile)} and the local listener before running \`${retry}\` again.`,
            {
              cause: new AggregateError(
                failures,
                "Oyster cleanup failed: " +
                  failures.map(failureReason).join("; "),
              ),
            },
          );
      };
      if (acquiredServer !== undefined || closeLink !== undefined)
        await timedTask(ui, "Stopping Oyster", cleanup);
      else await cleanup();
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
  ui.outro(`Stopped. Restart with ${retry}`);
}

/** Whether `git` is available; Hello App packing reads its commit. */
async function gitAvailable(signal: AbortSignal): Promise<boolean> {
  try {
    await runGit(["--version"], process.cwd(), signal, process.env);
    return true;
  } catch (cause) {
    if (cause instanceof CleanupError) throw cause;
    signal.throwIfAborted();
    return false;
  }
}
