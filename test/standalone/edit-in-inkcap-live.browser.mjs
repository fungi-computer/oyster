import { proofWorkDir } from "../../../../tooling/proof-workdir/proof-workdir.mjs";
// Edit in Inkcap on the production standalone root: captured Tourtois, Bonsai
// and Inkcap Releases, a local real Git provider, and a real browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { URL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { log, error } from "node:console";
import process from "node:process";
import { parse } from "jsonc-parser";
import { chromium, errors, expect } from "playwright/test";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { fileContent } from "@fungi.computer/agar/roles/files";
import { installRelease } from "@fungi.computer/oyster/pack";
import { mintComputerRequestId } from "@fungi.computer/computer-contract";
import { startTrialComputer } from "../../dist/standalone/trial-computer.js";
import { installPackedTrial, packTrialTree } from "./try-proof-bootstrap.mjs";
import { grantDeclaredAppCapabilities } from "./owner-grants.fixture.mjs";
import { assertRepositoryView, selectRepositoryView } from "./window-views.mjs";
import { workflowGitProvider } from "./workflow-git.fixture.mjs";
import { seedDemo } from "../../../../apps/bonsai/scripts/seed-demo.mjs";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";
import {
  chooseFileMenuItem,
  dirtyDot,
} from "../../../../apps/inkcap/test/file-menu.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const projectFilesOnly = process.env.EDIT_IN_INKCAP_PROJECT_FILES_ONLY === "1";
const shots = process.env.EDIT_IN_INKCAP_SHOTS;
assert.ok(shots, "Set EDIT_IN_INKCAP_SHOTS to the review screenshot directory");
await mkdir(shots, { recursive: true });

await mkdir(`${root}.botanical`, { recursive: true });
await using proofWork = await proofWorkDir(
  `${root}.botanical`,
  "edit-in-inkcap-",
);
const work = proofWork.work;
const key = randomBytes(24).toString("hex");
const keyFile = `${work}/owner-key`;
await writeFile(keyFile, key, { mode: 0o600 });
const port = await new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() => resolve(address.port));
  });
});
const origin = `http://127.0.0.1:${port}`;
const revision = headRevision(repository);
const installations = ["tourtois", "bonsai", "inkcap"];
const releases = new Map();
for (const installationId of installations)
  releases.set(
    installationId,
    await starterRelease({ repository, installationId, revision }),
  );
const provider = await workflowGitProvider();
const config = parse(
  await readFile(`${root}deploy/wrangler.celld.jsonc`, "utf8"),
);
config.main = `${root}test/standalone/workflows-root.fixture.ts`;
config.r2_buckets = config.r2_buckets.map((bucket) => ({
  ...bucket,
  bucket_name: `edit-in-inkcap-${bucket.binding.toLowerCase().replaceAll("_", "-")}`,
}));
// The Team's Computer runs on the attached local machine, as `oyster try`
// configures it (src/standalone/try-worker.ts); this host has no containers.
config.vars = { ...config.vars, OYSTER_COMPUTER_BACKEND: "local" };
await writeFile(`${work}/wrangler.json`, JSON.stringify(config));
// The browser and harness use loopback; the root sees its declared HTTPS origin.
const worker = spawn(
  `${root}node_modules/.bin/wrangler`,
  [
    "dev",
    "--inspector-port",
    "0",
    "--config",
    `${work}/wrangler.json`,
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--persist-to",
    `${work}/state`,
    "--local-upstream",
    "oyster.test",
    "--upstream-protocol",
    "https",
    "--var",
    `OYSTER_OWNER_KEY:${key}`,
    "--var",
    "OYSTER_ORIGIN:https://oyster.test",
    "--var",
    "OYSTER_HOME_INSTALLATION:tourtois",
    "--var",
    `GIT_ORIGIN:${provider.origin}`,
  ],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: process.env },
);
let output = "";
worker.stdout.on("data", (chunk) => {
  output += chunk;
});
worker.stderr.on("data", (chunk) => {
  output += chunk;
});
const stopped = new Promise((resolve) => worker.once("exit", resolve));
const redact = (text) => text.split(key).join("[redacted]");
let browser;
let activePage;
let computer;

/** One Tourtois App's window pane (title bar, minimize button, body). */
function paneOf(page, name) {
  return page.locator(`.tourtois-app-pane[aria-label="${name}"]`);
}

