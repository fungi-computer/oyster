// Real starter Apps, owner consent, repository save, Git commit and Issues.
// OYSTER_TRY_PACKAGE may name a published version; otherwise pack this build
// and every workspace package it depends on, so the trial runs this tree.
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { signalProcessGroup } from "../../../../tooling/proof-runner/process-group.mjs";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL, fileURLToPath } from "node:url";
import { chromium, expect } from "playwright/test";
import { assertRepositoryView, selectRepositoryView } from "./window-views.mjs";
import { installPackedTrial, packTrialTree } from "./try-proof-bootstrap.mjs";

// Keep the trial outside the Oyster package so either mode uses its requested binary.
const artifacts = fileURLToPath(
  new URL("../../../../.botanical/first-issue/", import.meta.url),
);
await mkdir(artifacts, { recursive: true });
const work = await mkdtemp(join(artifacts, "try-"));
// Keep the trial's Git operations separate from the enclosing source checkout.
execFileSync("git", ["init", "--quiet", work]);
const published = process.env.OYSTER_TRY_PACKAGE;
let spec = published;
let binary;
if (!spec) {
  // npm would otherwise pair this build with the published siblings of the
  // same version, whose contents lag the tree between releases.
  const tarballs = join(work, "tarballs");
  await mkdir(tarballs);
  const map = await packTrialTree(tarballs);
  spec = map["@fungi.computer/oyster"];
  assert.ok(spec, "packing produced an Oyster tarball");
  binary = await installPackedTrial(work, map);
}
const probe = createServer();
await new Promise((done) => probe.listen(0, "127.0.0.1", done));
const port = probe.address().port;
await new Promise((done) => probe.close(done));
const child = spawn(
  published ? "npx" : binary,
  [
    ...(published ? ["--prefix", work, "-y", "--package", spec, "oyster"] : []),
    "try",
    join(work, "project"),
    "--port",
    String(port),
    "--no-open",
    ...(published ? [] : ["--package", spec]),
  ],
  {
    cwd: work,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  },
);
const stopGroup = (signal) => {
  try {
    signalProcessGroup(child.pid, signal);
  } catch (cause) {
    if (cause.code !== "ESRCH") throw cause;
  }
};
let output = "";
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (chunk) => {
    output += chunk;
  });
