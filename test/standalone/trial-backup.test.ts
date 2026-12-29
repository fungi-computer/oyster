import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { Cli } from "@fungi.computer/lantern";
import cmdShim from "cmd-shim";
import { create, extract, Header } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  createTrialProjectFiles,
  refreshTrialRuntime,
} from "../../src/standalone/trial-project.js";
import {
  backupLocalOyster,
  restoreLocalOyster,
} from "../../src/standalone/trial-backup-cli.js";
import { repairRestoredLaunchers } from "../../src/standalone/trial-dependencies.js";
import type { TrialKeychain } from "../../src/standalone/trial-keychain.js";
import { prepareTryModelKeyCustody } from "../../src/standalone/try-cli.js";
import {
  createTrialOwner,
  prepareTrialPrivateState,
  trialStateDirectory,
} from "../../src/standalone/try-custody.js";
import { freePort, holdPort } from "./free-port.js";

let root: string;
let home: string;
let port: number;
let source: string;
let file: string;
const text = (path: string) => readFile(path, "utf8");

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
const headless: TrialKeychain = () => Promise.resolve(undefined);

function plain() {
  const stream = new PassThrough();
  const chunks: string[] = [];
  stream.on("data", (chunk: Uint8Array) =>
    chunks.push(new TextDecoder().decode(chunk)),
  );
  const ui = new Cli({ brand: "fungi", output: stream, interactive: false });
  return { ui, text: () => chunks.join("") };
}
const backup = (keychain = headless, args = [source, "--output", file]) =>
  backupLocalOyster(args, plain().ui, keychain);
const restore = (to: string, from = file) =>
  restoreLocalOyster([from, to], plain().ui);

/** A stopped Oyster as `oyster try` leaves it, with real SQLite and Computer files. */
async function makeOyster(directory: string) {
  await mkdir(directory);
  await createTrialProjectFiles(directory, new AbortController().signal);
  await createTrialOwner(directory, "owner-key");
  await prepareTrialPrivateState(directory);
  await writeFile(
    join(directory, ".oyster/origin"),
    `http://127.0.0.1:${String(port)}\n`,
  );
  await writeFile(join(directory, ".oyster/version"), "0.0.1\n");
  await writeFile(join(directory, ".oyster/wrangler.log"), "server output");
  await writeFile(join(directory, ".oyster/computer.json"), "original folder");
  await mkdir(join(trialStateDirectory(directory), "v3/do"), {
    recursive: true,
  });
  using store = new DatabaseSync(
    join(trialStateDirectory(directory), "v3/do/chats.sqlite"),
  );
  store.exec(
    "CREATE TABLE chats (text TEXT); INSERT INTO chats VALUES ('hello from before')",
  );
  // Longer than a tar name field, as the Git stores of an App are.
  await mkdir(join(trialStateDirectory(directory), "a".repeat(120)));
  const modules = join(directory, "computer/site/node_modules");
  await mkdir(join(modules, ".bin"), { recursive: true });
  await mkdir(join(modules, "tool"));
  await writeFile(join(modules, "tool/cli.js"), "#!/usr/bin/env node\n");
  await chmod(join(modules, "tool/cli.js"), 0o755);
  await symlink("../tool/cli.js", join(modules, ".bin/tool"));
  await startedKeys(directory, headless);
}
/** The wrapping keys a start of this Oyster uses. */
const startedKeys = async (directory: string, keychain: TrialKeychain) => {
  await refreshTrialRuntime(directory, new AbortController().signal);
  return prepareTryModelKeyCustody(directory, keychain);
};
const chats = (directory: string) => {
  using store = new DatabaseSync(
    join(trialStateDirectory(directory), "v3/do/chats.sqlite"),
    { readOnly: true },
  );
  return store.prepare("SELECT text FROM chats").all();
};
const exec = promisify(execFile);
/** Run a launcher of the folder, as `npm start` or a person would. */
const launch = async (directory: string, name: string, ...args: string[]) =>
  (await exec("sh", [join(directory, "node_modules/.bin", name), ...args]))
    .stdout;
