import process from "node:process";
import console from "node:console";
import { setTimeout, clearTimeout } from "node:timers";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, delimiter } from "node:path";
import { finished } from "node:stream/promises";
import {
  stopProcessGroup,
  awaitCleanup,
} from "../../dist/build/process-group.js";

/** A real installed CLI must start HTTP with both installers unavailable. */
export async function proveTryRuntimeReuse(directory, port) {
  const scratch = await mkdtemp(join(directory, ".try-runtime-proof-"));
  const bin = join(scratch, "bin");
  const home = join(scratch, "home");
  const marker = join(scratch, "installer-called");
  await Promise.all([mkdir(bin), mkdir(home)]);
  const program = join(bin, "unavailable-installer.mjs");
  await writeFile(
    program,
    `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(marker)}, 'called\\n'); process.exit(99);\n`,
  );
  const quote = (value) => `'${value.replaceAll("'", "'\"'\"'")}'`;
  for (const name of ["npm", "bun"])
    await writeFile(
      join(bin, name),
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(program)} "$@"\n`,
      { mode: 0o700 },
    );

  const project = join(scratch, "project");
  const logPath = join(scratch, "startup.log");
  const log = createWriteStream(logPath, { mode: 0o600 });
  const logClosed = Promise.allSettled([finished(log)]);
  const child = spawn(
    process.execPath,
    [
      join(
        directory,
        "node_modules/@fungi.computer/oyster/dist/standalone/install-apps-bin.js",
      ),
      "try",
      project,
      "--no-open",
      "--port",
      String(port),
    ],
    {
      cwd: scratch,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_DATA_HOME: join(home, ".local/share"),
        XDG_CACHE_HOME: join(home, ".cache"),
        DBUS_SESSION_BUS_ADDRESS: undefined,
        DISPLAY: undefined,
        FUNGI_LOCAL_COMPUTER: undefined,
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      },
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  child.once("error", (cause) => ready.reject(cause));
  child.once("close", (code, signal) => {
    ready.reject(
      new Error(
        `Trial stopped before HTTP readiness (exit ${String(code)}, signal ${String(signal)}). Private output: ${logPath}`,
      ),
    );
    closed.resolve();
  });
  for (const output of [child.stdout, child.stderr]) {
    let tail = "";
    output.setEncoding("utf8");
    output.pipe(log, { end: false });
    output.on("data", (chunk) => {
      tail = (tail + chunk.toString()).slice(-8192);
      if (tail.includes("Starting Oyster · done in")) ready.resolve();
    });
  }
  const timer = setTimeout(
    () =>
      ready.reject(
        new Error(`Trial HTTP readiness timed out. Private output: ${logPath}`),
      ),
    150_000,
  );
  try {
    await ready.promise;
    assert.equal(
      await access(marker).then(
        () => true,
        (cause) => {
          if (cause.code !== "ENOENT") throw cause;
          return false;
        },
      ),
      false,
      "Trial invoked an installer instead of reusing its installed runtime.",
    );
    return { http: "ready", installersInvoked: false };
  } finally {
    clearTimeout(timer);
    child.kill("SIGINT");
    const escalation = setTimeout(() => {
      void stopProcessGroup(child).catch((cause) => closed.reject(cause));
    }, 30_000);
    try {
      await closed.promise;
    } finally {
      clearTimeout(escalation);
      log.end();
      await awaitCleanup(await logClosed);
    }
  }
}

if (import.meta.main)
  console.log(
    JSON.stringify(
      await proveTryRuntimeReuse(process.argv[2], Number(process.argv[3])),
    ),
  );
