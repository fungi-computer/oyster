import { trialPathExists } from "./try-custody.js";
import { TryError, failureReason, systemFailureCode } from "./try-error.js";
import { spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, readFile, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import npa from "npm-package-arg";
import ssri from "ssri";
import * as z from "zod";
import { awaitCleanup, stopProcessGroup } from "../build/process-group.js";

/** The native option vocabulary for both handoff and startup. */
const trialArgumentOptions = {
  port: { type: "string" },
  "no-open": { type: "boolean" },
  verbose: { type: "boolean" },
  package: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

/** One native parser boundary keeps handoff and startup errors consistent. */
export function parseTrialArguments(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: trialArgumentOptions,
      allowPositionals: true,
      strict: true,
      tokens: true,
    });
  } catch (cause) {
    throw new TryError(
      "invalid_arguments",
      failureReason(cause),
      "Run `npx @fungi.computer/oyster try --help` for the supported options.",
      { cause },
    );
  }
}

const oysterPackage = "@fungi.computer/oyster";
const retryPackageEnvironment = "OYSTER_TRY_RETRY_PACKAGE";
const ownPackageSchema = z.object({
  name: z.literal(oysterPackage),
  version: z.string().min(1),
});
const lockSchema = z.object({
  packages: z.record(
    z.string(),
    z.object({
      integrity: z.string().optional(),
      link: z.boolean().optional(),
    }),
  ),
});

export type TrialPackageResult =
  | { kind: "current"; provenance: "running" | "tarball-integrity" }
  | {
      kind: "handed-off";
      exitCode: number;
      reason:
        "different-artifact" | "unproved-artifact" | "project-owned-runtime";
    };

export type TrialPackageInput = Readonly<{
  /** The current Oyster package root, not its dist/standalone directory. */
  packageDirectory: string;
  signal?: AbortSignal;
}>;

/** Retry text retains an explicit artifact while the handed-off child runs it. */
export function trialRetryPackage(
  explicit: string | undefined,
): string | undefined {
  return explicit ?? process.env[retryPackageEnvironment];
}

async function jsonMetadata<T extends z.ZodType>(
  path: string,
  schema: T,
): Promise<z.output<T> | undefined> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch (cause) {
    if (
      cause instanceof SyntaxError ||
      systemFailureCode(cause) === "ENOENT" ||
      systemFailureCode(cause) === "ENOTDIR"
    )
      return undefined;
    throw new TryError(
      "package_metadata_failed",
      `Oyster could not read package metadata (${systemFailureCode(cause) ?? "read error"}).`,
      "",
      { cause },
    );
  }
}

/** Only npm's installed artifact hash establishes a local tarball match. */
async function matchesInstalledTarball(
  archive: string,
  packageDirectory: string,
  signal: AbortSignal | undefined,
): Promise<"match" | "different" | "unproved"> {
  const installed = await realpath(packageDirectory);
  const bootstrap = resolve(installed, "../../..");
  const expectedPackage = await realpath(
    join(bootstrap, "node_modules", oysterPackage),
  ).catch((cause: unknown) => {
    if (
      systemFailureCode(cause) === "ENOENT" ||
      systemFailureCode(cause) === "ENOTDIR"
    )
      return undefined;
    throw cause;
  });
  // Source, global and pnpm layouts may have no npm root lock. That is absence
  // of provenance, never an assertion that another artifact is equivalent.
  if (expectedPackage !== installed) return "unproved";
  const parsed = lockSchema.safeParse(
    await jsonMetadata(join(bootstrap, "package-lock.json"), lockSchema),
  );
  const metadata = parsed.success
    ? parsed.data.packages[`node_modules/${oysterPackage}`]
    : undefined;
  if (metadata?.link === true || metadata?.integrity === undefined)
    return "unproved";
  const stream = createReadStream(archive, { signal });
  try {
    await ssri.checkStream(stream, metadata.integrity);
    signal?.throwIfAborted();
    return "match";
  } catch (cause) {
    signal?.throwIfAborted();
    if (
      systemFailureCode(cause) === "EINTEGRITY" ||
      systemFailureCode(cause) === "ENOENT"
    )
      return "different";
    throw new TryError(
      "package_integrity_failed",
      `Oyster could not verify the requested tarball (${systemFailureCode(cause) ?? "read error"}).`,
      "",
      { cause },
    );
  } finally {
    stream.destroy();
  }
}

function within(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return (
    fromRoot === "" ||
    (!isAbsolute(fromRoot) &&
      fromRoot !== ".." &&
      !fromRoot.startsWith(`..${sep}`))
  );
}

