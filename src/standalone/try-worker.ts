// Private child of `oyster try`: credentials arrive over stdin, never argv.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { fileURLToPath, URL } from "node:url";
import { unstable_DevEnv, type unstable_startWorker } from "wrangler";
import * as z from "zod";
import {
  trialStateDirectory,
  trialWorkerConfigurationFile,
} from "./try-custody.js";
import type { CredentialKeyring } from "@fungi.computer/veil/credential-store";

const inputSchema = z.strictObject({
  directory: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  key: z.string().min(1),
  launchId: z.uuid(),
  credentialKeyring: z.strictObject({
    activeKeyId: z.string().min(1),
    keys: z.record(z.string(), z.string()),
  }),
});

const prebuiltWorker = fileURLToPath(
  new URL("../../dist/standalone/prebuilt/worker.js", import.meta.url),
);

/** A damaged installation must name the missing artifact without exposing custody. */
class TrialWorkerBundleError extends Error {
  readonly code: "worker_bundle_missing" | "worker_bundle_unreadable";

  constructor(cause: unknown) {
    const missing =
      cause instanceof Error && "code" in cause && cause.code === "ENOENT";
    super(
      missing
        ? "The installed Oyster Worker bundle is missing. Reinstall @fungi.computer/oyster and try again."
        : "The installed Oyster Worker bundle cannot be read. Check the package file permissions and reinstall @fungi.computer/oyster.",
      { cause },
    );
    this.name = "TrialWorkerBundleError";
    this.code = missing ? "worker_bundle_missing" : "worker_bundle_unreadable";
  }
}

/** Another program took a port the trial needs before the Worker could use it. */
export class TrialWorkerPortError extends Error {
  readonly code = "worker_port_in_use";

  constructor(event: TrialStartFailure, port: number) {
    super(
      event.source === "ProxyController"
        ? `Port ${String(port)} on 127.0.0.1 is already in use. Stop the program that uses it, or choose another port with --port.`
        : "Another program took a local port that Oyster needs while it was starting. Run the command again.",
      { cause: event.cause },
    );
    this.name = "TrialWorkerPortError";
  }
}

/** Wrangler owns the local Worker; the trial owns its credentials and lifetime. */
export function trialWorkerConfiguration(input: {
  directory: string;
  port: number;
  key: string;
  launchId: string;
  credentialKeyring: CredentialKeyring;
}): Parameters<typeof unstable_startWorker>[0] {
  const { activeKeyId, keys } = input.credentialKeyring;
  const activeKey = keys[activeKeyId];
  if (activeKey === undefined) throw new Error("Missing active wrapping key");
  const previous = Object.fromEntries(
    Object.entries(keys).filter(([id]) => id !== activeKeyId),
  );
  return {
    config: trialWorkerConfigurationFile(input.directory),
    entrypoint: prebuiltWorker,
    build: { bundle: false, minify: false },
    sendMetrics: false,
    bindings: {
      OYSTER_TRIAL_LAUNCH_ID: { type: "plain_text", value: input.launchId },
      OYSTER_OWNER_KEY: { type: "secret_text", value: input.key },
      OYSTER_CREDENTIAL_KEY: { type: "secret_text", value: activeKey },
      OYSTER_CREDENTIAL_KEY_ID: { type: "plain_text", value: activeKeyId },
      OYSTER_CREDENTIAL_PREVIOUS_KEYS: {
        type: "secret_text",
        value: JSON.stringify(previous),
      },
      OYSTER_ORIGIN: {
        type: "plain_text",
        value: `http://127.0.0.1:${String(input.port)}`,
      },
      OYSTER_COMPUTER_BACKEND: { type: "plain_text", value: "local" },
    },
    dev: {
      remote: false,
      persist: trialStateDirectory(input.directory),
      server: { hostname: "127.0.0.1", port: input.port },
      inspector: false,
      enableContainers: false,
    },
  };
}

export type TrialWorker = Awaited<ReturnType<typeof unstable_startWorker>>;
export type TrialStartFailure = Extract<
  Parameters<unstable_DevEnv["dispatch"]>[0],
  { type: "error" }
>;

/**
 * Wrangler reports a failed start only as an `error` event. Its `ready` promise
 * can then stay pending forever, and so can `dispose()`, which waits for it.
 * This owner settles `loaded` from those events instead.
 */
class TrialDevEnv extends unstable_DevEnv {
  readonly #loaded = Promise.withResolvers<undefined>();
  readonly #port: number;
  #reported: TrialStartFailure | undefined;

  constructor(port: number) {
    super();
    this.#port = port;
    // The proxy can be ready while the Worker behind it failed to start.
    this.once("reloadComplete", () => {
      this.#loaded.resolve(undefined);
    });
    // Wrangler emits only the errors that stop a start, without their codes.
    for (const stopped of ["error", "buildFailed"])
      this.on(stopped, () => {
        this.#loaded.reject(this.#failure());
      });
  }

  override dispatch(event: Parameters<unstable_DevEnv["dispatch"]>[0]) {
    if (event.type === "error") this.#reported = event;
    super.dispatch(event);
  }

  async start(
    configuration: ReturnType<typeof trialWorkerConfiguration>,
  ): Promise<TrialWorker> {
    const ready = async () => {
      const worker = await this.startWorker(configuration);
      await worker.ready;
      return worker;
    };
    try {
      const [worker] = await Promise.all([ready(), this.#loaded.promise]);
      return worker;
    } catch (cause) {
      // Teardown repeats a failed start's own error; the first cause is the report.
      await Promise.allSettled([this.teardown()]);
      throw cause;
    }
  }

  #failure() {
    const event = this.#reported;
    if (event === undefined)
      return new Error("The local Worker runtime failed to start.");
    const { cause } = event;
    return "code" in cause && cause.code === "ERR_ADDRESS_IN_USE"
      ? new TrialWorkerPortError(event, this.#port)
      : new Error("The local Worker runtime failed to start.", { cause });
  }
}

/** Start the trial's Worker, or fail with the cause that stopped it. */
export function startTrialWorker(
  input: Parameters<typeof trialWorkerConfiguration>[0],
  overrides: Pick<
    ReturnType<typeof trialWorkerConfiguration>,
    "entrypoint"
  > = {},
): Promise<TrialWorker> {
  return new TrialDevEnv(input.port).start({
    ...trialWorkerConfiguration(input),
    ...overrides,
  });
}

async function main() {
  const stopped = Promise.withResolvers<undefined>();
  const stop = () => {
    stopped.resolve(undefined);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    process.stdin.setEncoding("utf8");
    let text = "";
    for await (const chunk of process.stdin) {
      text += String(chunk);
      if (text.length > 64 * 1024) throw new Error("Trial input too large");
    }
    try {
      await access(prebuiltWorker, constants.R_OK);
    } catch (cause) {
      throw new TrialWorkerBundleError(cause);
    }
    const worker = await startTrialWorker(inputSchema.parse(JSON.parse(text)));
    try {
      await stopped.promise;
    } finally {
      await worker.dispose();
    }
  } finally {
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
  }
}

if (import.meta.main) {
  main().catch((cause: unknown) => {
    // A provider or configuration error can contain credentials.
    process.stderr.write(
      cause instanceof TrialWorkerBundleError ||
        cause instanceof TrialWorkerPortError
        ? `[ERROR] ${cause.code}: ${cause.message}\n`
        : "[ERROR] The local Oyster worker could not start.\n",
    );
    process.exitCode = cause instanceof z.ZodError ? 2 : 1;
  });
}
