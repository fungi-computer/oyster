import { signalProcess } from "../../../../tooling/proof-runner/process-group.mjs";
import { existsSync, watch, type FSWatcher } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath, URL } from "node:url";
import ssri from "ssri";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handoffTrialPackage,
  trialRetryPackage,
} from "../../src/standalone/trial-package.js";

let root: string;
const controllers: AbortController[] = [];
const active: Promise<unknown>[] = [];
const watchers: FSWatcher[] = [];
beforeEach(async () => {
  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  root = await mkdtemp(join(scratch, "trial-package-test-"));
  vi.spyOn(process, "cwd").mockImplementation(() => root);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("npm_execpath", undefined);
  vi.stubEnv("OYSTER_TRY_RETRY_PACKAGE", undefined);
});
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await Promise.allSettled(active.splice(0));
  for (const watcher of watchers.splice(0)) watcher.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const ownName = "@fungi.computer/oyster";
const ownVersion = "1.2.3";
const originalArchive = "the fixture's original packed Oyster bytes";
const captureSchema = z.object({
  argv: z.array(z.string()),
  cwd: z.string(),
  pid: z.number().int(),
  retryPackage: z.string(),
});
async function captured(path: string) {
  return captureSchema.parse(JSON.parse(await readFile(path, "utf8")));
}
async function packageFixture(
  bootstrap = join(root, "bootstrap"),
  withLock = true,
) {
  const packageDirectory = join(bootstrap, "node_modules", ownName);
  await mkdir(packageDirectory, { recursive: true });
  await writeFile(
    join(packageDirectory, "package.json"),
    JSON.stringify({ name: ownName, version: ownVersion }),
  );
  const archive = join(root, "candidate's Oyster.tgz");
  await writeFile(archive, originalArchive);
  if (withLock)
    await writeFile(
      join(bootstrap, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { [ownName]: `file:${archive}` } },
          [`node_modules/${ownName}`]: {
            version: ownVersion,
            resolved: `file:${archive}`,
            integrity: ssri
              .fromData(originalArchive, { algorithms: ["sha512"] })
              .toString(),
          },
        },
      }),
    );
  return { packageDirectory, archive };
}
async function fakeNpm(
  options: { wait?: boolean; removeModules?: string } = {},
) {
  const binaries = join(root, "bin");
  const capture = join(root, "npm-capture.json");
  const stopped = join(root, "npm-stopped");
  await mkdir(binaries, { recursive: true });
  await writeFile(
    join(binaries, "npm"),
    `#!${process.execPath}
import { writeFileSync, renameSync, rmSync } from 'node:fs';
${
  options.wait === true
    ? `const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { writeFileSync(${JSON.stringify(stopped)}, 'stopped'); clearInterval(timer); });`
    : ""
}
${options.removeModules === undefined ? "" : `rmSync(${JSON.stringify(options.removeModules)}, { recursive: true, force: true });`}
writeFileSync(${JSON.stringify(capture + ".pending")}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, retryPackage: process.env.OYSTER_TRY_RETRY_PACKAGE }));
renameSync(${JSON.stringify(capture + ".pending")}, ${JSON.stringify(capture)});
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", `${binaries}${delimiter}${process.env.PATH ?? ""}`);
  return { capture, stopped };
}
function start(args: readonly string[], packageDirectory: string) {
  const controller = new AbortController();
  controllers.push(controller);
  const result = handoffTrialPackage(args, {
    packageDirectory,
    signal: controller.signal,
  });
  active.push(result);
  return { result, controller };
}
function observeFile(path: string) {
  const ready = Promise.withResolvers<undefined>();
  const watcher = watch(dirname(path), () => {
    if (existsSync(path)) ready.resolve(undefined);
  });
  watchers.push(watcher);
  if (existsSync(path)) ready.resolve(undefined);
  return ready.promise;
}
const execPrefix = (spec: string) => [
  "exec",
  "--yes",
  "--no-audit",
  "--no-fund",
  "--install-links",
  `--package=${spec}`,
  "--",
  "oyster",
  "try",
];

describe("trial package selection", () => {
  it("reuses the exact tarball already installed by the packed bootstrap", async () => {
    const fixture = await packageFixture();
    const npm = await fakeNpm();
    const directory = join(root, "project");
    const result = await start(
      [directory, "--package", fixture.archive, "--no-open"],
      fixture.packageDirectory,
    ).result;
    expect(result).toEqual({
      kind: "current",
      provenance: "tarball-integrity",
    });
    expect(existsSync(npm.capture)).toBe(false);
  });

  it("hands off changed tarball bytes even when path and package version match", async () => {
    const fixture = await packageFixture();
    const npm = await fakeNpm();
    await writeFile(
      fixture.archive,
      "a different artifact at the same path and version",
    );
    const directory = join(root, "project");
    const result = await start(
      [directory, "--no-open", "--package", fixture.archive, "--port", "8799"],
      fixture.packageDirectory,
    ).result;
    expect(result).toEqual({
      kind: "handed-off",
      exitCode: 0,
      reason: "different-artifact",
    });
    const ran = await captured(npm.capture);
    expect(ran.argv).toEqual([
      ...execPrefix(fixture.archive),
      directory,
      "--no-open",
      "--port",
      "8799",
    ]);
    expect(ran.cwd).toBe(dirname(directory));
    expect(ran.retryPackage).toBe(fixture.archive);
  });

  it("protects a pnpm runtime when the project is named through a symlink", async () => {
    const directory = join(root, "physical-project");
    const alias = join(root, "project-link");
    const fixture = await packageFixture(directory, false);
    const nested = join(
      directory,
      "node_modules/.pnpm/oyster/node_modules",
      ownName,
    );
    await mkdir(dirname(nested), { recursive: true });
    await rename(fixture.packageDirectory, nested);
    await symlink(directory, alias, "dir");
    const npm = await fakeNpm({
      removeModules: join(directory, "node_modules"),
    });
    const result = await start([alias, "--no-open"], nested).result;
    expect(result).toEqual({
      kind: "handed-off",
      exitCode: 0,
      reason: "project-owned-runtime",
    });
    expect((await captured(npm.capture)).argv).toEqual([
      ...execPrefix(`${ownName}@${ownVersion}`),
      alias,
      "--no-open",
    ]);
    expect(existsSync(nested)).toBe(false);
  });

  it("moves a project-local CLI outside the project's install deletion boundary", async () => {
    const directory = join(root, "my-oyster");
    const fixture = await packageFixture(directory, false);
    await writeFile(join(directory, ".oyster-owner"), "fixture-owner");
    vi.spyOn(process, "cwd").mockReturnValue(directory);
    const npm = await fakeNpm({
      removeModules: join(directory, "node_modules"),
    });
    const result = await start(["--no-open"], fixture.packageDirectory).result;
    expect(result).toEqual({
      kind: "handed-off",
      exitCode: 0,
      reason: "project-owned-runtime",
    });
    const ran = await captured(npm.capture);
    expect(ran.cwd).toBe(dirname(directory));
    expect(ran.argv).toEqual([
      ...execPrefix(`${ownName}@${ownVersion}`),
      "--no-open",
      directory,
    ]);
    expect(ran.retryPackage).toBe(ownVersion);
    expect(existsSync(join(directory, "node_modules"))).toBe(false);
  });

  it("hands a full scoped npm selector to npm as a registry package", async () => {
    const fixture = await packageFixture(join(root, "source"), false);
    const npm = await fakeNpm();
    const spec = `${ownName}@9.8.7`;
    const directory = join(root, "project");
    const result = await start(
      [directory, "--package", spec, "--no-open"],
      fixture.packageDirectory,
    ).result;
    expect(result.kind).toBe("handed-off");
    const ran = await captured(npm.capture);
    expect(ran.argv).toEqual([...execPrefix(spec), directory, "--no-open"]);
    expect(ran.retryPackage).toBe("9.8.7");
  });

  it("retains the installed package name for a registry alias", async () => {
    const fixture = await packageFixture(join(root, "source"), false);
    const npm = await fakeNpm();
    const spec = `npm:${ownName}@9.8.7`;
    const directory = join(root, "project");
    await start(
      [directory, "--package", spec, "--no-open"],
      fixture.packageDirectory,
    ).result;
    const ran = await captured(npm.capture);
    expect(ran.argv).toEqual([
      ...execPrefix(`${ownName}@${spec}`),
      directory,
      "--no-open",
    ]);
  });

  it("passes relative paths containing quotes as absolute arguments without shell interpretation", async () => {
    const fixture = await packageFixture(join(root, "source"), false);
    const npm = await fakeNpm();
    const archive = relative(root, fixture.archive);
    const relativeDirectory = "my Oyster's project";
    const directory = join(root, relativeDirectory);
    const result = await start(
      [relativeDirectory, `--package=./${archive}`, "--no-open"],
      fixture.packageDirectory,
    ).result;
    expect(result).toEqual({
      kind: "handed-off",
      exitCode: 0,
      reason: "unproved-artifact",
    });
    const ran = await captured(npm.capture);
    expect(ran.argv).toEqual([
      ...execPrefix(fixture.archive),
      directory,
      "--no-open",
    ]);
    expect(ran.cwd).toBe(dirname(directory));
    expect(ran.retryPackage).toBe(fixture.archive);
  });

  it("waits for its owned npm child to close when the trial is cancelled", async () => {
    const fixture = await packageFixture(join(root, "source"), false);
    const npm = await fakeNpm({ wait: true });
    const ready = observeFile(npm.capture);
    const before = [
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ];
    const running = start(
      [join(root, "project"), "--package", fixture.archive],
      fixture.packageDirectory,
    );
    await Promise.race([
      ready,
      running.result.then(() => {
        throw new Error("The npm child exited before announcing startup");
      }),
    ]);
    const ran = await captured(npm.capture);
    running.controller.abort();
    expect(await running.result).toEqual({
      kind: "handed-off",
      exitCode: 0,
      reason: "unproved-artifact",
    });
    expect(await readFile(npm.stopped, "utf8")).toBe("stopped");
    expect(() => {
      signalProcess(ran.pid, 0);
    }).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect([
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ]).toEqual(before);
  });

  it("keeps the original package selector in retry text without overriding a new request", () => {
    vi.stubEnv("OYSTER_TRY_RETRY_PACKAGE", "1.2.3");
    expect(trialRetryPackage(undefined)).toBe("1.2.3");
    expect(trialRetryPackage("2.0.0")).toBe("2.0.0");
  });
});
