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
import { gunzipSync, gzipSync } from "node:zlib";
import { Cli } from "@fungi.computer/lantern";
import { create, extract, Header } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTrialProjectFiles,
  refreshTrialRuntime,
} from "../../src/standalone/trial-project.js";
import {
  backupLocalOyster,
  restoreLocalOyster,
} from "../../src/standalone/trial-backup-cli.js";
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

describe("backup and restore", () => {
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
