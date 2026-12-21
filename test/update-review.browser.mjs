/* global document */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { z } from "zod";
import { build } from "esbuild";
import { chromium, expect } from "playwright/test";
import { createAppBuild } from "@fungi.computer/puffball/app";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";
import { approvedInstallation } from "../dist/testing/installation.js";
import { installOrSelect } from "../dist/host.js";
import { sha256 } from "../dist/release.js";

const shots = resolve(
  process.env.OYSTER_REVIEW_SHOTS ?? ".botanical/update-review",
);

async function tourtoisModule() {
  const root = new globalThis.URL("../../../", import.meta.url).pathname;
  // Real Tourtois shell and Settings. Its backend/storage use the maintained
  // workbench fixture ports; permissions and held updates use real SQLite.
  const result = await build({
    stdin: {
      contents: `
        import { mountShell as mount } from ${JSON.stringify(root + "apps/tourtois/src/shell-release.ts")};
        export { mountPlatformControls } from ${JSON.stringify(root + "apps/tourtois/src/oyster-platform-controls.tsx")};
        import { createDesktopStorageFixture } from ${JSON.stringify(root + "apps/tourtois/workbench/desktop-storage.fixture.ts")};
        import { createDesktopMethodsFixture, desktopCatalogFixture } from ${JSON.stringify(root + "apps/tourtois/workbench/desktop-methods.fixture.ts")};
        export const mountShell = async (root, input) => {
          const storage = createDesktopStorageFixture();
          const directory = await input.workbench.directory();
          const methods = createDesktopMethodsFixture(storage, () => desktopCatalogFixture(directory.apps, directory.roles));
          return mount(root, {...input, storage, methods});
        };
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    outdir: root + ".botanical/grants-review/shell",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: {
      ".woff2": "dataurl",
      ".woff": "dataurl",
      ".ttf": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    logLevel: "warning",
  });
  const js = result.outputFiles.find((file) => file.path.endsWith(".js"));
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"));
  assert.ok(js && css);
  return `const style = document.createElement("style"); style.textContent=${JSON.stringify(css.text)}; document.head.append(style); ${js.text}`;
}

async function inkcapUpdate({ host, artifacts, installations }) {
  const put = async (bytes) => {
    const digest = await sha256(bytes);
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    artifacts.set(artifactRef, bytes);
    return {
      artifactRef,
      digest,
      byteLength: bytes.byteLength,
      version: "fixture",
    };
  };
  const ui = {
    ...(await put(
      new globalThis.TextEncoder().encode(
        "<!doctype html><title>Inkcap</title>",
      ),
    )),
    mediaType: "text/html; charset=utf-8",
  };
  const version = async (releaseId, capabilities) => {
    const built = createAppBuild(ui, null, {
      displayName: "Inkcap",
      icon: "inkcap",
      capabilities,
      roles: [],
      handlers: [],
      storage: [],
    });
    const object = await put(
      new globalThis.TextEncoder().encode(JSON.stringify(built)),
    );
    return {
      declaration: built.declaration,
      release: {
        appId: "app_inkcap",
        releaseId,
        artifact: {
          artifactRef: object.artifactRef,
          artifactDigest: object.digest,
          provenance: {
            sourceRevision: `git:${"a".repeat(40)}`,
            sourceTreeDigest: object.digest,
            buildRecipeDigest: object.digest,
          },
        },
      },
    };
  };
  const first = await version("rel_inkcap1", ["computer.readFile"]);
  const row = await approvedInstallation({
    ...first,
    installationId: "inkcap",
    instanceId: null,
  });
  assert.deepEqual(
    await installations.compareAndPut(row, 0, "fixture-generation"),
    { ok: true },
  );
  const next = await version("rel_inkcap2", [
    "computer.readFile",
    "computer.writeFile",
  ]);
  const held = await installOrSelect(
    host,
    "inkcap",
    next.release,
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    "install-or-select",
    "owner-direct",
  );
  assert.equal(held.status, 409, await held.clone().text());
  assert.equal((await held.json()).error, "needs_consent");
}

test(
  "the update toast reviews Inkcap inside Tourtois at its update decision",
  { timeout: 120000 },
  async () => {
    await mkdir(shots, { recursive: true });
    const app = await homePageFixture({
      appId: "app_tourtois",
      appDisplayName: "Tourtois",
      shellModule: true,
      shellCode: await tourtoisModule(),
      pageScript: null,
      seedInstalledApps: inkcapUpdate,
    });
    let origin;
    const writes = [];
    const server = createServer(async (request, response) => {
      const url = new globalThis.URL(request.url, origin);
      // Setup providers are outside this navigation proof. Supply the same
      // ready facts the standalone owner publishes, rather than a missing route.
      if (url.pathname === "/api/setup") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            models: "ready",
            media: "ready",
            git: "ready",
            terminal: "ready",
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (
        request.method !== "GET" &&
        url.pathname.startsWith("/api/installations/")
      )
        writes.push(url.pathname);
      const result = await app.request(url.href, {
        method: request.method,
        headers: request.headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    origin = `http://127.0.0.1:${port}`;
    const results = [];
    let browser;
    try {
      browser = await launchIsolatedChromium(chromium, portsOf(origin));
      for (const width of [1440, 390])
        for (const colorScheme of ["light", "dark"]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            colorScheme,
            reducedMotion: "reduce",
          });
          try {
            const page = await context.newPage();
            const errors = [];
            page.on("pageerror", (error) => errors.push(error.message));
            let popup;
            page.on("popup", (opened) => {
              popup = opened;
            });
            await page.goto(`${origin}/`);
            await page.locator("[data-tourtois-shell]").waitFor();
            const notice = page.locator("[data-sonner-toast]").filter({
              hasText: "An update to “Inkcap” asks for more access.",
            });
            await notice.waitFor();
            await page.screenshot({
              path: resolve(shots, `toast-${width}-${colorScheme}.png`),
              fullPage: true,
            });
            await notice
              .getByRole("button", { name: "Review", exact: true })
              .click();
            const dialog = page.getByRole("dialog", {
              name: "System Settings",
              exact: true,
            });
            await expect
              .poll(
                async () => popup !== undefined || (await dialog.isVisible()),
              )
              .toBe(true);
            const target = popup ?? page;
            if (popup)
              await popup.waitForURL("**/api/installations/inkcap/grants");
            const editor =
              popup ?? page.frameLocator('iframe[title="App permissions"]');
            const accept = editor.getByRole("button", {
              name: "Update and allow",
              exact: true,
            });
            const keep = editor.getByRole("button", {
              name: "Keep current version",
              exact: true,
            });
            await expect(accept).toBeVisible();
            await expect(keep).toBeVisible();
            await expect(
              page.locator('[data-sonner-toast][data-type="error"]'),
            ).toHaveCount(0);
            await target.evaluate(() => document.fonts.ready);
            await target.screenshot({
              path: resolve(shots, `review-${width}-${colorScheme}.png`),
              fullPage: true,
            });
            const acceptBox = await accept.boundingBox();
            const keepBox = await keep.boundingBox();
            const dialogBox = (await dialog.isVisible())
              ? await dialog.boundingBox()
              : null;
            results.push({
              width,
              colorScheme,
              pages: context.pages().length,
              inSettings: await dialog.isVisible(),
              decisionInView:
                !!dialogBox &&
                [acceptBox, keepBox].every(
                  (box) =>
                    box &&
                    box.y >= dialogBox.y &&
                    box.y + box.height <= dialogBox.y + dialogBox.height,
                ),
              errors,
            });
          } finally {
            await context.close();
          }
        }
      await writeFile(
        resolve(shots, "results.json"),
        JSON.stringify(results, null, 2),
      );
      for (const result of results) {
        assert.equal(result.pages, 1, JSON.stringify(result));
        assert.equal(result.inSettings, true, JSON.stringify(result));
        assert.equal(result.decisionInView, true, JSON.stringify(result));
        assert.deepEqual(result.errors, []);
      }
      assert.deepEqual(
        writes,
        [],
        "Review must not mutate permissions or accept the update",
      );
    } finally {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  },
);
