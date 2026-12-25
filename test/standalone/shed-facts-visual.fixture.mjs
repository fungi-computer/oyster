import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { URL } from "node:url";
import { build } from "esbuild";
const { Response } = globalThis;

/** Select the App view through the host's measured title-bar presentation. */
export async function chooseHeaderView(page, label) {
  const views = page.locator(".caps-window-header .caps-window-views");
  const tab = views.getByRole("tab", { name: label, exact: true });
  const menu = views.getByRole("button", { name: /^View:/ });
  await tab.or(menu).first().waitFor();
  if (await tab.isVisible()) await tab.click();
  else {
    await menu.click();
    await page
      .getByRole("menuitemradio", {
        name: new RegExp(`^${label}(?: [0-9]+)?$`, "u"),
      })
      .click();
  }
}

/** Metered presentation samples complement the native unmetered host proof.
 * These are the maintained Shed workbench readings, not a Billing receipt.
 */
export async function createShedFactsVisual() {
  const prefix = "/__shed-facts__/";
  const dist = new URL("../../../../apps/shed/dist/", import.meta.url);
  const files = new Map();
  const types = new Map([
    ["css", "text/css"],
    ["woff2", "font/woff2"],
    ["wasm", "application/wasm"],
    ["svg", "image/svg+xml"],
  ]);
  for (const path of await readdir(dist, { recursive: true })) {
    const type = types.get(path.split(".").at(-1));
    if (type)
      files.set(path, { bytes: await readFile(new URL(path, dist)), type });
  }
  const result = await build({
    stdin: {
      contents: `import { createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { ComputerPage } from "./apps/shed/workbench/shed.stories.tsx";
        createRoot(document.getElementById("facts")).render(createElement(ComputerPage));`,
      resolveDir: new URL("../../../../", import.meta.url).pathname,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    write: false,
  });
  files.set("facts.js", {
    bytes: result.outputFiles[0].contents,
    type: "text/javascript",
  });
  files.set("field-notes.html", {
    bytes: await readFile(
      new URL(
        "../../../../apps/shed/workbench/field-notes.html",
        import.meta.url,
      ),
    ),
    type: "text/html",
  });
  const styles = [...files.keys()].filter((path) => path.endsWith(".css"));
  return {
    response(url) {
      if (!url.pathname.startsWith(prefix)) return null;
      const path = url.pathname.slice(prefix.length);
      if (!path) {
        const theme =
          url.searchParams.get("theme") === "dark" ? "mocha" : "latte";
        return new Response(
          `<!doctype html><html data-theme="${theme}"><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          ${styles.map((path) => `<link rel="stylesheet" href="${prefix}${path}">`).join("")}
          </head><body class="m-0 bg-base-100 text-base-content"><div id="facts"></div>
          <script type="module" src="${prefix}facts.js"></script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      const file = files.get(path);
      return file
        ? new Response(file.bytes, { headers: { "Content-Type": file.type } })
        : new Response(null, { status: 404 });
    },
    async capture(context, origin, work, { width, colorScheme }) {
      const page = await context.newPage();
      try {
        await page.goto(`${origin}${prefix}?theme=${colorScheme}`);
        // Billing stays visible in the host footer at every width. A narrow
        // footer keeps the running price alone, so that it is not cut off.
        const footer = page.locator(".caps-app-status-bar");
        const cost = footer
          .getByRole("status")
          .filter({
            hasText: width === 390 ? "Running · $0.03/h" : "$0.35 today",
          })
          .locator(".caps-app-status-item-text");
        await cost.waitFor();
        if (width === 390)
          assert.equal(await footer.getByText("today").count(), 0);
        const openDetails = async () => {
          await page.getByRole("button", { name: "More", exact: true }).click();
          await page
            .getByRole("menuitem", { name: "Details", exact: true })
            .click();
        };
        const header = page.locator(".caps-window-header");
        const stop = header.getByRole("button", { name: "Stop", exact: true });
        await stop.waitFor();
        await openDetails();
        const facts = page.locator("[data-computer-facts]");
        await facts.filter({ hasText: "Default" }).waitFor();
        await facts.filter({ hasText: "4 vCPU · 8 GiB" }).waitFor();
        if (width === 390) await facts.filter({ hasText: "$0.03/h" }).waitFor();
        await page.keyboard.press("Escape");
        if (width === 390) await chooseHeaderView(page, "Terminal");
        await page
          .locator(".terminal-host canvas")
          .waitFor({ state: "visible" });
        if (width === 390) {
          const views = page.locator(".caps-window-header .caps-window-views");
          const tabs = await views.getByRole("tab").count();
          if (tabs > 0) assert.equal(tabs, 6);
          else {
            await views.getByRole("button", { name: /^View:/ }).click();
            assert.equal(await page.getByRole("menuitemradio").count(), 6);
            await page.keyboard.press("Escape");
          }
        } else
          assert.equal(
            await page
              .locator(".terminal-host")
              .evaluate(
                (terminal) => terminal.getBoundingClientRect().width > 1000,
              ),
            true,
            "The desktop terminal fills the Computer page",
          );
        await page.evaluate(() => globalThis.document.fonts.ready);
        await page.screenshot({
          path: new URL(`metered-header-${width}-${colorScheme}.png`, work)
            .pathname,
          animations: "disabled",
        });
        assert.equal(
          await cost.evaluate((text) => text.scrollWidth > text.clientWidth),
          false,
          `The footer billing fact must remain readable (${String(width)} ${colorScheme})`,
        );
        await chooseHeaderView(page, "Usage");
        await page
          .getByRole("region", { name: "Recorded Computer usage" })
          .waitFor();
        await page.screenshot({
          path: new URL(`metered-usage-${width}-${colorScheme}.png`, work)
            .pathname,
          animations: "disabled",
        });
        assert.equal(
          await page.evaluate(
            () =>
              globalThis.document.documentElement.scrollWidth >
              globalThis.innerWidth,
          ),
          false,
        );
        // Ordinary click proves the direct header target is reachable at both
        // widths. This presentation fixture's stop callback does not stop a VM.
        await stop.click();
      } finally {
        await page.close();
      }
    },
  };
}
