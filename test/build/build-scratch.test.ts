import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalDirectorySourceCapture } from "../../src/build/local-build.js";
import { removeAbandonedScratch } from "../../src/build/scratch.js";

let root: string;
let source: string;
let temporary: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "build-scratch-")));
  source = join(root, "source");
  temporary = join(root, "temporary");
  await mkdir(source);
  await mkdir(temporary);
  await writeFile(join(source, "package.json"), "{}");
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** One whole build's capture and the sweep it started, which it never waits
 * for; resolves with the name of its folder. */
const capture = async () => {
  const name = await Effect.runPromise(
    Effect.scoped(
      Effect.map(
        createLocalDirectorySourceCapture(source).capture(),
        ({ snapshotPath }) => basename(dirname(snapshotPath)),
      ),
    ),
  );
  await removeAbandonedScratch();
  return name;
};

/** The build folders there now; tsx keeps its own cache beside them. */
const folders = async () =>
  (await readdir(temporary)).filter((name) =>
    name.startsWith("app-publisher-"),
  );

/** A build in its own process that captures its source, then never ends. */
async function startBuild() {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `
import * as Effect from "effect/Effect";
import { createLocalDirectorySourceCapture } from ${JSON.stringify(new URL("../../src/build/local-build.ts", import.meta.url).href)};
setInterval(() => {}, 1000);
void Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  yield* createLocalDirectorySourceCapture(${JSON.stringify(source)}).capture();
  process.stdout.write("captured");
  yield* Effect.never;
})));
`,
    ],
    {
      cwd: new URL("../..", import.meta.url),
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const kill = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await once(child, "exit");
  };
  await Promise.race([once(child.stdout, "data"), once(child, "exit")]);
  return { kill };
}

it.runIf(process.platform === "linux")(
  "keeps a running build's folder and removes it once that build was killed",
  async () => {
    const build = await startBuild();
    try {
      const [live] = await folders();
      expect(live).toMatch(/^app-publisher-/u);
      await capture();
      expect(await folders()).toEqual([live]);
      await build.kill();
      expect(await folders()).toEqual([live]);
      await capture();
      expect(await folders()).toEqual([]);
    } finally {
      await build.kill();
    }
  },
);

it.runIf(process.platform === "linux")(
  "tells a reused pid, another pid namespace and an unnamed folder apart",
  async () => {
    const [namespace = "", pid = "", started = ""] = (await capture())
      .split("-")
      .slice(2);
    expect(pid).toBe(String(process.pid));
    const dayOld = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const folder = async (name: string, modified = new Date()) => {
      await mkdir(join(temporary, name));
      await utimes(join(temporary, name), modified, modified);
      return name;
    };
    const kept = [
      // This process, still running, however old its folder is.
      await folder(
        `app-publisher-${namespace}-${pid}-${started}-aaaaaa`,
        dayOld,
      ),
      // Its pid can't be looked up from here.
      await folder(`app-publisher-1-${pid}-1-aaaaaa`),
      await folder("app-publisher-aaaaaa"),
      // Not a build's folder.
      await folder("app-publisher-artifacts", dayOld),
    ];
    // This pid, started at another time: an earlier process that is gone.
    await folder(`app-publisher-${namespace}-${pid}-1-aaaaaa`);
    await folder(`app-publisher-1-${pid}-1-bbbbbb`, dayOld);
    await folder("app-publisher-bbbbbb", dayOld);
    await capture();
    expect((await readdir(temporary)).sort()).toEqual(kept.sort());
  },
);

it("never removes another user's folder", async () => {
  const foreign = join(temporary, "app-publisher-aaaaaa");
  await mkdir(foreign);
  await utimes(foreign, 0, 0);
  const uid = process.getuid?.() ?? 0;
  vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
  await capture();
  expect(await readdir(temporary)).toEqual([basename(foreign)]);
});

it.runIf(process.platform === "linux")(
  "finishes a build, and its process, while a slow removal goes on",
  async () => {
    const abandoned = join(temporary, "app-publisher-aaaaaa");
    await mkdir(abandoned);
    await utimes(abandoned, 0, 0);
    // The remover waits for `open` before it deletes anything.
    const open = join(root, "open");
    const started = join(root, "started");
    const slowNode = join(root, "node");
    await writeFile(
      slowNode,
      `#!/bin/sh\ntouch "${started}"\nwhile [ ! -e "${open}" ]; do sleep 0.05; done\nexec "${process.execPath}" "$@"\n`,
      { mode: 0o700 },
    );
    const build = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `
import * as Effect from "effect/Effect";
import { createLocalDirectorySourceCapture } from ${JSON.stringify(new URL("../../src/build/local-build.ts", import.meta.url).href)};
process.execPath = ${JSON.stringify(slowNode)};
await Effect.runPromise(Effect.scoped(createLocalDirectorySourceCapture(${JSON.stringify(source)}).capture()));
`,
      ],
      { cwd: new URL("../..", import.meta.url), stdio: "inherit" },
    );
    try {
      // The build's own exit, not a kill: nothing holds its process open.
      expect(await once(build, "exit")).toEqual([0, null]);
      await vi.waitFor(() => access(started));
      expect(await folders()).toEqual([basename(abandoned)]);
    } finally {
      build.kill("SIGKILL");
      await writeFile(open, "");
    }
    await vi.waitFor(async () => {
      expect(await folders()).toEqual([]);
    });
  },
);

it("reports folders it could not remove, and still builds", async () => {
  const abandoned = join(temporary, "app-publisher-aaaaaa");
  await mkdir(abandoned);
  await utimes(abandoned, 0, 0);
  const warned = vi.spyOn(console, "warn").mockReturnValue();
  const node = process.execPath;
  process.execPath = join(root, "missing");
  try {
    await capture();
  } finally {
    process.execPath = node;
  }
  expect(warned).toHaveBeenCalledWith(
    "Could not remove abandoned build folders",
    expect.objectContaining({ code: "ENOENT" }),
  );
  expect(await folders()).toEqual([basename(abandoned)]);
});
