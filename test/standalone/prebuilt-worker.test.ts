import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import { tmpdir } from "node:os";
import { parse } from "jsonc-parser";
import { expect, it, vi } from "vitest";
import * as z from "zod";
import { unstable_startWorker } from "wrangler";
import { trialWorkerConfiguration } from "../../src/standalone/try-worker.js";

const oyster = fileURLToPath(new URL("../../", import.meta.url));
const settings = {
  directory: "/synthetic",
  port: 8787,
  key: "fixture-only-owner-secret",
  credentialKeyring: { activeKeyId: "local", keys: { local: "A".repeat(43) } },
};

it("runs the built Worker with bundling disabled and no scaffold source", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-prebuilt-runtime-"));
  const previousCwd = process.cwd();
  let worker: Awaited<ReturnType<typeof unstable_startWorker>> | undefined;
  try {
    const bundle = join(oyster, "dist/standalone/prebuilt");
    const sourceMap = z
      .looseObject({
        version: z.literal(3),
        sources: z.array(z.string()),
        names: z.array(z.string()),
        mappings: z.string(),
      })
      .parse(JSON.parse(await readFile(join(bundle, "worker.js.map"), "utf8")));
    expect(sourceMap.sources.length).toBeGreaterThan(0);
    expect(sourceMap.mappings.length).toBeGreaterThan(0);
    expect(sourceMap.sourcesContent).toBeUndefined();
    const config = z
      .record(z.string(), z.unknown())
      .parse(
        parse(
          await readFile(
            join(oyster, "examples/standalone/wrangler.jsonc"),
            "utf8",
          ),
        ),
      );
    config.name = "prebuilt-worker-proof";
    config.main = "scaffold-source-does-not-exist.ts";
    delete config.containers;
    await writeFile(join(directory, "wrangler.jsonc"), JSON.stringify(config));
    const reservation = createServer();
    await new Promise<void>((done) => reservation.listen(0, "127.0.0.1", done));
    const { port } = z
      .object({ port: z.number() })
      .parse(reservation.address());
    await new Promise<void>((done, fail) =>
      reservation.close((cause) => {
        if (cause) fail(cause);
        else done();
      }),
    );
    vi.stubEnv("HOME", join(directory, "home"));
    process.chdir(directory);
    const configuration = trialWorkerConfiguration({
      ...settings,
      directory,
      port,
    });
    expect(configuration.build?.bundle).toBe(false);
    worker = await unstable_startWorker(configuration);
    await worker.ready;
    expect(worker.config.build.bundle).toBe(false);
    const response = await fetch(`http://127.0.0.1:${String(port)}/login`, {
      signal: AbortSignal.timeout(10_000),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Oyster");
  } finally {
    await worker?.dispose();
    process.chdir(previousCwd);
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

it("names a missing or unreadable shipped bundle without printing startup credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-prebuilt-missing-"));
  try {
    const childDirectory = join(directory, "dist/standalone");
    await mkdir(join(childDirectory, "prebuilt"), { recursive: true });
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    await symlink(
      join(oyster, "node_modules"),
      join(directory, "node_modules"),
      "dir",
    );
    const child = join(childDirectory, "try-worker.js");
    await copyFile(join(oyster, "dist/standalone/try-worker.js"), child);
    for (const code of ["worker_bundle_missing", "worker_bundle_unreadable"]) {
      if (code === "worker_bundle_unreadable")
        await writeFile(
          join(childDirectory, "prebuilt/worker.js"),
          "export default {};",
          { mode: 0 },
        );
      const result = spawnSync(process.execPath, [child], {
        input: JSON.stringify(settings),
        encoding: "utf8",
        timeout: 15_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`[ERROR] ${code}:`);
      expect(result.stderr).toMatch(/reinstall/iu);
      expect(result.stderr + result.stdout).not.toContain(settings.key);
      expect(result.stderr + result.stdout).not.toContain(
        settings.credentialKeyring.keys.local,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

it("refuses an occupied custom output directory without deleting its files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-prebuilt-output-"));
  try {
    const marker = join(directory, "keep.txt");
    await writeFile(marker, "keep this file");
    const result = spawnSync(
      process.execPath,
      [
        join(oyster, "scripts/build-standalone-worker.mjs"),
        "--outdir",
        directory,
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "The Worker output directory must be empty",
    );
    expect(await readFile(marker, "utf8")).toBe("keep this file");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
