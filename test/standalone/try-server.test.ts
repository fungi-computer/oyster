import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
import {
  captureSignalForSpy,
  selfSignalScript,
  signalProcess,
  signalProcessGroup,
} from "../../../../tooling/proof-runner/process-group.mjs";
import { z } from "zod";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { watch, existsSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tryEffects } from "../../src/standalone/try-cli.js";
import type { TrialKeychain } from "../../src/standalone/trial-keychain.js";

/** A faithful in-memory keychain: these laws are about the server child, not the OS store. */
function memoryKeychain(): TrialKeychain {
  const values = new Map<string, string>();
  return (account) =>
    Promise.resolve({
      getPassword: () => Promise.resolve(values.get(account) ?? null),
      setPassword: (value: string) => {
        values.set(account, value);
        return Promise.resolve();
      },
    });
}

let directory: string;
let home: string;
const executable = process.execPath;
// Exercise the real child owner directly: no scaffold installer or App build
// substitutes are needed to prove native spawn/exit/log/cancellation failures.
function startServer(signal = new AbortController().signal) {
  return tryEffects(memoryKeychain()).startServer({
    directory,
    port: 18983,
    key: "test-owner",
    verbose: false,
    signal,
  });
}

beforeEach(async () => {
  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  directory = await mkdtemp(join(scratch, "oyster-server-failure-"));
  home = await mkdtemp(join(scratch, "oyster-server-home-"));
  vi.stubEnv("HOME", home);
  await mkdir(join(directory, ".oyster/runtime/node_modules/wrangler/bin"), {
    recursive: true,
  });
  await mkdir(
    join(
      directory,
      ".oyster/runtime/node_modules/@fungi.computer/oyster/dist/standalone",
    ),
    { recursive: true },
  );
  await writeFile(join(directory, ".oyster-owner"), "test-owner");
  await writeFile(
    join(directory, ".oyster/runtime/wrangler.jsonc"),
    JSON.stringify({
      name: "server-failure-proof",
      main: "worker.ts",
      compatibility_date: "2026-09-04",
    }),
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  process.execPath = executable;
  await rm(directory, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});
it.each([
  { status: 200, marker: undefined },
  { status: 200, marker: "another-launch" },
  { status: 302, marker: undefined },
  { status: 404, marker: undefined },
])(
  "rejects another program answering $status on /login after the port check ($marker)",
  async ({ status, marker }) => {
    const paths: string[] = [];
    const listener = createServer((request, response) => {
      paths.push(request.url ?? "");
      response.statusCode = status;
      if (marker) response.setHeader("X-Oyster-Launch", marker);
      if (status === 302) response.setHeader("Location", "/elsewhere");
      response.end("Another program");
    });
    await new Promise<void>((resolve) =>
      listener.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = z.object({ port: z.number() }).parse(listener.address());
      await writeFile(
        join(
          directory,
          ".oyster/runtime/node_modules/@fungi.computer/oyster/dist/standalone/try-worker.js",
        ),
        "process.stdin.resume(); setInterval(() => {}, 1000);",
      );
      const started = tryEffects(memoryKeychain()).startServer({
        directory,
        key: "test-owner",
        port: address.port,
        verbose: false,
        signal: AbortSignal.timeout(hangLimitMs),
      });
      try {
        await expect(started).rejects.toThrow(/another program.*port.*--port/i);
        expect(paths).toEqual(["/login"]);
      } finally {
        const [result] = await Promise.allSettled([started]);
        if (result.status === "fulfilled") await result.value.stop();
      }
    } finally {
      listener.close();
    }
  },
);

it.each(["signal", "exit", "spawn-error"] as const)(
  "reports real child %s before readiness without waiting for timeout",
  async (kind) => {
    await writeFile(
      join(
        directory,
        ".oyster/runtime/node_modules/@fungi.computer/oyster/dist/standalone/try-worker.js",
      ),
      kind === "signal"
        ? selfSignalScript("SIGTERM")
        : `let text = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { text += chunk; });
process.stdin.on('end', () => {
  const input = JSON.parse(text);
  process.exit(process.argv.length === 2 && input.key === 'test-owner' && input.port === 18983 ? 7 : 8);
});`,
    );
    if (kind === "spawn-error")
      process.execPath = join(directory, "missing-node");
    await expect(startServer()).rejects.toThrow(
      kind === "signal"
        ? "signal SIGTERM"
        : kind === "exit"
          ? "exit 7"
          : "could not launch its server process",
    );
  },
);

it("preserves an early log-stream failure through cancellation and child cleanup", async () => {
  await mkdir(join(directory, ".oyster/wrangler.log"), { recursive: true });
  await writeFile(
    join(
      directory,
      ".oyster/runtime/node_modules/@fungi.computer/oyster/dist/standalone/try-worker.js",
    ),
    'require("node:fs").writeFileSync("child.pid", String(process.pid)); setInterval(() => {}, 1000);',
  );
  const entered = Promise.withResolvers<undefined>();
  const watcher = watch(directory, { encoding: "utf8" }, (event, name) => {
    if (event === "change" && name === "child.pid") entered.resolve(undefined);
  });
  const controller = new AbortController();
  const running = startServer(controller.signal).then(
    () => undefined,
    (cause: unknown) => cause,
  );
  try {
    await Promise.race([
      entered.promise,
      running.then(() => {
        throw new Error("Fixture child did not start");
      }),
    ]);
    const pid = Number(await readFile(join(directory, "child.pid"), "utf8"));
    expect(pid).toBeGreaterThan(0);
    controller.abort();
    expect(String(await running)).toContain("EISDIR");
    expect(() => {
      signalProcess(pid, 0);
    }).toThrow();
  } finally {
    watcher.close();
    controller.abort();
    await running;
  }
});

it("retains the startup diagnosis when signaling its own child group is refused", async () => {
  await writeFile(
    join(
      directory,
      ".oyster/runtime/node_modules/@fungi.computer/oyster/dist/standalone/try-worker.js",
    ),
    'require("node:fs").writeFileSync("worker.pid", String(process.pid)); console.error("[ERROR] Tenant origin must be HTTPS"); setInterval(() => {}, 1000);',
  );
  const forward = captureSignalForSpy();
  let ownedGroup: number | undefined;
  const stopOwnedGroup = () => {
    if (ownedGroup === undefined) return;
    try {
      signalProcessGroup(-ownedGroup, "SIGKILL");
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        "code" in cause &&
        cause.code === "ESRCH"
      ))
        throw cause;
    }
  };
  const refused = vi
    .spyOn(process, "kill")
    .mockImplementation((pid, signal) => {
      if (
        signal === 0 &&
        existsSync(join(directory, "worker.pid")) &&
        pid === -Number(readFileSync(join(directory, "worker.pid"), "utf8"))
      ) {
        ownedGroup = pid;
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      }
      return forward(pid, signal);
    });
  try {
    await expect(startServer()).rejects.toThrow(
      /Tenant origin must be HTTPS.*Cleanup also failed: kill EPERM/u,
    );
  } finally {
    refused.mockRestore();
    stopOwnedGroup();
  }
});
