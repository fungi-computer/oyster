// Actual standalone owner HTTP, installed Tourtois and persisted Computer state.
// A failed owner save must leave the same Computer refused to the real guest.
import assert from "node:assert/strict";
import { error, log } from "node:console";
import { readFile, writeFile } from "node:fs/promises";
import { URL, fileURLToPath } from "node:url";
import { chromium, expect } from "playwright/test";
import { z } from "zod";
import { installRelease } from "@fungi.computer/oyster/pack";
import { teamComputerSchema } from "@fungi.computer/nacre/workbench";
import { expectPublicDownload } from "./computer-egress-guest.fixture.mjs";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import {
  nativeAppClient,
  nativeWorkflowRoot,
} from "./workflow-native.fixture.mjs";
import {
  installSettingsApp,
  openSettingsPage,
} from "./settings-app.fixture.mjs";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const host = await nativeWorkflowRoot({
  root,
  prefix: "computer-egress-browser-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "computer-egress-browser-app-artifacts",
  computer: "platform-container",
});
const setting = z.strictObject({ enabled: z.boolean() });
const settingPath = (id) =>
  `/api/computers/${encodeURIComponent(id)}/internet-access`;
const jsonAuth = { ...host.auth, "Content-Type": "application/json" };
let browser;

async function createComputer(name) {
  const response = await globalThis.fetch(`${host.origin}/api/computers`, {
    method: "POST",
    headers: jsonAuth,
    body: JSON.stringify({ name, requestId: `browser-${name}` }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return teamComputerSchema.parse(await response.json()).computerId;
}

async function internetAccess(id, enabled) {
  const request = {
    method: enabled === undefined ? "GET" : "PUT",
    headers: jsonAuth,
  };
  if (enabled !== undefined) request.body = JSON.stringify({ enabled });
  const response = await globalThis.fetch(
    `${host.origin}${settingPath(id)}`,
    request,
  );
  assert.equal(response.status, 200, await response.clone().text());
  return setting.parse(await response.json()).enabled;
}

try {
  await host.ready();
  const directory = await starterRelease({
    repository,
    installationId: "tourtois",
    revision: headRevision(repository),
  });
  const installed = await installRelease({
    url: host.origin,
    key: host.key,
    installationId: "tourtois",
    directory,
  });
  assert.equal(installed.status, 201, await installed.text());
  // Selecting a trusted shell uses the current owner's pinned grant flow.
  await nativeAppClient(host.origin, host.auth, { key: host.key }).approve(
    "tourtois",
  );
  await installSettingsApp({ repository, url: host.origin, key: host.key });
  const configPath = `${host.work}/wrangler.json`;
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.vars.OYSTER_HOME_INSTALLATION = "tourtois";
  await writeFile(configPath, JSON.stringify(config));
  await host.restart();
  const a = await createComputer("Egress A");
  const b = await createComputer("Egress B");

  browser = await launchIsolatedChromium(chromium, portsOf(host.origin));
  for (const width of [1440, 390]) {
    await internetAccess(a, false);
    await internetAccess(b, true);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (cause) => errors.push(cause.message));
    await page.goto(`${host.origin}/login`);
    await page.getByLabel("Owner key").fill(host.key);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.goto(host.origin);
    const app = await openSettingsPage(page, "Computers");
    const toggleA = app.getByRole("switch", {
      name: "Internet access for Egress A",
    });
    const toggleB = app.getByRole("switch", {
      name: "Internet access for Egress B",
    });
    await expect(toggleA).not.toBeChecked();
    await expect(toggleB).toBeChecked();

    // The owner cannot enable this refused Computer; the guest must still be refused.
    let refusals = 0;
    await page.route(/\/settings\/perform(?:\?|$)/u, (route) => {
      const asked = route.request().postDataJSON();
      if (
        refusals > 0 ||
        asked.action !== "computers.set-internet-access" ||
        asked.input.computerId !== a
      )
        return route.fallback();
      refusals += 1;
      return route.fulfill({
        json: {
          ok: false,
          status: 503,
          message: "proof_owned_refusal",
          cause: "Unavailable (503).",
        },
      });
    });
    await toggleA.click();
    await app
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Internet access for Egress A could not be saved" })
      .waitFor();
    assert.equal(refusals, 1);
    await expect(toggleA).not.toBeChecked();
    await expect(toggleA).toBeEnabled();
    assert.equal(await internetAccess(a), false);
    await expectPublicDownload(host, a, 403);
    await toggleA.click();
    await expect(toggleA).toBeChecked();
    await expect(toggleA).toBeEnabled();
    assert.equal(await internetAccess(a), true);
    assert.equal(await internetAccess(b), true);
    await expect(toggleB).toBeChecked();

    await host.restart();
    await page.reload();
    await openSettingsPage(page, "Computers");
    await expect(toggleA).toBeChecked();
    await expect(toggleB).toBeChecked();
    assert.equal(await internetAccess(a), true);
    assert.equal(await internetAccess(b), true);
    assert.deepEqual(errors, []);
    await page.close();
    log(
      `PASS Oyster Computers ${width}: failed enable -> guest 403, A/B save/readback, restart`,
    );
  }
} catch (cause) {
  error(host.output());
  throw cause;
} finally {
  await browser?.close();
  await host.close();
}
