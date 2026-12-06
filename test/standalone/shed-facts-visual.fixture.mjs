import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { URL } from "node:url";
import { build } from "esbuild";
const { Response } = globalThis;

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
        await page
          .getByText(/Standard 4.*4 vCPU.*12 GiB.*\$0\.16\/h/)
          .waitFor();
        await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
        if (width === 390)
          await page.getByRole("tab", { name: /^Terminal/ }).click();
        await page
          .locator(".terminal-host canvas")
          .waitFor({ state: "visible" });
        if (width === 390) assert.equal(await page.getByRole("tab").count(), 4);
        else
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
          await page
            .locator("[data-computer-facts]")
            .evaluate((facts) => facts.scrollWidth > facts.clientWidth),
          false,
          `The size and price line must remain readable (${String(width)} ${colorScheme})`,
        );
        if (width === 390) {
          await page
            .getByRole("button", { name: "More for field-notes", exact: true })
            .click();
          await page
            .getByRole("menuitem", { name: "Usage", exact: true })
            .click();
        } else await page.getByRole("tab", { name: /^Usage/ }).click();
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
      } finally {
        await page.close();
      }
    },
  };
}
