import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";
import * as z from "zod";
import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import {
  prepareTrialRuntime,
  readTrialOwnManifest,
  trialProjectManifest,
} from "./trial-dependencies.js";
import {
  trialPathExists as exists,
  trialRuntimeDirectory,
  trialStateDirectory,
  trialWorkerConfigurationFile,
} from "./try-custody.js";
import { portFree } from "./free-port.js";
import { TryError } from "./try-error.js";

// What a trial folder holds, and who may change it. The files a person deploys
// from (package.json, its lockfile, worker.ts, wrangler.jsonc, node_modules)
// are theirs from the moment the folder is created: `oyster try` never writes
// them again. What `try` itself runs with lives in .oyster/runtime and is
// renewed on every start. The saved data belongs to one address, and only
// `resetTrialData` deletes it.

const examples = join(import.meta.dirname, "../../examples/standalone");
const nativeSettings = [".dev.vars", ".env", ".env.local"] as const;

/** Write the files a person edits and deploys, once, into a new folder. */
export async function createTrialProjectFiles(
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  const manifest = trialProjectManifest(await readTrialOwnManifest());
  signal.throwIfAborted();
  for (const name of ["worker.ts", "wrangler.jsonc"])
    await writeFile(
      join(directory, name),
      await readFile(join(examples, name), "utf8"),
    );
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  await writeFile(join(directory, ".gitignore"), "node_modules/\n");
  await prepareTrialRuntime(directory, signal);
}

/**
 * Bring what `try` runs with to this Oyster, beside the person's own files. An
 * older Oyster cannot read what a newer one saved: the copy a folder was made
 * with stays in its node_modules, so a plain `npx` in there can start it.
 */
export async function refreshTrialRuntime(
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  const runtime = trialRuntimeDirectory(directory);
  const { version } = await readTrialOwnManifest();
  const versionFile = join(directory, ".oyster", "version");
  const last = (await exists(versionFile))
    ? semver.valid((await readFile(versionFile, "utf8")).trim())
    : null;
  if (last !== null && semver.lt(version, last))
    throw new TryError(
      "project_newer",
      `Oyster ${last} last ran in ${directory}; this is the older Oyster ${version}, which cannot open its data. Nothing was changed.`,
      "Run `npx @fungi.computer/oyster@latest try` instead.",
    );
  await mkdir(runtime, { recursive: true });
  signal.throwIfAborted();
  await writeFile(
    trialWorkerConfigurationFile(directory),
    await readFile(join(examples, "wrangler.jsonc"), "utf8"),
  );
  await prepareTrialRuntime(runtime, signal);
  await writeFile(versionFile, `${version}\n`);
}

/** Wrangler reads local settings beside its configuration; the person keeps them in the folder. */
export async function linkTrialSettings(directory: string): Promise<void> {
  const runtime = trialRuntimeDirectory(directory);
  await mkdir(runtime, { recursive: true });
  for (const name of nativeSettings) {
    const link = join(runtime, name);
    await rm(link, { force: true });
    if (await exists(join(directory, name)))
      await symlink(join(directory, name), link, "file");
  }
}

/** One argument of a command a person can paste into a shell. */
export const quote = (value: string) =>
  "'" + value.replaceAll("'", "'\"'\"'") + "'";

const originFile = (directory: string) => join(directory, ".oyster", "origin");
const trialOrigin = (port: number) => `http://127.0.0.1:${String(port)}`;

/**
 * The port this folder's saved data belongs to: `undefined` when it has no
 * data, `null` when the data is from before trials kept a local address.
 */
export async function trialDataPort(
  directory: string,
): Promise<number | null | undefined> {
  if (!(await exists(trialStateDirectory(directory)))) return undefined;
  const marker = originFile(directory);
  if (!(await exists(marker))) return null;
  const saved = (await readFile(marker, "utf8")).trim();
  const port = /^http:\/\/127\.0\.0\.1:(\d+)$/u.exec(saved)?.[1];
  return port === undefined ? null : Number(port);
}

