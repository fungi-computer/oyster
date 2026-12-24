// Build the trial's Worker once, before the package is staged for publication.
// Wrangler owns the Worker module format, Node compatibility shims and maps.
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import * as z from "zod";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: { outdir: { type: "string" } } });
const defaultOutdir = resolve(root, "dist/standalone/prebuilt");
const outdir =
  values.outdir === undefined
    ? defaultOutdir
    : resolve(root, z.string().min(1).parse(values.outdir));
if (outdir === defaultOutdir)
  await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
if ((await readdir(outdir)).length !== 0)
  throw new Error("The Worker output directory must be empty.");
execFileSync(
  process.execPath,
  [
    fileURLToPath(
      new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
    ),
    "deploy",
    "--dry-run",
    "--containers-rollout=none",
    "--config",
    fileURLToPath(new URL("../deploy/wrangler.jsonc", import.meta.url)),
    "--outdir",
    outdir,
  ],
  {
    cwd: root,
    // Wrangler's banner is progress, not output: this runs inside `pnpm pack
    // --json` (prepack), whose stdout must stay one JSON document.
    stdio: ["ignore", process.stderr.fd, process.stderr.fd],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
);
// Wrangler's output README describes a temporary directory, not the package.
await rm(resolve(outdir, "README.md"), { force: true });
await access(resolve(outdir, "worker.js"));
await access(resolve(outdir, "worker.js.map"));

// Stack traces need names and coordinates, not another copy of every dependency.
const mapPath = resolve(outdir, "worker.js.map");
const sourceMap = z
  .looseObject({
    version: z.literal(3),
    sources: z.array(z.string()),
    names: z.array(z.string()),
    mappings: z.string(),
  })
  .parse(JSON.parse(await readFile(mapPath, "utf8")));
delete sourceMap.sourcesContent;
// Wrangler sets sourceRoot to the build machine's absolute output directory.
// Sources are already relative to the map, which moves with the Worker.
if (sourceMap.sourceRoot === outdir) delete sourceMap.sourceRoot;
await writeFile(mapPath, JSON.stringify(sourceMap));
