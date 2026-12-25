import { signalProcess } from "../../../../tooling/proof-runner/process-group.mjs";
import { helloAppScript } from "#hello-app-script";
import { describe, expect, it, vi } from "vitest";
import {
  helloPage,
  installHelloApp,
  prepareHelloSource,
} from "../../src/standalone/hello-app.js";

import { execFileSync } from "node:child_process";
import {
  access,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import * as z from "zod";

it("packs Hello while Oyster starts, waits before upload, and keeps the readiness failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hello-readiness-"));
  const first = Promise.withResolvers<"packed" | "uploaded">();
  const ready = Promise.withResolvers<undefined>();
  const unavailable = new Error("Oyster startup failed");
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    first.resolve("uploaded");
    response.writeHead(503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = z.object({ port: z.number() }).parse(server.address());
  const input = {
    directory,
    url: `http://127.0.0.1:${String(address.port)}`,
    key: "test-owner-key",
    beforeInstall: () => {
      first.resolve("packed");
      return ready.promise;
    },
  };
  const installing = installHelloApp(input).catch((cause: unknown) => cause);
  try {
    expect(
      await Promise.race([first.promise, installing.then(() => "failed")]),
    ).toBe("packed");
    ready.reject(unavailable);
    expect(await installing).toBe(unavailable);
    expect(requests).toBe(0);
  } finally {
    // Release every wait even when the counterfactual assertion fails.
    ready.resolve(undefined);
    await installing;
    await new Promise<void>((resolve, reject) => {
      server.close((cause) => {
        if (cause === undefined) resolve();
        else reject(cause);
      });
    });
    await rm(directory, { recursive: true, force: true });
  }
});

describe("starter Hello App", () => {
  it("loads a script that connects the page to Oyster", () => {
    // Oyster's CSP allows only same-origin scripts; the page never announces
    // itself otherwise and its window reports "didn't respond in time".
    expect(helloPage).toContain('<script type="module" src="./main.js">');
    // One self-contained module: bare imports cannot resolve in the frame.
    expect(helloAppScript).not.toMatch(/^import[ {*"']/m);
    expect(helloAppScript.length).toBeGreaterThan(0);
  });
});

it("resumes an unborn Hello repository without overwriting edits, then preserves HEAD", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hello-resume-"));
  const source = join(directory, "hello-app");
  try {
    await mkdir(join(source, "bundle"), { recursive: true });
    execFileSync("git", ["init", "-q", source]);
    await writeFile(join(source, "bundle/index.html"), "my edited Hello");
    const commit = await prepareHelloSource(
      directory,
      new AbortController().signal,
    );
    expect(commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(await readFile(join(source, "bundle/index.html"), "utf8")).toBe(
      "my edited Hello",
    );
    await writeFile(join(source, "bundle/index.html"), "uncommitted edit");
    expect(
      await prepareHelloSource(directory, new AbortController().signal),
    ).toBe(commit);
    expect(await readFile(join(source, "bundle/index.html"), "utf8")).toBe(
      "uncommitted edit",
    );
    expect(await readdir(directory)).toEqual(["hello-app"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not publish source for an already cancelled request or adopt unrelated files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hello-cancel-"));
  try {
    const controller = new AbortController();
    controller.abort();
    await expect(
      prepareHelloSource(directory, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(directory)).toEqual([]);
    await mkdir(join(directory, "hello-app"));
    await writeFile(join(directory, "hello-app/notes"), "mine");
    await expect(
      prepareHelloSource(directory, new AbortController().signal),
    ).rejects.toThrow("already contains files");
    expect(await readdir(join(directory, "hello-app"))).toEqual(["notes"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("commits Hello whatever the person's signing and hooks ask for", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hello-signing-"));
  const home = join(directory, "home");
  const hooks = join(home, "hooks");
  try {
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
      mode: 0o700,
    });
    await writeFile(
      join(home, ".gitconfig"),
      `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n[core]\n\thooksPath = ${hooks}\n`,
    );
    vi.stubEnv("HOME", home);
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, ".gitconfig"));
    expect(
      await prepareHelloSource(directory, new AbortController().signal),
    ).toMatch(/^[0-9a-f]{40}$/u);
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

it("awaits cancellation of a running first-commit step and resumes without changing user edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hello-first-commit-"));
  const source = join(directory, "hello-app");
  const entered = join(directory, "filter-entered");
  // A clean filter runs inside `git add`, holding the index lock.
  const attributes = join(source, ".git/info/attributes");
  const controller = new AbortController();
  let running: Promise<unknown> | undefined;
  try {
    await mkdir(join(source, "bundle"), { recursive: true });
    execFileSync("git", ["init", "-q", source]);
    await writeFile(join(source, "bundle/index.html"), "my edited Hello");
    const program = join(directory, "clean-filter.mjs");
    await writeFile(
      program,
      // Publish readiness only after the PID is complete. Creating the marker
      // before writing it lets the reader mistake an empty file for PID 0.
      `import { renameSync, writeFileSync } from "node:fs";
const entered = ${JSON.stringify(entered)};
writeFileSync(entered + ".pending", String(process.pid));
renameSync(entered + ".pending", entered);
setInterval(() => {}, 1000);`,
    );
    execFileSync("git", [
      "-C",
      source,
      "config",
      "filter.wait.clean",
      `"${process.execPath}" "${program}"`,
    ]);
    await writeFile(attributes, "* filter=wait\n");
    running = prepareHelloSource(directory, controller.signal).catch(
      (cause: unknown) => cause,
    );
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (
        await access(entered).then(
          () => true,
          () => false,
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const pid = Number(await readFile(entered, "utf8"));
    expect(pid).toBeGreaterThan(0);
    controller.abort();
    expect(await running).toMatchObject({ name: "AbortError" });
    expect(() => {
      signalProcess(pid, 0);
    }).toThrow();
    expect(await readFile(join(source, "bundle/index.html"), "utf8")).toBe(
      "my edited Hello",
    );
    await expect(access(join(source, ".git/index.lock"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await rm(attributes);
    expect(
      await prepareHelloSource(directory, new AbortController().signal),
    ).toMatch(/^[0-9a-f]{40}$/u);
    expect(await readFile(join(source, "bundle/index.html"), "utf8")).toBe(
      "my edited Hello",
    );
  } finally {
    controller.abort();
    await running;
    await rm(directory, { recursive: true, force: true });
  }
});
