import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
import { reportTryFailure, TryError } from "../../src/standalone/try-error.js";
import {
  existsSync,
  watch,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import {
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath, URL } from "node:url";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import type { Buffer } from "node:buffer";
import { encode as encodeBase64Url } from "effect/encoding/Base64Url";
import * as native from "wrangler";
import cmdShim from "cmd-shim";
import { parse as parseJsonc } from "jsonc-parser";
import { createCredentialSealer } from "@fungi.computer/veil/credential-store";
import { PassThrough } from "node:stream";
import { Cli } from "@fungi.computer/lantern";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  tryOyster,
  prepareTryModelKeyCustody,
  type TryEffects,
} from "../../src/standalone/try-cli.js";
import type { TrialKeychain } from "../../src/standalone/trial-keychain.js";
import {
  trialRuntimeDirectory,
  trialStateDirectory,
  trialWorkerConfigurationFile,
} from "../../src/standalone/try-custody.js";
import { resetLocalOyster } from "../../src/standalone/trial-reset.js";
import {
  readTrialOwnManifest,
  trialProjectManifest,
  resolveTrialPackageDirectories,
} from "../../src/standalone/trial-dependencies.js";
import { CleanupError } from "../../src/build/process-group.js";
import { noCheckBrowserNotice } from "../../src/boot-gate.js";
import { InstallationObservationError } from "../../src/installation-client.js";
import { freePort, holdPort } from "./free-port.js";
import { startSignInLink } from "../../src/standalone/sign-in-link.js";
import { StarterSourceError } from "../../src/standalone/local-desktop.js";

