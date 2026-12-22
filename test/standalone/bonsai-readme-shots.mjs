// README screenshots of the seeded koi-pond repository in Bonsai, taken from
// the same local Oyster the demo-seed proof just filled with three agents'
// work. Run through seed-demo.browser.mjs with BONSAI_README_SHOTS=<directory>
// and BONSAI_SEED_NO_BROWSER=1.
import { mkdir } from "node:fs/promises";
import { log } from "node:console";
import { selectRepositoryView } from "./window-views.mjs";

export async function bonsaiReadmeShots({ browser, origin, key, directory }) {
  await mkdir(directory, { recursive: true });
  // The App runs in a cross-origin frame that Chromium renders at one pixel
  // per CSS pixel whatever the device scale, so draw it at 2x with zoom
  // instead: the viewport is twice the size and the frame's zoom doubles it.
  for (const [width, height, zoom, name] of [
    [2560, 1600, 1.5, "bonsai-overview"],
    [780, 1688, 2, "bonsai-overview-phone"],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    // Read the seeded work as a few minutes old, not seconds.
    await page.clock.setFixedTime(new Date(Date.now() + 4 * 60_000));
    await page.goto(`${origin}/login`);
    await page.getByLabel("Owner key").fill(key);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.goto(`${origin}/apps/bonsai/`);
    const app = page.frameLocator("#oyster-app");
    await selectRepositoryView(page, "Repositories");
    await app
      .getByRole("link", { name: "koi-pond", exact: true })
      .first()
      .click();
    await app.locator("html").evaluate((element, value) => {
      element.style.zoom = String(value);
    }, zoom);
    await selectRepositoryView(page, "Activity");
    await app.locator('[data-tile="network"] svg[role="img"]').waitFor();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${directory}/${name}.png` });
    log(`Captured ${name}`);
    await page.close();
  }
}