const waitFor = async (check, message, timeout = 60_000) => {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    assert.equal(child.exitCode, null, "Oyster must remain running");
    assert.ok(Date.now() < deadline, message);
    await delay(250);
  }
};
let browser;
let page;
let passed = false;
try {
  await waitFor(
    () => /Open \(works once\):\s+\S+/u.test(output),
    "Oyster must offer sign-in",
    180_000,
  );
  const link = /Open \(works once\):\s+(\S+)/u.exec(output)?.[1];
  assert.ok(link);
  // The one-time sign-in link answers on a port of its own.
  browser = await launchIsolatedChromium(chromium, [
    ...new Set([port, ...portsOf(link)]),
  ]);
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400 && path.startsWith("/apps/"))
      process.stdout.write(`HTTP ${response.status()} ${path}\n`);
  });
  await page.goto(link);
  await waitFor(
    () => /^bonsai (ready|already installed)$/mu.test(output),
    "Bonsai starter must install",
    600_000,
  );
  await waitFor(
    () => /^inkcap (ready|already installed)$/mu.test(output),
    "Inkcap starter must install",
    600_000,
  );
  const open = async (name) => {
    const launcher = page.getByRole("button", {
      name: "Apps",
      exact: true,
    });
    if ((await launcher.getAttribute("aria-expanded")) !== "true")
      await launcher.click();
    await page
      .getByRole("group", { name: "Apps", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
  };
  // A FrameLocator re-resolves when an App reloads its frame, so a check
  // never lands on a detached frame.
  const appFrame = async (app, text) => {
    const frame = page
      .locator(`.tourtois-app-pane[aria-label="${app}"] iframe`)
      .contentFrame();
    await expect(frame.getByText(text, { exact: true }).first()).toBeVisible({
      timeout: 60_000,
    });
    return frame;
  };
  // A first launch opens Grove floating over the tiles, where it would cover
  // Bonsai's dialog: put it away, as a person does.
  await page
    .getByRole("button", { name: "Minimize Grove", exact: true })
    .click({ timeout: 60_000 });
  await open("Bonsai");
  // Bonsai's views and primary command sit in the window header, outside its
  // frame.
  let bonsai = await appFrame("Bonsai", "No repositories yet");
  await page
    .getByRole("button", { name: "Approve Git access", exact: true })
    .click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  // With Git approved and no repository yet, Bonsai's home says so.
  bonsai = await appFrame("Bonsai", "No repositories yet");
  // Bonsai's home asks for a repository name in its New repository dialog.
  await page
    .getByRole("button", { name: "New repository", exact: true })
    .click();
  await bonsai
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("notes");
  await bonsai
    .getByRole("button", { name: "Create repository", exact: true })
    .click();
  await selectRepositoryView(page, "Issues");
  await bonsai
    .getByRole("button", { name: "Write the first issue", exact: true })
    .click();
  const inkcap = await appFrame("Inkcap", "notes · main");
  const editor = inkcap.getByRole("textbox", {
    name: "issues/general/01-first-issue.md",
    exact: true,
  });
  await expect(editor).toContainText("Describe what you want to change.", {
    timeout: 30_000,
  });
  await expect(page.getByText(/^Synced ·/u).first()).toBeVisible({
    timeout: 60_000,
  });
  await editor.press("ControlOrMeta+End");
  await page.keyboard.insertText("\nFirst issue browser proof.\n");
  // This trial installs the published starter Apps (local-desktop.ts clones
  // each at the Oyster release tag), so it waits for the More menu's Save
  // before the key; the tree's no-wait save is proved in the workbenches.
  // Only the Git read below proves the save: a dirty-dot check can pass
  // before the dot is first drawn.
  await inkcap.getByRole("button", { name: "More", exact: true }).click();
  await expect(
    // The item's name carries its shortcut.
    inkcap.getByRole("menuitem", { name: /^Save\s*Ctrl\+S$/u }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await editor.press("ControlOrMeta+s");
  await expect(page.getByText(/^Synced ·/u).first()).toBeVisible({
    timeout: 60_000,
  });
  // Issues also shows pending saved text; prove the edit reached Git itself.
  await expect
    .poll(
      async () => {
        const response = await page.request.post(
          `http://127.0.0.1:${port}/apps/bonsai/methods/issues.read`,
          { data: { repo: "notes", ref: "refs/heads/main" } },
        );
        if (!response.ok()) return false;
        const committed = await response.json();
        return (
          committed.files?.["general/01-first-issue.md"]?.includes(
            "First issue browser proof.",
          ) === true
        );
      },
      {
        timeout: 60_000,
        message: "The edited first issue must be committed in Git",
      },
    )
    .toBe(true);
  // End on the desktop width, where the window title bar offers Close.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: join(artifacts, `synced-${width}.png`) });
  }
  // Open windows are saved shortly after they change; reload once the close
  // is stored, or Inkcap returns and Bonsai comes back at half width.
  const closeSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/write") &&
      response.request().postDataJSON()?.key === "windows",
  );
  await page
    .locator('.tourtois-app-pane[aria-label="Inkcap"]')
    .getByRole("button", { name: "Close Inkcap", exact: true })
    .click();
  assert((await closeSaved).ok(), "the closed window must be saved");
  await page.reload();
  await open("Bonsai");
  // Bonsai reopens on Changes; the repository sits under Repositories.
  await selectRepositoryView(page, "Repositories");
  bonsai = page
    .locator('.tourtois-app-pane[aria-label="Bonsai"] iframe')
    .contentFrame();
  // Reopen the repository after a full reload, then read its committed issues.
  await bonsai
    .getByRole("link", { name: "notes", exact: true })
    .first()
    .click();
  // The repository's own views replace the list's before one is chosen.
  await assertRepositoryView(page, "Code");
  await selectRepositoryView(page, "Issues");
  await expect(bonsai.getByText("No issues yet", { exact: true })).toHaveCount(
    0,
  );
  await bonsai.getByText("First issue", { exact: true }).first().click();
  await expect(
    bonsai.getByText("First issue browser proof.", { exact: true }),
  ).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: join(artifacts, `issues-${width}.png`) });
  }
  passed = true;
  process.stdout.write(
    "PASS first issue: Bonsai → Inkcap edit/save → committed Bonsai Issues after reload; 1440/390\n",
  );
} catch (cause) {
  await page?.screenshot({ path: join(artifacts, "failed.png") });
  // Startup output contains the one-time sign-in URL. Never print it.
  const signIn = /Open \(works once\):\s+(\S+)/u.exec(output)?.[1];
  if (signIn && cause instanceof Error) {
    cause.message = cause.message.replaceAll(signIn, "[sign-in redacted]");
    if (cause.stack !== undefined)
      cause.stack = cause.stack.replaceAll(signIn, "[sign-in redacted]");
  }
  throw cause;
} finally {
  await browser?.close();
  stopGroup("SIGTERM");
  await delay(3000);
  stopGroup("SIGKILL");
  if (passed) await rm(work, { recursive: true, force: true });
}
