import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import { promisify } from "node:util";

const exec = promisify(execFile);

// Install this tree's packed workspace closure once. The trial reuses these
// exact packages; it does not resolve or install the same closure again.
export async function installPackedTrial(
  directory,
  packages,
  env = process.env,
) {
  const overrides = Object.fromEntries(
    Object.entries(packages).map(([name, path]) => [name, `file:${path}`]),
  );
  const oyster = overrides["@fungi.computer/oyster"];
  if (!oyster) throw new Error("The packed trial requires an Oyster tarball");
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      dependencies: { "@fungi.computer/oyster": oyster },
      overrides,
    }),
  );
  await exec("npm", ["install", "--no-audit", "--no-fund"], {
    cwd: directory,
    env,
  });
  return join(directory, "node_modules/.bin/oyster");
}

// The native producer is shared with the release, never rebuilt by the trial.
export async function packTrialNative(directory, env = process.env) {
  const repository = fileURLToPath(new URL("../../../../", import.meta.url));
  const platform = `${process.platform}-${process.arch}`;
  await exec(
    process.execPath,
    [join(repository, "apps/tui/scripts/bundle-native.mjs"), platform],
    { cwd: repository, env },
  );
  const { stdout } = await exec(
    "npm",
    [
      "pack",
      join(repository, `.botanical/fungi-cli-native-${platform}`),
      "--pack-destination",
      directory,
      "--ignore-scripts",
      "--json",
    ],
    { cwd: repository, env },
  );
  const [packed] = JSON.parse(stdout);
  if (packed.name !== `@fungi.computer/spore-native-${platform}`)
    throw new Error("The trial native producer packed a different package.");
  return { name: packed.name, filename: resolve(directory, packed.filename) };
}

// Pack the source closure once for every real trial consumer proof.
export async function packTrialTree(directory) {
  const repository = fileURLToPath(new URL("../../../../", import.meta.url));
  const listed = await exec(
    "pnpm",
    [
      "--filter-prod",
      "@fungi.computer/oyster...",
      "ls",
      "--depth",
      "-1",
      "--json",
    ],
    { cwd: repository },
  );
  const packages = {};
  for (const workspace of JSON.parse(listed.stdout).filter(
    (value) => value.private !== true,
  )) {
    const result = await exec(
      "pnpm",
      ["pack", "--pack-destination", directory, "--json"],
      { cwd: workspace.path, maxBuffer: 4 * 1024 * 1024 },
    );
    const packed = JSON.parse(result.stdout);
    if (packed.name !== workspace.name)
      throw new Error(`The trial producer did not pack ${workspace.name}.`);
    packages[packed.name] = packed.filename;
  }
  const native = await packTrialNative(directory);
  packages[native.name] = native.filename;
  return packages;
}
