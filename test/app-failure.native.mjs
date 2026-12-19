import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
import { createAppBuild } from "@fungi.computer/puffball/app";
import { sha256, parseRelease } from "@fungi.computer/oyster/host";
import { previewRelease } from "@fungi.computer/oyster/pack";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { Buffer } from "node:buffer";
import { TextEncoder } from "node:util";
import { execFileSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { runAppFailureConformance } from "./conformance/app-failure.mjs";

const { fetch, AbortSignal } = globalThis;

const root =
  process.env.APP_FAILURE_PROOF_ROOT ??
  fileURLToPath(new URL("../../../", import.meta.url));
const {
  startNativeWorker,
  stopNativeWorker,
  nativeWorkerEnvironment,
  nativeWorkerStartupBudget,
} = await import(
  pathToFileURL(join(root, "apps/hub/test/native-worker-ready.mjs")).href
);
const { launchIsolatedChromium, portsOf } = await import(
  pathToFileURL(join(root, "tooling/proof-runner/isolated-chromium.mjs")).href
);

test(
  "Oyster words an App code crash through its native facet and page",
  { timeout: 180_000 },
  async () => {
    const fixture = new URL("./conformance/failure-probe/", import.meta.url);
    const workerEntry = fileURLToPath(
      new URL("./conformance/app-failure.fixture.mjs", import.meta.url),
    );
    const buildModule = async (name, platform) =>
      (
        await build({
          entryPoints: [fileURLToPath(new URL(name, fixture))],
          bundle: true,
          write: false,
          format: "esm",
          platform,
          conditions:
            platform === "neutral"
              ? ["workerd", "worker", "browser"]
              : undefined,
          define: { "process.env.NODE_ENV": '"production"' },
          external: ["cloudflare:workers"],
          target: "es2024",
          minify: true,
        })
      ).outputFiles[0].text;
    const backend = await buildModule("backend.mjs", "neutral");
    const declarationModule = await buildModule("declaration.mjs", "node");
    const { appDeclaration } = await import(
      `data:text/javascript;base64,${Buffer.from(declarationModule).toString("base64")}`
    );
    const pageModule = await buildModule("page.mjs", "browser");
    const styles = await readFile(
      join(root, "packages/caps/dist/styles.css"),
      "utf8",
    );
    const ui = new TextEncoder().encode(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Failure probe</title>' +
        `<style>${styles}</style>` +
        '<main class="p-4"><output id="failure"></output></main><div data-notices></div>' +
        `<script type="module">${pageModule.replaceAll("</script", "<\\/script")}</script>`,
    );
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        runtime: { kind: "durable-facet", stateSchema: 1 },
        compatibilityDate: "2026-09-04",
        exportName: "FailureProbe",
        code: backend,
      }),
    );
    const app = createAppBuild(
      {
        artifactRef: "artifact:failure-ui",
        digest: await sha256(ui),
        version: "1",
        byteLength: ui.length,
        mediaType: "text/html; charset=utf-8",
      },
      {
        artifactRef: "artifact:failure-backend",
        digest: await sha256(bytes),
        version: "1",
        byteLength: bytes.length,
        mediaType: "application/vnd.fungi.app-backend+json",
      },
      appDeclaration,
    );
    const rootBytes = new TextEncoder().encode(JSON.stringify(app));
    const revision = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const release = parseRelease({
      appId: "app_failureprobe",
      releaseId: "rel_failureprobe",
      artifact: {
        artifactRef: "artifact:failure-root",
        artifactDigest: await sha256(rootBytes),
        provenance: {
          sourceRevision: `git:${revision}`,
          sourceTreeDigest: await sha256(rootBytes),
          buildRecipeDigest: await sha256(bytes),
        },
      },
    });
    await mkdir(join(root, ".botanical"), { recursive: true });
    const work = await mkdtemp(join(root, ".botanical/app-failure-"));
    const receiptPath =
      process.env.APP_FAILURE_RECEIPT ??
      join(root, ".botanical/app-failure-receipt.json");
    const key = randomBytes(24).toString("hex");
    const socket = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => socket.once("listening", resolve));
    const port = socket.address().port;
    await new Promise((resolve) => socket.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const configPath = join(work, "wrangler.json");
    const state = { log: "" };
    let worker;
    let browser;
    try {
      await mkdir(join(work, "release/artifacts"), { recursive: true });
      await writeFile(
        join(work, "release/release.json"),
        JSON.stringify(release),
      );
      for (const [name, value] of [
        ["failure-ui", ui],
        ["failure-backend", bytes],
        ["failure-root", rootBytes],
      ])
        await writeFile(join(work, "release/artifacts", name), value);
      await writeFile(
        configPath,
        JSON.stringify({
          name: "app-failure-proof",
          main: workerEntry,
          compatibility_date: "2026-09-04",
          compatibility_flags: ["nodejs_compat"],
          worker_loaders: [{ binding: "LOADER" }],
          r2_buckets: [
            { binding: "RELEASES", bucket_name: "failure-artifacts" },
          ],
          durable_objects: {
            bindings: [
              { name: "REGISTRY", class_name: "OysterRegistry" },
              { name: "INSTANCES", class_name: "OysterInstance" },
            ],
          },
          migrations: [
            {
              tag: "v1",
              new_sqlite_classes: ["OysterRegistry", "OysterInstance"],
            },
          ],
          vars: { OYSTER_OWNER_KEY: key, OYSTER_ORIGIN: origin },
        }),
        { mode: 0o600 },
      );
      ({ child: worker } = await startNativeWorker(
        {
          root,
          configPath,
          port,
          persistence: join(work, "state"),
          environment: nativeWorkerEnvironment(),
        },
        `${origin}/health`,
        {
          append: (chunk) => {
            state.log += chunk;
          },
          read: () => state.log.replaceAll(key, "<redacted>"),
        },
        nativeWorkerStartupBudget(90_000),
      ));
      await previewRelease({
        directory: join(work, "release"),
        url: origin,
        key,
        installationId: "failure-probe",
      });
      const seeded = await fetch(`${origin}/__failure/setup`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ release }),
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(seeded.status, 200, await seeded.text());
      browser = await launchIsolatedChromium(chromium, portsOf(origin));
      await runAppFailureConformance({
        name: "oyster",
        browser,
        pageUrl: `${origin}/apps/failure-probe/`,
        methodPath: "/apps/failure-probe/methods/provoke",
        screenshot: async (page, label) => {
          const shots =
            process.env.APP_FAILURE_SHOTS ??
            join(root, ".botanical/app-failure-shots");
          await mkdir(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `app-crash-${label}.png`),
          });
        },
        signIn: async (page) => {
          await page.goto(`${origin}/login`);
          await page.getByLabel("Owner key", { exact: true }).fill(key);
          await page
            .getByRole("button", { name: "Sign in", exact: true })
            .click();
          await page.waitForURL((url) => url.pathname !== "/login");
        },
        record: (result) =>
          writeFile(
            receiptPath,
            JSON.stringify({ revision, ...result }, null, 2) + "\n",
          ),
      });
    } finally {
      if (browser) await browser.close();
      if (worker) await stopNativeWorker(worker);
      await writeFile(
        receiptPath + ".worker.log",
        state.log.replaceAll(key, "<redacted>"),
      );
      await rm(work, { recursive: true, force: true });
    }
  },
);
