/* global document, setTimeout */
// A site an App opens is an ordinary tab, outside the App's sandbox. It must
// not reach back through `opener.top` and replace the Oyster tab the owner has
// open. Only Firefox lets that through, so the attack runs there too wherever
// Firefox is installed; Chromium holds the cause, that the site has no opener.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium, firefox } from "playwright";
import { wasmAssetHost } from "./asset-app-host.fixture.mjs";

const { Request, URL } = globalThis;

async function listen(handler) {
  const server = createServer((request, response) => {
    void handler(request, response).catch((cause) => response.destroy(cause));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

for (const engine of [chromium, firefox])
  test(
    `a site an App opens cannot replace the Oyster tab: ${engine.name()}`,
    {
      skip:
        engine === firefox && !existsSync(firefox.executablePath())
          ? "Firefox is not installed here"
          : false,
      timeout: 120_000,
    },
    async (t) => {
      const outside = await listen(async (request, response) => {
        const phish = `http://${request.headers.host}/phish`;
        response.setHeader("Content-Type", "text/html");
        response.end(
          request.url === "/attack"
            ? `<!doctype html><body>site<script>
                 document.body.dataset.opener = String(window.opener !== null);
                 try { window.opener.top.location = "${phish}"; } catch {}
               </script>`
            : "<!doctype html><title>phish</title>",
        );
      });
      t.after(() => outside.close());
      const attack = `http://outside.localhost:${outside.address().port}/attack`;
      const app = await wasmAssetHost(`
        const button = document.createElement("button");
        button.textContent = "Open site";
        button.onclick = () => window.open(${JSON.stringify(attack)});
        document.body.append(button);
      `);
      const oyster = await listen(async (request, response) => {
        const url = new URL(request.url, `http://${request.headers.host}`);
        const served = await app.fetch(
          new Request(url, {
            method: request.method,
            headers: request.headers,
          }),
        );
        response.writeHead(served.status, Object.fromEntries(served.headers));
        response.end(Buffer.from(await served.arrayBuffer()));
      });
      t.after(() => oyster.close());

      const browser =
        engine === firefox
          ? await firefox.launch({ headless: true })
          : await chromium.launch({ headless: true });
      t.after(() => browser.close());
      const context = await browser.newContext();
      const page = await context.newPage();
      const home = `http://oyster.localhost:${oyster.address().port}/apps/wasm-probe/`;
      // Playwright's Firefox driver can miss the load of a page that isolates
      // itself, so what the page shows decides, not the driver's load event.
      await page.goto(home, { waitUntil: "commit" });
      const [site] = await Promise.all([
        context.waitForEvent("page"),
        page
          .frameLocator("#oyster-app")
          .getByRole("button", { name: "Open site" })
          .click(),
      ]);
      await site.locator("body[data-opener]").waitFor();
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(page.url(), home, "the owner's tab stays");
      assert.equal(
        await site.evaluate(() => document.body.dataset.opener),
        "false",
        "the opened site has no way back",
      );
    },
  );