let root: string;
let home: string;
beforeEach(() => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (/^\/api\/installations\/[^/]+\/ui-check$/u.test(url.pathname))
        return Promise.resolve(new Response(null, { status: 404 }));
      return realFetch(input, init);
    },
  );

  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  mkdirSync(scratch, { recursive: true });
  root = mkdtempSync(join(scratch, "oyster-try-test-"));
  home = mkdtempSync(join(scratch, "oyster-try-home-"));
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A piped terminal: plain lines, the same as CI. */
function plain() {
  const stream = new PassThrough();
  const chunks: string[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  const ui = new Cli({ brand: "fungi", output: stream, interactive: false });
  return { ui, text: () => chunks.join("") };
}

const cancellations = new WeakMap<TryEffects, AbortController>();

function runTry(args: readonly string[], fake: TryEffects, ui: Cli) {
  return tryOyster(args, fake, ui, cancellations.get(fake)?.signal);
}

function effects(overrides: Partial<TryEffects> = {}) {
  const controller = new AbortController();
  const stop = vi.fn(() => Promise.resolve());
  const fake = {
    startServer: vi.fn(() =>
      Promise.resolve({ stop, exited: new Promise<number | null>(vi.fn()) }),
    ),
    installHello: vi.fn(() => Promise.resolve(201)),
    installDesktop: vi.fn(() => Promise.resolve("ready" as const)),
    installStarter: vi.fn(() => Promise.resolve("installed" as const)),
    reportStarters: vi.fn(() => Promise.resolve()),
    takeRetries: vi.fn((): Promise<readonly string[]> => Promise.resolve([])),
    startComputer: vi.fn(() =>
      Promise.resolve({ stop: vi.fn(() => Promise.resolve()) }),
    ),
    modelSetup: vi.fn(() => Promise.resolve("ready" as const)),
    signInLink: vi.fn(() => {
      setImmediate(() => {
        controller.abort();
      });
      return Promise.resolve({
        url: "http://127.0.0.1:1/once",
        close: vi.fn(() => Promise.resolve()),
      });
    }),
    open: vi.fn(),
    portFree: vi.fn(() => Promise.resolve(true)),
    ...overrides,
  } satisfies TryEffects;
  cancellations.set(fake, controller);
  return { fake, stop, controller };
}

it("prepares Hello and Tourtois while Oyster starts, then waits before installing", async () => {
  const ready = Promise.withResolvers<undefined>();
  const prepared = new Set<string>();
  const installed = new Set<string>();
  const fixture = effects({
    startServer: async () => {
      await ready.promise;
      return {
        stop: () => Promise.resolve(),
        exited: new Promise<number | null>(() => undefined),
      };
    },
    installHello: async (input) => {
      prepared.add("Hello");
      await input.beforeInstall?.();
      installed.add("Hello");
      return 201;
    },
    installDesktop: async (input) => {
      prepared.add("Tourtois");
      await input.beforeInstall?.();
      installed.add("Tourtois");
      return "ready";
    },
  });
  const terminal = plain();
  const running = runTry(
    [join(root, "overlap"), "--no-open"],
    fixture.fake,
    terminal.ui,
  );
  try {
    await expect
      .poll(() => terminal.text().includes("Starting Oyster"), {
        timeout: 10_000,
      })
      .toBe(true);
    await expect
      .poll(() => [...prepared].sort())
      .toEqual(["Hello", "Tourtois"]);
    expect(installed.size).toBe(0);
    ready.resolve(undefined);
    await running;
    expect([...installed].sort()).toEqual(["Hello", "Tourtois"]);
  } finally {
    ready.resolve(undefined);
    fixture.controller.abort();
    await running;
  }
});

it("keeps the selected package's Wrangler pin", async () => {
  const own = await readTrialOwnManifest();
  const selected = {
    ...own,
    version: "9.8.7",
    peerDependencies: {
      ...own.peerDependencies,
      effect: "4.0.2",
      hono: "^4.13.5",
    },
    peerDependenciesMeta: {
      effect: { optional: true },
      hono: { optional: true },
    },
    dependencies: { ...own.dependencies, wrangler: "4.173.1" },
  };
  const manifest = trialProjectManifest(selected);
  expect(manifest.dependencies["@fungi.computer/oyster"]).toBe(
    selected.version,
  );
  expect(manifest.dependencies.wrangler).toBe(selected.dependencies.wrangler);
  expect(manifest.dependencies.effect).toBeUndefined();
  expect(manifest.dependencies.hono).toBeUndefined();
  expect(manifest).not.toHaveProperty("overrides");
});

describe("oyster try", () => {
  it("scaffolds the exact Wrangler version Oyster uses", async () => {
    const directory = join(root, "wrangler-pin");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const schema = z.object({ dependencies: z.record(z.string(), z.string()) });
    const own = schema.parse(
      JSON.parse(
        await readFile(new URL("../../package.json", import.meta.url), "utf8"),
      ),
    );
    const project = schema.parse(
      JSON.parse(await readFile(join(directory, "package.json"), "utf8")),
    );
    expect(project.dependencies.wrangler).toBe(own.dependencies.wrangler);
  });

  it("aligns Truffle with Wrangler's Miniflare in the trial", async () => {
    const wrangler = z
      .object({ dependencies: z.object({ miniflare: z.string() }) })
      .parse(
        JSON.parse(
          await readFile(
            new URL(
              "../../node_modules/wrangler/package.json",
              import.meta.url,
            ),
            "utf8",
          ),
        ),
      );
    const truffle = z
      .object({ dependencies: z.object({ miniflare: z.string() }) })
      .parse(
        JSON.parse(
          await readFile(
            new URL("../../../../runtimes/local/package.json", import.meta.url),
            "utf8",
          ),
        ),
      );
    expect(truffle.dependencies.miniflare).toBe(
      wrangler.dependencies.miniflare,
    );
  });

  it("shares one private package store across the desktop and starter builds of each trial", async () => {
    const stores: string[] = [];
    for (const name of ["first", "second"]) {
      const directory = join(root, name);
      const received: string[] = [];
      const fixture = effects({
        installDesktop: (input) => {
          received.push(input.packageStoreDirectory);
          return Promise.resolve("ready" as const);
        },
        installStarter: (_app, input) => {
          received.push(input.packageStoreDirectory);
          return Promise.resolve("installed" as const);
        },
      });
      await runTry([directory, "--no-open"], fixture.fake, plain().ui);
      const store = join(directory, ".oyster", "package-store");
      expect(received).toEqual(Array<string>(8).fill(store));
      stores.push(store);
    }
    expect(stores[0]).not.toBe(stores[1]);
  });

  it("installs Settings alone first, then keeps at most two builds in flight", async () => {
    const permits = new Map(
      [
        "settings",
        "grove",
        "prints",
        "inkcap",
        "trellis",
        "bonsai",
        "shed",
      ].map((id) => [id, Promise.withResolvers<"installed">()] as const),
    );
    const first = Promise.withResolvers<undefined>();
    const third = Promise.withResolvers<undefined>();
    const complete = Promise.withResolvers<undefined>();
    const started: string[] = [];
    let active = 0;
    let peak = 0;
    let finished = 0;
    const fixture = effects({
      signInLink: () =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: () => Promise.resolve(),
        }),
      installStarter: async (app) => {
        started.push(app.installationId);
        active += 1;
        peak = Math.max(peak, active);
        if (started.length === 1) first.resolve(undefined);
        if (started.length === 3) third.resolve(undefined);
        const permit = permits.get(app.installationId);
        if (permit === undefined) throw new Error("Unexpected starter App");
        const result = await permit.promise;
        active -= 1;
        if (++finished === 7) complete.resolve(undefined);
        return result;
      },
    });
    const running = runTry(
      [join(root, "slots"), "--no-open"],
      fixture.fake,
      plain().ui,
    );
    try {
      await first.promise;
      await new Promise<void>((done) => setImmediate(done));
      expect(started).toEqual(["settings"]);
      permits.get("settings")?.resolve("installed");
      await third.promise;
      expect(started).toEqual(["settings", "grove", "prints"]);
      expect(active).toBe(2);
    } finally {
      for (const permit of permits.values()) permit.resolve("installed");
      await complete.promise;
      await new Promise<void>((done) => setImmediate(done));
      fixture.controller.abort();
      await running;
    }
    expect(peak).toBe(2);
  });

  it("publishes concurrent starter progress in order without overlapping writes", async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    let calls = 0;
    let active = 0;
    let peak = 0;
    const fixture = effects({
      signInLink: () =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: () => Promise.resolve(),
        }),
      reportStarters: async () => {
        active += 1;
        peak = Math.max(peak, active);
        if (++calls === 2) {
          entered.resolve(undefined);
          await release.promise;
        }
        active -= 1;
      },
    });
    const running = runTry(
      [join(root, "reports"), "--no-open"],
      fixture.fake,
      plain().ui,
    );
    try {
      await entered.promise;
      await new Promise<void>((done) => setImmediate(done));
      expect(peak).toBe(1);
    } finally {
      release.resolve(undefined);
      await new Promise<void>((done) => setImmediate(done));
      fixture.controller.abort();
      await running;
    }
    expect(peak).toBe(1);
  });

  it("starts one Computer and stops it before the Oyster server", async () => {
    const stopped: string[] = [];
    const fixture = effects({
      startComputer: vi.fn(() =>
        Promise.resolve({
          stop: () => {
            stopped.push("computer");
            return Promise.resolve();
          },
        }),
      ),
      startServer: vi.fn(() =>
        Promise.resolve({
          stop: () => {
            stopped.push("server");
            return Promise.resolve();
          },
          exited: new Promise<number | null>(() => undefined),
        }),
      ),
    });
    await runTry(
      [join(root, "computer"), "--no-open"],
      fixture.fake,
      plain().ui,
    );
    expect(fixture.fake.startComputer).toHaveBeenCalledOnce();
    expect(stopped).toEqual(["computer", "server"]);
  });

  it("keeps Oyster usable and explains a refused sandbox startup", async () => {
    const fixture = effects({
      startComputer: vi.fn(() =>
        Promise.reject(new Error("Workspace sandbox unavailable")),
      ),
    });
    const output = plain();
    await runTry(
      [join(root, "no-runtime"), "--no-open"],
      fixture.fake,
      output.ui,
    );
    expect(output.text()).toContain(
      "The Computer runtime is unavailable (Workspace sandbox unavailable)",
    );
    expect(output.text()).toContain(
      "Shed is installed, but it needs the local Computer, which did not start. What you can do: https://docs.fungi.computer/troubleshooting/#files-are-visible-but-a-command-will-not-run",
    );
    expect(fixture.fake.installDesktop).toHaveBeenCalledOnce();
    expect(fixture.stop).toHaveBeenCalledOnce();
  });

  it("prepares Hello and Tourtois together before offering sign-in", async () => {
    const entered = Promise.withResolvers<undefined>();
    const hello = Promise.withResolvers<number>();
    const desktop = Promise.withResolvers<"ready">();
    const fixture = effects({
      installHello: () => {
        entered.resolve(undefined);
        return hello.promise;
      },
      installDesktop: vi.fn(() => desktop.promise),
    });
    const running = runTry([join(root, "parallel")], fixture.fake, plain().ui);
    try {
      await entered.promise;
      expect(fixture.fake.installDesktop).toHaveBeenCalledOnce();
      expect(fixture.fake.signInLink).not.toHaveBeenCalled();
      hello.resolve(201);
      await hello.promise;
      expect(fixture.fake.signInLink).not.toHaveBeenCalled();
    } finally {
      hello.resolve(201);
      desktop.resolve("ready");
      await running;
    }
  });

  it("writes direct links to the fetched runtime without a project lock", async () => {
    const directory = join(root, "linked");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const directories = await resolveTrialPackageDirectories();
    for (const [name, target] of Object.entries(directories))
      expect(await realpath(join(directory, "node_modules", name))).toBe(
        target,
      );
    await expect(
      readFile(join(directory, "package-lock.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("repairs changed runtime links on restart and keeps the owner key", async () => {
    const directory = join(root, "rebound");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const owner = await readFile(join(directory, ".oyster-owner"), "utf8");
    const link = join(trialRuntimeDirectory(directory), "node_modules/pnpm");
    await rm(link, { recursive: true, force: true });
    await mkdir(link);
    await writeFile(join(link, "stale"), "old copy");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const directories = await resolveTrialPackageDirectories();
    expect(await realpath(link)).toBe(directories.pnpm);
    expect(await readFile(join(directory, ".oyster-owner"), "utf8")).toBe(
      owner,
    );
  });

  it("does not force the running Oyster's Miniflare onto an explicitly selected package", async () => {
    const directory = join(root, "plain");
    await runTry(
      [directory, "--no-open", "--package", "9.8.7"],
      effects().fake,
      plain().ui,
    );
    expect(
      JSON.parse(await readFile(join(directory, "package.json"), "utf8")),
    ).not.toHaveProperty("overrides");
  });

  it("scaffolds once, then restarts the same Oyster with the same key", async () => {
    const directory = join(root, "my-oyster");
    const first = effects();
    await runTry([directory, "--no-open"], first.fake, plain().ui);

    const manifest = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(await readFile(join(directory, "package.json"), "utf8")),
      );
    expect(Object.keys(manifest.dependencies)).toEqual(
      expect.arrayContaining([
        "@fungi.computer/oyster",
        "pnpm",
        "react",
        "react-dom",
        "wrangler",
      ]),
    );
    expect(manifest.dependencies).not.toHaveProperty(
      "@fungi.computer/computer",
    );
    expect(manifest.dependencies).not.toHaveProperty("@fungi.computer/truffle");
    await expect(
      readFile(join(directory, "worker.ts"), "utf8"),
    ).resolves.toContain("@fungi.computer/oyster");
    await expect(
      readFile(join(directory, "wrangler.jsonc"), "utf8"),
    ).resolves.toContain("worker.ts");
    const config = z
      .object({ define: z.record(z.string(), z.string()) })
      .parse(
        parseJsonc(await readFile(join(directory, "wrangler.jsonc"), "utf8")),
      );
    expect(config.define["process.env.NODE_ENV"]).toBe(
      JSON.stringify("production"),
    );
    const keyPath = join(directory, ".oyster-owner");
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    const key = (await readFile(keyPath, "utf8")).trim();
    expect(key).toMatch(/^[0-9a-f]{48}$/u);

    expect(first.fake.startServer).toHaveBeenCalledWith(
      expect.objectContaining({
        directory,
        port: 8787,
        key,
        verbose: false,
      }),
    );
    expect(first.fake.installHello).toHaveBeenCalledWith(
      expect.objectContaining({
        directory,
        url: "http://127.0.0.1:8787",
        key,
      }),
    );
    expect(first.fake.open).not.toHaveBeenCalled();
    expect(first.stop).toHaveBeenCalledTimes(1);

    const second = effects();
    const output = plain();
    await runTry([directory, "--no-open"], second.fake, output.ui);

    expect(second.fake.startServer).toHaveBeenCalledWith(
      expect.objectContaining({
        directory,
        port: 8787,
        key,
        verbose: false,
      }),
    );
    expect((await readFile(keyPath, "utf8")).trim()).toBe(key);
    expect(output.text()).not.toContain(key);
    expect(second.stop).toHaveBeenCalledTimes(1);
  });

  it("changes no file of a project someone deploys from, and still starts its local Oyster", async () => {
    const directory = join(root, "deployed");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const owned = {
      "package.json": '{"dependencies":{"@fungi.computer/oyster":"0.91.1"}}',
      "package-lock.json": '{"lockfileVersion":3}',
      "worker.ts": "// my Worker",
      "wrangler.jsonc": '{"vars":{"OYSTER_ORIGIN":"https://mine.example"}}',
      "node_modules/@fungi.computer/oyster/package.json":
        '{"version":"0.91.1"}',
      "hello-app/user.ts": "// my edits",
    };
    await rm(join(directory, "node_modules"), { recursive: true });
    for (const [name, content] of Object.entries(owned)) {
      mkdirSync(dirname(join(directory, name)), { recursive: true });
      writeFileSync(join(directory, name), content);
    }
    const ignored = await readFile(join(directory, ".gitignore"), "utf8");
    const key = await readFile(join(directory, ".oyster-owner"), "utf8");
    const entries = (await readdir(directory)).sort();

    const next = effects({
      startServer: vi.fn(async () => {
        const runtime = trialRuntimeDirectory(directory);
        const shipped = new URL(
          "../../examples/standalone/wrangler.jsonc",
          import.meta.url,
        );
        // The local Oyster runs this version's configuration and packages.
        expect(
          await readFile(trialWorkerConfigurationFile(directory), "utf8"),
        ).toBe(await readFile(shipped, "utf8"));
        expect(
          await realpath(join(runtime, "node_modules/@fungi.computer/oyster")),
        ).toBe(
          (await resolveTrialPackageDirectories())["@fungi.computer/oyster"],
        );
        return {
          stop: () => Promise.resolve(),
          exited: new Promise<number | null>(() => undefined),
        };
      }),
    });
    await runTry([directory, "--no-open"], next.fake, plain().ui);

    expect(next.fake.startServer).toHaveBeenCalledOnce();
    for (const [name, content] of Object.entries(owned))
      expect(await readFile(join(directory, name), "utf8"), name).toBe(content);
    expect(await readFile(join(directory, ".gitignore"), "utf8")).toBe(ignored);
    expect(await readFile(join(directory, ".oyster-owner"), "utf8")).toBe(key);
    expect((await readdir(directory)).sort()).toEqual(entries);
  });

  it("repairs the commands an earlier restore wrote, and says so once", async () => {
    const directory = join(root, "broken");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const packages = await resolveTrialPackageDirectories();
    const launcher = join(directory, "node_modules/.bin/oyster");
    const good = await readFile(launcher, "utf8");
    // As the old restore did: written one folder deeper, then moved up.
    const deeper = join(directory, "node_modules/.stage/bin/oyster");
    await cmdShim(
      join(
        packages["@fungi.computer/oyster"] ?? "",
        "dist/standalone/install-apps-bin.js",
      ),
      deeper,
    );
    writeFileSync(launcher, await readFile(deeper, "utf8"));
    const output = plain();
    await runTry([directory, "--no-open"], effects().fake, output.ui);
    expect(output.text()).toContain("Repaired the commands");
    expect(await readFile(launcher, "utf8")).toBe(good);
    const after = plain();
    await runTry([directory, "--no-open"], effects().fake, after.ui);
    expect(after.text()).not.toContain("Repaired the commands");
  });

  it("names why the commands could not be repaired, and still starts", async () => {
    const directory = join(root, "unwritable");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const modules = join(directory, "node_modules");
    chmodSync(modules, 0o500);
    try {
      const output = plain();
      const next = effects();
      await runTry([directory, "--no-open"], next.fake, output.ui);
      expect(output.text()).toContain("could not be repaired");
      expect(output.text()).toContain("EACCES");
      expect(next.fake.startServer).toHaveBeenCalledOnce();
    } finally {
      chmodSync(modules, 0o700);
    }
  });

  it("refuses an older Oyster than the one that last saved data here", async () => {
    const directory = join(root, "newer");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    writeFileSync(join(directory, ".oyster", "version"), "999.0.0\n");
    const older = effects();
    await expect(
      runTry([directory, "--no-open"], older.fake, plain().ui),
    ).rejects.toThrow(/Oyster 999\.0\.0 last ran .*oyster@latest try/u);
    expect(older.fake.startServer).not.toHaveBeenCalled();
  });

  describe("saved data", () => {
    /** A project with a stored database, as a run on `port` leaves it. */
    async function withData(name: string, port: number) {
      const directory = join(root, name);
      await runTry(
        [directory, "--no-open", "--port", String(port)],
        effects().fake,
        plain().ui,
      );
      const database = join(
        trialStateDirectory(directory),
        "v3/do/chats.sqlite",
      );
      mkdirSync(dirname(database), { recursive: true });
      using store = new DatabaseSync(database);
      store.exec("CREATE TABLE chats (text TEXT)");
      store.prepare("INSERT INTO chats VALUES (?)").run("my old chat");
      return {
        directory,
        chats: () => {
          using saved = new DatabaseSync(database, { readOnly: true });
          return saved.prepare("SELECT text FROM chats").all();
        },
        database,
      };
    }
    const kept = [{ text: "my old chat" }];

    it.each([
      ["another port", ["--port", "8801"]],
      ["another port and package", ["--port", "8801", "--package", "0.91.1"]],
      ["another port, verbose", ["--port", "8801", "--verbose"]],
      ["the default port, named", ["--port", "8787"]],
    ])("keeps every chat when asked for %s", async (_name, flags) => {
      const project = await withData("moved", 8800);
      const next = effects();
      const refused = runTry(
        [project.directory, "--no-open", ...flags],
        next.fake,
        plain().ui,
      );
      await expect(refused).rejects.toThrow(
        /belongs to port 8800.*Nothing was changed or deleted\..*--port 8800/u,
      );
      expect(next.fake.startServer).not.toHaveBeenCalled();
      expect(project.chats()).toEqual(kept);
      const again = effects();
      await runTry(
        [project.directory, "--no-open", "--port", "8800"],
        again.fake,
        plain().ui,
      );
      expect(again.fake.startServer).toHaveBeenCalledOnce();
      expect(project.chats()).toEqual(kept);
    });

    it("starts on the port the data was made on when none is named", async () => {
      const project = await withData("remembered", 8800);
      const next = effects();
      await runTry([project.directory, "--no-open"], next.fake, plain().ui);
      expect(next.fake.startServer).toHaveBeenCalledWith(
        expect.objectContaining({ port: 8800 }),
      );
      expect(project.chats()).toEqual(kept);
    });

    it("never sends an Oyster with data to another port when its own is taken", async () => {
      const project = await withData("taken", 8800);
      const busy = effects({ portFree: () => Promise.resolve(false) });
      const failure = await runTry(
        [project.directory, "--no-open"],
        busy.fake,
        plain().ui,
      ).catch((cause: unknown) => cause);
      expect(String(failure)).toContain("already running in another terminal");
      expect(String(failure)).toContain(
        `try '${project.directory}' --port 8800 --no-open`,
      );
      expect(String(failure)).toContain("try <folder> --port 8801");
      expect(project.chats()).toEqual(kept);
    });

    it("keeps data that has no recorded address", async () => {
      const project = await withData("unmarked", 8800);
      await rm(join(project.directory, ".oyster", "origin"));
      await expect(
        runTry([project.directory, "--no-open"], effects().fake, plain().ui),
      ).rejects.toThrow(/Nothing was changed or deleted/u);
      expect(project.chats()).toEqual(kept);
    });

    it("deletes only on reset, after naming what goes and being told yes", async () => {
      const port = await freePort();
      const project = await withData("reset", port);
      const asked = plain();
      await resetLocalOyster([project.directory], asked.ui);
      expect(asked.text()).toContain("every chat and Agent");
      expect(asked.text()).toContain("installed Apps with their data");
      expect(asked.text()).toContain("Nothing was deleted.");
      expect(project.chats()).toEqual(kept);

      const key = await readFile(
        join(project.directory, ".oyster-owner"),
        "utf8",
      );
      const confirmed = plain();
      await resetLocalOyster([project.directory, "--yes"], confirmed.ui);
      expect(confirmed.text()).toMatch(/every chat and Agent[\s\S]*Deleted\./u);
      expect(existsSync(project.database)).toBe(false);
      expect(
        await readFile(join(project.directory, ".oyster-owner"), "utf8"),
      ).toBe(key);
      const elsewhere = effects();
      await runTry(
        [project.directory, "--no-open", "--port", "8801"],
        elsewhere.fake,
        plain().ui,
      );
      expect(elsewhere.fake.startServer).toHaveBeenCalledOnce();
    });

    it("does not reset an Oyster whose port is in use, or a folder that is not one", async () => {
      await using held = await holdPort();
      const project = await withData("running", held.port);
      await expect(
        resetLocalOyster([project.directory, "--yes"], plain().ui),
      ).rejects.toThrow(/may still be running.*Nothing was deleted/u);
      expect(project.chats()).toEqual(kept);
      await expect(
        resetLocalOyster([join(root, "nothing"), "--yes"], plain().ui),
      ).rejects.toThrow(/is not an Oyster/u);
    });
  });

  it("restarts from inside the directory without naming it", async () => {
    const directory = join(root, "inside");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const again = effects();
    vi.spyOn(process, "cwd").mockReturnValue(directory);
    try {
      await runTry(["--no-open"], again.fake, plain().ui);
    } finally {
      vi.restoreAllMocks();
    }

    expect(again.fake.startServer).toHaveBeenCalledTimes(1);
  });

  it("refuses a non-empty directory it did not create", async () => {
    const directory = join(root, "busy");
    mkdirSync(directory);
    writeFileSync(join(directory, "notes.txt"), "mine");
    const { fake } = effects();
    await expect(runTry([directory], fake, plain().ui)).rejects.toThrow(
      /already has files/u,
    );
  });

  it("names a busy port and stops nothing it did not start", async () => {
    const { fake } = effects({ portFree: () => Promise.resolve(false) });
    await expect(
      runTry([join(root, "x"), "--port", "9000"], fake, plain().ui),
    ).rejects.toThrow(/Port 9000 .* already in use/u);
    expect(fake.startServer).not.toHaveBeenCalled();
  });

  it.each(["approval-required", "disabled", "unavailable", "deleted"] as const)(
    "offers recovery for an existing %s desktop without claiming it was built",
    async (state) => {
      const output = plain();
      const { fake } = effects({
        installDesktop: () => Promise.resolve(state),
      });
      await runTry([join(root, state), "--no-open"], fake, output.ui);
      expect(output.text()).toContain("Oyster needs desktop repair");
      expect(output.text()).toContain("Preparing recovery sign-in");
      if (state === "deleted") {
        expect(output.text()).toContain("Tourtois was removed");
        expect(output.text()).toContain("/apps/hello/");
        expect(output.text()).not.toContain(
          "/api/installations/tourtois/grants",
        );
      } else
        expect(output.text()).toContain("/api/installations/tourtois/grants");
      expect(output.text()).not.toContain("Oyster is running");
      expect(output.text()).not.toContain("could not be built");
      expect(fake.open).not.toHaveBeenCalled();
    },
  );

  it("retains sign-in and the running Oyster when browser launching fails", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const output = plain();
      const { fake } = effects({
        open: (_url, failed) => {
          failed();
        },
      });
      await runTry([join(root, "browser")], fake, output.ui);
      expect(output.text()).toContain("The browser did not open");
      expect(output.text()).toContain("http://127.0.0.1:1/once");
      expect(output.text()).toContain("Oyster is running");
    } finally {
      if (descriptor === undefined)
        Reflect.deleteProperty(process.stdout, "isTTY");
      else Object.defineProperty(process.stdout, "isTTY", descriptor);
    }
  });

  it("cancels both App preparations and refuses sign-in after server death", async () => {
    const exit = Promise.withResolvers<number | null>();
    const helloEntered = Promise.withResolvers<undefined>();
    const desktopEntered = Promise.withResolvers<undefined>();
    const cleaned: string[] = [];
    const waitForExit = async (name: string, signal: AbortSignal) => {
      await new Promise<void>((done) => {
        signal.addEventListener(
          "abort",
          () => {
            done();
          },
          { once: true },
        );
      });
      cleaned.push(name);
      signal.throwIfAborted();
    };
    const output = plain();
    const stop = vi.fn(() => Promise.resolve());
    const { fake } = effects({
      startServer: () => Promise.resolve({ stop, exited: exit.promise }),
      installHello: async ({ signal }) => {
        helloEntered.resolve(undefined);
        if (signal === undefined)
          throw new Error("Startup must supply cancellation");
        await waitForExit("hello", signal);
        return 201;
      },
      installDesktop: async ({ signal }) => {
        desktopEntered.resolve(undefined);
        await waitForExit("desktop", signal);
        return "ready";
      },
    });
    const running = runTry([join(root, "dead")], fake, output.ui);
    const rejected = expect(running).rejects.toThrow(
      "Oyster stopped unexpectedly during setup",
    );
    await Promise.all([helloEntered.promise, desktopEntered.promise]);
    exit.resolve(1);
    await rejected;
    expect(cleaned.sort()).toEqual(["desktop", "hello"]);
    expect(fake.signInLink).not.toHaveBeenCalled();
    expect(output.text()).not.toContain("Oyster is running");
    expect(stop).toHaveBeenCalledOnce();
  });

  it("says once that offline checks kept every saved App", async () => {
    const output = plain();
    let stopTrial = () => undefined;
    const fixture = effects({
      signInLink: vi.fn(() =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: vi.fn(() => Promise.resolve()),
        }),
      ),
      installDesktop: (input) => {
        input.warn({ app: "Tourtois", reason: "offline" });
        return Promise.resolve("ready" as const);
      },
      installStarter: (app, input) => {
        input.warn({ app: app.displayName, reason: "offline" });
        if (app.installationId === "shed") setTimeout(stopTrial, 100);
        return Promise.resolve("installed" as const);
      },
    });
    stopTrial = () => {
      fixture.controller.abort();
    };
    await runTry([join(root, "offline"), "--no-open"], fixture.fake, output.ui);
    const text = output.text();
    expect(text.match(/Couldn't check for newer Apps/gu)).toHaveLength(1);
    expect(text).toContain("(Tourtois, Settings, ");
    expect(text).toContain(": offline; keeping the saved ones.");
  });

  it("says once, in plain words, which installed App's screen check did not finish", async () => {
    const output = plain();
    let stopTrial = () => undefined;
    const fixture = effects({
      signInLink: vi.fn(() =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: vi.fn(() => Promise.resolve()),
        }),
      ),
      installHello: (input) => {
        input.onUiCheck?.({ kind: "not_checked", code: "boot_timeout" });
        return Promise.resolve(201);
      },
      installDesktop: (input) => {
        input.onUiCheck?.({ kind: "passed" });
        return Promise.resolve("ready" as const);
      },
      installStarter: (app, input) => {
        input.onUiCheck?.(
          app.installationId === "grove" || app.installationId === "prints"
            ? { kind: "not_checked", code: "boot_runner_unavailable" }
            : { kind: "passed" },
        );
        if (app.installationId === "shed") setTimeout(stopTrial, 100);
        return Promise.resolve("installed" as const);
      },
    });
    stopTrial = () => {
      fixture.controller.abort();
    };
    await runTry(
      [join(root, "unchecked"), "--no-open"],
      fixture.fake,
      output.ui,
    );
    const text = output.text();
    expect(
      text.match(
        /Hello is installed, but Oyster has not checked that its screen opens: the check did not finish within 10 seconds\./gu,
      ),
    ).toHaveLength(1);
    // Two Apps met no browser: one calm sentence, not a warning for each.
    expect(text.split(noCheckBrowserNotice)).toHaveLength(2);
    expect(text).not.toContain("grove is installed, but");
    expect(text).not.toContain("Tourtois is installed, but");
    expect(text).not.toContain("boot_timeout");
  });

  describe("first-run screen checks in the background", () => {
    const deferred = {
      kind: "not_checked" as const,
      code: "boot_deferred" as const,
    };
    /** Stubs only the owner's ui-check route; `answer` decides each reply. */
    function stubUiCheck(
      answer: (
        installationId: string,
        signal: AbortSignal,
      ) => Promise<Response>,
    ) {
      const calls: string[] = [];
      const real = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const url = new URL(
            input instanceof Request ? input.url : String(input),
          );
          const match = /^\/api\/installations\/([^/]+)\/ui-check$/u.exec(
            url.pathname,
          );
          if (match?.[1] === undefined) return real(input, init);
          calls.push(match[1]);
          return answer(match[1], init?.signal ?? new AbortController().signal);
        },
      );
      return calls;
    }
    function deferringFixture(
      controllerRef: { stop: () => void },
      installStarter: TryEffects["installStarter"] = () =>
        Promise.resolve("installed"),
    ) {
      const fixture = effects({
        signInLink: vi.fn(() =>
          Promise.resolve({
            url: "http://127.0.0.1:1/once",
            close: vi.fn(() => Promise.resolve()),
          }),
        ),
        installHello: (input) => {
          input.onUiCheck?.(deferred);
          return Promise.resolve(201);
        },
        installDesktop: (input) => {
          input.onUiCheck?.(deferred);
          return Promise.resolve("ready" as const);
        },
        installStarter,
      });
      controllerRef.stop = () => {
        fixture.controller.abort();
      };
      return fixture;
    }
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("reports Oyster running before a pending check finishes, then runs each check once", async () => {
      const release = Promise.withResolvers<undefined>();
      const calls = stubUiCheck(async () => {
        await release.promise;
        return Response.json({ kind: "passed" });
      });
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref);
      const output = plain();
      const running = runTry(
        [join(root, "background-pass"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      await expect
        .poll(() => output.text().includes("Oyster is running"), {
          timeout: 10_000,
        })
        .toBe(true);
      // Both checks are still pending: nothing has been reported as a result.
      expect(calls.sort()).toEqual(["hello", "tourtois"]);
      expect(output.text()).not.toContain("is installed, but");
      // A check that takes longer says what it is waiting for, then its result.
      await expect
        .poll(() => output.text(), { timeout: 10_000 })
        .toContain(
          "Checking in the background that Hello and Tourtois open. The first check on a machine downloads a browser, which can take a few minutes. You can use Oyster meanwhile.",
        );
      expect(output.text()).not.toContain("Checked: Hello and Tourtois open.");
      release.resolve(undefined);
      await expect
        .poll(() => output.text(), { timeout: 10_000 })
        .toContain("Checked: Hello and Tourtois open.");
      ref.stop();
      await running;
      expect(calls.sort()).toEqual(["hello", "tourtois"]);
      expect(output.text()).not.toContain("is installed, but");
    });

    it("builds the other Apps meanwhile, but installs them once the browser is there", async () => {
      const release = Promise.withResolvers<undefined>();
      stubUiCheck(async () => {
        await release.promise;
        return Response.json({ kind: "passed" });
      });
      const built: string[] = [];
      const installed: string[] = [];
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref, async (app, input) => {
        built.push(app.installationId);
        await input.beforeInstall?.();
        installed.push(app.installationId);
        return "installed";
      });
      const running = runTry(
        [join(root, "background-starters"), "--no-open"],
        fixture.fake,
        plain().ui,
      );
      await expect
        .poll(() => built.length, { timeout: 10_000 })
        .toBeGreaterThan(1);
      expect(built[0]).toBe("settings");
      expect(installed).toEqual([]);
      release.resolve(undefined);
      await expect
        .poll(() => installed.length, { timeout: 10_000 })
        .toBeGreaterThan(1);
      expect(installed[0]).toBe("settings");
      ref.stop();
      await running;
    });

    it("says once, for both Apps, that no browser could check them", async () => {
      stubUiCheck(() =>
        Promise.resolve(
          Response.json({
            kind: "not_checked",
            code: "boot_runner_unavailable",
          }),
        ),
      );
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref);
      const output = plain();
      const running = runTry(
        [join(root, "background-no-browser"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      await expect
        .poll(() => output.text(), { timeout: 10_000 })
        .toContain("Oyster is running");
      await expect
        .poll(() => output.text(), { timeout: 10_000 })
        .toContain(noCheckBrowserNotice);
      ref.stop();
      await running;
      expect(output.text().split(noCheckBrowserNotice)).toHaveLength(2);
      expect(output.text()).not.toContain("is installed, but Oyster has not");
      expect(output.text()).not.toContain("Checked:");
    });

    it("says a failed background check once, in plain words", async () => {
      const calls = stubUiCheck((installationId) =>
        Promise.resolve(
          Response.json(
            installationId === "hello"
              ? {
                  kind: "failed",
                  code: "ui_mount_failed",
                }
              : { kind: "passed" },
          ),
        ),
      );
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref);
      const output = plain();
      const running = runTry(
        [join(root, "background-fail"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      await expect
        .poll(
          () => output.text().includes("Hello is installed, but its screen"),
          { timeout: 10_000 },
        )
        .toBe(true);
      ref.stop();
      await running;
      expect(
        output
          .text()
          .match(
            /Hello is installed, but its screen did not open when Oyster checked it\./gu,
          ),
      ).toHaveLength(1);
      expect(output.text()).not.toContain("Tourtois is installed, but");
      expect(calls.sort()).toEqual(["hello", "tourtois"]);
    });

    it("shows the recorded cause of a thrown background check once", async () => {
      stubUiCheck((id) =>
        Promise.resolve(
          Response.json(
            id === "hello"
              ? {
                  kind: "failed",
                  code: "ui_check_failed",
                  cause: "browser closed",
                }
              : { kind: "passed" },
          ),
        ),
      );
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref);
      const output = plain();
      const running = runTry(
        [join(root, "background-cause"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      await expect
        .poll(() => output.text().includes("browser closed"), {
          timeout: 10_000,
        })
        .toBe(true);
      ref.stop();
      await running;
      expect(output.text().match(/browser closed/gu)).toHaveLength(1);
      expect(output.text()).not.toContain("HTTP 500");
    });

    it("resumes still-deferred checks on the next start even when installers keep saved Apps", async () => {
      let interrupted = false;
      const calls = stubUiCheck((_id, signal) =>
        interrupted
          ? Promise.resolve(Response.json({ kind: "passed" }))
          : new Promise<Response>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  reject(new DOMException("aborted", "AbortError"));
                },
                { once: true },
              );
            }),
      );
      const ref = { stop: () => undefined };
      const first = deferringFixture(ref);
      const directory = join(root, "background-restart");
      const output = plain();
      const running = runTry([directory, "--no-open"], first.fake, output.ui);
      await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(2);
      ref.stop();
      await running;
      interrupted = true;
      const second = effects({
        signInLink: () =>
          Promise.resolve({
            url: "http://127.0.0.1:1/once",
            close: () => Promise.resolve(),
          }),
        // Saved Apps produce no new installation receipt on this start.
        installHello: () => Promise.resolve(200),
        installDesktop: () => Promise.resolve("ready" as const),
      });
      const resumed = runTry([directory, "--no-open"], second.fake, output.ui);
      await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(4);
      second.controller.abort();
      await resumed;
      expect(calls.sort()).toEqual(["hello", "hello", "tourtois", "tourtois"]);
      expect(output.text()).not.toContain("is installed, but");
    });

    it("explains a surviving claim and reports its eventual verdict on the next try", async () => {
      let settled = false;
      const calls = stubUiCheck((id) =>
        Promise.resolve(
          id === "hello"
            ? Response.json({ kind: "passed" })
            : settled
              ? Response.json({
                  kind: "failed",
                  code: "ui_check_failed",
                  cause: "browser closed",
                })
              : Response.json({ error: "ui_check_running" }, { status: 409 }),
        ),
      );
      const ref = { stop: () => undefined };
      const first = deferringFixture(ref);
      const directory = join(root, "background-surviving-claim");
      const output = plain();
      const running = runTry([directory, "--no-open"], first.fake, output.ui);
      const message =
        "the screen check is still running from your last try; it will report next time";
      await expect
        .poll(() => output.text().includes(message), { timeout: 10_000 })
        .toBe(true);
      ref.stop();
      await running;
      expect(output.text()).not.toContain("HTTP 409");
      settled = true;
      const next = effects({
        signInLink: () =>
          Promise.resolve({
            url: "http://127.0.0.1:1/once",
            close: () => Promise.resolve(),
          }),
        installHello: (input) => {
          input.onUiCheck?.({ kind: "passed" });
          return Promise.resolve(200);
        },
        installDesktop: () => Promise.resolve("ready" as const),
      });
      const resumed = runTry([directory, "--no-open"], next.fake, output.ui);
      await expect
        .poll(() => output.text().includes("browser closed"), {
          timeout: 10_000,
        })
        .toBe(true);
      next.controller.abort();
      await resumed;
      expect(calls.filter((id) => id === "tourtois")).toHaveLength(2);
      expect(output.text().match(/browser closed/gu)).toHaveLength(1);
    });

    it("stops a pending check with Oyster and reports nothing", async () => {
      const aborted: string[] = [];
      stubUiCheck(
        (installationId, signal) =>
          new Promise<Response>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                aborted.push(installationId);
                reject(new DOMException("aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );
      const ref = { stop: () => undefined };
      const fixture = deferringFixture(ref);
      const output = plain();
      const running = runTry(
        [join(root, "background-stop"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      await expect
        .poll(() => output.text().includes("Oyster is running"), {
          timeout: 10_000,
        })
        .toBe(true);
      ref.stop();
      await running;
      expect(aborted.sort()).toEqual(["hello", "tourtois"]);
      expect(output.text()).not.toContain("is installed, but");
      expect(output.text()).not.toContain("could not finish checking");
    });

    it("still reports a recorded, non-deferred check at once", async () => {
      const calls = stubUiCheck(() =>
        Promise.reject(new Error("must not run")),
      );
      const output = plain();
      const fixture = effects({
        installDesktop: (input) => {
          input.onUiCheck?.({ kind: "passed" });
          return Promise.resolve("ready" as const);
        },
        installHello: (input) => {
          input.onUiCheck?.({ kind: "not_checked", code: "boot_timeout" });
          return Promise.resolve(201);
        },
      });
      await runTry(
        [join(root, "background-blocking"), "--no-open"],
        fixture.fake,
        output.ui,
      );
      expect(calls).toEqual([]);
      expect(output.text()).toContain("Hello is installed, but");
    });
  });

  it("builds the other starter Apps after the desktop, one line each, and keeps going past a failure", async () => {
    const output = plain();
    const installed: string[] = [];
    let stopTrial = () => undefined;
    const fixture = effects({
      signInLink: vi.fn(() =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: vi.fn(() => Promise.resolve()),
        }),
      ),
      installStarter: vi.fn((app: { installationId: string }) => {
        installed.push(app.installationId);
        if (app.installationId === "trellis")
          return Promise.reject(new Error("build exploded"));
        if (app.installationId === "shed") setTimeout(stopTrial, 100);
        return Promise.resolve(
          app.installationId === "prints"
            ? ("already-installed" as const)
            : ("installed" as const),
        );
      }),
    });
    stopTrial = () => {
      fixture.controller.abort();
    };
    await runTry(
      [join(root, "starters"), "--no-open"],
      fixture.fake,
      output.ui,
    );
    expect(installed).toEqual([
      "settings",
      "grove",
      "prints",
      "inkcap",
      "trellis",
      "bonsai",
      "shed",
    ]);
    const text = output.text();
    expect(text).toContain("grove ready");
    expect(text).toContain("prints already installed");
    expect(text).toContain("trellis couldn't be installed: build exploded");
    expect(text).toContain("bonsai ready");
    expect(text).toContain("shed ready");
  });

  it("tells the desktop each App's state and retries a failed App when asked", async () => {
    const attempts: string[] = [];
    let stopTrial = () => undefined;
    let asked = false;
    const fixture = effects({
      signInLink: vi.fn(() =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: vi.fn(() => Promise.resolve()),
        }),
      ),
      installStarter: vi.fn((app: { installationId: string }) => {
        attempts.push(app.installationId);
        if (app.installationId === "trellis" && attempts.length < 8)
          return Promise.reject(new Error("build exploded"));
        if (attempts.length === 8) setTimeout(stopTrial, 100);
        return Promise.resolve("installed" as const);
      }),
      takeRetries: vi.fn(() => {
        const ids = asked ? [] : ["trellis"];
        asked = true;
        return Promise.resolve(ids);
      }),
    });
    stopTrial = () => {
      fixture.controller.abort();
    };
    await runTry([join(root, "retry"), "--no-open"], fixture.fake, plain().ui);
    expect(attempts).toEqual([
      "settings",
      "grove",
      "prints",
      "inkcap",
      "trellis",
      "bonsai",
      "shed",
      "trellis",
    ]);
    const reports = vi
      .mocked(fixture.fake.reportStarters)
      .mock.calls.map(([, list]) =>
        list.map((entry) => `${entry.installationId}:${entry.state}`),
      );
    expect(reports.find((list) => list.includes("grove:installing"))).toEqual([
      "settings:installing",
      "grove:installing",
      "prints:installing",
      "inkcap:installing",
      "trellis:installing",
      "bonsai:installing",
      "shed:installing",
    ]);
    expect(reports.some((list) => list.includes("trellis:failed"))).toBe(true);
    expect(reports.at(-1)).toEqual([]);
    const failed = vi
      .mocked(fixture.fake.reportStarters)
      .mock.calls.flatMap(([, list]) => list)
      .find((entry) => entry.state === "failed");
    expect(failed?.reason).toEqual({
      code: "build_failed",
      message: "build exploded",
    });
  });
  it("shows Git's own words in the terminal, and a plain reason on the desktop", async () => {
    let stopTrial = () => undefined;
    const fixture = effects({
      signInLink: vi.fn(() =>
        Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: vi.fn(() => Promise.resolve()),
        }),
      ),
      installStarter: vi.fn((app: { installationId: string }) => {
        if (app.installationId === "shed") setTimeout(stopTrial, 100);
        return app.installationId === "settings"
          ? Promise.reject(
              new StarterSourceError("terrarium", "v1.0.0", {
                cause: new Error("git exited unsuccessfully: fatal: no branch"),
              }),
            )
          : Promise.resolve("installed" as const);
      }),
    });
    stopTrial = () => {
      fixture.controller.abort();
    };
    const output = plain();
    await runTry([join(root, "source"), "--no-open"], fixture.fake, output.ui);
    const failed = vi
      .mocked(fixture.fake.reportStarters)
      .mock.calls.flatMap(([, list]) => list)
      .find((entry) => entry.state === "failed");
    expect(failed).toMatchObject({
      displayName: "Settings",
      reason: { message: "its source couldn't be downloaded." },
    });
    expect(output.text()).toContain("fatal: no branch");
  });
  it("asks for a model key only once Settings is there, and never when one is connected", async () => {
    const run = async (
      folder: string,
      settings: () => Promise<"installed">,
      model: "ready" | "missing",
    ) => {
      let stopTrial = () => undefined;
      const output = plain();
      let before = "";
      const fixture = effects({
        modelSetup: vi.fn(() => Promise.resolve(model)),
        installStarter: vi.fn(async (app: { installationId: string }) => {
          if (app.installationId === "settings") {
            before = output.text();
            return settings();
          }
          if (app.installationId === "shed") setTimeout(stopTrial, 100);
          return "installed" as const;
        }),
      });
      stopTrial = () => {
        fixture.controller.abort();
      };
      await runTry([join(root, folder), "--no-open"], fixture.fake, output.ui);
      return { before, after: output.text() };
    };
    const installed = () => Promise.resolve("installed" as const);
    const missing = await run("no-model", installed, "missing");
    expect(missing.before).not.toContain("No model is connected");
    expect(missing.after).toContain("No model is connected yet");
    expect(missing.after).toContain("Settings, then Model keys");
    expect(missing.after).toContain("docs.fungi.computer/models/your-own-key/");
    const without = await run(
      "no-settings",
      () => Promise.reject(new Error("offline")),
      "missing",
    );
    expect(without.after).toContain("once it is installed");
    expect(without.after).not.toContain("Settings, then Model keys");
    expect((await run("has-model", installed, "ready")).after).not.toContain(
      "No model is connected",
    );
  });

  it("installs no other starter App when the desktop is not ready", async () => {
    const fixture = effects({
      installDesktop: vi.fn(() =>
        Promise.resolve("approval-required" as const),
      ),
    });
    await runTry([join(root, "nodesk"), "--no-open"], fixture.fake, plain().ui);
    expect(fixture.fake.installStarter).not.toHaveBeenCalled();
  });

  it("stops the server when installing the Hello App fails", async () => {
    const { fake, stop } = effects({
      installHello: () => Promise.reject(new Error("nope")),
    });
    await expect(
      runTry([join(root, "y"), "--no-open"], fake, plain().ui),
    ).rejects.toThrow("nope");
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not announce success when Hello installation is refused", async () => {
    const output = plain();
    const { fake, stop } = effects({
      installHello: () => Promise.resolve(403),
    });
    await expect(
      runTry([join(root, "refused"), "--port", "19001"], fake, output.ui),
    ).rejects.toThrow("HTTP 403");
    expect(fake.installDesktop).toHaveBeenCalledOnce();
    expect(output.text()).not.toContain("Oyster is running");
    expect(stop).toHaveBeenCalledOnce();
  });

  it("links every public command of the reused Oyster runtime", async () => {
    const directory = join(root, "commands");
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    const metadata = z
      .object({ bin: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          await readFile(
            new URL("../../package.json", import.meta.url),
            "utf8",
          ),
        ),
      );
    for (const name of Object.keys(metadata.bin))
      expect(
        statSync(
          join(trialRuntimeDirectory(directory), "node_modules/.bin", name),
        ).isFile(),
      ).toBe(true);
  });
});

