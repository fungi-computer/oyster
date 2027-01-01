import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Cloudflare refuses a deploy whose Worker startup (evaluating everything the
// entry imports eagerly) exceeds its CPU limit. Wall-clock startup varies with
// the machine, so this law pins the deterministic cause instead: what the
// standalone example's worker.ts imports statically when `wrangler deploy`
// bundles it. Heavy SDKs that only some requests need are loaded on first use.

const oyster = fileURLToPath(new URL("..", import.meta.url));
const wrangler = join(oyster, "node_modules/wrangler/bin/wrangler.js");
// Bundles examples/standalone/worker.ts; the example's own config names the
// Computer image as an installed package path that exists only for strangers.
const config = join(oyster, "deploy/wrangler.jsonc");

/** Loaded on first use, never at startup: [module path pattern, first-use owner]. */
const deferred = [
  [
    /\/standalone\/agent-model-(?:catalog|providers)\.(?:js|ts)$/,
    "a model catalog request or BYOK selection",
  ],
  [/\/shiitake\/dist\/model-list\.js$/, "an Agent model catalog request"],
  [
    /\/shiitake-extensions\/dist\/home\/host\.js$/,
    "the Agent owner's first runtime construction or Home lookup",
  ],
  [
    /\/shiitake-extensions\/dist\/memory\/host\.js$/,
    "the Agent owner's first runtime construction",
  ],
  [
    /\/shiitake-extensions\/dist\/schedules\/client\.js$/,
    "the first schedule or automation read/control request",
  ],
  [/\/isomorphic-git\/index\.(?:js|cjs)$/, "the first Git operation"],
  [
    /\/shiitake\/dist\/agent-control\.js$/,
    "the first Agent tool catalog acquisition",
  ],
  [/\/dist\/host\.js$/, "the first HTTP host request or installation"],
  [/\/dist\/installation-recovery-page\.js$/, "the first HTTP host request"],
  [/\/dist\/page-script\.js$/, "the first host page or page-asset request"],
  // The host page's React renderer, Caps components and animation library only
  // run when a request renders a page.
  [/\/dist\/host-page\.js$/, "the first host page or page-asset request"],
  [/\/react-dom\/server\.browser\.js$/, "the first host page render"],
  [/\/animejs\//, "the first host page render"],
  [
    /\/dist\/browser\/(?:index|boot|capability-source|page|operations)\.js$/,
    "the first Agent tool catalog, live view or App boot check",
  ],
  [/\/dist\/web\/index\.js$/, "the first Agent tool catalog acquisition"],
  // esbuild bundles an App's imports; only a build request needs it.
  [/\/esbuild\/lib\/main\.js$/, "the first App build"],
  [
    /\/roster\/conversation-agents\.js$/,
    "the Agent owner's first runtime construction",
  ],
  [/^\.\.\/dist\/mcp\.js$/, "the first MCP catalog acquisition"],
  [
    /\/@earendil-works\/pi-ai\/dist\/providers\/openai\.js$/,
    "a Luna model acquisition",
  ],
  [
    /\/@earendil-works\/pi-ai\/dist\/providers\/cloudflare-workers-ai\.js$/,
    "a Workers AI model acquisition",
  ],
  [
    /\/@earendil-works\/pi-ai\/dist\/models\.js$/,
    "an Agent's model acquisition or model list request",
  ],
  [/\/@modelcontextprotocol\/server\//, "the MCP owner's first request"],
  [/\/@modelcontextprotocol\/core\//, "the MCP owner's first request"],
  [
    /\/@earendil-works\/pi-ai\/dist\/compat\.js$/,
    "an Agent's model acquisition",
  ],
  [
    /\/@earendil-works\/pi-ai\/dist\/index\.js$/,
    "nothing; import Pi leaf utils",
  ],
  [/\/@earendil-works\/pi-ai\/dist\/providers\/all\.js$/, "Pi compat"],
  [/\/typebox\/build\/compile\//, "Pi validation"],
  [/\/xmlbuilder2\//, "the first provenance embed"],
  [/\/node-webpmux\//, "the first WebP provenance embed"],
  [/\/@nangohq\/node\//, "the first Nango webhook"],
  // The in-shell commands and the just-bash they run on execute inside the
  // Dynamic Worker a Computer starts; the host Durable Object only needs the
  // backend that starts it (cloudflare-computer's worker-shell/backend entry).
  [
    /\/backends\/worker-shell\/index\.js$/,
    "nothing; import the backend entry that only starts shells",
  ],
  [/\/just-bash\/dist\/bundle\//, "a Computer's shell, inside its own Worker"],
];

/**
 * Bundled bytes the standalone Worker reaches through static imports (about
 * 4.5 MB), with about 10% headroom. This load-independent budget guards eager
 * evaluation; local startup timings do not establish Cloudflare startup CPU.
 * Prefer deferring new imports to the request that needs them.
 */
const eagerBytesBudget = 4_950_000;

test("the standalone Worker defers heavy SDKs and stays within its eager code budget", async (context) => {
  const scratch = join(oyster, "../../.botanical/startup-profiles");
  await mkdir(scratch, { recursive: true });
  const out = await mkdtemp(join(scratch, "graph-"));
  try {
    const metafile = join(out, "meta.json");
    await promisify(execFile)(
      process.execPath,
      [
        wrangler,
        "deploy",
        "--dry-run",
        "--containers-rollout=none",
        "--config",
        config,
        "--outdir",
        join(out, "bundle"),
        "--metafile",
        metafile,
      ],
      { cwd: oyster, maxBuffer: 16 * 1024 * 1024 },
    );
    const { inputs, outputs } = JSON.parse(await readFile(metafile, "utf8"));
    const entry = Object.keys(inputs).find((path) =>
      path.endsWith("examples/standalone/worker.ts"),
    );
    assert.ok(entry, "the bundle starts at the standalone example");

    // Breadth-first over static imports only: a dynamic import() stays a lazy
    // initializer in the bundle and runs on first use.
    const via = new Map([[entry, null]]);
    const queue = [entry];
    for (const path of queue)
      for (const edge of inputs[path].imports ?? [])
        if (
          edge.kind !== "dynamic-import" &&
          inputs[edge.path] !== undefined &&
          !via.has(edge.path)
        ) {
          via.set(edge.path, path);
          queue.push(edge.path);
        }
    const chain = (path) => {
      const steps = [];
      for (let step = path; step !== null; step = via.get(step))
        steps.unshift(step.replace(/^.*node_modules\//, ""));
      return steps.join("\n  -> ");
    };
    for (const [pattern, owner] of deferred) {
      const eager = [...via.keys()].find((path) => pattern.test(path));
      assert.equal(
        eager,
        undefined,
        `${pattern} must load on ${owner}, not at startup:\n  ${eager && chain(eager)}`,
      );
    }

    const [bundle] = Object.values(outputs).filter(
      (output) => output.entryPoint,
    );
    const eagerBytes = [...via.keys()].reduce(
      (total, path) => total + (bundle.inputs[path]?.bytesInOutput ?? 0),
      0,
    );
    context.diagnostic(`startup evaluates ${String(eagerBytes)} bytes`);
    assert.ok(
      eagerBytes <= eagerBytesBudget,
      `startup evaluates ${eagerBytes} bytes; the budget is ${eagerBytesBudget}`,
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
