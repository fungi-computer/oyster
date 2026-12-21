/* global Request, Headers, URL, document */
import assert from "node:assert/strict";
import console from "node:console";
import { createServer } from "node:http";
import { once } from "node:events";
import { z } from "zod";
import { Buffer } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { chromium, expect } from "playwright/test";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

const shots = resolve(
  process.env.OYSTER_DESKTOP_INSTALLATION_SHOTS ??
    ".botanical/desktop-installation",
);
test(
  "desktop preparation stops, offers Retry and re-admits a ready desktop",
  { timeout: 120000 },
  async () => {
    await mkdir(shots, { recursive: true });
    const preparing = await homePageFixture({
      home: "tourtois",
      rootDirectory: (directory) => ({
        ...directory,
        roles: {},
        installing: [
          {
            installationId: "tourtois",
            displayName: "Tourtois",
            state: "installing",
          },
        ],
      }),
    });
    const ready = await homePageFixture();
    let reads = 0;
    let available = false;
    let origin;
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, origin);
      if (url.pathname === "/api/workbench/directory") {
        reads += 1;
        if (!available) {
          response.writeHead(503);
          response.end("Unavailable");
          return;
        }
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers))
        if (value !== undefined)
          headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      const app = available ? ready : preparing;
      const result = await app.fetch(
        new Request(url, { method: request.method, headers }),
      );
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    origin = `http://127.0.0.1:${port}`;
    const recoveryDetails = [];
    let browser;
    try {
      browser = await launchIsolatedChromium(chromium, [port], {
        headless: true,
      });
      for (const width of [1440, 390])
        for (const colorScheme of ["light", "dark"]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            colorScheme,
          });
          try {
            reads = 0;
            available = false;
            const page = await context.newPage();
            await page.clock.install();
            const directoryUrl = `${origin}/api/workbench/directory`;
            const [initialResponse] = await Promise.all([
              page.waitForResponse(directoryUrl),
              page.goto(`${origin}/`, { waitUntil: "domcontentloaded" }),
            ]);
            assert.equal(await initialResponse.finished(), null);
            const retry = page.getByRole("button", {
              name: "Retry",
              exact: true,
            });
            await expect(
              page.getByRole("heading", {
                name: "Preparing your desktop…",
                exact: true,
              }),
            ).toBeVisible();
            await expect(retry).not.toBeVisible();
            await expect.poll(() => reads).toBe(1);
            for (let tick = 0; tick < 40 && reads < 20; tick += 1) {
              // Jump to the next poll, then finish its real HTTP response
              // before advancing the request's ten-second timeout.
              const [pollResponse] = await Promise.all([
                page.waitForResponse(directoryUrl),
                page.clock.fastForward(15000),
              ]);
              assert.equal(await pollResponse.finished(), null);
            }
            await page.screenshot({
              path: join(
                shots,
                `desktop-observation-${width}-${colorScheme}.png`,
              ),
              fullPage: true,
            });
            await expect(retry).toBeVisible();
            recoveryDetails.push({
              width,
              colorScheme,
              cards: await page.getByRole("main").locator(".app-grid").count(),
              links: await page.getByRole("main").getByRole("link").count(),
            });
            await expect(page.getByRole("status")).toHaveText(
              "We couldn't check your desktop. Please try again.",
            );
            assert.equal(reads, 20);
            await page.clock.runFor(300000);
            assert.equal(reads, 20);
            assert.equal(
              await page.evaluate(
                () =>
                  document.documentElement.scrollWidth <=
                  document.documentElement.clientWidth,
              ),
              true,
            );
            available = true;
            await retry.click();
            await expect(page).toHaveURL(`${origin}/apps/desktop/`);
            assert.equal(reads, 20);
            console.log(
              `PASS desktop failure and Retry at ${width} ${colorScheme}`,
            );
          } finally {
            await context.close();
          }
        }
      assert.ok(
        recoveryDetails.every((view) => view.cards === 0 && view.links === 0),
        `Desktop recovery contains only its reason and Retry: ${JSON.stringify(recoveryDetails)}`,
      );
    } finally {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  },
);
