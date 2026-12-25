// The way every deployed Oyster takes to the Settings App. A public Oyster and
// its own public desktop and Grove, all from npm and their release tags, take
// a chat, an App permission and a model key. This checkout's Oyster then
// starts on the same storage with the desktop left as it was: App permissions
// must say why they can't be used there and what to run. That very command
// runs next, and the chat, the permission and the key must still be there and
// Settings must open. Three pictures show the three moments.
//
//   pnpm run test:desktop-upgrade [old Oyster npm version]
//
// OYSTER_UPGRADE_SHOTS names another directory for the pictures than
// .botanical/desktop-upgrade-shots.
//
// Not real here: the Oyster's Computer, which needs Cloudflare. The command
// gets the Releases this checkout packs where it asks for a build, and the
// checkout as its source. A stand-in takes the made-up model key.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import console, { log } from "node:console";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import {
  appBuildRecipe,
  readBuildManifest,
} from "@fungi.computer/oyster/build";
import {
  installRelease,
  packRelease,
  previewRelease,
} from "@fungi.computer/oyster/pack";
import { createSessionClient } from "@fungi.computer/session-wire";
import { chromium } from "playwright";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { installStandaloneAppSet } from "../../src/standalone/app-set.ts";
import { installApps } from "../../src/standalone/install-apps-cli.ts";
import { deployOyster, publicOyster } from "./deployed-oyster.fixture.mjs";
import { openSettingsPage } from "./settings-app.fixture.mjs";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";
import {
  nativeAppClient,
  nativeFixturePort,
  until,
} from "./workflow-native.fixture.mjs";

const { Request, Response } = globalThis;
const send = globalThis.fetch;

/** The last public Oyster whose Settings are a dialog of its desktop. */
const oldVersion = process.argv[2] ?? "0.93.0";
const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const shots =
  process.env.OYSTER_UPGRADE_SHOTS ?? `${root}.botanical/desktop-upgrade-shots`;
await mkdir(shots, { recursive: true });
const work = await mkdtemp(`${root}.botanical/desktop-upgrade-`);
const port = await nativeFixturePort();
const origin = `http://127.0.0.1:${port}`;
const ownerKey = randomBytes(24).toString("hex");
const credentialKey = randomBytes(32).toString("base64url");
const owner = { Authorization: `Bearer ${ownerKey}` };
const deploy = (name, packageDirectory, wranglerBin) =>
  deployOyster({
    work,
    port,
    ownerKey,
    credentialKey,
    name,
    packageDirectory,
    wranglerBin,
    modelProviders: true,
  });

