// Release producer bundled by prepack, using the same packer as local Apps.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import * as z from "zod";
import { packRelease } from "@fungi.computer/oyster/pack";
import {
  appBuildRecipe,
  readBuildManifest,
  frozenSnapshotInstallArguments,
} from "@fungi.computer/oyster/build";

const { values } = parseArgs({
  options: {
    repository: { type: "string" },
    revision: { type: "string" },
    output: { type: "string" },
    registry: { type: "string" },
  },
});
const repository = resolve(z.string().min(1).parse(values.repository));
const revision = z
  .string()
  .regex(/^[a-f0-9]{40}$/u)
  .parse(values.revision);
const registry = z.url().parse(values.registry);
const output = resolve(z.string().min(1).parse(values.output));
await mkdir(dirname(output), { recursive: true });
const scratch = await mkdtemp(join(dirname(output), "tourtois-pack-"));
const signal = globalThis.AbortSignal.timeout(600_000);
try {
  // The canonical compiler deliberately ignores host registry settings. Hydrate
  // the exact tag through the release registry, then give it a cache-only store.
  const source = join(scratch, "source");
  const store = join(scratch, "store");
  const cache = join(scratch, "cache");
  const built = join(scratch, "release");
  execFileSync("git", [
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    repository,
    source,
  ]);
  execFileSync("git", ["checkout", "--quiet", "--detach", revision], {
    cwd: source,
  });
  execFileSync(
    "pnpm",
    [
      ...frozenSnapshotInstallArguments(store),
      `--cache-dir=${cache}`,
      `--registry=${registry}`,
    ],
    { cwd: source, stdio: ["ignore", process.stderr.fd, process.stderr.fd] },
  );
  const manifest = execFileSync("git", ["show", `${revision}:package.json`], {
    cwd: repository,
    encoding: "utf8",
    signal,
  });
  await packRelease({
    appId: "app_tourtois",
    sourceDirectory: repository,
    sourceRevision: `git:${revision}`,
    recipe: appBuildRecipe(readBuildManifest(manifest), ""),
    outDirectory: built,
    packageStoreDirectory: store,
    packageCacheDirectory: cache,
    signal,
  });
  execFileSync("tar", ["-czf", output, "release.json", "artifacts"], {
    cwd: built,
  });
} finally {
  await rm(scratch, { recursive: true, force: true });
}