/** Native npm owns selection and cache population; this module owns lifetime. */
async function executeRequestedTrial(
  spec: string,
  retrySpec: string,
  args: readonly string[],
  directory: string,
  signal: AbortSignal | undefined,
): Promise<number> {
  signal?.throwIfAborted();
  const parent = dirname(directory);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const npmArguments = [
    "exec",
    "--yes",
    "--no-audit",
    "--no-fund",
    "--install-links",
    `--package=${spec}`,
    "--",
    "oyster",
    "try",
    ...args,
  ];
  // npx supplies npm's JS launcher. Using Node also avoids shell interpretation
  // of a requested path on Windows; a pnpm launcher is not an npm launcher.
  const npmLauncher = process.env.npm_execpath;
  const hasNpmLauncher =
    npmLauncher !== undefined && basename(npmLauncher) === "npm-cli.js";
  if (process.platform === "win32" && !hasNpmLauncher)
    throw new TryError(
      "package_launch_failed",
      "This invocation cannot launch npm. Start the selected Oyster package with npx.",
    );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [retryPackageEnvironment]: retrySpec,
  };
  const child = spawn(
    hasNpmLauncher ? process.execPath : "npm",
    hasNpmLauncher ? [npmLauncher, ...npmArguments] : npmArguments,
    {
      cwd: parent,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
    },
  );
  let stopping: Promise<PromiseSettledResult<void>[]> | undefined;
  const beginStop = () =>
    (stopping ??= Promise.allSettled([stopProcessGroup(child)]));
  const interrupt = () => {
    void beginStop();
  };
  const closed = new Promise<number>((done, fail) => {
    let launchError: unknown;
    child.once("error", (cause) => {
      launchError = cause;
    });
    child.once("close", (code, childSignal) => {
      if (launchError !== undefined)
        fail(
          new TryError(
            "package_launch_failed",
            `npm could not launch the selected Oyster (${systemFailureCode(launchError) ?? "launch error"}).`,
            "",
            { cause: launchError },
          ),
        );
      else
        done(
          code ??
            (childSignal === "SIGINT"
              ? 130
              : childSignal === "SIGTERM"
                ? 143
                : 1),
        );
    });
  });
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const aborted =
    signal === undefined ? undefined : addAbortListener(signal, interrupt);
  if (signal?.aborted) interrupt();
  try {
    return await closed;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    aborted?.[Symbol.dispose]();
    await awaitCleanup(beginStop());
  }
}

/**
 * Call once at the real `oyster try` dispatch, before tryOyster changes the
 * project. The common packed bootstrap stays in this process only when npm's
 * installed integrity proves it is the requested tarball. Otherwise npm runs
 * that artifact once, from outside the trial's own node_modules deletion seam.
 */
export async function handoffTrialPackage(
  args: readonly string[],
  input: TrialPackageInput,
): Promise<TrialPackageResult> {
  const { values, positionals, tokens } = parseTrialArguments(args);
  if (values.help === true || positionals.length > 1)
    return { kind: "current", provenance: "running" };
  input.signal?.throwIfAborted();
  const cwd = process.cwd();
  const hasOwner = await trialPathExists(join(cwd, ".oyster-owner")).catch(
    (cause: unknown) => {
      throw TryError.from(cause);
    },
  );
  const directory = resolve(
    cwd,
    positionals[0] ?? (hasOwner ? "." : "my-oyster"),
  );
  const installed = await realpath(input.packageDirectory);
  const physicalDirectory = await realpath(directory).catch(
    (cause: unknown) => {
      if (
        systemFailureCode(cause) === "ENOENT" ||
        systemFailureCode(cause) === "ENOTDIR"
      )
        return undefined;
      throw cause;
    },
  );
  const projectOwnedRuntime =
    physicalDirectory !== undefined &&
    within(join(physicalDirectory, "node_modules"), installed);
  if (values.package === undefined && !projectOwnedRuntime)
    return { kind: "current", provenance: "running" };
  const own = ownPackageSchema.safeParse(
    await jsonMetadata(join(installed, "package.json"), ownPackageSchema),
  );
  if (!own.success)
    throw new TryError(
      "package_metadata_failed",
      "The running Oyster package has no valid name and version.",
      "",
      { cause: own.error },
    );
  let requested: ReturnType<typeof npa>;
  try {
    const raw = values.package ?? own.data.version;
    const parsed = npa(raw, cwd);
    requested =
      parsed.name === oysterPackage
        ? parsed
        : npa.resolve(oysterPackage, raw, cwd);
  } catch (cause) {
    throw new TryError(
      "package_spec_invalid",
      "The requested Oyster package specification is invalid.",
      "",
      {
        cause,
      },
    );
  }
  let reason: Extract<TrialPackageResult, { kind: "handed-off" }>["reason"] =
    projectOwnedRuntime ? "project-owned-runtime" : "unproved-artifact";
  const fetchSpec = z.string().safeParse(requested.fetchSpec);
  if (requested.type === "file" && fetchSpec.success && !projectOwnedRuntime) {
    const match = await matchesInstalledTarball(
      fetchSpec.data,
      installed,
      input.signal,
    );
    if (match === "match")
      return { kind: "current", provenance: "tarball-integrity" };
    if (match === "different") reason = "different-artifact";
  }
  // npa owns path and package grammar. Local specs become absolute before cwd
  // changes; version/tag/alias specs retain the known Oyster package name.
  const parsedSpec =
    requested.type === "file" || requested.type === "directory"
      ? requested.fetchSpec
      : requested.raw;
  const selectedSpec = z.string().safeParse(parsedSpec);
  if (!selectedSpec.success)
    throw new TryError(
      "package_spec_invalid",
      "npm could not resolve the selected Oyster package specification.",
      "",
      { cause: selectedSpec.error },
    );
  const spec = selectedSpec.data;
  const removed = new Set<number>();
  const replacements = new Map<number, string>();
  for (const token of tokens) {
    if (token.kind === "option" && token.name === "package") {
      removed.add(token.index);
      if (!token.inlineValue) removed.add(token.index + 1);
    } else if (token.kind === "positional")
      replacements.set(token.index, directory);
  }
  const forwarded = args.flatMap((arg, index) =>
    removed.has(index) ? [] : [replacements.get(index) ?? arg],
  );
  if (positionals.length === 0) forwarded.push(directory);
  const retrySpec = requested.registry ? requested.rawSpec : spec;
  const exitCode = await executeRequestedTrial(
    spec,
    retrySpec,
    forwarded,
    directory,
    input.signal,
  );
  return { kind: "handed-off", exitCode, reason };
}