/** Bonsai opens on Changes; open koi-pond from Repositories, then one of its
 * views. The window's title bar holds both sets, outside the App's frame. */
async function openRepositorySection(page, section) {
  await selectRepositoryView(page, "Repositories");
  await appFrame(page, "Bonsai")
    .getByRole("link", { name: "koi-pond", exact: true })
    .first()
    .click();
  // The repository's own views replace the list's before one is chosen.
  await assertRepositoryView(page, "Code");
  await selectRepositoryView(page, section);
}

/** One Tourtois window's App frame, chosen by the App's own window pane. */
function appFrame(page, name) {
  return paneOf(page, name).frameLocator(".tourtois-pane-body iframe");
}

/** Show one App's window. The desktop restores the last visit's windows,
 * possibly after the desktop appears, so use a shown window and otherwise
 * open it from its desktop icon, which a restored window may cover. */
async function showApp(page, desktop, name) {
  const pane = paneOf(page, name);
  for (let attempt = 0; attempt < 6 && !(await pane.isVisible()); attempt++) {
    // A phone shows one window; a restored one behind it is brought back.
    if ((await pane.count()) > 0) {
      await restoreApp(page, name);
      continue;
    }
    try {
      // The icon only: a window restored meanwhile has buttons of that name.
      await desktop
        .getByRole("listitem")
        .getByRole("button", { name, exact: true })
        .click({ timeout: 5_000 });
    } catch (cause) {
      if (!(cause instanceof errors.TimeoutError)) throw cause;
    }
  }
  await expect(pane).toBeVisible();
}

/** Bring a running App back through the shell's own running-App control,
 * same as tourtois-home.browser.mjs's restoreApp. */
async function restoreApp(page, name) {
  const switcher = page.getByRole("button", {
    name: "Switch open Apps",
    exact: true,
  });
  if (await switcher.isVisible()) {
    await switcher.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  } else {
    await page
      .getByRole("group", { name: "Running apps", exact: true })
      .getByRole("button", { name, exact: true })
      .click({ position: { x: 3, y: 3 } });
  }
}

async function readReadme() {
  const response = await globalThis.fetch(
    `${origin}/apps/bonsai/methods/files.read`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        repo: "koi-pond",
        ref: "main",
        path: "README.md",
      }),
    },
  );
  assert.equal(
    response.status,
    200,
    "The ordinary member door must read the real repository file",
  );
  return fileContent.parse(await response.json());
}

