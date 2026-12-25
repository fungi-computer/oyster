import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Option, Schema } from "effect";
import { trialRuntimeDirectory } from "./try-custody.js";

const runtimeReason = Schema.Literals([
  "node",
  "sandbox-install",
  "sandbox-platform",
  "sandbox-folder",
  "sandbox-start",
  "attachment",
  "runtime",
]);
const readRuntimeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("online") }),
      Schema.Struct({
        kind: Schema.Literal("no_runtime"),
        reason: runtimeReason,
        detail: Schema.optional(Schema.String),
      }),
    ]),
  ),
);
const runtimeMessages = {
  node: "The Computer needs Node 22.13 or newer. Install Node from https://nodejs.org or set FUNGI_NODE to its path, then restart oyster try.",
  "sandbox-install":
    "The Computer sandbox is not installed correctly. Reinstall Oyster outside the project, then restart oyster try.",
  "sandbox-platform":
    "This platform cannot run the Computer sandbox. Use a supported Linux or macOS machine.",
  "sandbox-folder":
    "The Computer sandbox cannot use this project folder. Choose a writable project folder, then restart oyster try.",
  "sandbox-start":
    "The Computer sandbox was refused by this machine. Check local sandbox permissions, then restart oyster try.",
  attachment:
    "Oyster refused the Computer attachment. Check that the local Oyster server is still running, then restart oyster try.",
  runtime:
    "The Truffle local runtime could not start. Check its installation and local sandbox, then restart oyster try.",
} satisfies Record<typeof runtimeReason.Type, string>;

/** The sandbox owner words the cause and its fix; Oyster only frames it. */
function unavailableMessage(
  reason: typeof runtimeReason.Type,
  directory: string,
  detail: string | undefined,
) {
  if (detail === undefined) return runtimeMessages[reason];
  if (reason !== "sandbox-start")
    return `${runtimeMessages[reason]} Cause: ${detail}`;
  return `The Computer sandbox was refused by this machine. Fix the cause, then restart oyster try. The exact error is in ${join(directory, ".oyster", "computer.log")}. Cause: ${detail}`;
}

class TrialComputerUnavailable extends Error {
  readonly code = "no_runtime";
  constructor(
    cause: unknown,
    directory: string,
    reason: typeof runtimeReason.Type = "runtime",
    detail?: string,
  ) {
    super(unavailableMessage(reason, directory, detail), { cause });
    this.name = "TrialComputerUnavailable";
  }
}

/** Local owns attachment and sandboxing; Oyster owns the CLI child's lifetime. */
export async function startTrialComputer(input: {
  directory: string;
  url: string;
  key: string;
  signal: AbortSignal;
  /** Warm the process now; attach only after the App catalog is migrated. */
  beforeAttach?: (signal: AbortSignal) => Promise<void>;
}): Promise<{ stop(): Promise<void> }> {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([input.signal, lifetime.signal]);
  const folder = join(input.directory, "computer");
  await mkdir(folder, { recursive: true });
  signal.throwIfAborted();
  const child = spawn(
    process.env.FUNGI_LOCAL_COMPUTER ??
      join(
        trialRuntimeDirectory(input.directory),
        "node_modules",
        ".bin",
        "fungi-local-computer",
      ),
    ["attach"],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const online = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<undefined>();
  const unavailable = (
    cause: unknown,
    reason?: typeof runtimeReason.Type,
    detail?: string,
  ) => {
    online.reject(
      new TrialComputerUnavailable(cause, input.directory, reason, detail),
    );
  };
  child.once("error", (cause) => {
    unavailable(cause);
  });
  child.once("close", (code, signal) => {
    unavailable({ exitCode: code, signal });
    closed.resolve(undefined);
  });
  child.stdin.on("error", (cause) => {
    unavailable(cause);
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const status = readRuntimeStatus(line);
    if (Option.isNone(status)) unavailable({ code: "invalid_runtime_status" });
    else if (status.value.kind === "online") online.resolve(undefined);
    else
      unavailable(
        { code: "no_runtime", reason: status.value.reason },
        status.value.reason,
        status.value.detail,
      );
  });
  const abort = () => {
    child.kill("SIGTERM");
    online.reject(signal.reason);
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = async () => {
    signal.removeEventListener("abort", abort);
    lifetime.abort(new DOMException("Computer stopped", "AbortError"));
    child.kill("SIGTERM");
    await closed.promise;
    lines.close();
  };
  try {
    // Both outcomes remain observed if the child dies or cancellation wins
    // while the host is still preparing its catalog.
    const attaching = Promise.resolve().then(async () => {
      await input.beforeAttach?.(signal);
      signal.throwIfAborted();
      child.stdin.end(
        JSON.stringify({
          endpoint: new URL("/mcp", input.url).href,
          computer: "workspace",
          computerId: "workspace",
          folderPath: folder,
          credentialPath: join(input.directory, ".oyster", "computer.json"),
          ownerKey: input.key,
        }),
      );
      timer = setTimeout(() => {
        unavailable(
          new DOMException("Computer readiness timed out", "TimeoutError"),
        );
      }, 30_000);
      await online.promise;
    });
    await Promise.race([attaching, online.promise]);
    signal.throwIfAborted();
    return { stop };
  } catch (cause) {
    await stop();
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}
