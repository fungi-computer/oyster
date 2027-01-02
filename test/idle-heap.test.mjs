import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as esbuild from "esbuild";
import { z } from "zod";

// A self-hosted Oyster runs every Durable Object in one celld cell isolate.
// The 56 MiB warning line was set in November, not at a measured failure edge.
// The cell has a 128 MiB V8 heap; 60 MiB remains below half of it. A hosted Hub
// has its own, larger heap and is not affected by this standalone Oyster law.
// celld keeps a Latin-1 bundle's source outside the heap, so this check measures
// the bundle's evaluated state. Keep the check; prefer deferring imports until
// the request that needs them over consuming more startup headroom.
const evaluatedHeapBudgetBytes = 60 * 1024 * 1024;

const oyster = fileURLToPath(new URL("..", import.meta.url));
const child = fileURLToPath(
  new URL("./idle-heap.fixture.mjs", import.meta.url),
);

// celld's own bundle step (crates/celld/deploy.rs, run_esbuild), so the law
// measures the code celld loads rather than Wrangler's output.
const celldCommonjsBridge = `var require = (id) => {
  const name = String(id);
  const builtin = process.getBuiltinModule(name);
  if (builtin === undefined) {
    const error = new Error(\`Cannot find module '\${name}'\`);
    error.code = "MODULE_NOT_FOUND";
    throw error;
  }
  return builtin;
};`;

const measurement = z.object({
  exports: z.number().int().positive(),
  heapBytes: z.number().int(),
});

test("the standalone Worker's evaluated state stays within its idle heap budget", async (context) => {
  const out = await mkdtemp(join(tmpdir(), "oyster-idle-heap-"));
  try {
    const bundle = join(out, "index.js");
    await esbuild.build({
      absWorkingDir: oyster,
      entryPoints: ["examples/standalone/worker.ts"],
      outfile: bundle,
      bundle: true,
      minifySyntax: true,
      format: "esm",
      platform: "browser",
      target: "es2024",
      conditions: ["workerd", "worker", "browser"],
      banner: { js: celldCommonjsBridge },
      external: ["node:*", "cloudflare:*", ...builtinModules],
      loader: { ".wasm": "copy" },
      logLevel: "error",
    });
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--expose-gc", child, bundle],
      { cwd: oyster, maxBuffer: 1024 * 1024 },
    );
    const { heapBytes } = measurement.parse(JSON.parse(stdout));
    const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    context.diagnostic(
      `startup retains ${heapBytes} bytes; budget ${evaluatedHeapBudgetBytes} bytes`,
    );
    assert.ok(
      heapBytes <= evaluatedHeapBudgetBytes,
      `the standalone Worker retains ${heapBytes} bytes (${megabytes(heapBytes)}) of evaluated state; the budget is ${evaluatedHeapBudgetBytes} bytes (${megabytes(evaluatedHeapBudgetBytes)})`,
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