const shimFiles = ["", ".cmd", ".ps1"] as const;
/** As the old restore did: written one folder deeper, then moved up. */
async function writeAsOldRestore(
  target: string,
  name: "@fungi.computer/oyster" | "pnpm",
  command: "oyster" | "pnpm",
) {
  const location = await realpath(join(target, "node_modules", name));
  const { bin: scripts } = z
    .object({ bin: z.record(z.string(), z.string()) })
    .parse(JSON.parse(await text(join(location, "package.json"))));
  const deeper = join(target, "node_modules/.stage/bin");
  await mkdir(deeper, { recursive: true });
  await cmdShim(join(location, scripts[command] ?? ""), join(deeper, command));
  for (const extension of shimFiles)
    await rename(
      join(deeper, command + extension),
      join(target, "node_modules/.bin", command + extension),
    );
}
const privateStores = () => readdir(join(home, ".config/fungi/oyster-trials"));

beforeEach(async () => {
  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  root = await mkdtemp(join(scratch, "oyster-backup-test-"));
  home = join(root, "home");
  await mkdir(home);
  vi.stubEnv("HOME", home);
  port = await freePort();
  source = join(root, "my-oyster");
  file = join(root, "saved.tar.gz");
  await makeOyster(source);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** What the Oyster's own storage keeps, in the tables it keeps them in. */
function installApps(directory: string) {
  const objects = join(trialStateDirectory(directory), "v3/do");
  using releases = new DatabaseSync(join(objects, "releases.sqlite"));
  releases.exec(
    "CREATE TABLE oyster_owner (id INTEGER); CREATE TABLE oyster_releases (release_id TEXT, release TEXT); INSERT INTO oyster_releases VALUES ('rel_trellis', '{}'), ('rel_older', '{}')",
  );
  using apps = new DatabaseSync(join(objects, "apps.sqlite"));
  apps.exec(
    "CREATE TABLE installation_store (id INTEGER); CREATE TABLE installations (installation_id TEXT, record TEXT)",
  );
  const insert = apps.prepare("INSERT INTO installations VALUES (?, ?)");
  for (const [id, status] of [
    ["trellis", "enabled"],
    ["hello", "enabled"],
    ["gone", "deleted"],
  ] as const)
    insert.run(
      id,
      JSON.stringify({
        status,
        release: { releaseId: `rel_${id}` },
        authority: {
          approvedGrants: [
            { capability: "computer.readFile", resources: [id] },
          ],
        },
      }),
    );
}

describe("backup and restore", () => {
  it("restores a project whose own launchers start", async () => {
    await backup();
    const target = join(root, "restored");
    await restore(target);
    expect(await launch(target, "oyster", "restore", "--help")).toContain(
      "Usage",
    );
    expect(await launch(target, "pnpm", "--version")).toMatch(/^\d+\./u);
    expect((await readdir(root)).sort()).toEqual([
      "home",
      "my-oyster",
      "restored",
      "saved.tar.gz",
    ]);
  });

  it("repairs the launchers an earlier restore wrote, and no other file", async () => {
    await backup();
    const target = join(root, "restored");
    await restore(target);
    expect(await repairRestoredLaunchers(target)).toBe(false);
    const bin = join(target, "node_modules/.bin");
    await writeAsOldRestore(target, "@fungi.computer/oyster", "oyster");
    await writeAsOldRestore(target, "pnpm", "pnpm");
    await writeFile(join(bin, "wrangler"), "#!/bin/sh\necho mine\n");
    await expect(launch(target, "pnpm", "--version")).rejects.toThrow(
      /MODULE_NOT_FOUND|Cannot find module/u,
    );
    expect(await repairRestoredLaunchers(target)).toBe(true);
    expect(await launch(target, "pnpm", "--version")).toMatch(/^\d+\./u);
    expect(await launch(target, "oyster", "restore", "--help")).toContain(
      "Usage",
    );
    expect(await text(join(bin, "wrangler"))).toContain("echo mine");
    expect(await repairRestoredLaunchers(target)).toBe(false);
  });

  it.each(shimFiles)(
    "leaves an edited pnpm%s alone and repairs the other two",
    async (edited) => {
      await backup();
      const target = join(root, "restored");
      await restore(target);
      const launcher = (extension: string) =>
        join(target, "node_modules/.bin", `pnpm${extension}`);
      const read = () =>
        Promise.all(shimFiles.map((extension) => text(launcher(extension))));
      const good = await read();
      await writeAsOldRestore(target, "pnpm", "pnpm");
      const mine = `${await text(launcher(edited))}\n# mine\n`;
      await writeFile(launcher(edited), mine);
      expect(await repairRestoredLaunchers(target)).toBe(true);
      expect(await read()).toEqual(
        shimFiles.map((extension, index) =>
          extension === edited ? mine : good[index],
        ),
      );
    },
  );

  it("restores app permissions and file permissions equal to the source's", async () => {
    installApps(source);
    const modes = { "private.txt": 0o600, "run.sh": 0o755 };
    for (const [name, mode] of Object.entries(modes)) {
      await writeFile(join(source, "computer", name), "x");
      await chmod(join(source, "computer", name), mode);
    }
    await backup();
    const target = join(root, "restored");
    await restore(target);
    const grants = (directory: string) => {
      using apps = new DatabaseSync(
        join(trialStateDirectory(directory), "v3/do/apps.sqlite"),
        { readOnly: true },
      );
      return apps
        .prepare("SELECT * FROM installations ORDER BY installation_id")
        .all();
    };
    expect(grants(target)).toEqual(grants(source));
    const permissions = (directory: string) =>
      Promise.all(
        [
          ...Object.keys(modes).map((name) => join("computer", name)),
          "computer/site/node_modules/tool/cli.js",
          ".oyster-owner",
        ].map(async (name) => [
          name,
          (await stat(join(directory, name))).mode & 0o777,
        ]),
      );
    expect(await permissions(target)).toEqual(await permissions(source));
  });

  it("says what came back and what that means", async () => {
    installApps(source);
    const saved = plain();
    await backupLocalOyster([source, "--output", file], saved.ui, headless);
    expect(saved.text()).toContain("An Oyster you deployed keeps its own data");
    const restored = plain();
    await restoreLocalOyster([file, join(root, "restored")], restored.ui);
    expect(restored.text()).toContain(
      "Came back: 3 App releases, 1 Computer file, 2 App permissions.",
    );
    expect(restored.text()).toContain(
      "including any permissions, sign-ins or keys you revoked since",
    );
    expect(restored.text()).toContain(
      "A local backup does not restore an Oyster you deployed.",
    );
    expect(restored.text()).not.toContain("computer.readFile");
  });

  it("brings back data, keys, settings and Computer files as an Oyster of its own", async () => {
    const keychain = memoryKeychain();
    const keys = await startedKeys(source, keychain);
    await writeFile(join(source, ".dev.vars"), "MY_SETTING=kept\n");
    const output = plain();
    await backupLocalOyster([source, "--output", file], output.ui, keychain);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(output.text()).toContain("Whoever has this file has your Oyster");
    expect(output.text()).toContain(`oyster@latest try '${source}'`);

    const target = join(root, "restored");
    await mkdir(target);
    const restored = plain();
    await restoreLocalOyster([file, target], restored.ui);
    expect((await stat(target)).mode & 0o777).toBe(0o700);
    expect(restored.text()).toContain(
      `port ${String(port)}, like the original`,
    );
    expect(chats(target)).toEqual([{ text: "hello from before" }]);
    expect(await text(join(target, ".oyster-owner"))).toBe("owner-key\n");
    expect(await text(join(target, ".dev.vars"))).toBe("MY_SETTING=kept\n");
    expect(await text(join(target, "worker.ts"))).toBe(
      await text(join(source, "worker.ts")),
    );
    const tool = join(target, "computer/site/node_modules/.bin/tool");
    expect(await readlink(tool)).toBe("../tool/cli.js");
    expect((await stat(tool)).mode & 0o111).toBe(0o111);
    // Another machine has another keychain: the file alone must be enough.
    expect(await startedKeys(target, memoryKeychain())).toEqual(keys);
    expect((await lstat(join(target, ".wrangler"))).isSymbolicLink()).toBe(
      true,
    );
    expect(await realpath(join(target, ".wrangler"))).not.toBe(
      await realpath(join(source, ".wrangler")),
    );
    for (const name of ["wrangler.log", "computer.json"])
      await expect(text(join(target, ".oyster", name))).rejects.toMatchObject({
        code: "ENOENT",
      });
    using changed = new DatabaseSync(
      join(trialStateDirectory(target), "v3/do/chats.sqlite"),
    );
    changed.exec("DELETE FROM chats");
    expect(chats(source)).toEqual([{ text: "hello from before" }]);
  });

  it("keeps the keys of an Oyster on a machine without a keychain", async () => {
    const keys = await startedKeys(source, headless);
    await backup();
    await restore(join(root, "restored"));
    expect(await startedKeys(join(root, "restored"), headless)).toEqual(keys);
  });

  it("makes no backup when the keys for its secrets are out of reach", async () => {
    await startedKeys(source, memoryKeychain());
    await expect(backup(headless)).rejects.toThrow(
      /keys for your saved secrets are not reachable here. No backup was made/u,
    );
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    // An early trial kept its key with its settings, which are in the backup.
    await writeFile(join(source, ".dev.vars"), "OYSTER_CREDENTIAL_KEY=early\n");
    await backup(headless);
  });

  it("names its file after the Oyster when none is given", async () => {
    await backup(headless, [source]);
    expect(await readdir(root)).toContainEqual(
      expect.stringMatching(
        /^my-oyster-backup-\d{4}-\d\d-\d\dT\d{4}\.tar\.gz$/u,
      ),
    );
  });

  it("does not save a running Oyster, and says how to stop and start it", async () => {
    await using held = await holdPort();
    await writeFile(
      join(source, ".oyster/origin"),
      `http://127.0.0.1:${String(held.port)}\n`,
    );
    await expect(backup()).rejects.toThrow(
      /may still be running.*No backup was made.*Ctrl-C.*oyster@latest try '.*my-oyster'/u,
    );
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves no file when the Oyster is used while it is saved", async () => {
    const database = join(trialStateDirectory(source), "v3/do/chats.sqlite");
    let tick = 0;
    const writer = setInterval(() => {
      tick += 1;
      void utimes(database, tick, tick);
    }, 1);
    try {
      await expect(backup()).rejects.toThrow(/No backup was made/u);
    } finally {
      clearInterval(writer);
    }
    expect((await readdir(root)).sort()).toEqual(["home", "my-oyster"]);
    expect(await privateStores()).toHaveLength(1);
  });

  it("never replaces a file or a folder", async () => {
    await writeFile(file, "mine");
    await expect(backup()).rejects.toThrow(/already exists/u);
    expect(await text(file)).toBe("mine");
    await expect(
      backup(headless, [
        source,
        "--output",
        join(source, "computer/in.tar.gz"),
      ]),
    ).rejects.toThrow(/inside the Oyster/u);
    await rm(file);
    await backup();
    await expect(restore(source)).rejects.toThrow(/already has files/u);
    await expect(backup(headless, [root])).rejects.toThrow(/is not an Oyster/u);
  });
});

/** Rewrite a real backup the way someone hostile, or a later version, could. */
async function rewritten(
  change: (stage: string) => Promise<void>,
  rename: Readonly<Record<string, string>> = {},
) {
  await backup();
  const stage = join(root, "stage");
  await mkdir(stage);
  await extract({ file, cwd: stage });
  await change(stage);
  const result = join(root, "changed.tar.gz");
  await create(
    {
      file: result,
      cwd: stage,
      gzip: true,
      onWriteEntry: (entry) => {
        entry.path = rename[entry.path] ?? entry.path;
        if (entry.linkpath !== undefined)
          entry.linkpath = rename[entry.linkpath] ?? entry.linkpath;
      },
    },
    (await readdir(stage)).sort(),
  );
  await rm(stage, { recursive: true });
  return result;
}

describe("a file that is not a sound backup", () => {
  const restoresNothing = async (changed: string, reason: RegExp) => {
    const stores = await privateStores();
    const beside = (await readdir(root)).sort();
    await expect(restore(join(root, "target"), changed)).rejects.toThrow(
      reason,
    );
    expect((await readdir(root)).sort()).toEqual(beside);
    expect(await privateStores()).toEqual(stores);
  };

  it("is refused when it is cut short, damaged or something else", async () => {
    await backup();
    const bytes = await readFile(file);
    const broken = join(root, "broken.tar.gz");
    await writeFile(broken, bytes.subarray(0, bytes.length - 100));
    await restoresNothing(broken, /not a complete Oyster backup/u);
    const flipped = Uint8Array.from(bytes);
    const middle = Math.floor(bytes.length / 2);
    flipped[middle] = (flipped[middle] ?? 0) ^ 0xff;
    await writeFile(broken, flipped);
    await restoresNothing(broken, /not a complete Oyster backup/u);
    await writeFile(broken, "holiday notes");
    await restoresNothing(broken, /not a complete Oyster backup/u);
  });

  it("is refused without its owner key", async () => {
    const changed = await rewritten((stage) =>
      rm(join(stage, "private/.oyster-owner")),
    );
    await restoresNothing(changed, /not a complete Oyster backup/u);
  });

  it("leaves no secrets behind when its private files cannot be placed", async () => {
    const changed = await rewritten(async (stage) => {
      await rm(join(stage, "private/.oyster"), { recursive: true });
      await writeFile(join(stage, "private/.oyster"), "not a folder");
    });
    await restoresNothing(changed, /Nothing was restored/u);
  });

  it("says so when a newer Oyster made it", async () => {
    const changed = await rewritten((stage) =>
      writeFile(
        join(stage, "oyster-backup.json"),
        JSON.stringify({ kind: "oyster-backup", format: 2, oyster: "999.0.0" }),
      ),
    );
    await restoresNothing(
      changed,
      /Oyster 999\.0\.0 made this backup.*older Oyster.*oyster@latest restore/u,
    );
  });

  it.each([
    "../escaped",
    "project/../../escaped",
    "/escaped",
    "elsewhere/file",
  ])("cannot write %s", async (path) => {
    const changed = await rewritten(
      (stage) => writeFile(join(stage, "project/aaa"), "escaped"),
      { "project/aaa": path },
    );
    await restoresNothing(changed, /does not belong to an Oyster/u);
    await expect(stat(join(dirname(root), "escaped"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("cannot reach outside through links, while links inside survive", async () => {
    const secret = join(root, "outside");
    await mkdir(secret);
    const changed = await rewritten(async (stage) => {
      const computer = join(stage, "project/computer");
      await mkdir(join(computer, "a/b"), { recursive: true });
      await symlink("a/b", join(computer, "inside"));
      await symlink("../inside", join(computer, "a/up"));
      await symlink("not-there", join(computer, "dangling"));
      await symlink(secret, join(computer, "absolute"));
      await symlink("../../../outside", join(computer, "relative"));
      await symlink("../../private/.oyster-owner", join(computer, "key"));
      await symlink("inside/../../../outside", join(computer, "through"));
      // Outside once the unpacked folder has its own name.
      await symlink("../project/worker.ts", join(stage, "project/top"));
      await symlink("../../project/worker.ts", join(computer, "again"));
    });
    const target = join(root, "target");
    const output = plain();
    await restoreLocalOyster([changed, target], output.ui);
    expect((await readdir(join(target, "computer"))).sort()).toEqual([
      "a",
      "dangling",
      "inside",
      "site",
    ]);
    expect(await readlink(join(target, "computer/a/up"))).toBe("../inside");
    expect(output.text()).toMatch(/left out \(6\): .*computer\/absolute/u);
  });

  it("cannot climb out with a link whose name has an empty step", async () => {
    await backup();
    // `tar` cleans the names it writes, so this one is made by hand.
    const header = randomBytes(512).fill(0);
    new Header({
      path: "project//computer/x",
      linkpath: "../../../outside",
      type: "SymbolicLink",
      mode: 0o777,
      size: 0,
      mtime: new Date(),
    }).encode(header);
    const changed = join(root, "changed.tar.gz");
    const rest = gunzipSync(await readFile(file));
    const archive = new Uint8Array(header.length + rest.length);
    archive.set(header);
    archive.set(rest, header.length);
    await writeFile(changed, gzipSync(archive));
    await restoresNothing(changed, /does not belong to an Oyster/u);
  });

  it("cannot climb out with a link placed below another link", async () => {
    const changed = await rewritten(
      async (stage) => {
        const computer = join(stage, "project/computer");
        await mkdir(join(computer, "a/b"), { recursive: true });
        await symlink("..", join(computer, "a/b/c"));
        await symlink("../../../..", join(computer, "zz"));
      },
      { "project/computer/zz": "project/computer/a/b/c/zz" },
    );
    await restoresNothing(changed, /not a complete Oyster backup/u);
  });

  it("cannot write through a link it brought along", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    const changed = await rewritten(
      async (stage) => {
        await symlink(outside, join(stage, "project/aaa"));
        await writeFile(join(stage, "project/aab"), "escaped");
      },
      { "project/aab": "project/aaa/file" },
    );
    await restore(join(root, "target"), changed);
    expect(await readdir(outside)).toEqual([]);
    expect(await text(join(root, "target/aaa/file"))).toBe("escaped");
  });
});
