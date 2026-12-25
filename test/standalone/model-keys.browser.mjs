// Actual standalone owner HTTP, installed Tourtois and Settings App: the Vault.
// Without a credential key the owner is refused; with one, the real provider
// rejects a bogus key and nothing is stored. A secret is added, scoped,
// rotated and revoked through the owner door, and its value leaves the
// browser only in those two requests. Agent model choice survives restart.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { error, log } from "node:console";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { chromium, expect } from "playwright/test";
import { z } from "zod";
import { installRelease } from "@fungi.computer/oyster/pack";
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
  prefix: "model-keys-browser-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "model-keys-browser-app-artifacts",
  computer: null,
  ai: true,
});
const jsonAuth = { ...host.auth, "Content-Type": "application/json" };
const credentialKey = randomBytes(32).toString("base64url");
let browser;
const screenshotDirectory =
  process.env.OYSTER_MODEL_KEYS_SCREENSHOT_DIR ?? host.work;
await mkdir(screenshotDirectory, { recursive: true });

async function owner(path, init = {}) {
  return globalThis.fetch(`${host.origin}${path}`, {
    ...init,
    headers: { ...jsonAuth, ...init.headers },
  });
}

const openVault = (page) => openSettingsPage(page, "Model keys");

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
  await nativeAppClient(host.origin, host.auth, { key: host.key }).approve(
    "tourtois",
  );
  await installSettingsApp({ repository, url: host.origin, key: host.key });
  const configPath = `${host.work}/wrangler.json`;
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.vars.OYSTER_HOME_INSTALLATION = "tourtois";
  await writeFile(configPath, JSON.stringify(config));
  await host.restart();
  const created = await owner("/agents", {
    method: "POST",
    body: JSON.stringify({ name: "Key proof", requestId: "model-keys-agent" }),
  });
  assert.equal(created.status, 200, await created.clone().text());
  const { agentId } = z
    .object({ agentId: z.string() })
    .parse(await created.json());

  browser = await launchIsolatedChromium(chromium, portsOf(host.origin));
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (cause) => errors.push(cause.message));
  await page.goto(`${host.origin}/login`);
  await page.getByLabel("Owner key").fill(host.key);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.goto(host.origin);
  let app = await openVault(page);
  await expect(app.getByText(/^No model keys yet/u)).toBeVisible();
  // Nothing in the Vault reveals a value.
  await expect(
    app.getByRole("button", { name: /^(show|reveal|copy)\b/iu }),
  ).toHaveCount(0);
  await expect(
    app
      .getByLabel("Agent models")
      .locator(".caps-fact-label", { hasText: "Key proof" }),
  ).toBeVisible();
  // Every value is typed in Oyster's own window over the desktop, never in the App.
  const ask = async (name) => {
    await app.getByRole("button", { name, exact: true }).click();
    const window = page.getByRole("dialog", { name, exact: true });
    await window.waitFor();
    return window;
  };
  const choose = async (label, name) => {
    await app.getByRole("button", { name: `More for ${label}` }).click();
    await app.getByRole("menuitem", { name, exact: true }).click();
  };
  const bogus = `sk-test-${"z".repeat(16)}`;

  // Cloudflare still needs an account when selected from the provider list.
  let firstForm = await ask("Add model key");
  await expect(firstForm.getByLabel("Provider")).toHaveValue("openai");
  await firstForm.getByLabel("Provider").selectOption("cloudflare-workers-ai");
  await expect(firstForm.getByLabel("Account ID")).toBeVisible();
  await firstForm.getByLabel("Name").fill("My Cloudflare");
  await firstForm.getByLabel("API key").fill("bogus-token");
  await firstForm.getByRole("button", { name: "Add model key" }).click();
  await expect(
    firstForm.getByText("Enter your 32-character Cloudflare account ID."),
  ).toBeVisible();
  await page.screenshot({
    path: `${screenshotDirectory}/model-keys-cloudflare-1440.png`,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(firstForm.getByLabel("Account ID")).toBeVisible();
  await page.screenshot({
    path: `${screenshotDirectory}/model-keys-cloudflare-390.png`,
  });
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. No credential key on this instance: explicit refusal, nothing stored.
  await firstForm.getByLabel("Provider").selectOption({ label: "OpenAI" });
  await expect(firstForm.getByLabel("Account ID")).toHaveCount(0);
  await firstForm.getByLabel("Name").fill("Bogus");
  await firstForm.getByLabel("API key").fill(bogus);
  await firstForm.getByRole("button", { name: "Add model key" }).click();
  // A refusal stays in the window, beside what was typed.
  await expect(firstForm.getByText(/no credential key/u)).toBeVisible();
  assert.deepEqual(await (await owner("/api/model-keys")).json(), { keys: [] });
  await page.screenshot({
    path: `${screenshotDirectory}/model-keys-no-custody.png`,
  });

  // 2. With the key configured, the real provider rejects a bogus key.
  config.vars.OYSTER_CREDENTIAL_KEY = credentialKey;
  await writeFile(configPath, JSON.stringify(config));
  await host.restart();
  await page.reload();
  app = await openVault(page);
  firstForm = await ask("Add model key");
  await firstForm.getByLabel("Provider").selectOption({ label: "OpenAI" });
  await firstForm.getByLabel("Name").fill("Bogus");
  await firstForm.getByLabel("API key").fill(bogus);
  await firstForm.getByRole("button", { name: "Add model key" }).click();
  await expect(
    firstForm.getByText(
      "OpenAI rejected this key (401). Check that you copied all of it and that it still works there.",
    ),
  ).toBeVisible();
  assert.deepEqual(await (await owner("/api/model-keys")).json(), { keys: [] });

  await firstForm.getByRole("button", { name: "Cancel" }).click();

  // 3. A secret: add, scope, rotate and revoke through the owner door.
  const secret = `re_VAULTCANARY_${randomBytes(12).toString("hex")}`;
  const rotated = `re_VAULTCANARY_${randomBytes(12).toString("hex")}`;
  const sent = [];
  page.on("request", (request) => {
    sent.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      carries: [secret, rotated].filter(
        (value) =>
          request.url().includes(value) ||
          JSON.stringify(request.headers()).includes(value) ||
          (request.postData() ?? "").includes(value),
      ),
    });
  });
  const addSecret = await ask("Add secret");
  await addSecret.getByLabel("Name").fill("Resend");
  await addSecret.getByLabel("Reference").fill("resend");
  await addSecret.getByLabel("Host").fill("api.resend.com");
  await addSecret.getByLabel("Value").fill(secret);
  await addSecret.getByRole("button", { name: "Add secret" }).click();
  await expect(addSecret).toHaveCount(0);
  await choose("Resend", "Who may use it");
  const scope = app.getByRole("group", { name: "Who may use Resend" });
  await scope.getByLabel("Key proof").click();
  await expect(scope.getByLabel("Key proof")).toBeChecked();
  await expect(app.getByText(/Used by 1 Agent/u)).toBeVisible();
  await page.screenshot({
    path: `${screenshotDirectory}/vault-secret-scope-1440.png`,
  });
  await choose("Resend", "Rotate");
  const rotate = page.getByRole("dialog", { name: "Replace value" });
  await rotate.getByLabel("New value", { exact: true }).fill(rotated);
  await rotate.getByRole("button", { name: "Replace value" }).click();
  await expect(rotate).toHaveCount(0);
  // Rotation keeps the grant.
  await expect(app.getByText(/Used by 1 Agent/u)).toBeVisible();
  const listing = await (await owner("/api/vault")).text();
  assert.equal(listing.includes(secret), false, "the listing has no value");
  assert.equal(listing.includes(rotated), false, "the listing has no value");
  const models = await (await owner("/api/agent-models")).text();
  assert.equal(models.includes(rotated), false, "the Agent API has no value");
  await choose("Resend", "Revoke");
  await app
    .getByRole("alertdialog")
    .or(app.getByRole("dialog"))
    .getByRole("button", { name: "Revoke", exact: true })
    .click();
  await expect(
    app.getByRole("button", { name: "More for Resend" }),
  ).toHaveCount(0);
  // Each value went out once, to the owner door, in a body.
  assert.deepEqual(
    sent
      .filter((request) => request.carries.length > 0)
      .map(({ method, path, carries }) => [method, path, carries]),
    [
      ["POST", "/api/vault/secrets", [secret]],
      [
        "PUT",
        sent.find((request) => request.carries.includes(rotated))?.path,
        [rotated],
      ],
    ],
  );
  assert.match(
    sent.find((request) => request.carries.includes(rotated))?.path ?? "",
    /^\/api\/vault\/credentials\/[^/]+$/u,
  );

  // 4. An Agent's persisted model choice survives a restart. With no stored
  // key there is no provider catalog to name it from, so Settings lists the
  // Agent by its model id.
  const choice = await owner(`/api/agent-models/${agentId}`, {
    method: "PUT",
    body: JSON.stringify({
      keySource: "workers-ai",
      model: {
        providerId: "cloudflare-workers-ai",
        modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      },
    }),
  });
  assert.equal(choice.status, 200, await choice.clone().text());
  await host.restart();
  await page.reload();
  const persisted = await owner(`/api/agent-models/${agentId}`);
  assert.equal(persisted.status, 200, await persisted.clone().text());
  assert.match(
    await persisted.text(),
    /"modelId":"@cf\/meta\/llama-3\.3-70b-instruct-fp8-fast"/u,
  );
  app = await openVault(page);
  await expect(
    app
      .getByRole("list", { name: "Agent models" })
      .getByText("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
  ).toBeVisible();
  await page.screenshot({
    path: `${screenshotDirectory}/model-keys-settings.png`,
  });
  assert.deepEqual(errors, []);
  log(
    "PASS Vault: no-custody refusal, provider rejection, secret add/scope/rotate/revoke, restart-persisted Agent model",
  );
} catch (cause) {
  error(host.output());
  throw cause;
} finally {
  await browser?.close();
  await host.close();
}
