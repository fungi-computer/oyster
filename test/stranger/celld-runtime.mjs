// The installed package must start on the pinned celld. This follows the
// commands of the docs guide "Run Oyster on a Linux server with celld": the
// package's own example files, its own esbuild and `celld dev`.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { stopProcessGroup } from "../../dist/build/process-group.js";

const { AbortSignal, fetch, URLSearchParams } = globalThis;
const startLimitMs = 90_000;
// Printed by the supervisor only once its own celld reports serving.
const readyLine = /^\[wrangler:info\] Ready on (http:\/\/127\.0\.0\.1:\d+)$/mu;

/** Start the package installed in `consumer` on celld and sign in once. */
export async function proveCelldStart(consumer) {
  const celld = execFileSync(
    "bash",
    [
      fileURLToPath(
        new URL(
          "../../../../tooling/celld-platform/runtime/pinned-celld.sh",
          import.meta.url,
        ),
      ),
    ],
    { encoding: "utf8" },
  ).trim();
  const project = await mkdtemp(join(consumer, "celld-host-"));
  const examples = join(
    consumer,
    "node_modules/@fungi.computer/oyster/examples/standalone",
  );
  await copyFile(join(examples, "worker.ts"), join(project, "worker.ts"));
  const config = await readFile(join(examples, "wrangler.celld.jsonc"), "utf8");
  const origin = "https://oyster.example";
  assert.ok(config.includes(`"OYSTER_ORIGIN": "${origin}"`));
  await writeFile(join(project, "wrangler.jsonc"), config);
  const key = randomBytes(24).toString("hex");
  await writeFile(join(project, ".dev.vars"), `OYSTER_OWNER_KEY=${key}\n`, {
    mode: 0o600,
  });

  // The supervisor picks the port and picks again when another process took
  // it before celld bound it, so sign-in only ever reaches this celld.
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          "../../../../tooling/celld-platform/runtime/celld-dev-port.mjs",
          import.meta.url,
        ),
      ),
      JSON.stringify({
        binary: celld,
        args: [
          "dev",
          "./wrangler.jsonc",
          "--trust-forwarded-headers",
          "--no-watch",
          "--port",
          "0",
        ],
      }),
    ],
    {
      cwd: project,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${join(consumer, "node_modules/.bin")}${delimiter}${process.env.PATH ?? ""}`,
      },
    },
  );
  let output = "";
  let address;
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk.toString();
      address ??= readyLine.exec(output)?.[1];
      output = output.slice(-16_384);
    });
  let failure;
  child.once("error", (cause) => {
    failure = cause;
  });
  try {
    const deadline = Date.now() + startLimitMs;
    while (address === undefined) {
      if (failure !== undefined) throw failure;
      if (child.exitCode !== null || Date.now() > deadline)
        // celld's output below names why, a taken port included.
        throw new Error("The packed Oyster did not start on celld");
      await delay(200);
    }
    const response = await fetch(`${address}/login`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: origin,
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "oyster.example",
      },
      body: new URLSearchParams({ key }),
      signal: AbortSignal.timeout(startLimitMs),
    });
    assert.equal(response.status, 303, "The owner key must sign in");
    assert.match(response.headers.get("set-cookie") ?? "", /oyster_session=/u);
  } catch (cause) {
    throw new Error(`${String(cause)}\n${output.replaceAll(key, "[key]")}`, {
      cause,
    });
  } finally {
    await stopProcessGroup(child);
  }
}

if (import.meta.main) await proveCelldStart(resolve(process.argv[2]));
