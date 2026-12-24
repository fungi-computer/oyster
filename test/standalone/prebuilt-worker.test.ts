import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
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
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import { tmpdir } from "node:os";
import { parse } from "jsonc-parser";
import { expect, it, vi } from "vitest";
import * as z from "zod";
import {
  trialRuntimeDirectory,
  trialWorkerConfigurationFile,
} from "../../src/standalone/try-custody.js";
import { startTrialWorker } from "../../src/standalone/try-worker.js";
import { holdPort, startOnFreePort } from "./free-port.js";

const oyster = fileURLToPath(new URL("../../", import.meta.url));
const settings = {
  directory: "/synthetic",
  port: 8787,
  key: "fixture-only-owner-secret",
  launchId: crypto.randomUUID(),
  credentialKeyring: { activeKeyId: "local", keys: { local: "A".repeat(43) } },
};

/** The scaffold's own bindings, without its container image or source entry. */
async function writeScaffoldConfiguration(directory: string) {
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
  await mkdir(trialRuntimeDirectory(directory), { recursive: true });
  await writeFile(
    trialWorkerConfigurationFile(directory),
    JSON.stringify(config),
  );
}

it("runs the built Worker with bundling disabled and no scaffold source", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-prebuilt-runtime-"));
  const previousCwd = process.cwd();
  let worker: Awaited<ReturnType<typeof startTrialWorker>> | undefined;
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
    expect(sourceMap.sourceRoot).toBeUndefined();
    await writeScaffoldConfiguration(directory);
    vi.stubEnv("HOME", join(directory, "home"));
    process.chdir(directory);
    let origin = "";
    worker = await startOnFreePort((port) => {
      origin = `http://127.0.0.1:${String(port)}`;
      return startTrialWorker({ ...settings, directory, port });
    });
    expect(worker.config.build.bundle).toBe(false);
    const response = await fetch(`${origin}/login`, {
      signal: AbortSignal.timeout(hangLimitMs),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Oyster-Launch")).toBe(settings.launchId);
    expect(await response.text()).toContain("Oyster");
  } finally {
    await worker?.dispose();
    process.chdir(previousCwd);
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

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
    for (const file of ["try-worker.js", "try-custody.js"])
      await copyFile(
        join(oyster, "dist/standalone", file),
        join(childDirectory, file),
      );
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
        timeout: hangLimitMs,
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
});

it("exits with the taken port named when another program holds it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-prebuilt-port-"));
  try {
    await writeScaffoldConfiguration(directory);
    await using held = await holdPort();
    const result = spawnSync(
      process.execPath,
      [join(oyster, "dist/standalone/try-worker.js")],
      {
        cwd: directory,
        env: { ...process.env, HOME: join(directory, "home") },
        input: JSON.stringify({ ...settings, directory, port: held.port }),
        encoding: "utf8",
        timeout: hangLimitMs,
      },
    );
    expect(result.stderr).toContain(
      `[ERROR] worker_port_in_use: Port ${String(held.port)} on 127.0.0.1 is already in use.`,
    );
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).not.toContain(settings.key);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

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
      { encoding: "utf8", timeout: hangLimitMs },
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
