import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdirSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { URL } from "node:url";
import process from "node:process";
import { chromium } from "playwright";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

const entryPath = "/ui-entry/desktop/rel_desktop/shell.js";
const shotDir = process.env.OYSTER_BOOT_FAILURE_SHOTS;
const shellCode = `
  export const mountShell = async (root) => {
    const marker = document.createElement("h1");
    marker.id = "desktop-ready";
    marker.textContent = "Desktop loaded";
    root.appendChild(marker);
    return () => marker.remove();
  };
`;

async function origin() {
  const app = await homePageFixture({
    approved: true,
    shellModule: true,
    pageScript: null,
    shellCode,
  });
  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
    const response = await app.request(url.href, {
      method: incoming.method,
      headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
        [value ?? []].flat().map((item) => [name, item]),
      ),
    });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address()?.port;
  assert.ok(Number.isInteger(port));
  return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const isPage = (url) =>
  /\/_oyster\/assets\/[^/]+\/page\.js$/u.test(new URL(url).pathname);
const isShell = (url) => new URL(url).pathname === entryPath;

async function shoot(page, name) {
  if (shotDir === undefined) return;
  mkdirSync(shotDir, { recursive: true });
  for (const [width, height, scheme] of [
    [1440, 900, "light"],
    [1440, 900, "dark"],
    [390, 844, "light"],
    [390, 844, "dark"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({
      path: `${shotDir}/${name}-${width}-${scheme}.png`,
    });
  }
}

for (const [name, blocked] of [
  ["page-module", isPage],
  ["shell-module", isShell],
]) {
  test(
    `a ${name} that cannot load shows a message and Reload recovers the desktop`,
    { timeout: 60_000 },
    async () => {
      const host = await origin();
      const browser = await launchIsolatedChromium(
        chromium,
        portsOf(host.origin),
        { headless: true },
      );
      try {
        const page = await browser.newPage();
        const handler = (route) => {
          if (blocked(route.request().url()))
            return route.abort("internetdisconnected");
          return route.continue();
        };
        await page.route("**/*", handler);
        await page.goto(`${host.origin}/apps/desktop/`);
        const notice = page.getByRole("alert");
        await notice.waitFor();
        assert.match(await notice.innerText(), /Couldn't load Oyster/u);
        assert.match(
          await notice.innerText(),
          /connection was interrupted|offline/u,
        );
        assert.equal(await page.getByRole("alert").count(), 1);
        await shoot(page, name);
        await page.unroute("**/*", handler);
        await page.getByRole("button", { name: "Reload" }).click();
        await page.locator("#desktop-ready").waitFor();
      } finally {
        await browser.close();
        host.close();
      }
    },
  );
}
