import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import tourtoisManifest from "../../../apps/tourtois/package.json" with { type: "json" };
import { skippedAppsFixture } from "./skipped-apps.fixture.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

// Minimal shell chrome; Settings itself is the actual Tourtois Release module.
// Oyster still imports and admits this module through its real home-page path.
async function settingsShell() {
  const settings = new globalThis.URL(
    "../../../apps/tourtois/src/oyster-platform-controls.tsx",
    import.meta.url,
  ).pathname;
  const result = await build({
    stdin: {
      contents: `
        import { mountPlatformControls as mountSettings } from ${JSON.stringify(settings)};
        let settings;
        export const mountPlatformControls = async (root, input) => {
          settings = await mountSettings(root, input);
          return settings;
        };
        export const mountShell = async (root) => {
          const button = document.createElement("button");
          button.textContent = "System Settings";
          button.onclick = () => settings.controls.openSettings({ category: "home" }, { restoreFocus: false });
          root.append(button);
          return () => button.remove();
        };
      `,
      resolveDir: new globalThis.URL("../", import.meta.url).pathname,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    outdir: new globalThis.URL(
      "../../../.botanical/permissions/browser",
      import.meta.url,
    ).pathname,
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    logLevel: "warning",
  });
  const script = result.outputFiles.find((file) => file.path.endsWith(".js"));
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"));
  assert.ok(script, "Tourtois Settings browser bundle exists");
  return `
    const styles = document.createElement("style");
    styles.textContent = ${JSON.stringify(css?.text ?? "")};
    document.head.append(styles);
    ${script.text}
  `;
}

async function appPermissionsProof(t, control = {}) {
  const shellCode = await settingsShell();
  const output =
    process.env.OYSTER_PERMISSIONS_SCREENSHOT_DIR ??
    new globalThis.URL(
      "../../../.botanical/permissions/screenshots/",
      import.meta.url,
    ).pathname;
  await mkdir(output, { recursive: true });
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  t.after(() => browser.close());
  for (const width of [1400, 390]) {
    for (const theme of ["mocha", "latte"]) {
      let app;
      let directoryRequests = 0;
      app = await homePageFixture({
        approved: true,
        calls: [{ appId: "app_bonsai", methods: ["files.read", "files.save"] }],
        shellModule: true,
        pageScript: null,
        shellCode,
        // This is the host's metadata port, not grant or admission authority.
        rootDirectory: async (directory) => {
          const installations = await (
            await app.request("/api/installations")
          ).json();
          return {
            apps: installations
              .filter((row) => row.status === "enabled")
              .map((row) => ({
                address: {
                  kind: "installation",
                  installationId: row.installationId,
                },
                installationId: row.installationId,
                surfaceId: `installation:${row.installationId}`,
                appId: row.appId,
                displayName: tourtoisManifest.fungi.app.displayName,
                icon: tourtoisManifest.fungi.app.icon,
                releaseId: row.release.releaseId,
                authorityVersion: row.authority.authorityVersion,
                enforcement: null,
                handlers: [],
                roles:
                  directory.apps.find(
                    (app) => app.installationId === row.installationId,
                  )?.roles ?? [],
                declaredCapabilities: ["team.shell", "apps.call"],
                calls: [
                  {
                    appId: "app_bonsai",
                    methods: ["files.read", "files.save"],
                  },
                ],
                commands: [],
                gills: [],
                availability: "available",
                surface: { stableRoute: `/apps/${row.installationId}/` },
                surfacePath: `/apps/${row.installationId}/`,
              })),
            // Bonsai is still being installed: only the starter list knows it.
            installing: [
              {
                installationId: "bonsai",
                displayName: "Bonsai",
                appId: "app_bonsai",
                state: "installing",
              },
            ],
            roles: directory.roles,
          };
        },
      });
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: theme === "mocha" ? "dark" : "light",
        deviceScaleFactor: 2,
        reducedMotion: "reduce",
      });
      const errors = [];
      let writes = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      if (control.blockFrame)
        page.on("console", (message) =>
          control.cspViolations.push(message.text()),
        );
      if (control.dropMessages)
        await page.addInitScript(() => {
          // Falsify only the transport; do not replace either real editor.
          if (globalThis.window === globalThis.window.top)
            globalThis.window.postMessage = () => undefined;
        });
      await page.route("http://localhost/**", async (route) => {
        const request = route.request();
        if (
          request.method() === "GET" &&
          new globalThis.URL(request.url()).pathname ===
            "/api/workbench/directory"
        )
          directoryRequests++;
        if (
          request.method() === "PUT" &&
          new globalThis.URL(request.url()).pathname ===
            "/api/installations/desktop/grants"
        )
          writes++;
        const response = await app.request(request.url(), {
          method: request.method(),
          headers: request.headers(),
          body: request.postDataBuffer() ?? undefined,
        });
        const headers = Object.fromEntries(response.headers);
        if (
          control.blockFrame &&
          request.isNavigationRequest() &&
          new globalThis.URL(request.url()).pathname ===
            "/api/installations/desktop/grants"
        )
          headers["content-security-policy"] = "frame-ancestors 'none'";
        await route.fulfill({
          status: response.status,
          headers,
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      await page.goto("http://localhost/apps/desktop/");
      await page
        .getByRole("button", { name: "System Settings", exact: true })
        .click();
      if (width === 390) {
        await page
          .getByRole("combobox", { name: "Settings category" })
          .selectOption({ label: "Tourtois" });
      } else {
        await page
          .getByRole("button", { name: "App permissions", exact: true })
          .first()
          .click();
        await page
          .getByRole("button", { name: "Tourtois", exact: false })
          .last()
          .click();
      }
      const heading = page.locator(".tourtois-settings-app-heading").filter({
        hasText: "Tourtois",
      });
      // On a phone the App picker above already names the App.
      await heading.waitFor({ state: width === 390 ? "hidden" : "visible" });
      assert.equal(await heading.locator('[data-sigil="tourtois"]').count(), 1);
      const nav = page.getByRole("navigation", {
        name: "Settings categories",
        includeHidden: true,
      });
      assert.equal(
        await nav
          .getByRole("button", {
            name: "Tourtois",
            exact: true,
            includeHidden: true,
          })
          .locator('[data-sigil="tourtois"]')
          .count(),
        1,
      );
      assert.equal(await page.locator(".caps-monogram").count(), 0);
      const permissions = page.frameLocator('iframe[title="App permissions"]');
      const shell = permissions.getByLabel("Shell permissions", {
        exact: true,
      });
      await shell
        .getByRole("button", { name: "Revoke", exact: true })
        .waitFor({ timeout: 5000 })
        .catch((cause) => {
          throw new Error("Oyster grants iframe must load", { cause });
        });
      await permissions
        .getByRole("switch", {
          name: "Bonsai: Read files",
          exact: true,
        })
        .waitFor();
      assert.equal(await permissions.getByText(/route:apps/u).count(), 0);
      assert.equal(
        await permissions
          .getByRole("switch", {
            name: "Bonsai: Save files",
            exact: true,
          })
          .count(),
        1,
      );
      const privilege = shell.getByText(
        "Full access to your Team and every App",
        { exact: true },
      );
      assert.equal(
        await privilege.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
        true,
        "The complete Shell privilege stays readable without a hover tooltip",
      );
      assert.equal(await shell.getByLabel("Shell allowed").count(), 1);
      assert.equal(await shell.locator("[data-sigil]").count(), 1);
      assert.equal(await shell.getByRole("checkbox").count(), 0);
      assert.equal(
        await permissions
          .getByText("Shell (full access)", { exact: true })
          .count(),
        0,
      );
      assert.equal(
        await permissions
          .getByRole("heading", { name: "shell", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await permissions
          .getByRole("button", { name: "Save permissions", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("tab", { name: "Permissions", exact: true })
          .getAttribute("aria-selected"),
        "true",
      );
      assert.ok(
        await permissions
          .getByText("Only pick a shell you trust.", { exact: false })
          .count(),
      );
      const revoke = shell.getByRole("button", { name: "Revoke", exact: true });
      assert.ok((await revoke.getAttribute("class")).includes("btn-xs"));
      const row = await shell.getByRole("listitem").boundingBox();
      assert.equal(
        await shell.getByText("Shell", { exact: true }).evaluate((element) => {
          const text = globalThis.document.createRange();
          text.selectNodeContents(element);
          return text.getClientRects().length;
        }),
        1,
        "Shell label stays on one line",
      );
      await page.evaluate(() => globalThis.document.fonts.ready);
      assert.equal(
        await page.evaluate(() =>
          [...globalThis.document.fonts].some(
            (font) => font.family === "Nunito" && font.status === "loaded",
          ),
        ),
        true,
        "Settings screenshots use the loaded Nunito face",
      );
      assert.equal(await page.evaluate(() => globalThis.devicePixelRatio), 2);
      await permissions
        .locator("html")
        .evaluate((element) => element.ownerDocument.fonts.ready);
      assert.equal(
        await permissions
          .locator("html")
          .evaluate((element) =>
            [...element.ownerDocument.fonts].some(
              (font) => font.family === "Nunito" && font.status === "loaded",
            ),
          ),
        true,
        "Framed permissions use the loaded Nunito face",
      );
      assert.equal(
        await permissions.locator("html").getAttribute("data-theme"),
        theme,
      );
      assert.equal(
        await permissions.locator(".caps-centered-card-stage").count(),
        0,
        "Settings owns the page chrome; framed permissions have no standalone card",
      );
      const assertNativeFrame = async () => {
        await page.waitForFunction(() => {
          const frame = globalThis.document.querySelector(
            'iframe[title="App permissions"]',
          );
          const document = frame?.contentDocument;
          return (
            document &&
            Math.abs(
              frame.clientHeight - document.body.getBoundingClientRect().height,
            ) <= 1 &&
            document.documentElement.scrollHeight <= frame.clientHeight + 1
          );
        });
        const frame = await page
          .locator('iframe[title="App permissions"]')
          .boundingBox();
        const form = await permissions.locator("form").boundingBox();
        const header = await page
          .locator(".tourtois-settings-app-header")
          .boundingBox();
        assert.ok(frame && form && header);
        assert.ok(
          Math.abs(frame.x - header.x) <= 1 &&
            Math.abs(form.x - frame.x) <= 1 &&
            Math.abs(form.y - frame.y) <= 1,
          `Frame shares Settings padding without an inner page inset: ${JSON.stringify({ frame, form, header })}`,
        );
        assert.equal(
          await page
            .locator('iframe[title="App permissions"]')
            .evaluate(
              (element) => globalThis.getComputedStyle(element).borderWidth,
            ),
          "0px",
        );
      };
      await assertNativeFrame();
      assert.equal(
        await permissions
          .locator("html")
          .evaluate(
            (element) =>
              element.scrollWidth >
              element.ownerDocument.defaultView.innerWidth,
          ),
        false,
      );
      assert.equal(
        await permissions.getByRole("link", { name: "Back to Apps" }).count(),
        0,
      );
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.dataset.theme,
        ),
        theme,
      );
      assert.equal(
        await page.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth >
            globalThis.innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: join(output, `permissions-${theme}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
      assert.ok(
        row && row.height <= 44,
        `Shell stays a one-line settings row: ${JSON.stringify({ width, theme, row })}`,
      );
      await revoke.click();
      await shell.getByText("Revoke Shell access?", { exact: true }).waitFor();
      await page
        .getByRole("button", { name: "Close System Settings", exact: true })
        .click();
      await page
        .getByText("Discard unsaved changes?", { exact: true })
        .waitFor({ timeout: 5000 })
        .catch((cause) => {
          throw new Error("Tourtois must consume framed dirty-state messages", {
            cause,
          });
        });
      await page
        .getByRole("button", { name: "Keep editing", exact: true })
        .click();
      await assertNativeFrame();
      assert.equal(writes, 0, "Opening inline confirmation does not write");
      await shell.getByRole("button", { name: "Cancel", exact: true }).click();
      await assertNativeFrame();
      assert.equal(writes, 0, "Cancelling keeps the saved Shell approval");
      await revoke.click();
      const readsBeforeSave = directoryRequests;
      const refreshed = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new globalThis.URL(response.url()).pathname ===
            "/api/workbench/directory",
        { timeout: 5000 },
      );
      await shell
        .getByRole("button", { name: "Confirm revoke", exact: true })
        .click();
      assert.equal((await refreshed).status(), 200);
      assert.equal(
        directoryRequests,
        readsBeforeSave + 1,
        "Tourtois consumes accepted from its actual frame and refreshes Settings",
      );
      await permissions
        .locator("[data-sonner-toast]")
        .filter({ hasText: "Permissions saved" })
        .waitFor();
      assert.equal(writes, 1, "Confirmation commits one permission change");
      await shell
        .getByLabel("Shell not allowed")
        .waitFor({ state: "attached" });
      await assertNativeFrame();
      if (width === 1400 && theme === "latte")
        await page.screenshot({
          path: join(output, "permissions-latte-1400-after-save.png"),
          fullPage: true,
          animations: "disabled",
        });
      // A constrained Settings section, not its child document, owns overflow.
      await page.setViewportSize({ width, height: 260 });
      await assertNativeFrame();
      assert.equal(
        await page
          .locator(".tourtois-settings-content")
          .evaluate(
            (element) =>
              element.scrollHeight > element.clientHeight &&
              globalThis.getComputedStyle(element).overflowY === "auto",
          ),
        true,
        "Short windows scroll Settings, never an inner permission document",
      );
      await page.setViewportSize({ width, height: 900 });
      await assertNativeFrame();
      // The trusted-origin code already loaded is not evicted. Its next load
      // must be refused, and the owner must retain the shell-less consent link.
      await page.goto("http://localhost/");
      await page
        .getByText("Your desktop needs approval before it can open.", {
          exact: true,
        })
        .waitFor();
      const review = page.getByRole("link", {
        name: "Review desktop access",
        exact: true,
      });
      assert.equal(
        await review.getAttribute("href"),
        "/api/installations/desktop/grants",
      );
      assert.equal(await page.locator(".app-grid").count(), 0);
      await review.click();
      await page.waitForURL(
        "http://localhost/api/installations/desktop/grants",
      );
      const consent = page.getByLabel("Shell permissions", { exact: true });
      await consent
        .getByLabel("Shell not allowed")
        .waitFor({ state: "attached" });
      await consent.getByRole("button", { name: "Allow", exact: true }).click();
      await consent
        .getByRole("button", { name: "Confirm allow", exact: true })
        .click();
      await page
        .locator("[data-sonner-toast]")
        .filter({ hasText: "Permissions saved" })
        .waitFor();
      assert.equal(writes, 2);
      await page.reload();
      await consent.getByLabel("Shell allowed").waitFor({ state: "attached" });
      assert.equal(await page.locator(".caps-trading-card").count(), 1);
      assert.equal(
        await page.getByRole("link", { name: "Back to Apps" }).count(),
        1,
        "Standalone recovery keeps host page chrome and an explicit decline link",
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
}

test(
  "Oyster Settings and standalone consent share saved, revocable Shell permissions in both themes and widths",
  appPermissionsProof,
);

test("the Settings claim proof fails when CSP blocks the Oyster grants frame", async (t) => {
  const cspViolations = [];
  await assert.rejects(
    () => appPermissionsProof(t, { blockFrame: true, cspViolations }),
    { message: "Oyster grants iframe must load" },
  );
  assert.ok(
    cspViolations.some((message) => message.includes("frame-ancestors 'none'")),
    "Chromium actually enforced the falsifying frame-ancestors policy",
  );
});

test("the Settings claim proof fails when framed postMessage state cannot reach Tourtois", async (t) => {
  await assert.rejects(() => appPermissionsProof(t, { dropMessages: true }), {
    message: "Tourtois must consume framed dirty-state messages",
  });
});

test(
  "Tourtois Apps settings name a skipped App and clear it after corrected selection at both sizes and themes",
  { timeout: 180_000 },
  async (t) => {
    const shellCode = await settingsShell();
    const output =
      process.env.SKIPPED_APPS_SCREENSHOT_DIR ??
      new globalThis.URL(
        "../../../.botanical/skipped-apps/screenshots/",
        import.meta.url,
      ).pathname;
    await mkdir(output, { recursive: true });
    const browser = await launchIsolatedChromium(chromium, [], {
      headless: true,
    });
    t.after(() => browser.close());
    for (const width of [1440, 390]) {
      for (const theme of ["light", "dark"]) {
        const fixture = await skippedAppsFixture(shellCode, {
          includeStarter: true,
        });
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: theme,
          reducedMotion: "reduce",
          deviceScaleFactor: 1,
          permissions: ["clipboard-read", "clipboard-write"],
        });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("http://localhost/**", async (route) => {
          const request = route.request();
          const response = await fixture.app.request(request.url(), {
            method: request.method(),
            headers: request.headers(),
            body: request.postDataBuffer() ?? undefined,
          });
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        });
        const openApps = async () => {
          await page.goto("http://localhost/apps/desktop/");
          const opener = await page
            .getByRole("button", { name: "System Settings", exact: true })
            .elementHandle();
          assert.ok(opener);
          await opener.click();
          // Dialog removes background controls from accessibility queries.
          // Keep the harness opener handle so capture cleanup has no timing race.
          await opener.evaluate((button) => {
            button.style.visibility = "hidden";
          });
          if (width === 390)
            await page
              .getByRole("combobox", { name: "Settings category" })
              .selectOption("app-permissions");
          else
            await page
              .getByRole("button", { name: "App permissions", exact: true })
              .first()
              .click();
        };
        await openApps();
        const rejected = page.locator('[data-skipped-app="old-notes"]');
        await rejected.waitFor();
        assert.equal(
          await rejected
            .getByText("This version can't be opened by your Oyster.", {
              exact: true,
            })
            .count(),
          1,
        );
        assert.match(await rejected.innerText(), /Old Notes/u);
        assert.equal(
          await page
            .getByRole("heading", { name: "Needs update", exact: true })
            .count(),
          1,
        );
        const name = rejected.getByText("Old Notes", { exact: true });
        const healthy = page
          .getByRole("button", { name: "Notes", exact: true })
          .last();
        assert.equal(
          await name.evaluate(
            (node) => globalThis.getComputedStyle(node).fontSize,
          ),
          await healthy.evaluate(
            (node) => globalThis.getComputedStyle(node).fontSize,
          ),
          "skipped App name matches its neighbours",
        );
        const gutter = await rejected
          .locator(':scope > [aria-hidden="true"]')
          .boundingBox();
        assert.equal(
          gutter?.width,
          16,
          "skipped App keeps its neighbours' icon gutter",
        );
        assert.equal(
          await name.evaluate((node) => node.scrollWidth <= node.clientWidth),
          true,
          "the full App name fits at this viewport",
        );
        const notice = rejected.getByText(
          "This version can't be opened by your Oyster.",
          { exact: true },
        );
        const nameBox = await name.boundingBox();
        const causeBox = await notice.boundingBox();
        assert.ok(
          nameBox && causeBox && nameBox.y + nameBox.height <= causeBox.y,
          "the cause sits below the name without overlap",
        );
        const rowBox = await rejected.boundingBox();
        assert.ok(
          rowBox &&
            nameBox &&
            causeBox &&
            nameBox.y >= rowBox.y &&
            causeBox.y + causeBox.height <= rowBox.y + rowBox.height,
          "both text lines fit inside the 32px row",
        );
        assert.ok(
          nameBox && causeBox && Math.abs(nameBox.width - causeBox.width) < 1,
          "the name gets the full text column without an early width cap",
        );
        assert.equal(
          await notice.evaluate((node) => node.scrollWidth <= node.clientWidth),
          true,
          "the cause and next step fit at this viewport",
        );
        assert.equal(
          await rejected.locator('[data-sigil="inkcap"]').count(),
          1,
        );
        const generic = page.locator('[data-app-reinstall="old-notes"]');
        const starter = page.locator('[data-app-reinstall="inkcap"]');
        await generic
          .getByText(
            "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id old-notes",
            { exact: true },
          )
          .waitFor();
        await starter
          .getByText("npx @fungi.computer/oyster install-apps --only inkcap", {
            exact: true,
          })
          .waitFor();
        const buildHint = page.getByText(
          "Build again; put the folder path after install.",
          { exact: true },
        );
        await buildHint.waitFor();
        await page
          .getByText(
            "In your terminal, set OYSTER_URL to this Oyster's address and OYSTER_OWNER_KEY to your owner sign-in key (saved in .oyster-owner for a try project).",
            { exact: true },
          )
          .waitFor();
        assert.equal(await generic.locator("code").isVisible(), true);
        assert.equal(await starter.locator("code").isVisible(), true);
        assert.equal((await rejected.innerText()).includes("!"), false);
        const rows = page.locator(
          '[aria-label="Apps to review"] > li, [aria-label="Apps needing update"] > li:not([data-app-reinstall])',
        );
        for (const row of await rows.all()) {
          const box = await row.boundingBox();
          assert.ok(
            box && box.height <= 32,
            `Settings row must fit 32px at ${width}/${theme}: ${await row.innerText()} (${box?.height}px)`,
          );
        }
        assert.equal(
          await page
            .getByRole("button", { name: "Notes", exact: true })
            .last()
            .isEnabled(),
          true,
        );
        assert.equal(await page.locator("[data-sonner-toast]").count(), 0);
        await page.evaluate(async () => {
          await globalThis.fetch("/api/workbench/directory");
          await globalThis.fetch("/api/workbench/directory");
        });
        assert.equal(await rejected.count(), 1);
        assert.equal(await page.locator("[data-sonner-toast]").count(), 0);
        await fixture.assertRetained();
        const helpLeft = await page
          .locator(".tourtois-app-reinstall-help")
          .evaluate(
            (node) =>
              node.getBoundingClientRect().left +
              Number.parseFloat(globalThis.getComputedStyle(node).paddingLeft),
          );
        const commandLeft = (await generic.locator("code").boundingBox())?.x;
        assert.ok(
          commandLeft !== undefined && Math.abs(helpLeft - commandLeft) < 1,
          "reinstall help aligns with the list text",
        );
        for (const [row, box] of [
          ["skipped App name", await name.boundingBox()],
          ["build hint", await buildHint.boundingBox()],
        ])
          assert.ok(
            box && Math.abs(helpLeft - box.x) < 1,
            `the ${row} aligns with the reinstall help`,
          );
        assert.equal(
          await page
            .locator(".tourtois-app-reinstall-help")
            .evaluate((node) => globalThis.getComputedStyle(node).fontSize),
          await buildHint.evaluate(
            (node) => globalThis.getComputedStyle(node).fontSize,
          ),
          "help keeps the compact hint typography",
        );
        if (width === 390) {
          const help = page.locator(".tourtois-app-reinstall-help");
          const [helpBox, firstRowBox] = await Promise.all([
            help.boundingBox(),
            rejected.boundingBox(),
          ]);
          assert.ok(
            helpBox &&
              firstRowBox &&
              firstRowBox.y - (helpBox.y + helpBox.height) >= 8,
            "phone help leaves a small gap before the first App row",
          );
          const splitTokenWidths = await help.evaluate((node) => {
            const previous = node.style.maxWidth;
            const split = [];
            try {
              for (const available of [250, 270, 290, 310]) {
                node.style.maxWidth = `${String(available)}px`;
                const walker = globalThis.document.createTreeWalker(
                  node,
                  globalThis.NodeFilter.SHOW_TEXT,
                );
                let found = false;
                while (walker.nextNode()) {
                  const text = walker.currentNode;
                  const offset = (text.textContent ?? "").indexOf(
                    ".oyster-owner",
                  );
                  if (offset < 0) continue;
                  found = true;
                  const range = globalThis.document.createRange();
                  range.setStart(text, offset);
                  range.setEnd(text, offset + ".oyster-owner".length);
                  if (
                    new Set(
                      [...range.getClientRects()]
                        .filter((rect) => rect.width > 0)
                        .map((rect) => Math.round(rect.top)),
                    ).size > 1
                  )
                    split.push(available);
                }
                if (!found)
                  throw new Error("Owner key filename missing from help");
              }
            } finally {
              node.style.maxWidth = previous;
            }
            return split;
          });
          assert.deepEqual(
            splitTokenWidths,
            [],
            "the owner key filename never splits at its hyphen",
          );
        }
        for (const command of [generic, starter]) {
          const layout = await command.locator("code").evaluate((node) => {
            const walker = globalThis.document.createTreeWalker(
              node,
              globalThis.NodeFilter.SHOW_TEXT,
            );
            const parts = [];
            let offset = 0;
            while (walker.nextNode()) {
              const text = walker.currentNode;
              const end = offset + (text.textContent?.length ?? 0);
              parts.push({ node: text, start: offset, end });
              offset = end;
            }
            const brokenWords = [];
            for (const word of (node.textContent ?? "").matchAll(/\S+/gu)) {
              const start = word.index;
              const end = start + word[0].length;
              const first = parts.find(
                (part) => start >= part.start && start < part.end,
              );
              const last = parts.find(
                (part) => end > part.start && end <= part.end,
              );
              if (!first || !last)
                throw new Error("Missing visible command text");
              const range = globalThis.document.createRange();
              range.setStart(first.node, start - first.start);
              range.setEnd(last.node, end - last.start);
              if (
                new Set(
                  [...range.getClientRects()]
                    .filter((rect) => rect.width > 0)
                    .map((rect) => Math.round(rect.top)),
                ).size > 1
              )
                brokenWords.push(word[0]);
            }
            return {
              wholeCommandVisible:
                node.scrollHeight <= node.clientHeight &&
                node.scrollWidth <= node.clientWidth,
              brokenWords,
            };
          });
          assert.equal(
            layout.wholeCommandVisible,
            true,
            "the whole command is readable without scrolling",
          );
          assert.deepEqual(
            layout.brokenWords,
            [],
            "commands wrap only at spaces",
          );
        }
        assert.equal(
          await buildHint.evaluate((node) => {
            const range = globalThis.document.createRange();
            range.selectNodeContents(node);
            return (
              range.getBoundingClientRect().height <=
              Number.parseFloat(globalThis.getComputedStyle(node).lineHeight) +
                1
            );
          }),
          true,
          "the build hint fits on one line",
        );
        await page.screenshot({
          path: join(output, `skipped-apps-${theme}-${width}.png`),
          fullPage: true,
        });
        for (const [name, command] of [
          [
            "Old Notes",
            "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id old-notes",
          ],
          ["Inkcap", "npx @fungi.computer/oyster install-apps --only inkcap"],
        ]) {
          const copy = page.getByRole("button", {
            name: `Copy reinstall command for ${name}`,
            exact: true,
          });
          await copy.focus();
          await copy.press("Enter");
          await page
            .getByRole("button", {
              name: `Copy reinstall command for ${name}`,
              exact: true,
            })
            .getByText("Copied", { exact: true })
            .waitFor();
          const copied = await page.evaluate(() =>
            globalThis.navigator.clipboard.readText(),
          );
          assert.equal(copied, command);
          assert.doesNotMatch(copied, /[<>]/);
          await copy
            .getByText("Copy", { exact: true })
            .waitFor({ timeout: 3500 });
        }
        await fixture.correctSelection();
        await openApps();
        await page
          .getByRole("button", { name: "Old Notes", exact: true })
          .last()
          .waitFor();
        assert.equal(
          await page.locator('[data-skipped-app="old-notes"]').count(),
          0,
        );
        await fixture.assertRetained();
        assert.deepEqual(errors, []);
        await page.close();
      }
    }
  },
);
