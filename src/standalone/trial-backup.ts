import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, posix, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import semver from "semver";
import { create, extract, list, type ReadEntry } from "tar";
import * as z from "zod";
import {
  prepareTrialRuntime,
  readTrialOwnManifest,
} from "./trial-dependencies.js";
import {
  savedTrialKeyring,
  trialKeyInSettings,
  trialKeyringFile,
  type TrialKeychain,
} from "./trial-keychain.js";
import { countRestored, type RestoredCounts } from "./trial-restore-counts.js";
import { quote, requireStoppedTrial, trialDataPort } from "./trial-project.js";
import {
  createTrialOwner,
  prepareTrialPrivateState,
  trialOwnerFile,
  trialPathExists as exists,
  trialPrivateNames,
  trialStateDirectory,
} from "./try-custody.js";
import { TryError } from "./try-error.js";

// One local Oyster in one file: a gzipped tar with a short description, the
// wrapping keys, the project folder and the private store it links to. Reading
// and writing the format is `tar`'s work; what belongs to an Oyster, and what a
// backup may put on this machine, is decided here.

const descriptionFile = "oyster-backup.json";
const keyringFile = "credential-keyring.json";
const format = 1;
const descriptionSchema = z.object({
  kind: z.literal("oyster-backup"),
  format: z.number().int().positive(),
  /** The Oyster that wrote the backup. */
  oyster: z.string().refine((version) => semver.valid(version) !== null),
});

/**
 * Rebuilt by every start, or of no use after it. The Computer's attachment
 * names the original folder, so a restored Oyster has to make its own.
 */
const leftOut = new Set([
  "private/.oyster/computer.json",
  "private/.oyster/computer.log",
  "private/.oyster/runtime",
  "private/.oyster/package-store",
  "private/.oyster/wrangler.log",
  "private/.wrangler/tmp",
]);

const command = (name: string, ...args: readonly string[]) =>
  ["npx @fungi.computer/oyster@latest", name, ...args.map(quote)].join(" ");
/** The command that starts a local Oyster, for a person to paste. */
export const startCommand = (directory: string) => command("try", directory);

/** The name, size and time of every saved file: SQLite writes change one of them. */
async function stateFingerprint(directory: string): Promise<string> {
  const state = trialStateDirectory(directory);
  if (!(await exists(state))) return "";
  const names = await readdir(state, { recursive: true });
  const files = await Promise.all(
    names.sort().map(async (name) => {
      const file = await lstat(join(state, name));
      return [name, file.size, file.mtimeMs];
    }),
  );
  return JSON.stringify(files);
}

/** A stopped unpacking may still finish a file or two; try again after them. */
const discard = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

async function readArchive(
  file: string,
  onReadEntry: (entry: ReadEntry) => void,
  signal: AbortSignal,
): Promise<void> {
  const handle = await open(file);
  await pipeline(
    handle.createReadStream(),
    list({ strict: true, onReadEntry }),
    { signal },
  );
}

/** Written side by side, so sorted; a long folder name loses its last slash. */
const entryNames = (paths: readonly string[]) =>
  JSON.stringify(paths.map((path) => path.replace(/\/$/u, "")).sort());

const outputTaken = (output: string) =>
  new TryError(
    "backup_failed",
    `${output} already exists. No backup was made.`,
    "Name another file with --output.",
  );

/** Give the file its name only after it was read back and `confirm` agreed. */
async function writeArchive(
  input: Readonly<{
    stage: string;
    names: readonly string[];
    output: string;
    confirm: () => Promise<void>;
    signal: AbortSignal;
  }>,
): Promise<void> {
  const { output, signal } = input;
  const partial = await mkdtemp(join(dirname(output), ".oyster-backup-"));
  try {
    const file = join(partial, "partial");
    const written: string[] = [];
    const handle = await open(file, "wx", 0o600);
    await pipeline(
      create(
        {
          cwd: input.stage,
          gzip: true,
          portable: true,
          strict: true,
          filter: (path) => !leftOut.has(path),
          onWriteEntry: (entry) => {
            written.push(entry.path);
          },
        },
        [...input.names],
      ),
      handle.createWriteStream({ flush: true }),
      { signal },
    );
    const read: string[] = [];
    // Gzip's checksum covers every byte; the names cover a missing entry.
    await readArchive(
      file,
      (entry) => {
        read.push(entry.path);
      },
      signal,
    );
    if (entryNames(read) !== entryNames(written))
      throw new TryError(
        "backup_failed",
        "The file did not read back as it was written. No backup was made.",
        "Try again, or name a file on another disk with --output.",
      );
    await input.confirm();
    if (await exists(output)) throw outputTaken(output);
    await rename(file, output);
  } finally {
    await discard(partial);
  }
}