async function runProof() {
  try {
    let ready = false;
    for (let attempt = 0; attempt < 480 && !ready; attempt++) {
      ready = await globalThis
        .fetch(`${origin}/login`, {
          signal: globalThis.AbortSignal.timeout(1_000),
        })
        .then(
          (response) => response.ok,
          () => false,
        );
      if (!ready) await delay(250);
    }
    assert.ok(ready, "Local Oyster did not start");
    let workspaceName;
    if (!projectFilesOnly) {
      // A person's Team has a Computer; attach the same local one oyster try
      // attaches, from this tree's packed install as the trial proofs do, so
      // Inkcap's Explorer shows its files rather than "Computer offline".
      const packing = globalThis.performance.now();
      const bootstrap = `${work}/trial-bootstrap`;
      await mkdir(`${bootstrap}/tarballs`, { recursive: true });
      await installPackedTrial(
        bootstrap,
        await packTrialTree(`${bootstrap}/tarballs`),
      );
      const runtimeCli = `${bootstrap}/node_modules/@fungi.computer/oyster/dist/local-computer/dist/computer-cli.js`;
      await chmod(runtimeCli, 0o755);
      process.env.FUNGI_LOCAL_COMPUTER = runtimeCli;
      const attaching = globalThis.performance.now();
      computer = await startTrialComputer({
        directory: `${work}/trial`,
        url: origin,
        key,
        signal: new globalThis.AbortController().signal,
      });
      // The owner's Start (Tourtois Computers' own route) answers running once
      // the attached machine serves the Team's Computer.
      const started = await globalThis.fetch(
        `${origin}/api/computers/workspace/start`,
        { method: "POST", headers: { Authorization: `Bearer ${key}` } },
      );
      assert.equal(started.status, 200, await started.clone().text());
      assert.deepEqual(await started.json(), { state: "running" });
      // The fleet's own name for the Computer, which the Explorer root must show.
      const fleet = await globalThis.fetch(`${origin}/api/computers`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      assert.equal(fleet.status, 200, await fleet.clone().text());
      const { computers } = await fleet.json();
      workspaceName = computers.find(
        (entry) => entry.computerId === "workspace",
      )?.name;
      assert.ok(workspaceName, "the fleet names the workspace Computer");
      log(
        `Local Computer: packed in ${String(Math.round(attaching - packing))} ms, running in ${String(Math.round(globalThis.performance.now() - attaching))} ms`,
      );
    }
    for (const installationId of installations) {
      const installed = await installRelease({
        directory: releases.get(installationId),
        url: origin,
        key,
        installationId,
      });
      assert.equal(
        installed.status,
        201,
        `${installationId} installation failed: ${await installed.text()}`,
      );
      // A fresh install holds no grants until its owner consents.
      await grantDeclaredAppCapabilities({
        origin,
        installationId,
        headers: { Authorization: `Bearer ${key}` },
      });
    }
    await seedDemo({
      origin,
      work: `${work}/seed`,
      ownerKeyFile: keyFile,
      phase: "prepare",
    });
    if (!projectFilesOnly) {
      // A Team's Computer already holds the person's files before they open
      // Inkcap: seed a text file through Inkcap's own writeFile method and a video
      // (which that method cannot carry; it is UTF-8 text only) through the
      // Computer's direct content door, before opening Inkcap on the
      // Computer rather than through a repository handoff.
      const auth = { Authorization: `Bearer ${key}` };
      const markdown = "# Notes\n\nSeeded for the demo E2E proof.\n";
      const wroteNotes = await globalThis.fetch(
        `${origin}/apps/inkcap/methods/writeFile`,
        {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({
            path: "/workspace/notes.md",
            content: markdown,
          }),
        },
      );
      const notesReply = await wroteNotes.text();
      assert.equal(wroteNotes.status, 200, notesReply);
      // Inkcap's CC0 test clip; read, not fetched, and never committed a
      // second time here.
      const clip = await readFile(
        `${repository}apps/inkcap/test/fixtures/flower.mp4`,
      );
      const wroteClip = await globalThis.fetch(
        `${origin}/files/content?path=/workspace/clip.mp4`,
        {
          method: "PUT",
          headers: { ...auth, "X-Oyster-Installation": "inkcap" },
          body: clip,
        },
      );
      assert.equal(wroteClip.status, 204, await wroteClip.text());
    }
    browser = await launchIsolatedChromium(chromium, portsOf(origin), {
      headless: true,
    });
    const errors = [];
    let run = 0;
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"]) {
        run++;
        const page = await browser.newPage({
          viewport: { width, height: width === 390 ? 844 : 960 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        activePage = page;
        page.on("pageerror", (cause) => errors.push(cause.message));
        await page.goto(`${origin}/login`);
        await page.getByLabel("Owner key").fill(key);
        await page.getByRole("button", { name: /sign in/i }).click();
        await page.goto(origin);
        const desktop = page.locator("#oyster-shell [data-tourtois-shell]");
        await expect(desktop).toBeVisible({
          timeout: 30_000,
        });
        await showApp(page, desktop, "Bonsai");
        const bonsai = appFrame(page, "Bonsai");
        // The Code tab previews the README; only an opened file has the editor
        // button (apps/bonsai/web/code-tab.tsx, since b0d960e7d3).
        await openRepositorySection(page, "Code");
        await bonsai
          .getByRole("link", { name: "README.md", exact: true })
          .first()
          .click();
        const edit = bonsai.getByRole("button", {
          name: "Edit in Inkcap",
          exact: true,
        });
        await expect(edit).toBeVisible();
        await page.screenshot({
          path: `${shots}/bonsai-code-${width}-${theme}.png`,
        });
        const source = await readReadme();
        assert.ok(
          source.text,
          "Real Git must contain a README before opening Inkcap",
        );
        await edit.click();
        const inkcap = appFrame(page, "Inkcap");
        const editor = inkcap.getByRole("textbox", {
          name: "README.md",
          exact: true,
        });
        await expect(editor).toBeVisible({ timeout: 30_000 });
        await expect(editor).toHaveText(source.text, {
          useInnerText: true,
          timeout: 30_000,
        });
        await page.screenshot({
          path: `${shots}/inkcap-open-${width}-${theme}.png`,
        });
        const line = `Edited in Inkcap run ${String(run)}`;
        await editor.press("ControlOrMeta+End");
        await page.keyboard.insertText(`\n${line}\n`);
        // Wide windows save with the shortcut, the caret still in the text;
        // narrow ones from the More menu.
        const byShortcut = width === 1440;
        const answered = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname.endsWith(
              "/calls/role%3Arepositories/files.save",
            ),
          { timeout: 30_000 },
        );
        const [saveAnswer] = await Promise.all([
          answered,
          byShortcut
            ? page.keyboard.press("ControlOrMeta+s")
            : chooseFileMenuItem(inkcap, inkcap, "Save"),
        ]);
        assert.equal(saveAnswer.status(), 200, "Bonsai takes the saved file");
        await dirtyDot(inkcap).waitFor({ state: "detached", timeout: 30_000 });
        await page.screenshot({
          path: `${shots}/inkcap-saved-${width}-${theme}.png`,
        });
        // Bonsai is already open behind Inkcap here (unlike the very first
        // click above, before any window exists) — its own window title bar
        // now also matches a plain "Bonsai" button, same ambiguity
        // restoreApp already exists to resolve.
        if (byShortcut) {
          await page.reload();
          // The desktop brings back the last visit's windows.
          await expect(paneOf(page, "Bonsai")).toBeVisible({ timeout: 30_000 });
          await openRepositorySection(page, "Code");
          await bonsai
            .getByRole("link", { name: "README.md", exact: true })
            .first()
            .click();
        } else await restoreApp(page, "Bonsai");
        await expect(bonsai.getByText(line).first()).toBeVisible({
          timeout: 30_000,
        });
        const unsynced = bonsai.getByText("Unsynced edit", { exact: true });
        const sync = bonsai.getByRole("button", { name: "Sync", exact: true });
        if (await unsynced.isVisible()) {
          await page.screenshot({
            path: `${shots}/bonsai-unsynced-${width}-${theme}.png`,
          });
          await sync.click();
        }
        await expect(unsynced).toHaveCount(0, { timeout: 60_000 });
        await expect
          .poll(
            async () => {
              const saved = await readReadme();
              return (
                saved.pending === undefined &&
                saved.text?.startsWith(source.text) === true &&
                saved.text.includes(line)
              );
            },
            {
              timeout: 60_000,
              message:
                "Real Git must contain the person's editor change with no pending edit",
            },
          )
          .toBe(true);
        await page.screenshot({
          path: `${shots}/bonsai-synced-${width}-${theme}.png`,
        });
        assert.ok(
          (await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth,
          )) <= width,
          "no horizontal page scroll",
        );
        await page.close();
      }

    if (projectFilesOnly) {
      assert.deepEqual(
        errors,
        [],
        "The repository handoff must have no page errors",
      );
      log(
        `PASS Oyster project files: real README read and saved, ${String(run)} size/theme variants. Shots: ${shots}`,
      );
      return true;
    }

    // Row 10, 52 (local part), 53, 54: the History tab, Inkcap's own
    // Computer Explorer (no repository open request, unlike the handoff
    // above), Markdown/video preview, and unsaved edits across minimize and
    // restore.
    {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
      });
      activePage = page;
      page.on("pageerror", (cause) => errors.push(cause.message));
      await page.goto(`${origin}/login`);
      await page.getByLabel("Owner key").fill(key);
      await page.getByRole("button", { name: /sign in/i }).click();
      await page.goto(origin);
      const desktop = page.locator("#oyster-shell [data-tourtois-shell]");
      await expect(desktop).toBeVisible({ timeout: 30_000 });

      // Row 10: the History tab lists this proof's own README saves.
      await showApp(page, desktop, "Bonsai");
      const bonsai = appFrame(page, "Bonsai");
      await openRepositorySection(page, "History");
      await expect(bonsai.getByText("Edit README.md").first()).toBeVisible({
        timeout: 30_000,
      });
      await page.screenshot({ path: `${shots}/bonsai-commits.png` });

      // Bonsai is still maximized from the History check above; its own
      // window covers the desktop's app icons (confirmed: a direct
      // getByRole("button", {name:"Inkcap"}) click times out while
      // Bonsai is maximized — the same icon grid the very first "Bonsai"
      // click above used is simply not reachable). Minimize it first,
      // the same generic control "Minimize Inkcap" uses later in this file
      // (packages/caps/src/components/window.tsx's `Minimize ${title}`).
      await paneOf(page, "Bonsai")
        .getByRole("button", { name: "Minimize Bonsai", exact: true })
        .click();
      await showApp(page, desktop, "Inkcap");
      const inkcap = appFrame(page, "Inkcap");
      await expect(
        inkcap.getByRole("main", { name: "Inkcap editor" }),
      ).toBeVisible({ timeout: 30_000 });

      // Row 53: the Explorer root label is the Computer's real name, not a
      // generic placeholder, and the tree loads within 10s with no "Loading".
      // The Explorer starts collapsed when no file is open; open it as a
      // person does, from the Files button (apps/inkcap/src/InkcapView.tsx).
      const files = inkcap.getByRole("button", { name: "Files", exact: true });
      if ((await files.getAttribute("aria-expanded")) === "false")
        await files.click();
      const rootDecoration = inkcap.locator(
        '[data-item-path="/"] [data-item-section="decoration"]',
      );
      await expect(rootDecoration).toBeVisible({ timeout: 10_000 });
      await expect(inkcap.getByText("Loading files")).toHaveCount(0);
      assert.equal(
        (await rootDecoration.innerText()).trim(),
        workspaceName,
        "Explorer root shows the Computer's fleet name",
      );

      async function openTreeItem(path) {
        const treeRoot = inkcap.getByRole("treeitem").first();
        if ((await treeRoot.getAttribute("aria-expanded")) === "false")
          await treeRoot.press("ArrowRight");
        await inkcap
          .locator(`[role="treeitem"][data-item-path="${path}"]`)
          .click();
      }

      // Row 53: the Markdown preview renders a heading from the seeded file.
      await openTreeItem("/workspace/notes.md");
      const notesEditor = inkcap.getByRole("textbox", {
        name: "/workspace/notes.md",
        exact: true,
      });
      await expect(notesEditor).toBeVisible({ timeout: 10_000 });
      // Preview is a checkbox in the file's More menu; Inkcap owns that path.
      await chooseFileMenuItem(
        inkcap,
        inkcap,
        "Preview Markdown",
        "menuitemcheckbox",
      );
      await expect(
        inkcap.getByRole("heading", { name: "Notes", exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${shots}/inkcap-markdown-preview.png` });
      await chooseFileMenuItem(
        inkcap,
        inkcap,
        "Preview Markdown",
        "menuitemcheckbox",
      );
      await expect(notesEditor).toBeVisible();

      // Row 53: the seeded clip renders real, playable video controls.
      await openTreeItem("/workspace/clip.mp4");
      const video = inkcap.locator("video");
      await expect(video).toBeVisible({ timeout: 10_000 });
      await expect(video).toHaveAttribute("controls", "");
      await expect
        .poll(() => video.evaluate((element) => element.videoWidth))
        .toBeGreaterThan(0);
      // A video names no editor language in the window's status bar.
      await expect(
        paneOf(page, "Inkcap").getByLabel("Inkcap status"),
      ).not.toContainText("Plain text");
      await page.screenshot({ path: `${shots}/inkcap-video-preview.png` });

      // The Explorer hears changes made through other doors while it is open,
      // with no reload and no focus change: a file the Agent's write tool path
      // makes (the Computer's native `write`) and one a command makes.
      const fromWrite = `/workspace/agent-note-${String(run)}.md`;
      const wrote = await globalThis.fetch(
        `${origin}/api/computers/workspace/files`,
        {
          method: "PUT",
          // A change to the owner's Computer names this Oyster's own page.
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Origin: origin,
          },
          body: JSON.stringify({
            path: fromWrite,
            content: "# From an Agent\n",
          }),
        },
      );
      assert.equal(wrote.status, 200, await wrote.clone().text());
      await expect(
        inkcap.locator(`[role="treeitem"][data-item-path="${fromWrite}"]`),
        "a file another door wrote appears in the open Explorer",
      ).toBeVisible({ timeout: 5_000 });
      const fromCommand = `/workspace/command-made-${String(run)}.txt`;
      const ran = await globalThis.fetch(
        `${origin}/api/computers/workspace/exec`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Origin: origin,
          },
          body: JSON.stringify({
            command: `printf made > ${fromCommand.slice("/workspace/".length)}`,
            cwd: "/workspace",
            requestId: mintComputerRequestId(),
          }),
        },
      );
      const ranText = await ran.text();
      assert.equal(ran.status, 200, ranText);
      // The command itself must have run and made the file.
      const ranResult = JSON.parse(ranText);
      assert.equal(ranResult.status, "succeeded", ranText);
      assert.equal(ranResult.output?.exitCode, 0, ranText);
      // The Computer itself lists the file before the Explorer is asked to.
      const listed = await globalThis.fetch(
        `${origin}/api/computers/workspace/files/list?path=/workspace`,
        { headers: { Authorization: `Bearer ${key}`, Origin: origin } },
      );
      const listedText = await listed.text();
      assert.equal(listed.status, 200, listedText);
      assert.ok(
        listedText.includes(fromCommand.slice("/workspace/".length)),
        `the Computer lists the command's file: ${listedText}`,
      );
      await expect(
        inkcap.locator(`[role="treeitem"][data-item-path="${fromCommand}"]`),
        "a file a command made appears in the open Explorer",
      ).toBeVisible({ timeout: 5_000 });
      await page.screenshot({ path: `${shots}/inkcap-explorer-live.png` });

      // Row 54: type without saving, minimize, restore — the edit, the open
      // file and its dirty (unsaved) state must all survive.
      await openTreeItem("/workspace/notes.md");
      await expect(notesEditor).toBeVisible({ timeout: 10_000 });
      await notesEditor.click();
      await notesEditor.press("ControlOrMeta+End");
      const unsavedLine = "Typed before minimize, never saved";
      await page.keyboard.insertText(`\n${unsavedLine}\n`);
      const unsaved = dirtyDot(inkcap);
      await expect(unsaved).toBeVisible();
      await paneOf(page, "Inkcap")
        .getByRole("button", { name: "Minimize Inkcap", exact: true })
        .click();
      await expect(paneOf(page, "Inkcap")).toBeHidden();
      await page.screenshot({ path: `${shots}/inkcap-minimized.png` });
      await restoreApp(page, "Inkcap");
      await expect(paneOf(page, "Inkcap")).toBeVisible();
      await expect(notesEditor).toContainText(unsavedLine);
      await expect(unsaved).toBeVisible();
      await page.screenshot({ path: `${shots}/inkcap-restored.png` });

      await page.close();
    }
    const history = await globalThis.fetch(
      `${origin}/apps/bonsai/methods/commits.list`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ repo: "koi-pond", ref: "main", limit: 8 }),
      },
    );
    const commits = await history.text();
    assert.equal(history.status, 200, commits);
    await writeFile(`${shots}/commits.json`, commits);
    assert.equal(
      commits.split('"message":"Edit README.md').length - 1,
      run,
      "each save lands as one member-authored commit",
    );
    assert.deepEqual(errors, []);
    log(
      `PASS Edit in Inkcap live: Bonsai Code → Inkcap opens README.md → save → Bonsai pending/synced, ${String(run)} commits, 1440/390 light/dark. Shots: ${shots}`,
    );
    return true;
  } catch (cause) {
    if (activePage && !activePage.isClosed()) {
      await activePage.screenshot({ path: `${shots}/failure.png` });
      const frames = await Promise.all(
        activePage.frames().map(async (frame) => ({
          url: frame.url(),
          body: await frame
            .locator("body")
            .innerText()
            .catch((reason) => `unreadable: ${String(reason)}`),
        })),
      );
      await writeFile(
        `${shots}/browser-dom.json`,
        redact(JSON.stringify(frames, null, 2)),
      );
    }
    error(
      `Edit in Inkcap live proof failed: ${cause instanceof Error ? redact(cause.stack ?? cause.message) : "unknown failure"}. Receipt: ${work}`,
    );
    return false;
  } finally {
    await browser?.close();
    await computer?.stop();
    worker.kill("SIGTERM");
    await stopped;
    await provider.close();
    await writeFile(`${shots}/worker.log`, redact(output), { mode: 0o600 });
  }
}
if (await runProof()) proofWork.pass();
else process.exitCode = 1;