async function call(path, { status = 200, headers = owner, body } = {}) {
  const response = await send(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...headers,
      Accept: "application/json",
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text.slice(0, 600)}`);
  return JSON.parse(text);
}
/** Chats go through Grove, as in the desktop: the host admits only its App. */
const grove = { ...owner, "X-Oyster-Installation": "grove" };
const chat = (agentId) =>
  createSessionClient({
    baseUrl: `${origin}/agents/${agentId}`,
    fetch: (input, init) => {
      const request = new Request(input, init);
      for (const [name, value] of Object.entries(grove))
        request.headers.set(name, value);
      return send(request);
    },
  });
/** What the owner allowed one App, without the fingerprints a version keeps. */
const allowed = async (installationId) =>
  (
    await call(`/api/installations/${installationId}/grants`)
  ).permissions.authority.approvedGrants
    .map(({ capability, resources }) => ({ capability, resources }))
    .toSorted((a, b) => a.capability.localeCompare(b.capability));

/** Run the page's own command, with a build where it asks its Computer. */
async function runInstallApps(command) {
  const [address, ...words] = command.split(" ");
  assert.equal(address, `OYSTER_URL=${origin}`);
  assert.deepEqual(words.slice(0, 3), [
    "npx",
    "@fungi.computer/oyster",
    "install-apps",
  ]);
  const revision = headRevision(repository);
  const builds = new Map();
  for (const installationId of ["tourtois", "settings"]) {
    const { release } = await previewRelease({
      directory: await starterRelease({ repository, installationId, revision }),
      url: origin,
      key: ownerKey,
      installationId,
    });
    builds.set(release.appId, release);
  }
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/api/build-backend")
      return Response.json({ kind: "hosted" });
    if (pathname !== "/api/builds") return send(request);
    const { appId } = await request.json();
    return Response.json(
      {
        jobId: `build_${appId}`,
        status: "succeeded",
        detail: null,
        release: builds.get(appId),
      },
      { status: 202 },
    );
  };
  Object.assign(process.env, {
    OYSTER_URL: origin,
    OYSTER_OWNER_KEY: ownerKey,
  });
  try {
    await installApps(
      [...words.slice(3), "--from", repository, "--yes"],
      (options) =>
        installStandaloneAppSet({
          ...options,
          publish: (_app, { sourceRevision }) =>
            Promise.resolve(
              Response.json({
                kind: "recorded",
                receipt: { seedRevision: "0".repeat(40), sourceRevision },
              }),
            ),
        }),
    );
  } finally {
    globalThis.fetch = send;
    delete process.env.OYSTER_URL;
    delete process.env.OYSTER_OWNER_KEY;
  }
  assert.equal(process.exitCode ?? 0, 0, "the update command failed");
}

let running;
let browser;
let page;
const picture = async (name) => {
  await page.evaluate(() => globalThis.document.fonts.ready);
  await delay(1_500);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
/** Sign in with the owner key, as a person does after a deploy. */
async function openDesktop() {
  await browser?.close();
  browser = await launchIsolatedChromium(chromium, portsOf(origin));
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${origin}/login`);
  await page.getByLabel(/owner key/iu).fill(ownerKey);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("button", { name: "Team and account menu" })
    .waitFor({ timeout: 60_000 });
}
/** Grove's permissions in the dialog of the old desktop: a host page it frames. */
async function openOldPermissions() {
  await page.getByRole("button", { name: "Team and account menu" }).click();
  await page.getByRole("menuitem", { name: /Settings/u }).click();
  await page
    .getByRole("navigation", { name: "Settings categories" })
    .getByRole("button", { name: "Grove", exact: true })
    .click();
  return page.frameLocator('iframe[title="App permissions"]');
}

