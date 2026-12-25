import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import tourtoisManifest from "../../../apps/tourtois/package.json" with { type: "json" };
import { homePageFixture } from "./home-page.fixture.mjs";

// The host's own permissions page: it repairs a desktop, or the Settings App
// itself, that lost its approval. Settings opens permissions as an App.
const shellCode = `
  export const mountShell = async (root) => {
    const marker = document.createElement("h1");
    marker.textContent = "Desktop loaded";
    root.append(marker);
    return () => marker.remove();
  };
`;

/**
 * A desktop from before Settings became an App frames this page and gives the
 * frame the height of its body. It must say what to do, never stay empty.
 */
async function framedInAnOlderDesktop(page, path) {
  await page.evaluate(async () => {
    const frame = globalThis.document.createElement("iframe");
    frame.title = "App permissions";
    frame.style.cssText = "width:100%;height:0;border:0";
    frame.src = "/api/installations/desktop/grants";
    globalThis.document.body.replaceChildren(frame);
    await new Promise((loaded) => (frame.onload = loaded));
    const { body } = frame.contentDocument;
    const resize = () => {
      frame.style.height = `${Math.ceil(body.getBoundingClientRect().height)}px`;
    };
    new globalThis.ResizeObserver(resize).observe(body);
    resize();
  });
  const frame = page.frameLocator('iframe[title="App permissions"]');
  await frame
    .getByText("This desktop is older than your Oyster", { exact: false })
    .waitFor();
  await frame
    .getByText("install-apps --only tourtois,terrarium", { exact: false })
    .first()
    .waitFor();
  assert.equal(
    await frame
      .getByRole("link", { name: "change them on their own page" })
      .getAttribute("href"),
    "/api/installations/desktop/grants",
  );
  assert.equal(await frame.getByRole("button", { name: "Revoke" }).count(), 0);
  const box = await page.locator("iframe").boundingBox();
  assert.ok(box && box.height > 60 && box.height < 400, JSON.stringify(box));
  await page.locator("iframe").screenshot({ path, animations: "disabled" });
}

async function appPermissionsProof(t) {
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
      await page.route("http://localhost/**", async (route) => {
        const request = route.request();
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
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      await page.goto("http://localhost/apps/desktop/");
      await page.getByRole("heading", { name: "Desktop loaded" }).waitFor();
      await framedInAnOlderDesktop(
        page,
        join(output, `framed-${theme}-${width}.png`),
      );
      const opened = await page.goto(
        "http://localhost/api/installations/desktop/grants",
      );
      assert.match(
        opened.headers()["content-security-policy"],
        /frame-ancestors 'self'/u,
      );
      const shell = page.getByLabel("Shell permissions", { exact: true });
      const revoke = shell.getByRole("button", { name: "Revoke", exact: true });
      await revoke.waitFor();
      await page
        .getByRole("switch", { name: "Bonsai: Read files", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("switch", { name: "Bonsai: Save files", exact: true })
          .count(),
        1,
      );
      assert.equal(await page.getByText(/route:apps/u).count(), 0);
      assert.equal(await shell.getByLabel("Shell allowed").count(), 1);
      assert.equal(
        await shell
          .getByText("Full access to your Team and every App", { exact: true })
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
        "The complete Shell privilege stays readable without a hover tooltip",
      );
      assert.ok(
        await page
          .getByText("Only pick a shell you trust.", { exact: false })
          .count(),
      );
      await page.evaluate(() => globalThis.document.fonts.ready);
      assert.equal(
        await page.evaluate(() =>
          [...globalThis.document.fonts].some(
            (font) => font.family === "Nunito" && font.status === "loaded",
          ),
        ),
        true,
        "The permissions page uses the loaded Nunito face",
      );
      assert.equal(
        await page.locator("html").getAttribute("data-theme"),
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
      const row = await shell.getByRole("listitem").boundingBox();
      assert.ok(
        row && row.height <= 44,
        `Shell stays a one-line settings row: ${JSON.stringify({ width, theme, row })}`,
      );
      await revoke.click();
      await shell.getByText("Revoke Shell access?", { exact: true }).waitFor();
      assert.equal(writes, 0, "Opening inline confirmation does not write");
      await shell.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(writes, 0, "Cancelling keeps the saved Shell approval");
      await revoke.click();
      await shell
        .getByRole("button", { name: "Confirm revoke", exact: true })
        .click();
      await page
        .locator("[data-sonner-toast]")
        .filter({ hasText: "Permissions saved" })
        .waitFor();
      assert.equal(writes, 1, "Confirmation commits one permission change");
      await shell
        .getByLabel("Shell not allowed")
        .waitFor({ state: "attached" });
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
  "the host's permissions page revokes and repairs the desktop's Shell access in both themes and widths",
  appPermissionsProof,
);
