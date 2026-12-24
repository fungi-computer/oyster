import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  prepareTrialRuntime,
  resolveTrialPackageDirectories,
} from "../../src/standalone/trial-dependencies.js";

const exec = promisify(execFile);
let directory: string;
beforeEach(async () => {
  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  directory = await mkdtemp(join(scratch, "trial-runtime-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("links the fetched runtime and runs its real pinned pnpm without installing a project", async () => {
  await prepareTrialRuntime(directory, new AbortController().signal);
  const packages = await resolveTrialPackageDirectories();
  for (const [name, target] of Object.entries(packages))
    expect(await realpath(join(directory, "node_modules", name))).toBe(target);
  const command = join(
    directory,
    "node_modules/.bin",
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  );
  const result = await exec(command, ["--version"], {
    timeout: hangLimitMs,
    shell: process.platform === "win32",
  });
  expect(result.stdout.trim()).toBe("11.24.0");
});

it("replaces stale project packages on retry and keeps unrelated files and cached packages", async () => {
  const packages = await resolveTrialPackageDirectories();
  const pnpm = packages.pnpm;
  if (pnpm === undefined) throw new Error("Missing pnpm runtime");
  const before = await readFile(join(pnpm, "package.json"), "utf8");
  await mkdir(join(directory, "node_modules/pnpm"), { recursive: true });
  await writeFile(
    join(directory, "node_modules/pnpm/stale"),
    "old project copy",
  );
  await writeFile(join(directory, "notes"), "my notes");
  await prepareTrialRuntime(directory, new AbortController().signal);
  await prepareTrialRuntime(directory, new AbortController().signal);
  expect(await realpath(join(directory, "node_modules/pnpm"))).toBe(pnpm);
  expect(await readFile(join(pnpm, "package.json"), "utf8")).toBe(before);
  expect(await readFile(join(directory, "notes"), "utf8")).toBe("my notes");
});

it("keeps a native link-resolution failure and its cause", async () => {
  await mkdir(join(directory, "node_modules"));
  await symlink("pnpm", join(directory, "node_modules/pnpm"));
  await expect(
    prepareTrialRuntime(directory, new AbortController().signal),
  ).rejects.toMatchObject({
    name: "TryError",
    code: "filesystem_error",
    cause: { code: "ELOOP" },
  });
});

it("replaces a project directory link without changing the tree it pointed to", async () => {
  const cached = join(directory, "cached");
  await mkdir(cached);
  await writeFile(join(cached, "keep"), "cached files");
  await symlink(
    cached,
    join(directory, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await prepareTrialRuntime(directory, new AbortController().signal);
  expect(await readFile(join(cached, "keep"), "utf8")).toBe("cached files");
  expect(await realpath(join(directory, "node_modules"))).not.toBe(cached);
});

it("does not create runtime links after cancellation", async () => {
  await expect(
    prepareTrialRuntime(directory, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(realpath(join(directory, "node_modules"))).rejects.toMatchObject(
    { code: "ENOENT" },
  );
});
