// One packed Release per starter App and committed revision, shared by every
// proof in this checkout. Packing all seven starter Apps takes most of a
// proof's time bound, so the nightly packs them once in its first leg
// (pack-starter-releases.mjs) and each proof reads them from here.
//
// A proof always asks for its own HEAD revision. A pack is used only if its
// recorded source revision is exactly that revision; anything else (missing,
// half written, or from another commit) is packed again by the proof itself,
// so a stale pack can never stand in for the code under test.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packRelease } from "@fungi.computer/oyster/pack";
import { standaloneAppSet } from "@fungi.computer/oyster/starter-apps";
import { committedAppRecipe } from "./committed-app-recipe.fixture.mjs";

/** The commit a proof is testing: the checkout's HEAD. */
export function headRevision(repository) {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
}

/** Where the shared pack of one starter App at one revision lives. */
export function starterReleaseDirectory(repository, revision, installationId) {
  return join(
    repository,
    ".botanical",
    "starter-releases",
    revision,
    installationId,
  );
}

/** The source revision a packed Release records, or null if there is none. */
async function packedRevision(directory) {
  try {
    const release = JSON.parse(
      await readFile(`${directory}/release.json`, "utf8"),
    );
    return release.artifact?.provenance?.sourceRevision ?? null;
  } catch (cause) {
    if (cause?.code === "ENOENT") return null;
    throw cause;
  }
}

/**
 * The directory of `installationId`'s Release packed from `revision`, packing
 * it first unless a pack from exactly that revision is already shared.
 */
export async function starterRelease({
  repository,
  installationId,
  revision,
  pack = packRelease,
}) {
  const app = standaloneAppSet.find(
    (item) => item.installationId === installationId,
  );
  if (app === undefined)
    throw new Error(`${installationId} is not a starter App`);
  const directory = starterReleaseDirectory(
    repository,
    revision,
    installationId,
  );
  const packed = await packedRevision(directory);
  if (packed === `git:${revision}`) return directory;
  // Keyed by revision, a pack from another source is damaged: replace it.
  if (packed !== null) await rm(directory, { recursive: true, force: true });
  // Pack beside the shared directory, then move it into place in one step:
  // a proof never reads a half-written pack, and when two proofs pack the
  // same App at once the first to finish is kept.
  await mkdir(dirname(directory), { recursive: true });
  const staging = `${directory}.packing-${randomBytes(6).toString("hex")}`;
  try {
    await pack({
      appId: app.appId,
      sourceDirectory: repository,
      sourceRevision: `git:${revision}`,
      packageStoreDirectory: execFileSync("pnpm", ["store", "path"], {
        cwd: repository,
        encoding: "utf8",
      }).trim(),
      recipe: committedAppRecipe(repository, app, revision),
      outDirectory: staging,
    });
    await rename(staging, directory).catch((cause) => {
      if (cause?.code !== "ENOTEMPTY" && cause?.code !== "EEXIST") throw cause;
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  if ((await packedRevision(directory)) !== `git:${revision}`)
    throw new Error(`${directory} was not packed from git:${revision}`);
  return directory;
}