/** Save a stopped local Oyster, with its keys, in one new file. */
export async function backupTrial(
  input: Readonly<{
    directory: string;
    output: string;
    keychain: TrialKeychain;
    signal: AbortSignal;
  }>,
): Promise<{ bytes: number }> {
  const directory = await realpath(input.directory);
  const requireStopped = () =>
    requireStoppedTrial(
      directory,
      `No backup was made. Stop it with Ctrl-C in its terminal, then run this again. Afterwards start it with \`${startCommand(directory)}\`.`,
    );
  await requireStopped();
  if (await exists(input.output)) throw outputTaken(input.output);
  const output = join(
    await realpath(dirname(input.output)),
    basename(input.output),
  );
  if (output.startsWith(directory + sep))
    throw new TryError(
      "backup_failed",
      "The backup cannot be inside the Oyster it saves. No backup was made.",
      "Name a file outside that folder with --output.",
    );
  await prepareTrialPrivateState(directory);
  const store = dirname(await realpath(join(directory, trialOwnerFile)));
  const keyring = await savedTrialKeyring(directory, input.keychain);
  if (
    keyring === undefined &&
    (await exists(trialStateDirectory(directory))) &&
    !(await trialKeyInSettings(directory))
  )
    throw new TryError(
      "backup_failed",
      "The keys for your saved secrets are not reachable here. No backup was made.",
      "Run this in the session where you start your Oyster, so its keychain can be read.",
    );
  const before = await stateFingerprint(directory);
  const stage = await mkdtemp(join(dirname(store), "backup-"));
  try {
    const { version } = await readTrialOwnManifest();
    const description: z.input<typeof descriptionSchema> = {
      kind: "oyster-backup",
      format,
      oyster: version,
    };
    const names = [descriptionFile];
    await writeFile(join(stage, descriptionFile), JSON.stringify(description));
    if (keyring !== undefined) {
      names.push(keyringFile);
      await writeFile(join(stage, keyringFile), JSON.stringify(keyring), {
        mode: 0o600,
      });
    }
    // The archive's two folders are the real ones; no file is copied first.
    await symlink(directory, join(stage, "project"), "dir");
    await symlink(store, join(stage, "private"), "dir");
    for (const name of await readdir(directory))
      if (name !== "node_modules" && !trialPrivateNames.includes(name))
        names.push(`project/${name}`);
    for (const name of await readdir(store))
      if (trialPrivateNames.includes(name)) names.push(`private/${name}`);
    await writeArchive({
      stage,
      names,
      output,
      confirm: async () => {
        await requireStopped();
        if ((await stateFingerprint(directory)) !== before)
          throw new TryError(
            "backup_failed",
            "This Oyster was used while it was being saved. No backup was made.",
            "Stop it with Ctrl-C in its terminal, then run this again.",
          );
      },
      signal: input.signal,
    });
  } finally {
    await discard(stage);
  }
  return { bytes: (await stat(output)).size };
}

const notABackup = (file: string, cause?: unknown) =>
  new TryError(
    "backup_invalid",
    `${file} is not a complete Oyster backup. Nothing was restored.`,
    "Use a file made with `oyster backup`. If it was copied from another machine, copy it again.",
    { cause },
  );

const top = (path: string) => path.split("/", 1)[0] ?? "";
const below = (path: string) => path.slice(path.indexOf("/") + 1);
const climbs = (path: string) =>
  path.includes("\\") || path.split("/").includes("..");

/**
 * A link may name what is beside or below it in the same top folder, which gets
 * another name later: a link may not go up to it by name. Only leading `..`
 * steps are allowed: after another name they could climb out through a link.
 */
function staysInside(path: string, link: string): boolean {
  const target = link.replace(/\/$/u, "");
  return (
    !posix.isAbsolute(target) &&
    !target.includes("\\") &&
    posix.normalize(target) === target &&
    top(posix.join(posix.dirname(below(path)), target)) !== ".."
  );
}

function writesOutside({ path, type, linkpath = "" }: ReadEntry): boolean {
  const known =
    path === descriptionFile ||
    path === keyringFile ||
    path.startsWith("project/") ||
    path.startsWith("private/");
  // `tar` writes plain names; `a//b` would count one folder too many.
  const plain = posix.normalize(path) === path;
  return (
    !known ||
    !plain ||
    climbs(path) ||
    (type === "Link" && (climbs(linkpath) || top(linkpath) !== top(path)))
  );
}

