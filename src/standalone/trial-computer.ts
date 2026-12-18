import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Option, Schema } from "effect";

const readRuntimeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ kind: Schema.Literals(["online", "no_runtime"]) }),
  ),
);

class TrialComputerUnavailable extends Error {
  readonly code = "no_runtime";
  constructor(cause: unknown) {
    super(
      "The Truffle local runtime could not start. Check its installation and local sandbox, then restart oyster try.",
      { cause },
    );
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
      join(input.directory, "node_modules", ".bin", "fungi-local-computer"),
    ["attach"],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const online = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<undefined>();
  const unavailable = (cause: unknown) => {
    online.reject(new TrialComputerUnavailable(cause));
  };
  child.once("error", unavailable);
  child.once("close", (code, signal) => {
    unavailable({ exitCode: code, signal });
    closed.resolve(undefined);
  });
  child.stdin.on("error", unavailable);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const status = readRuntimeStatus(line);
    if (Option.isSome(status) && status.value.kind === "online")
      online.resolve(undefined);
    else unavailable({ code: "invalid_runtime_status" });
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
