import { access, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import ssri from "ssri";
import { x as extract } from "tar";

/** Every npm a recipe may name, with the hash its registry publishes. */
const npmIntegrity = new Map([
  [
    "11.19.0",
    "sha512-SDd/hHg3KqHE5Ht2NHWxNYNtqCQ2pXAPLl6OtQhPyED5PHsRfrOtO199MZTIG2cQoQ1ZRI9t28shrD+2cr3AAw==",
  ],
]);

/** How to start one npm: a command and the arguments before npm's own. */
export type NpmCommand = Readonly<{ command: string; args: readonly string[] }>;

/** The npm command on PATH, such as the one a Computer's image pins. */
export const pathNpm: NpmCommand = { command: "npm", args: [] };

async function downloadNpm(
  version: string,
  integrity: string,
  registry: string,
): Promise<Buffer> {
  const url = `${registry.replace(/\/+$/u, "")}/npm/-/npm-${version}.tgz`;
  const failed = (reason: string, cause?: unknown) =>
    new Error(
      `This App builds with npm ${version}, which Oyster downloads once. ${reason} Check the connection, then build again.`,
      { cause },
    );
  let response: Response;
  let bytes: Buffer;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (cause) {
    const root =
      cause instanceof Error && cause.cause instanceof Error
        ? cause.cause
        : cause;
    throw failed(
      `${url} could not be reached (${root instanceof Error ? root.message : String(root)}).`,
      cause,
    );
  }
  if (!response.ok)
    throw failed(`${url} answered HTTP ${String(response.status)}.`);
  if (ssri.checkData(bytes, integrity) === false)
    throw new Error(
      `${url} is not the npm ${version} that Oyster knows, so nothing from it was run. Check which registry npm_config_registry names.`,
    );
  return bytes;
}

/**
 * The recipe's exact npm, whatever package manager the person has. It is
 * fetched once, checked before a byte of it is unpacked, and kept in the
 * person's cache directory.
 */
export async function fetchedNpm(
  version: string,
  options: Readonly<{ cache?: string; registry?: string }> = {},
): Promise<NpmCommand> {
  const integrity = npmIntegrity.get(version);
  if (integrity === undefined)
    throw new Error(`This Oyster does not build with npm ${version}.`);
  const cache =
    options.cache ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "fungi/npm");
  const directory = join(cache, version);
  const cli = join(directory, "bin/npm-cli.js");
  const command = { command: process.execPath, args: [cli] };
  const present = () =>
    access(cli).then(
      () => true,
      () => false,
    );
  if (await present()) return command;
  const bytes = await downloadNpm(
    version,
    integrity,
    options.registry ??
      process.env.npm_config_registry ??
      "https://registry.npmjs.org",
  );
  // Unpack beside the final name: an interrupted build leaves no half npm.
  await mkdir(cache, { recursive: true });
  const unpacked = await mkdtemp(`${directory}.`);
  try {
    await pipeline(
      Readable.from([bytes]),
      extract({ cwd: unpacked, strip: 1, strict: true }),
    );
    try {
      await rename(unpacked, directory);
    } catch (cause) {
      // Another build may have finished the same npm first.
      if (!(await present())) throw cause;
    }
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
  return command;
}
