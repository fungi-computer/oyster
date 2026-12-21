import { installationOperationSchema } from "../dist/installation-operation.js";
import { instanceIds } from "../dist/instance-id.js";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

// Real Tourtois Settings, desktop notices and same-origin grants frame. Only operation
// observations are held at each state; native SQLite/executor laws run separately.
async function shellModule() {
  const root = new globalThis.URL("../../../", import.meta.url).pathname;
  const built = await build({
    stdin: {
      contents: `
    import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    import { DesktopNoticeToaster } from ${JSON.stringify(root + "apps/tourtois/src/desktop-notices.tsx")};
    import { mountPlatformControls as settings } from ${JSON.stringify(root + "apps/tourtois/src/oyster-platform-controls.tsx")};
    export const mountShell = async (element) => {
      const root = createRoot(element); root.render(createElement(DesktopNoticeToaster));
      return () => root.unmount();
    };
    export const mountPlatformControls = async (root, input) => {
      const mounted = await settings(root, input);
      globalThis.openUpdateProof = () => mounted.controls.openSettings({ category: "apps", appKey: "installation:desktop", section: "permissions" }, { restoreFocus: false });
      return mounted;
    };`,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    outdir: root + ".botanical/app-update/browser",
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    logLevel: "warning",
  });
  const js = built.outputFiles.find((file) => file.path.endsWith(".js"));
  const css = built.outputFiles.find((file) => file.path.endsWith(".css"));
  assert.ok(js);
  return `const style = globalThis.document.createElement("style"); style.textContent=${JSON.stringify(css?.text ?? "")}; globalThis.document.head.append(style); ${js.text}`;
}

test("Tourtois shows every update step, held-read failures, and desktop completion with Retry", async (t) => {
  const code = await shellModule();
  const output =
    process.env.OYSTER_UPDATE_SCREENSHOT_DIR ??
    new globalThis.URL(
      "../../../.botanical/app-update/screenshots/",
      import.meta.url,
    ).pathname;
  await mkdir(output, { recursive: true });
  const scenarios = [
    { width: 1440, theme: "latte", colorScheme: "light" },
    { width: 1440, theme: "mocha", colorScheme: "dark" },
    { width: 390, theme: "latte", colorScheme: "light" },
    { width: 390, theme: "mocha", colorScheme: "dark" },
  ];
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  t.after(() => browser.close());
  for (const { width, theme, colorScheme } of scenarios) {
    const app = await homePageFixture({
      appDisplayName: "Inkcap",
      appIcon: "inkcap",
      appId: "app_inkcap",
      shellModule: true,
      shellCode: code,
      pageScript: null,
    });
    const rows = await (await app.request("/api/installations")).json();
    const release = { ...rows[0].release, releaseId: "rel_update" };
    const completed = {
      ...rows[0],
      release,
      instanceId: instanceIds.instance.generate(),
      authority: {
        ...rows[0].authority,
        authorityVersion: rows[0].authority.authorityVersion + 1,
      },
    };
    let phase = "queued";
    let outcome = "pending";
    let readError = false;
    let requestId;
    let posts = 0;
    const digest = `sha256:${"a".repeat(64)}`;
    const held = {
      releaseId: "rel_update",
      state: "waiting",
      declaredOperationsDigest: digest,
      asksDigest: digest,
      asks: [
        {
          label: "Run commands",
          description: "Run commands on your Computers.",
          warning: null,
          details: [],
          calls: [],
        },
      ],
    };
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme,
      reducedMotion: "reduce",
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const hostResponse = (req) =>
      app.request(req.url(), {
        method: req.method(),
        headers: req.headers(),
        body: req.postDataBuffer() ?? undefined,
      });
    const forward = async (route) => {
      const response = await hostResponse(route.request());
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    };
    const observation = () => {
      const identity = {
        requestId,
        requestedInstallationId: "desktop",
        installationId: "desktop",
        release,
      };
      if (outcome === "pending")
        return { ...identity, state: "pending", phase };
      if (outcome === "refused")
        return {
          ...identity,
          state: "refused",
          status: 504,
          code: "installation_preparing_timed_out",
        };
      return {
        ...identity,
        state: "succeeded",
        reference: {
          generation: "fixture-generation",
          instanceId: completed.instanceId,
          authorityVersion: completed.authority.authorityVersion,
          status: "enabled",
        },
        installation: completed,
        creation: "replacement",
        uiCheck: { kind: "passed" },
      };
    };
    // Playwright's ordinary route matching owns dispatch; each endpoint keeps
    // its own projection rather than one fixture duplicating the host router.
    await page.route("http://localhost/**", forward);
    await page.route("**/api/installations/desktop/update", async (route) => {
      requestId = route.request().headers()["idempotency-key"];
      posts++;
      await route.fulfill({
        json: installationOperationSchema.parse(observation()),
        status: 202,
      });
    });
    await page.route("**/api/installations/desktop/status?*", async (route) => {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 60));
      await route.fulfill({
        json: installationOperationSchema.parse(observation()),
      });
    });
    const permissionSnapshot = async (request) => {
      const view = await (await hostResponse(request)).json();
      view.update = readError || outcome === "succeeded" ? null : held;
      if (readError)
        view.updateError =
          "Oyster could not read the waiting update: internal error, ref proof-storage-read. Retry to read it again.";
      return view;
    };
    await page.route("**/api/installations/desktop/grants", async (route) => {
      if (!route.request().headers().accept?.includes("application/json")) {
        await forward(route);
        return;
      }
      const view = await permissionSnapshot(route.request());
      await route.fulfill({ json: view });
    });
    await page.goto("http://localhost/apps/desktop/");
    await page.waitForFunction(() => globalThis.openUpdateProof !== undefined);
    await page.evaluate(() => globalThis.openUpdateProof());
    const frame = page.frameLocator('iframe[title="App permissions"]');
    await frame
      .getByRole("button", { name: "Update and allow", exact: true })
      .click();
    for (const step of ["downloading", "checking", "preparing", "activating"]) {
      phase = step;
      const progress = frame.getByRole("region", {
        name: "App update progress",
      });
      await progress.getByText("In progress", { exact: true }).waitFor();
      await page.waitForFunction(
        (wanted) =>
          globalThis.document
            .querySelector('iframe[title="App permissions"]')
            ?.contentDocument?.querySelector(
              '[aria-label="App update progress"] li[aria-current="step"]',
            )
            ?.textContent?.includes(wanted),
        {
          downloading: "Downloading",
          checking: "Checking",
          preparing: "Starting",
          activating: "Switching over",
        }[step],
      );
      const heights = await progress
        .locator("li")
        .evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().height),
        );
      assert.ok(heights.every((height) => height <= 32));
      await page.screenshot({
        path: join(output, `${step}-${width}-${theme}.png`),
      });
    }
    phase = "preparing";
    outcome = "refused";
    await page.getByText("Starting timed out", { exact: false }).waitFor();
    await page.screenshot({
      path: join(output, `failed-${width}-${theme}.png`),
    });
    outcome = "pending";
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.waitForFunction(() =>
      globalThis.document
        .querySelector('iframe[title="App permissions"]')
        ?.contentDocument?.body.textContent.includes("In progress"),
    );
    assert.equal(posts, 2);
    await page
      .getByText("Starting timed out", { exact: false })
      .waitFor({ state: "hidden" });
    await page.screenshot({
      path: join(output, `retry-${width}-${theme}.png`),
    });
    outcome = "succeeded";
    await page
      .getByText("Inkcap updated", { exact: true })
      .waitFor({ timeout: 5000 });
    await page.screenshot({
      path: join(output, `done-${width}-${theme}.png`),
    });
    // Reopen the framed editor with a real failed-read projection. It must not
    // look like no update, and the cause belongs to the desktop's toast.
    readError = true;
    await frame.locator("html").evaluate(() => globalThis.location.reload());
    await frame
      .getByText("Waiting update unavailable", { exact: true })
      .waitFor();
    await page.getByText("proof-storage-read", { exact: false }).waitFor();
    await page.screenshot({
      path: join(output, `read-failed-${width}-${theme}.png`),
    });
    assert.deepEqual(errors, []);
    await page.close();
  }
});