/** Read all of an untrusted file before any of it reaches the disk. */
async function inspectArchive(file: string, signal: AbortSignal) {
  const links = new Map<string, string>();
  const linksOutside = new Set<string>();
  const decoder = new TextDecoder();
  let description = "";
  let unsafe: string | undefined;
  try {
    await readArchive(
      file,
      (entry) => {
        if (entry.path === descriptionFile)
          entry.on("data", (chunk: Uint8Array) => {
            description += decoder.decode(chunk, { stream: true });
          });
        if (writesOutside(entry)) unsafe ??= entry.path;
        if (entry.type === "SymbolicLink") {
          const { path, linkpath = "" } = entry;
          if (staysInside(path, linkpath)) links.set(path, linkpath);
          else linksOutside.add(path);
        }
      },
      signal,
    );
    if (unsafe === undefined)
      return {
        ...descriptionSchema.parse(JSON.parse(description)),
        links,
        linksOutside,
      };
  } catch (cause) {
    signal.throwIfAborted();
    throw notABackup(file, cause);
  }
  throw new TryError(
    "backup_invalid",
    `${file} holds a file that does not belong to an Oyster (${JSON.stringify(unsafe)}). Nothing was restored.`,
    "Use a file made with `oyster backup`.",
  );
}

/**
 * Links are made after every file is in place, so no file is written through
 * one, and a link to another link, as pnpm makes them, needs no order. A link
 * below another link is refused: its `..` steps would start somewhere else.
 */
async function makeLinks(
  stage: string,
  links: ReadonlyMap<string, string>,
): Promise<void> {
  const root = await realpath(stage);
  for (const [path, target] of links) {
    const folder = join(root, dirname(path));
    if ((await realpath(folder)) !== folder)
      throw new Error(`${JSON.stringify(path)} is below another link.`);
    await symlink(target, join(folder, basename(path)));
  }
}

/** Make the restored Oyster's private store, or leave none. */
async function adoptOwner(stage: string, project: string): Promise<string> {
  const key = await readFile(join(stage, "private", trialOwnerFile), "utf8");
  await createTrialOwner(project, key.trimEnd());
  return dirname(await realpath(join(project, trialOwnerFile)));
}

/** Put the other unpacked private files where `oyster try` keeps them. */
async function adoptPrivateFiles(
  stage: string,
  project: string,
  store: string,
): Promise<void> {
  for (const name of trialPrivateNames)
    if (name !== trialOwnerFile && (await exists(join(stage, "private", name))))
      await rename(join(stage, "private", name), join(project, name));
  await prepareTrialPrivateState(project);
  // The first start moves these keys to the OS keychain, where there is one.
  if (await exists(join(stage, keyringFile)))
    await writeFile(
      trialKeyringFile(join(store, trialOwnerFile)),
      await readFile(join(stage, keyringFile)),
      { mode: 0o600, flag: "wx" },
    );
}

/** Make a new local Oyster from a backup. An existing one is never touched. */
export async function restoreTrial(
  input: Readonly<{ file: string; directory: string; signal: AbortSignal }>,
): Promise<{
  port: number | undefined;
  linksLeftOut: readonly string[];
  counts: RestoredCounts | undefined;
}> {
  const { file, directory, signal } = input;
  if ((await exists(directory)) && (await readdir(directory)).length > 0)
    throw new TryError(
      "project_occupied",
      `${directory} already has files. Nothing was restored.`,
      "Name a new or empty folder.",
    );
  const archive = await inspectArchive(file, signal);
  const { version } = await readTrialOwnManifest();
  if (semver.lt(version, archive.oyster) || archive.format > format)
    throw new TryError(
      "project_newer",
      `Oyster ${archive.oyster} made this backup; this is the older Oyster ${version}, which cannot open it. Nothing was restored.`,
      `Run \`${command("restore", file, directory)}\` instead.`,
    );
  await mkdir(dirname(directory), { recursive: true });
  const stage = await mkdtemp(join(dirname(directory), ".oyster-restore-"));
  const project = join(stage, "project");
  // Beside the final folder: launchers hold paths relative to where they are
  // written, so they are written as deep as they will stay.
  const ready = `${stage}-project`;
  let store: string | undefined;
  try {
    await mkdir(project, { mode: 0o700 });
    const handle = await open(file);
    await pipeline(
      handle.createReadStream(),
      extract({
        cwd: stage,
        strict: true,
        filter: (path) =>
          !archive.links.has(path) && !archive.linksOutside.has(path),
      }),
      { signal },
    );
    await makeLinks(stage, archive.links).catch((cause: unknown) => {
      throw notABackup(file, cause);
    });
    if (!(await exists(join(stage, "private", trialOwnerFile))))
      throw notABackup(file);
    store = await adoptOwner(stage, project);
    await adoptPrivateFiles(stage, project, store);
    await rename(project, ready);
    await prepareTrialRuntime(ready, signal);
    signal.throwIfAborted();
    if (await exists(directory)) await rmdir(directory);
    await rename(ready, directory);
    store = undefined;
  } finally {
    await discard(stage);
    await discard(ready);
    if (store !== undefined) await discard(store);
  }
  return {
    port: (await trialDataPort(directory)) ?? undefined,
    linksLeftOut: [...archive.linksOutside].map(below),
    counts: await countRestored(directory),
  };
}