/** Record the address new data is made for. Existing data keeps its own. */
export async function claimTrialPort(
  directory: string,
  port: number,
  commands: Readonly<{ start: (port: number) => string; reset: string }>,
): Promise<string> {
  const saved = await trialDataPort(directory);
  if (saved === null)
    throw new TryError(
      "project_address_changed",
      `The Oyster in ${directory} has saved data without a usable local address, so this version cannot open it. Nothing was changed or deleted.`,
      `Start a new Oyster in another folder. To delete this one's data and start over here, run \`${commands.reset}\`.`,
    );
  if (saved !== undefined && saved !== port)
    throw new TryError(
      "project_address_changed",
      `The Oyster in ${directory} belongs to port ${String(saved)}; its chats, keys and Apps cannot move to port ${String(port)}. Nothing was changed or deleted.`,
      `Start it with \`${commands.start(saved)}\`. For a second Oyster on port ${String(port)}, name another folder.`,
    );
  await mkdir(join(directory, ".oyster"), { recursive: true });
  await writeFile(originFile(directory), `${trialOrigin(port)}\n`);
  return trialOrigin(port);
}

/** Which server this folder's last start left serving. */
const serverFile = (directory: string) =>
  join(directory, ".oyster", "server.json");
const serverSchema = z.strictObject({
  pid: z.number().int().min(2),
  launchId: z.string().min(1),
});
export type TrialServer = z.infer<typeof serverSchema>;

async function readTrialServer(
  directory: string,
): Promise<TrialServer | undefined> {
  if (!(await exists(serverFile(directory)))) return undefined;
  const text = await readFile(serverFile(directory), "utf8");
  try {
    return serverSchema.parse(JSON.parse(text));
  } catch (cause) {
    // A half-written record proves nothing about any process.
    reportCatchFailure("trial.server-record.read", cause);
    return undefined;
  }
}

export async function recordTrialServer(
  directory: string,
  server: TrialServer,
): Promise<void> {
  await writeFile(serverFile(directory), `${JSON.stringify(server)}\n`);
}

/** Forget a stopped server, unless a later start has recorded its own. */
export async function forgetTrialServer(
  directory: string,
  launchId: string,
): Promise<void> {
  if ((await readTrialServer(directory))?.launchId === launchId)
    await rm(serverFile(directory), { force: true });
}

/**
 * The process id of an earlier start of this folder that still holds the port.
 * Only the answer on the port proves it: a saved process id alone may belong to
 * another program by now.
 */
export async function leftoverTrialServer(
  directory: string,
  port: number,
): Promise<number | undefined> {
  const server = await readTrialServer(directory);
  if (server === undefined) return undefined;
  const response = await fetch(`${trialOrigin(port)}/login`, {
    redirect: "manual",
    signal: AbortSignal.timeout(2_000),
  }).catch((cause: unknown) => {
    reportCatchFailure("trial.server-record.probe", cause);
    return undefined;
  });
  await response?.body?.cancel();
  return response?.headers.get("X-Oyster-Launch") === server.launchId
    ? server.pid
    : undefined;
}

/** Refuse work on saved data that a running Oyster may be writing. */
export async function requireStoppedTrial(
  directory: string,
  next: string,
): Promise<void> {
  const port = await trialDataPort(directory);
  if (port !== undefined && port !== null && !(await portFree(port)))
    throw new TryError(
      "port_unavailable",
      `A program is using port ${String(port)}, so this Oyster may still be running.`,
      next,
    );
}

/** The one place a trial's saved data is deleted. */
export async function resetTrialData(directory: string): Promise<void> {
  await rm(trialStateDirectory(directory), { recursive: true, force: true });
  await rm(join(directory, ".oyster", "version"), { force: true });
  await rm(originFile(directory), { force: true });
}