describe("oyster try output", () => {
  it("prints plain steps and a success box with no escapes or key", async () => {
    const output = plain();
    const directory = join(root, "plain");
    await runTry([directory, "--no-open"], effects().fake, output.ui);
    const key = (
      await readFile(join(directory, ".oyster-owner"), "utf8")
    ).trim();
    const text = output.text();
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain(key);
    for (const step of [
      "Creating plain",
      "Starting Oyster",
      "Installing Hello",
      "Installing Tourtois",
      "Preparing desktop sign-in",
      "Oyster is running",
      "Stopped.",
    ])
      expect(text).toContain(step);
    expect(text).toContain(join(directory, ".oyster-owner"));
  });

  it("shows a busy port as a title and the exact command to retry", async () => {
    const output = plain();
    const failure = await runTry(
      [join(root, "p"), "--port", "9000"],
      effects({ portFree: () => Promise.resolve(false) }).fake,
      output.ui,
    ).catch((cause: unknown) => cause);
    reportTryFailure(failure, output.ui);
    expect(output.text()).toContain(
      "error: Port 9000 on 127.0.0.1 is already in use.",
    );
    expect(output.text()).toContain(
      `npx @fungi.computer/oyster try '${join(root, "p")}' --port 9001`,
    );
  });

  it("reports elapsed phases and clears its heartbeat on success and failure", async () => {
    vi.useFakeTimers();
    try {
      const output = plain();
      const fake = effects({
        installHello: async () => {
          await vi.advanceTimersByTimeAsync(5100);
          throw new Error("packing refused");
        },
      });
      await expect(
        runTry([join(root, "clock"), "--port", "12345"], fake.fake, output.ui),
      ).rejects.toThrow("packing refused");
      expect(output.text()).toContain("Installing Hello · 5.0s elapsed");
      expect(output.text()).toContain("Installing Hello · failed after 5.1s");
      expect(output.text()).toContain("Stopping Oyster · done in");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a valid alternate port at the upper bound and quotes project paths", async () => {
    const output = plain();
    const failure = await runTry(
      [
        join(root, "owner's project"),
        "--port",
        "65535",
        "--no-open",
        "--package",
        "/tmp/owner's candidate.tgz",
      ],
      effects({ portFree: () => Promise.resolve(false) }).fake,
      output.ui,
    ).catch((cause: unknown) => cause);
    reportTryFailure(failure, output.ui);
    expect(output.text()).toContain(
      "--port 8787 --no-open --package '/tmp/owner'\"'\"'s candidate.tgz'",
    );
    expect(output.text()).not.toContain("--port 65536");
    expect(output.text()).toContain("owner'\"'\"'s project");
  });

  it("names the Node upgrade when Node is too old", async () => {
    const real = process.versions.node;
    Object.defineProperty(process.versions, "node", {
      value: "22.1.0",
      configurable: true,
    });
    try {
      const output = plain();
      const failure = await runTry(
        [join(root, "n"), "--port", "19009", "--no-open"],
        effects().fake,
        output.ui,
      ).catch((cause: unknown) => cause);
      expect(failure).toMatchObject({
        cause: {
          code: "unsupported_node_version",
          actualVersion: "22.1.0",
          requiredRange: ">=24.2",
        },
      });
      reportTryFailure(failure, output.ui);
      expect(output.text()).toContain(
        "Oyster needs Node 24.2.0 or newer; this is Node 22.1.0.",
      );
      expect(output.text().match(/this is Node 22\.1\.0/gu)).toHaveLength(1);
      expect(output.text()).toContain("https://nodejs.org");
      expect(output.text()).toContain(
        `${join(root, "n")}' --port 19009 --no-open`,
      );
    } finally {
      Object.defineProperty(process.versions, "node", {
        value: real,
        configurable: true,
      });
    }
  });

  it("explains an unknown option rather than printing a stack", () => {
    const output = plain();
    reportTryFailure(new Error("Unknown option '--nope'"), output.ui);
    expect(output.text()).toContain("error: Unknown option '--nope'");
    expect(output.text()).toContain("--verbose");
  });
});

describe("oyster try sign-in", () => {
  it("prints a link without the key and survives a desktop failure", async () => {
    const { fake } = effects({
      installDesktop: () => Promise.reject(new Error("offline")),
    });
    const output = plain();
    await runTry([join(root, "z"), "--no-open"], fake, output.ui);
    const key = (
      await readFile(join(root, "z", ".oyster-owner"), "utf8")
    ).trim();
    const text = output.text();
    expect(text).toContain("http://127.0.0.1:1/once");
    expect(text).toContain("offline");
    expect(text).toContain("Oyster needs desktop repair");
    expect(text).not.toContain("Oyster is running");
    expect(text).not.toContain("Preparing desktop sign-in");
    expect(text).toContain("Owner key saved in:");
    expect(text.replace(key, "")).not.toContain("/once?");
    expect(fake.signInLink).toHaveBeenCalledWith(
      expect.objectContaining({
        oysterUrl: "http://127.0.0.1:8787",
        key,
      }),
    );
  });

  it("serves its sign-in page once, posting the key rather than putting it in the URL", async () => {
    const link = await startSignInLink({
      oysterUrl: "http://127.0.0.1:8787",
      key: "k".repeat(48),
    });
    try {
      expect(link.url).not.toContain("kkkk");
      const first = await fetch(link.url);
      expect(first.status).toBe(200);
      const html = await first.text();
      expect(html).toContain('action="http://127.0.0.1:8787/login"');
      expect(html).toContain("k".repeat(48));
      const reused = await fetch(link.url, { redirect: "manual" });
      expect(reused.status).toBe(302);
      expect(reused.headers.get("Location")).toBe(
        "http://127.0.0.1:8787/login?link=used",
      );
    } finally {
      await link.close();
    }
  });
});

describe("startup cancellation ownership", () => {
  it.each(["hello", "desktop"])(
    "keeps the unconfirmed installation receipt when cancelling %s",
    async (phase) => {
      const interrupted = () => {
        fixture.controller.abort();
        return Promise.reject(
          new InstallationObservationError(`${phase}-receipt`),
        );
      };
      const fixture = effects(
        phase === "hello"
          ? { installHello: interrupted }
          : { installDesktop: interrupted },
      );
      const output = plain();
      await runTry([join(root, "receipt")], fixture.fake, output.ui);
      expect(output.text()).toContain(
        `Installation outcome unconfirmed (${phase}-receipt)`,
      );
      expect(output.text().match(/Stopped\./gu)).toHaveLength(1);
      expect(fixture.fake.signInLink).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "joins cancelled desktop cleanup after Hello fails (cleanup failure: %s)",
    async (cleanupFailure) => {
      const entered = Promise.withResolvers<undefined>();
      const aborted = Promise.withResolvers<undefined>();
      const released = Promise.withResolvers<undefined>();
      const fixture = effects({
        installHello: async () => {
          await entered.promise;
          throw new Error("Hello refused");
        },
        installDesktop: async ({ signal }) => {
          const cancelled = new Promise<void>((done) => {
            signal.addEventListener(
              "abort",
              () => {
                aborted.resolve(undefined);
                done();
              },
              { once: true },
            );
          });
          entered.resolve(undefined);
          await cancelled;
          await released.promise;
          if (cleanupFailure)
            throw new CleanupError("Desktop scratch cleanup failed");
          signal.throwIfAborted();
          return "ready";
        },
      });
      const output = plain();
      const running = runTry(
        [join(root, "failed-hello")],
        fixture.fake,
        output.ui,
      );
      const rejected = expect(running).rejects.toThrow(
        cleanupFailure ? "Desktop scratch cleanup failed" : "Hello refused",
      );
      await aborted.promise;
      expect(fixture.stop).not.toHaveBeenCalled();
      expect(fixture.fake.signInLink).not.toHaveBeenCalled();
      released.resolve(undefined);
      await rejected;
      expect(fixture.stop).toHaveBeenCalledOnce();
      expect(output.text()).not.toContain("Stopped.");
      expect(output.text()).not.toContain("Oyster is running");
    },
  );

  it("waits for desktop cleanup when interrupted after Hello has settled", async () => {
    const entered = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const fixture = effects({
      installDesktop: async ({ signal }) => {
        entered.resolve(undefined);
        await released.promise;
        signal.throwIfAborted();
        return "ready";
      },
    });
    const output = plain();
    const running = runTry(
      [join(root, "cancel-apps")],
      fixture.fake,
      output.ui,
    );
    await entered.promise;
    fixture.controller.abort();
    expect(fixture.stop).not.toHaveBeenCalled();
    expect(output.text()).not.toContain("Stopped.");
    released.resolve(undefined);
    await running;
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(fixture.fake.signInLink).not.toHaveBeenCalled();
    expect(output.text().match(/Stopped\./gu)).toHaveLength(1);
  });

  it.each([false, true])(
    "cancels fresh scaffolding before its key is published (empty target: %s)",
    async (emptyTarget) => {
      const directory = join(root, "fresh");
      if (emptyTarget) mkdirSync(directory);
      const fixture = effects();
      let observedBeforeKey = false;
      const watcher = watch(root, { encoding: "utf8" }, (_event, name) => {
        if (!name?.startsWith(".oyster-try-")) return;
        const stage = join(root, name);
        if (existsSync(stage) && !existsSync(join(stage, ".oyster-owner"))) {
          observedBeforeKey = true;
          fixture.controller.abort();
        }
      });
      try {
        await runTry([directory, "--no-open"], fixture.fake, plain().ui);
        expect(observedBeforeKey).toBe(true);

        expect(await readdir(root)).toEqual(emptyTarget ? ["fresh"] : []);
        if (emptyTarget) expect(await readdir(directory)).toEqual([]);
      } finally {
        watcher.close();
      }
    },
  );

  it("awaits startup cleanup, preserves project files, and prints one exact retry", async () => {
    const directory = join(root, "owner's project");
    const output = plain();
    const entered = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const fixture = effects({
      startServer: async ({ signal }) => {
        entered.resolve(undefined);
        await released.promise;
        signal.throwIfAborted();
        return {
          stop: () => Promise.resolve(),
          exited: new Promise<number | null>(() => undefined),
        };
      },
    });
    const listeners = [
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ];
    const running = runTry(
      [
        directory,
        "--port",
        "19011",
        "--no-open",
        "--package",
        "file:/candidate's oyster.tgz",
      ],
      fixture.fake,
      output.ui,
    );
    await entered.promise;
    const key = await readFile(join(directory, ".oyster-owner"), "utf8");
    writeFileSync(join(directory, "notes.txt"), "keep this");
    fixture.controller.abort();
    expect(output.text()).not.toContain("Stopped.");
    released.resolve(undefined);
    await running;
    expect(output.text().match(/Stopped\./gu)).toHaveLength(1);
    expect(output.text()).toContain(
      "--port 19011 --no-open --package 'file:/candidate'\"'\"'s oyster.tgz'",
    );
    expect(output.text()).not.toContain("Oyster is running");
    expect(await readFile(join(directory, ".oyster-owner"), "utf8")).toBe(key);
    expect(await readFile(join(directory, "notes.txt"), "utf8")).toBe(
      "keep this",
    );
    expect(await readdir(join(directory, ".oyster"))).not.toContain(
      "install.pending",
    );
    expect(await readdir(root)).toEqual(["owner's project"]);
    expect([
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ]).toEqual(listeners);
    await runTry([directory, "--no-open"], effects().fake, plain().ui);
    expect(await readFile(join(directory, ".oyster-owner"), "utf8")).toBe(key);
  });

  it("stops its server when the terminal closes", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const fixture = effects({
      startServer: () => {
        process.emit("SIGHUP");
        return Promise.resolve({
          stop,
          exited: new Promise<number | null>(() => undefined),
        });
      },
    });
    const listeners = process.listenerCount("SIGHUP");
    await runTry([join(root, "hung-up")], fixture.fake, plain().ui);
    expect(stop).toHaveBeenCalledOnce();
    expect(fixture.fake.installHello).not.toHaveBeenCalled();
    expect(process.listenerCount("SIGHUP")).toBe(listeners);
  });

  it("gives the command that stops an earlier run, only when the port proves it is ours", async () => {
    let launch = "earlier-launch";
    const server = createServer((_request, response) => {
      response.setHeader("X-Oyster-Launch", launch).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    try {
      const directory = join(root, "leftover");
      const args = [directory, "--port", String(port), "--no-open"];
      await runTry(args, effects().fake, plain().ui);
      await writeFile(
        join(directory, ".oyster", "server.json"),
        JSON.stringify({ pid: 4242, launchId: "earlier-launch" }),
      );
      const again = () =>
        runTry(
          args,
          effects({ portFree: () => Promise.resolve(false) }).fake,
          plain().ui,
        ).then(
          () => "started",
          (cause: unknown) => z.instanceof(TryError).parse(cause).next,
        );
      expect(await again()).toContain("stop it with `kill 4242`");
      // Another program on the port: the saved process id proves nothing.
      launch = "someone-else";
      expect(await again()).not.toContain("kill");
    } finally {
      server.close();
    }
  });

  it("adopts a server returned during cancellation before reporting stopped", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const fixture = effects({
      startServer: () => {
        fixture.controller.abort();
        return Promise.resolve({
          stop,
          exited: new Promise<number | null>(() => undefined),
        });
      },
    });
    const output = plain();
    await runTry([join(root, "acquired")], fixture.fake, output.ui);
    expect(stop).toHaveBeenCalledOnce();
    expect(fixture.fake.installHello).not.toHaveBeenCalled();
    expect(output.text()).toContain("Stopped.");
    expect(output.text()).not.toContain("Restart with `");
    expect(output.text().trim()).toMatch(
      /Stopped\. Restart with npx [^\n]*[^.`]$/u,
    );
  });

  it("attempts every cleanup and restores listeners without claiming a clean stop when one fails", async () => {
    const closing = vi.fn(() => Promise.reject(new Error("close failed")));
    const fixture = effects({
      signInLink: () => {
        fixture.controller.abort();
        return Promise.resolve({
          url: "http://127.0.0.1:1/once",
          close: closing,
        });
      },
    });
    const output = plain();
    const listeners = [
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ];
    await expect(
      runTry([join(root, "failed-cleanup")], fixture.fake, output.ui),
    ).rejects.toThrow("cleanup did not complete");
    expect(closing).toHaveBeenCalledOnce();
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(output.text()).not.toContain("Stopped.");
    expect([
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ]).toEqual(listeners);
  });

  it.each([false, true])(
    "preserves compiler cleanup failure (cancelled: %s)",
    async (cancelled) => {
      const fixture = effects({
        installDesktop: () => {
          if (cancelled) fixture.controller.abort();
          return Promise.reject(
            new CleanupError("Local compiler cleanup failed"),
          );
        },
      });
      const output = plain();
      await expect(
        runTry([join(root, "compiler-cleanup")], fixture.fake, output.ui),
      ).rejects.toThrow("Local compiler cleanup failed");
      expect(fixture.stop).toHaveBeenCalledOnce();
      expect(fixture.fake.signInLink).not.toHaveBeenCalled();
      expect(output.text()).not.toContain("Stopped.");
    },
  );

  it("awaits the actual one-time listener close and allows repeated close", async () => {
    const controller = new AbortController();
    const link = await startSignInLink({
      oysterUrl: "http://127.0.0.1:8787",
      key: "fixture-owner",
      signal: controller.signal,
    });
    controller.abort();
    await link.close();
    await link.close();
    await expect(fetch(link.url)).rejects.toThrow();
  });
});

describe("trial model-key custody", () => {
  const configuredKey = encodeBase64Url(new Uint8Array(32).fill(7));
  const otherKey = encodeBase64Url(new Uint8Array(32).fill(9));
  // A faithful in-memory keychain behind the same port the OS keychain fills.
  const keychain = { values: new Map<string, string>(), locked: false };
  const osKeychain: TrialKeychain = (account) => {
    if (keychain.locked)
      return Promise.reject(new Error("synthetic locked keychain"));
    return Promise.resolve({
      getPassword: () => Promise.resolve(keychain.values.get(account) ?? null),
      setPassword: (value: string) => {
        keychain.values.set(account, value);
        return Promise.resolve();
      },
    });
  };
  const headless: TrialKeychain = () => Promise.resolve(undefined);
  beforeEach(() => {
    keychain.values.clear();
    keychain.locked = false;
  });

  it("keeps the wrapping key in one 0600 fallback file on headless Linux and warns once", async () => {
    project();
    const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const notice = vi.fn<(message: string) => void>();
    try {
      const first = await prepareTryModelKeyCustody(root, headless, notice);
      const second = await prepareTryModelKeyCustody(root, headless, notice);
      expect(first).toEqual(second);
      expect(first).toMatchObject({ activeKeyId: "local" });
      expect(bindings().OYSTER_CREDENTIAL_KEY).toBeUndefined();
      expect(notice).toHaveBeenCalledOnce();
      expect(notice.mock.calls[0]?.[0]).toContain("private files");
      expect(
        warning.mock.calls.map(([text]) => String(text)).join(""),
      ).not.toContain("No OS keychain");
      const files = await readdir(
        join(home, ".config", "fungi", "oyster-trials"),
      );
      const trial = files[0];
      if (trial === undefined) throw new Error("Missing private trial");
      const fallback = join(
        home,
        ".config",
        "fungi",
        "oyster-trials",
        trial,
        "credential-keyring.json",
      );
      expect(statSync(fallback).mode & 0o777).toBe(0o600);
      expect(JSON.parse(await readFile(fallback, "utf8"))).toEqual(first);
    } finally {
      warning.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("HOME", home);
    }
  });

  // A headless server or CI runner with a systemd user session has a session
  // bus but no Secret Service; its trial must start on the 0600 file.
  it.runIf(process.platform === "linux")(
    "uses the 0600 file when the session bus offers no Secret Service",
    async () => {
      project();
      const bus = await privateSessionBus();
      const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const noticed = vi.fn<(message: string) => void>();
      try {
        vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", bus.address);
        vi.stubEnv("DISPLAY", undefined);
        const first = await prepareTryModelKeyCustody(root, undefined, noticed);
        expect(first).toMatchObject({ activeKeyId: "local" });
        expect(
          await prepareTryModelKeyCustody(root, undefined, noticed),
        ).toEqual(first);
        const notice = noticed.mock.calls[0]?.[0];
        expect(noticed).toHaveBeenCalledOnce();
        expect(notice).toContain("Your system has no keychain");
        expect(notice).toContain("private files");
        expect(notice).not.toContain("WARNING");
        expect(notice).not.toContain("UNENCRYPTED");
        expect(notice?.trim().split("\n")).toHaveLength(1);
        expect(
          warning.mock.calls.map(([text]) => String(text)).join(""),
        ).not.toContain("No OS keychain");
      } finally {
        warning.mockRestore();
        bus.stop();
      }
    },
  );

  /** A dbus-daemon with no service directories: nothing can be activated. */
  async function privateSessionBus() {
    // A short socket directory: a checkout path can exceed sun_path's limit.
    const sockets = mkdtempSync(join(tmpdir(), "oyster-bus-"));
    const config = join(root, "session-bus.conf");
    writeFileSync(
      config,
      `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=${sockets}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
    );
    const daemon = spawn(
      "dbus-daemon",
      [`--config-file=${config}`, "--nofork", "--print-address=1"],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    // A missing dbus-daemon (ENOENT) or a daemon that never prints its
    // address fails this proof at once instead of hanging the suite.
    const [line] = z.tuple([z.string()]).parse(
      await Promise.race([
        once(createInterface({ input: daemon.stdout }), "line", {
          signal: AbortSignal.timeout(hangLimitMs),
        }),
        once(daemon, "error").then(([cause]: unknown[]) => {
          throw new Error(
            "This Linux proof needs dbus-daemon (the dbus package) on PATH",
            { cause },
          );
        }),
      ]),
    );
    return {
      address: line.trim(),
      stop: () => {
        daemon.kill();
        rmSync(sockets, { recursive: true, force: true });
      },
    };
  }

  function project() {
    writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
    mkdirSync(trialRuntimeDirectory(root), { recursive: true });
    writeFileSync(
      trialWorkerConfigurationFile(root),
      '{"name":"custody-proof","compatibility_date":"2026-09-04","vars":{"PUBLIC":"public value"}}\n',
    );
    writeFileSync(join(root, ".oyster-owner"), "fixture-owner");
  }

  function bindings() {
    const config = native.unstable_readConfig({
      config: trialWorkerConfigurationFile(root),
    });
    return native.unstable_getVarsForDev(
      config.userConfigPath,
      undefined,
      config.vars,
      undefined,
      true,
      config.secrets,
    );
  }

  it("keeps a separate master key in the OS keychain across trial restarts", async () => {
    project();
    const first = await prepareTryModelKeyCustody(root, osKeychain);
    expect(
      first.keys[first.activeKeyId] ===
        (await readFile(join(root, ".oyster-owner"), "utf8")).trim(),
    ).toBe(false);
    const envelope = await createCredentialSealer(first, "restart-proof").seal(
      [],
      "model-token-fixture",
    );
    const restarted = await prepareTryModelKeyCustody(root, osKeychain);
    expect(restarted).toEqual(first);
    expect(keychain.values.size).toBe(1);
    expect(bindings().OYSTER_CREDENTIAL_KEY).toBeUndefined();
    expect(existsSync(join(root, ".env.local"))).toBe(false);
    expect(
      await createCredentialSealer(restarted, "restart-proof").open(
        [],
        envelope,
      ),
    ).toBe("model-token-fixture");
    expect(await readFile(join(root, ".gitignore"), "utf8")).toContain(
      "/.env.local",
    );
  });

  it.each([".dev.vars", ".env", ".env.local"])(
    "moves a configured key from %s into private custody without changing other native bindings",
    async (file) => {
      project();
      if (file === ".dev.vars")
        writeFileSync(
          join(root, ".env.local"),
          `OYSTER_CREDENTIAL_KEY=${otherKey}\n`,
        );
      const before = `# existing local settings\nOYSTER_CREDENTIAL_KEY="${configuredKey}"\nOTHER_SECRET='unchanged value'\n`;
      writeFileSync(join(root, file), before);
      const migrated = await prepareTryModelKeyCustody(root, osKeychain);
      expect(migrated.keys[migrated.activeKeyId]).toBe(configuredKey);
      expect(migrated.keys.instance).toBe(configuredKey);
      expect(await readFile(join(root, file), "utf8")).not.toContain(
        configuredKey,
      );
      expect(bindings().OYSTER_CREDENTIAL_KEY).toBeUndefined();
      expect(await prepareTryModelKeyCustody(root, osKeychain)).toEqual(
        migrated,
      );
      expect(bindings().OTHER_SECRET).toEqual({
        type: "secret_text",
        value: "unchanged value",
      });
      expect(bindings().PUBLIC).toEqual({
        type: "plain_text",
        value: "public value",
      });
      expect(statSync(join(root, file)).mode & 0o777).toBe(0o600);
      const ignore = await readFile(join(root, ".gitignore"), "utf8");
      expect(ignore).toContain("/.dev.vars");
      expect(ignore).toContain("/.env\n");
    },
  );

  it("does not append its wrapping key to an existing native vars file", async () => {
    project();
    const before = "# literal native secret\nOTHER_SECRET='literal $VALUE'\n";
    writeFileSync(join(root, ".dev.vars"), before);
    await prepareTryModelKeyCustody(root, osKeychain);
    expect(
      (await readFile(join(root, ".dev.vars"), "utf8")).startsWith(before),
    ).toBe(true);
    expect(bindings().OTHER_SECRET).toEqual({
      type: "secret_text",
      value: "literal $VALUE",
    });
    expect(bindings().OYSTER_CREDENTIAL_KEY).toBeUndefined();
  });

  it("refuses an invalid existing key without replacement or secret-bearing errors", async () => {
    project();
    const before = "OYSTER_CREDENTIAL_KEY=invalid-private-fixture\n";
    writeFileSync(join(root, ".dev.vars"), before);
    const failure: unknown = await prepareTryModelKeyCustody(
      root,
      osKeychain,
    ).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(Error);
    const output = plain();
    reportTryFailure(failure, output.ui);
    expect(output.text()).toContain(
      "This Oyster could not prepare private model-key storage.",
    );
    expect(output.text()).not.toContain("invalid-private-fixture");
    expect((await readFile(join(root, ".dev.vars"), "utf8")) === before).toBe(
      true,
    );
  });

  it("does not depend on dotenv loading to retain a new key", async () => {
    project();
    vi.stubEnv("CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV", "false");
    try {
      const first = await prepareTryModelKeyCustody(root, osKeychain);
      expect(await prepareTryModelKeyCustody(root, osKeychain)).toEqual(first);
      expect(existsSync(join(root, ".env.local"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("HOME", home);
    }
  });

  it("refuses a locked keychain instead of silently downgrading custody", async () => {
    project();
    keychain.locked = true;
    const failure: unknown = await prepareTryModelKeyCustody(
      root,
      osKeychain,
    ).catch((cause: unknown) => cause);
    const output = plain();
    reportTryFailure(failure, output.ui);
    // The underlying keychain error is the reason the person sees.
    expect(output.text()).toContain(
      "could not prepare private model-key storage. Reason: synthetic locked keychain",
    );
    expect(keychain.values.size).toBe(0);
    expect(bindings().OYSTER_CREDENTIAL_KEY).toBeUndefined();
  });

  it("refuses to replace an old key hidden by disabled native dotenv loading", async () => {
    project();
    const before = `OYSTER_CREDENTIAL_KEY=${configuredKey}\n`;
    writeFileSync(join(root, ".env.local"), before);
    vi.stubEnv("CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV", "false");
    await expect(prepareTryModelKeyCustody(root, osKeychain)).rejects.toThrow(
      "could not prepare private model-key storage",
    );
    expect(await readFile(join(root, ".env.local"), "utf8")).toBe(before);
    expect(keychain.values.size).toBe(0);
  });
});

it("reports desktop preparation before installation and its failure afterward", async () => {
  const reports: string[] = [];
  const fixture = effects({
    reportStarters: (_input, apps) => {
      reports.push(...apps.map((app) => `${app.installationId}:${app.state}`));
      return Promise.resolve();
    },
    installDesktop: async ({ beforeInstall }) => {
      await beforeInstall?.();
      expect(reports).toContain("tourtois:installing");
      throw new Error("desktop build failed");
    },
  });
  await runTry([root, "--no-open"], fixture.fake, plain().ui);
  expect(reports).toContain("tourtois:failed");
});

it("reset --help prints its usage instead of refusing the option", async () => {
  const help = plain();
  await resetLocalOyster(["--help"], help.ui);
  expect(help.text()).toContain("Usage: oyster reset [directory] [--yes]");
});
