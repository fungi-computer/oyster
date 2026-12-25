/* global document, innerWidth, getComputedStyle */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { z } from "zod";
import { chromium } from "playwright";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { hostPage, hostPageAsset, previewStyles } from "../dist/host-page.js";
import { createOyster } from "../dist/host.js";
import { appPermissionPageSchema } from "@fungi.computer/nacre/app-permissions";
import { computerHost } from "./computer-host.fixture.mjs";
import { hostPageCases } from "../workbench/host-page-cases.mjs";

const shots = resolve(process.env.OYSTER_ART_SHOTS ?? ".botanical/host-art");

test(
  "every companion card keeps live and fallback art proportional",
  { timeout: 120000 },
  async () => {
    await mkdir(shots, { recursive: true });
    const app = createOyster(
      await computerHost(
        { actor: { kind: "member", memberId: "owner" }, role: "owner" },
        null,
        { displayName: "Inkcap" },
      ),
    );
    const config = appPermissionPageSchema.parse(
      await (
        await app.request("/api/installations/context-probe/grants", {
          headers: { Accept: "application/json" },
        })
      ).json(),
    );
    const inlineStyles = await previewStyles();
    const documents = new Map();
    for (const [state] of hostPageCases) {
      const options = { state, inlineStyles };
      if (state === "permissions")
        options.permissions = { config, script: "/proof-noop.js" };
      if (state === "signing-in")
        options.signIn = { action: "/proof-noop", key: "fixture-only" };
      documents.set(`/proof/${state}`, await hostPage(options));
    }
    let origin;
    const server = createServer(async (request, response) => {
      const url = new globalThis.URL(request.url, origin);
      let result;
      if (url.pathname === "/proof-noop.js")
        result = new globalThis.Response("", {
          headers: { "content-type": "text/javascript" },
        });
      else if (documents.has(url.pathname))
        result = documents.get(url.pathname).clone();
      else {
        result = await hostPageAsset(url.pathname);
        if (result.status === 404) result = await app.request(url.href);
      }
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    origin = `http://127.0.0.1:${port}`;
    const measurements = [];
    let browser;
    try {
      browser = await launchIsolatedChromium(chromium, portsOf(origin));
      for (const [state] of hostPageCases)
        for (const width of [1440, 390])
          for (const colorScheme of ["light", "dark"]) {
            const live = !["signing-in", "open-preview"].includes(state);
            const context = await browser.newContext({
              viewport: { width, height: 900 },
              colorScheme,
              reducedMotion: "reduce",
              javaScriptEnabled: state !== "signing-in",
            });
            try {
              const page = await context.newPage();
              await page.goto(`${origin}/proof/${state}`);
              await page.evaluate(() => document.fonts.ready);
              const card = page.locator(".caps-trading-card");
              let art = null;
              if (await card.count()) {
                if (live) await page.locator(".ink-art[data-ready]").waitFor();
                art = await card.evaluate((element) => {
                  const canvas = element.querySelector("canvas");
                  const image = element.querySelector(".ink-fallback");
                  const box = canvas?.getBoundingClientRect();
                  const artWindow = element
                    .querySelector(".caps-trading-card-window")
                    .getBoundingClientRect();
                  return {
                    canvasRatio: box ? box.width / box.height : null,
                    canvasFits: box
                      ? box.top >= artWindow.top - 1 &&
                        box.bottom <= artWindow.bottom + 1 &&
                        box.left >= artWindow.left - 1 &&
                        box.right <= artWindow.right + 1
                      : null,
                    fallbackFit: getComputedStyle(image).objectFit,
                    fallbackLoaded: image.complete && image.naturalWidth > 0,
                    overflow: document.documentElement.scrollWidth > innerWidth,
                  };
                });
              }
              const file = `${state}-${width}-${colorScheme}.png`;
              await page.screenshot({
                path: resolve(shots, file),
                fullPage: true,
                animations: "disabled",
              });
              measurements.push({ state, width, colorScheme, live, file, art });
            } finally {
              await context.close();
            }
          }
      await writeFile(
        resolve(shots, "measurements.json"),
        JSON.stringify(measurements, null, 2),
      );
      // Both maintained source drawings are 1600 × 1067. Collect every before
      // view before asserting, so a red run leaves the full review evidence.
      for (const item of measurements) {
        if (item.art === null) continue;
        const label = `${item.state}/${item.width}/${item.colorScheme}`;
        assert.equal(item.art.fallbackLoaded, true, label);
        assert.equal(item.art.fallbackFit, "contain", label);
        assert.equal(item.art.overflow, false, label);
        if (item.live) {
          assert.ok(
            Math.abs(item.art.canvasRatio - 1600 / 1067) < 0.01,
            `${label}: distorted canvas ratio ${item.art.canvasRatio}`,
          );
          assert.equal(item.art.canvasFits, true, label);
        }
      }
    } finally {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  },
);
