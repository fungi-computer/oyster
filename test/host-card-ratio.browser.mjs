import assert from "node:assert/strict";
import { log } from "node:console";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { chromium } from "playwright";
import { hostPageCases } from "../workbench/host-page-cases.mjs";

// An absence is a quiet pane, not a help card.
const paneStates = new Set(["not-found", "desktop-missing", "empty"]);
const origin = process.env.OYSTER_HOST_WORKBENCH_URL;
if (!origin)
  throw new Error(
    "OYSTER_HOST_WORKBENCH_URL must name the built Ladle workbench",
  );
const output = resolve(
  process.env.OYSTER_CARD_SHOTS ?? ".botanical/host-card-shots",
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const results = [];
try {
  for (const [state, story] of hostPageCases)
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          colorScheme: theme,
          reducedMotion: "reduce",
          deviceScaleFactor: 1,
        });
        try {
          const page = await context.newPage();
          await page.goto(
            `${origin}/?story=oyster--host-pages--${story}&mode=preview&theme=${theme}`,
          );
          const frame = page.frameLocator("iframe");
          if (paneStates.has(state)) {
            await frame.locator("main.pane .pane-title").waitFor();
            assert.equal(
              await frame.locator(".caps-trading-card").count(),
              0,
              `${state}-${width}-${theme}: a pane state has no card`,
            );
            continue;
          }
          await frame.locator(".caps-trading-card").waitFor();
          await frame.locator("body").evaluate(async () => {
            await globalThis.document.fonts.ready;
            await Promise.all(
              [...globalThis.document.images].map((image) => image.decode()),
            );
          });
          const metrics = await frame
            .locator(".caps-trading-card")
            .evaluate((card) => {
              const box = card.getBoundingClientRect();
              const text = [...card.querySelectorAll("h2,h3,p,li,span")]
                .filter((el) => el.textContent.trim())
                .flatMap((el) => {
                  const range = globalThis.document.createRange();
                  range.selectNodeContents(el);
                  return [...range.getClientRects()].map((r) => ({
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                  }));
                });
              const panels = [
                ...card.querySelector(".caps-trading-card-face").children,
              ].map((el) => el.getBoundingClientRect());
              const panelsFit = panels.every(
                (panel, index) =>
                  panel.height > 0 &&
                  (index === 0 || panels[index - 1].bottom <= panel.top + 1),
              );
              return {
                panelsFit,
                width: box.width,
                height: box.height,
                ratio: box.width / box.height,
                overflow: card.scrollHeight > card.clientHeight + 1,
                textFits: text.every(
                  (r) =>
                    r.left >= box.left &&
                    r.right <= box.right &&
                    r.top >= box.top &&
                    r.bottom <= box.bottom,
                ),
                steps: card.querySelectorAll(".ability-steps li").length,
              };
            });
          const label = `${state}-${width}-${theme}`;
          assert.ok(
            Math.abs(metrics.ratio - 63 / 88) < 0.002,
            `${label}: expected 63/88, measured ${metrics.width}x${metrics.height} (${metrics.ratio})`,
          );
          assert.equal(
            metrics.panelsFit,
            true,
            `${label}: art and text panels must not overlap`,
          );
          assert.equal(
            metrics.overflow,
            false,
            `${label}: card content must not overflow`,
          );
          assert.equal(
            metrics.textFits,
            true,
            `${label}: every text range must remain inside card`,
          );
          assert.equal(
            metrics.steps,
            3,
            `${label}: all three recovery steps remain visible`,
          );
          const file = `${label}.png`;
          await frame.locator(".caps-trading-card").screenshot({
            path: resolve(output, file),
            animations: "disabled",
            caret: "hide",
          });
          results.push({
            state,
            viewportWidth: width,
            theme,
            file,
            ...metrics,
          });
          log(
            `PASS ${label}: ${metrics.width}x${metrics.height}, ratio ${metrics.ratio.toFixed(5)}, text fits`,
          );
        } finally {
          await context.close();
        }
      }
  await writeFile(
    resolve(output, "measurements.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
} finally {
  await browser.close();
}