try {
  const old = await publicOyster(work, oldVersion);
  running = await deploy("old-oyster", old.packageDirectory, old.wranglerBin);
  const { approve } = nativeAppClient(origin, owner, { key: ownerKey });
  for (const [installationId, directory] of [
    ["tourtois", await releasedDesktop()],
    ["grove", await releasedGrove()],
  ]) {
    const response = await installRelease({
      directory,
      url: origin,
      key: ownerKey,
      installationId,
    });
    assert.ok(
      response.ok,
      `${installationId}: ${String(response.status)} ${await response.text()}`,
    );
    await approve(installationId);
  }

  /** The desktop archive published with this Oyster's version tag. */
  async function releasedDesktop() {
    const response = await send(
      `https://github.com/fungi-computer/tourtois/releases/download/v${oldVersion}/tourtois.release.tgz`,
    );
    assert.equal(response.status, 200, `no public desktop ${oldVersion}`);
    const directory = join(work, "desktop-release");
    await mkdir(directory);
    await writeFile(
      join(work, "desktop.tgz"),
      new Uint8Array(await response.arrayBuffer()),
    );
    execFileSync("tar", ["-xzf", join(work, "desktop.tgz"), "-C", directory]);
    return directory;
  }

  /** Grove at the same version tag, packed by this checkout. */
  async function releasedGrove() {
    const source = join(work, "grove");
    execFileSync("git", [
      "clone",
      "--quiet",
      "--depth=1",
      `--branch=v${oldVersion}`,
      "https://github.com/fungi-computer/grove.git",
      source,
    ]);
    const directory = join(work, "grove-release");
    await packRelease({
      appId: "app_grove",
      sourceDirectory: source,
      sourceRevision: `git:${headRevision(source)}`,
      packageStoreDirectory: execFileSync("pnpm", ["store", "path"], {
        cwd: repository,
        encoding: "utf8",
      }).trim(),
      recipe: appBuildRecipe(
        readBuildManifest(await readFile(join(source, "package.json"), "utf8")),
        "",
      ),
      outDirectory: directory,
    });
    return directory;
  }
  const { agentId } = await call("/agents", {
    headers: grove,
    body: { name: "Old friend", requestId: "old-agent" },
  });
  const sessionId = await chat(agentId).createSession("old-chat");
  await chat(agentId).session(sessionId).send("Remember the old oak tree");
  const oldChat = await until(
    () => chat(agentId).session(sessionId).read(),
    (read) => read.terminals.length === 1,
    "the old chat's turn settles",
  );
  const { keyId } = await call("/api/model-keys", {
    status: 201,
    body: { provider: "openai", label: "Studio key", apiKey: "sk-made-up" },
  });
  assert.ok(keyId);
  // The owner's own choice: Grove may not read channels.
  await openDesktop();
  const readChannels = { name: "This App: Read channels" };
  const before = await allowed("grove");
  const oldDialog = await openOldPermissions();
  await oldDialog.getByRole("switch", readChannels).click();
  await oldDialog.getByRole("button", { name: "Save permissions" }).click();
  const oldGrants = await until(
    () => allowed("grove"),
    (grants) => grants.length === before.length - 1,
    "the old dialog saves the choice",
  );
  await picture("1-before-the-update");
  await running.stop();
  log(
    `Oyster ${oldVersion}: its desktop, a chat, a permission and a model key`,
  );

  /** Everything the owner had before the update is there, unchanged. */
  const kept = async () => {
    const read = await chat(agentId).session(sessionId).read();
    assert.deepEqual(read.messages, oldChat.messages);
    assert.deepEqual(read.terminals, oldChat.terminals);
    assert.deepEqual(await allowed("grove"), oldGrants);
    const { keys } = await call("/api/model-keys");
    assert.deepEqual(
      keys.map(({ keyId, label }) => ({ keyId, label })),
      [{ keyId, label: "Studio key" }],
    );
  };
  running = await deploy(
    "new-oyster",
    root,
    join(root, "node_modules/wrangler/bin/wrangler.js"),
  );
  await kept();
  await openDesktop();
  const older = await openOldPermissions();
  await older
    .getByText("This desktop is older than your Oyster", { exact: false })
    .waitFor();
  const command = (await older.locator("code").innerText()).trim();
  assert.equal(
    command,
    `OYSTER_URL=${origin} npx @fungi.computer/oyster install-apps --only tourtois,terrarium`,
  );
  await picture("2-new-oyster-old-desktop");
  const refused = [];
  page.on("response", (response) => {
    if (response.status() >= 400)
      refused.push(`${String(response.status())} ${response.url()}`);
  });
  // Whoever updates only the Oyster goes on using the dialog's other pages.
  const dialog = page.getByRole("dialog").last();
  for (const [label, shown] of [
    ["Channels", "No Discord applications yet."],
    ["Connectors", "No remote servers yet"],
    ["Computers", "Create Computer"],
    ["Vault", "Studio key"],
    ["Keys", "No keys yet"],
  ]) {
    await page
      .getByRole("navigation", { name: "Settings categories" })
      .getByRole("button", { name: label, exact: true })
      .click();
    await dialog.getByText(shown, { exact: true }).first().waitFor();
    await picture(`2-old-dialog-${label.toLowerCase()}`);
  }
  await dialog.getByRole("checkbox", { name: "Read Apps" }).check();
  await dialog.getByRole("textbox", { name: /Name/u }).fill("old-desktop");
  await dialog.getByRole("button", { name: "Issue key", exact: true }).click();
  await until(
    () => call("/api/keys"),
    ({ keys }) => keys.some(({ name }) => name === "old-desktop"),
    "the old dialog still creates an API key",
  );
  assert.deepEqual(refused, [], "the new Oyster answers the old dialog");
  log("The old desktop on the new Oyster says why and what to run");

  await runInstallApps(command);
  await kept();
  await openDesktop();
  const settings = await openSettingsPage(page, "Model keys");
  await settings.getByText("Studio key").first().waitFor();
  await picture("3-after-the-command");
  await settings
    .getByRole("navigation", { name: "Settings categories" })
    .getByRole("button", { name: "App permissions", exact: true })
    .click();
  await settings.getByRole("button", { name: /Grove/u }).first().click();
  const choice = settings.getByRole("switch", readChannels);
  await choice.waitFor();
  assert.equal(await choice.isChecked(), false, "the owner's choice is kept");
  await picture("3-after-the-command-permissions");
  log(`Oyster ${oldVersion} -> this checkout and its Settings App; PASS`);
} catch (cause) {
  if (running) log(running.diagnostics());
  await page
    ?.screenshot({ path: join(shots, "failed.png") })
    .catch((unseen) => {
      console.error("No picture of the failure", unseen);
    });
  throw cause;
} finally {
  await browser?.close();
  await running?.stop();
  await delay(200);
  if (!process.env.KEEP)
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
