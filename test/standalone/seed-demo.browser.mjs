import { grantDeclaredAppCapabilities } from "./owner-grants.fixture.mjs";
// The production standalone Oyster + real Bonsai release; local real Git provider.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { URL, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { log, error } from "node:console";
import process from "node:process";
import { parse } from "jsonc-parser";
import * as z from "zod";
import { chromium, expect } from "playwright/test";
import { installRelease } from "@fungi.computer/oyster/pack";
import { commitPage } from "@fungi.computer/agar/roles/files";
import { workflowGitProvider } from "./workflow-git.fixture.mjs";
import { selectRepositoryView } from "./window-views.mjs";
import { seedDemo } from "../../../../apps/bonsai/scripts/seed-demo.mjs";
import { bonsaiReadmeShots } from "./bonsai-readme-shots.mjs";
import { approvedOwnerMerge } from "./approved-owner-merge.native.mjs";
import { proveMcpFork } from "./mcp-fork.browser.mjs";
import {
  changeDetail,
  changeRecord,
  repoDetail,
  repoPage,
  repoSummary,
} from "../../../../apps/bonsai/shared/contract.ts";
import { repositoryDeletion } from "../../../../apps/bonsai/shared/repository-deletion.ts";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
await mkdir(`${root}.botanical`, { recursive: true });
const work = await mkdtemp(`${root}.botanical/demo-seed-`);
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
// The seeded tenant lives at an HTTPS origin. Wrangler presents loopback
// requests to the Worker at that origin, as TLS termination does in production.
const tenantHost = "oyster.test";
const tenantOrigin = `https://${tenantHost}`;
const revision = headRevision(repository);
const releaseDirectory = await starterRelease({
  repository,
  installationId: "bonsai",
  revision,
});
const provider = await workflowGitProvider();
const config = parse(
  await readFile(`${root}deploy/wrangler.celld.jsonc`, "utf8"),
);
config.main = `${root}test/standalone/workflows-root.fixture.ts`;
config.vars = {
  ...config.vars,
  OYSTER_HOME_INSTALLATION: "bonsai",
  OYSTER_ORIGIN: tenantOrigin,
  GIT_ORIGIN: provider.origin,
};
await writeFile(`${work}/wrangler.json`, JSON.stringify(config));
// Wrangler reads a private file; no secret is present in argv or printed output.
await writeFile(`${work}/.dev.vars`, `OYSTER_OWNER_KEY=${key}\n`, {
  mode: 0o600,
});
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
    tenantHost,
    "--upstream-protocol",
    "https",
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
let browser;
// The queued merge completes in the background; give it real room to settle
// past "Merging…" instead of racing a short UI timeout.
async function expectMerged(app) {
  await expect(
    app.getByRole("complementary", { name: "Change outcome", exact: true }),
  ).toContainText("Merged by", { timeout: 30_000 });
}
const changeRow = (app, number) =>
  app
    .locator(".bonsai-change-row")
    .filter({ hasText: new RegExp(`#${number}(?!\\d)`, "u") });
/** Open one Change from the repository's own list, as a person does. */
async function openChange(page, app, change) {
  // A Change page has its own views; the path's repository leads back.
  await page
    .getByRole("button", { name: "koi-pond, switch", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "koi-pond", exact: true }).click();
  await selectRepositoryView(page, "Changes");
  await changeRow(app, change.number).getByRole("link").click();
  await app
    .getByRole("heading", { level: 1, name: change.title, exact: true })
    .waitFor();
}
async function approve(app) {
  await app.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(app.locator(".change-title-block [role=status]")).toHaveText(
    /^Approved [0-9a-f]{7}\.$/u,
    { timeout: 15_000 },
  );
}
const mergeButton = (app) =>
  app.getByRole("button", { name: "Merge into main", exact: true });
const readinessOf = (app) =>
  app.getByRole("complementary", { name: "Merge readiness", exact: true });

/** A public Oyster App method call, parsed with its real wire contract. */
async function callBonsai(method, input, schema, credential) {
  const response = await globalThis.fetch(
    `${origin}/apps/bonsai/methods/${method}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal: globalThis.AbortSignal.timeout(30_000),
    },
  );
  assert.equal(response.status, 200, `${method} must succeed`);
  return schema.parse(await response.json());
}
/**
 * A real `git` invocation; an optional Bearer credential, never printed.
 * Always asynchronous: the local Artifacts provider answers `git`'s network
 * calls from this same process, so a synchronous child would block the event
 * loop the provider needs and deadlock (reviews/git-fork-push-hang-2026-10-14.md).
 */
async function runGit(args, cwd, credential) {
  const environment = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (credential) {
    environment.GIT_CONFIG_COUNT = "1";
    environment.GIT_CONFIG_KEY_0 = "http.extraHeader";
    environment.GIT_CONFIG_VALUE_0 = `Authorization: Bearer ${credential}`;
  }
  const result = await promisify(execFile)("git", args, {
    cwd,
    encoding: "utf8",
    env: environment,
  });
  return result.stdout;
}
const gitUrl = (name) => `${origin}/git/bonsai/${encodeURIComponent(name)}.git`;
// The trusted #oyster-shell + per-window pane pattern
// (tourtois-home.browser.mjs:244-248) only applies when the loaded App's own
// declaration includes "team.shell" (packages/oyster/src/host.ts:1280)
// — only Tourtois declares that (apps/tourtois/package.json:120). Bonsai
// never does, so a direct /apps/bonsai/ visit always renders the single bare
// #oyster-app iframe (packages/oyster/src/host.ts:1321-1323). Confirmed empirically: a failure screenshot
// from this file showed Bonsai filling the whole viewport with no window
// chrome around it.
const bonsaiApp = (viewer) => viewer.frameLocator("#oyster-app");
async function runProof() {
  try {
    let ready = false;
    for (let attempt = 0; attempt < 240; attempt++) {
      ready = await globalThis
        .fetch(`${origin}/login`, {
          signal: globalThis.AbortSignal.timeout(1_000),
        })
        .then(
          (response) => response.ok,
          () => false,
        );
      if (ready) break;
      await delay(250);
    }
    assert.ok(ready, "Local Oyster did not start");
    const installed = await installRelease({
      directory: releaseDirectory,
      url: origin,
      key,
      installationId: "bonsai",
    });
    assert.equal(installed.status, 201, "Local Bonsai installation failed");
    await grantDeclaredAppCapabilities({
      origin,
      installationId: "bonsai",
      headers: { Authorization: `Bearer ${key}` },
    });
    const options = {
      origin,
      work: `${work}/seed`,
      ownerKeyFile: keyFile,
      // README shots space the agents' pushes so the activity reads as a day's work.
      pushIntervalMinutes: Number(
        process.env.BONSAI_SEED_PUSH_INTERVAL_MINUTES ?? 0,
      ),
    };
    await seedDemo({ ...options, phase: "prepare" });
    if (!process.env.BONSAI_SEED_NO_BROWSER)
      browser = await launchIsolatedChromium(chromium, portsOf(origin), {
        headless: true,
      });
    // Oyster is owner-only: a signed-out browser lands on sign-in, and an
    // anonymous clone or push is refused before Git is reached.
    if (browser) {
      const anonContext = await browser.newContext();
      try {
        const anonPage = await anonContext.newPage();
        await anonPage.goto(`${origin}/`);
        assert.equal(new URL(anonPage.url()).pathname, "/login");
      } finally {
        await anonContext.close();
      }
    }
    const anonWork = `${work}/anon`;
    await mkdir(anonWork, { recursive: true });
    let anonCloneRefusal = null;
    try {
      await runGit([
        "clone",
        "-q",
        gitUrl("koi-pond"),
        `${anonWork}/anonymous-clone`,
      ]);
    } catch (cause) {
      anonCloneRefusal = String(cause.stderr ?? cause.message ?? "");
    }
    assert.ok(anonCloneRefusal, "An anonymous clone must be refused");
    // Without a Basic-auth challenge, an unauthenticated git CLI refuses to
    // ask ("terminal prompts disabled") before it shows the real status; read
    // that status directly from the ref advertisement git itself requested.
    for (const service of ["git-upload-pack", "git-receive-pack"])
      assert.equal(
        (
          await globalThis.fetch(
            `${gitUrl("koi-pond")}/info/refs?service=${service}`,
          )
        ).status,
        401,
        `An anonymous ${service} must be refused with 401`,
      );
    const ownerClone = `${anonWork}/owner-clone`;
    await runGit(
      ["clone", "-q", gitUrl("koi-pond"), ownerClone],
      undefined,
      key,
    );
    const base = await callBonsai(
      "repos.get",
      { repo: "koi-pond" },
      repoDetail,
      key,
    );
    const mainHead = base.refs.find(
      (ref) => ref.name === "refs/heads/main",
    )?.hash;
    assert.ok(mainHead, "koi-pond must already carry a pushed base head");
    assert.equal(
      (await runGit(["rev-parse", "HEAD"], ownerClone)).trim(),
      mainHead,
      "The owner clone's HEAD must equal the real pushed base head",
    );
    const detailOf = (number) =>
      callBonsai(
        "changes.get",
        { repo: "koi-pond", number },
        changeDetail,
        key,
      );
    const changeOf = async (number) => (await detailOf(number)).change;
    const agentKeys = {};
    for (const name of ["morel", "chanterelle", "enoki"]) {
      const response = await globalThis.fetch(`${origin}/api/keys`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        // Ear Tag contract (packages/oyster/src/keys.ts, origin/feat/oyster-ear-tag-keys):
        // every issued key names its own grants; this agent needs write
        // access to every installed App (git push, App methods) to fork,
        // push and open Changes as itself.
        body: JSON.stringify({
          name,
          grants: [{ capability: "apps.use", targets: { kind: "all" } }],
        }),
      });
      assert.equal(response.status, 201);
      const created = z
        .object({ plaintext: z.string().min(1) })
        .parse(await response.json());
      agentKeys[name] = created.plaintext;
    }
    if (browser) {
      await proveMcpFork({
        origin,
        agentKey: agentKeys.morel,
        ownerKey: key,
        browser,
      });
    }
    const agentKeysFile = `${work}/agent-keys.json`;
    await writeFile(agentKeysFile, JSON.stringify(agentKeys), { mode: 0o600 });
    // One owner page stays open, unreloaded, through the whole agent drip so
    // the live feed and the network's agent colours are the real poll, not a
    // fixture capture.
    let livePage = null;
    let liveApp = null;
    if (browser) {
      // Below 1024px Bonsai draws Approve and Merge in its own page. Wider,
      // they are commands in the header a desktop window draws around the App,
      // and this direct visit has no such window.
      livePage = await browser.newPage({
        viewport: { width: 1000, height: 1000 },
      });
      await livePage.goto(`${origin}/login`);
      await livePage.getByLabel("Owner key").fill(key);
      await livePage.getByRole("button", { name: /sign in/i }).click();
      await livePage.goto(`${origin}/apps/bonsai/`);
      liveApp = bonsaiApp(livePage);
      await selectRepositoryView(livePage, "Repositories");
      await liveApp
        .getByRole("link", { name: "koi-pond", exact: true })
        .click();
      await selectRepositoryView(livePage, "Activity");
      await liveApp.locator('[data-tile="network"] svg[role="img"]').waitFor();
    }
    const proposed = await seedDemo({
      origin,
      work: options.work,
      agentKeysFile,
      phase: "agents",
    });
    assert.equal(proposed.phase, "awaiting-owner");
    assert.equal(proposed.changes.length, 3);
    assert.ok(proposed.changes.every((change) => change.state === "open"));
    const clean = proposed.changes.find((change) =>
      change.sourceRepo.endsWith("--morel"),
    );
    assert.ok(clean);
    if (liveApp) {
      // Still the same unreloaded page: the live poll must surface each
      // agent's push on its own, and colour each agent's beads consistently.
      // "Working now" lists every agent who pushed in the last 15 minutes, one
      // row each; "Recent activity" below it can crowd a push out.
      for (const name of ["morel", "chanterelle", "enoki"])
        await liveApp
          .locator("ul.bonsai-working li", { hasText: name })
          .first()
          .waitFor({ timeout: 20_000 });
      const networkTile = liveApp.locator('[data-tile="network"]');
      await networkTile
        .getByRole("button", { name: "Fit history", exact: true })
        .click();
      const beadFill = async (agentName) =>
        networkTile
          .locator(`g[aria-label$="by ${agentName}"] circle.bonsai-bead-core`)
          .evaluateAll((circles) =>
            circles.map((circle) => globalThis.getComputedStyle(circle).fill),
          );
      // The graph poll can still be catching up with the last agent's
      // pushes right after "Fit history"; wait for each agent's own bead
      // count to settle instead of reading a single snapshot.
      for (const name of ["morel", "enoki"])
        await expect
          .poll(async () => (await beadFill(name)).length, {
            timeout: 15_000,
          })
          .toBeGreaterThanOrEqual(3);
      const morelFills = await beadFill("morel");
      const enokiFills = await beadFill("enoki");
      assert.ok(morelFills.length >= 3, "morel must have its own beads");
      assert.ok(enokiFills.length >= 3, "enoki must have its own beads");
      assert.ok(
        morelFills.every((fill) => fill === morelFills[0]),
        "One agent's beads share one fill colour",
      );
      assert.ok(
        enokiFills.every((fill) => fill === enokiFills[0]),
        "One agent's beads share one fill colour",
      );
      assert.notEqual(
        morelFills[0],
        enokiFills[0],
        "Different agents' beads must not share a fill colour",
      );
    }
    const morelCommits = await callBonsai(
      "commits.list",
      { repo: "koi-pond--morel", ref: "main" },
      commitPage,
      key,
    );
    assert.ok(morelCommits.commits.length >= 3);
    // Most recent first: morel's own 3 commits, then the inherited base
    // history it forked from (pushed by the owner, not morel).
    for (const { commit, agent } of morelCommits.commits.slice(0, 3)) {
      assert.equal(agent, "morel", "commits.list must show the pushing agent");
      assert.equal(commit.author.name, "morel");
    }
    const calmerKoi = proposed.changes.find((change) =>
      change.sourceRepo.endsWith("--chanterelle"),
    );
    assert.ok(calmerKoi);
    if (liveApp) {
      // Before any merge moves main, every freshly opened Change compares
      // against the exact same base: 3 ahead, and no "behind" at all.
      await selectRepositoryView(livePage, "Changes");
      const chanterelleRow = changeRow(liveApp, calmerKoi.number);
      await expect(chanterelleRow).toContainText("3 ahead");
      await expect(chanterelleRow).not.toContainText("behind");
      await openChange(livePage, liveApp, await changeOf(calmerKoi.number));
      await expect(liveApp.locator(".change-meta")).toContainText("3 commits");
      await liveApp.locator(".change-file-sidebar summary").click();
      await liveApp
        .getByRole("button", {
          name: "Open diff for src/fish.ts",
          exact: true,
        })
        .click();
      await expect(
        liveApp.locator('[id="change-file-src/fish.ts"]'),
      ).toContainText("speed: 0.4");
    }
    await approvedOwnerMerge({
      origin,
      ownerKey: key,
      agentKey: agentKeys.morel,
      change: clean,
      workingTree: `${options.work}/morel`,
    });
    const receipt = await seedDemo(options);
    if (process.env.BONSAI_README_SHOTS)
      await bonsaiReadmeShots({
        browser:
          browser ??
          (await launchIsolatedChromium(chromium, portsOf(origin), {
            headless: true,
          })),
        origin,
        key,
        directory: process.env.BONSAI_README_SHOTS,
      });
    const repeated = await seedDemo(options);
    assert.deepEqual(
      repeated,
      receipt,
      "Repeat seed must not add commits, keys or Changes",
    );
    assert.ok(
      provider.requests.some((path) => path.includes("git-receive-pack")),
      "Proof must use real smart HTTP pushes",
    );
    if (liveApp) {
      // Still the chanterelle Change page, still unreloaded: Approve, then
      // merge, through the page's own controls.
      await approve(liveApp);
      await mergeButton(liveApp).click();
      await expectMerged(liveApp);
      // The enoki Change now really conflicts with the merged main: real
      // paths, no canned fixture.
      const enokiChange = proposed.changes.find((change) =>
        change.sourceRepo.endsWith("--enoki"),
      );
      assert.ok(enokiChange);
      await openChange(livePage, liveApp, await changeOf(enokiChange.number));
      // Conflict detection is lazy: nothing records a conflict until a real
      // merge attempt runs against the current main, through the same queued
      // changes.merge as a clean merge. The page then names the files and
      // holds Merge until the source branch moves.
      await mergeButton(liveApp).click();
      await expect(readinessOf(liveApp)).toContainText(
        /Conflicts with main in .*src\/pond\.ts/u,
        { timeout: 30_000 },
      );
      await expect(mergeButton(liveApp)).toBeDisabled();
      // Pull main into enoki's own fork, resolve the real conflict, and push
      // with enoki's own key.
      const enokiDirectory = `${options.work}/enoki`;
      await runGit(
        ["fetch", "-q", gitUrl("koi-pond"), "main"],
        enokiDirectory,
        agentKeys.enoki,
      );
      // A real conflicting merge exits non-zero, exactly like the server found.
      const realConflict = await runGit(
        ["merge", "--no-edit", "FETCH_HEAD"],
        enokiDirectory,
      ).then(
        () => false,
        () => true,
      );
      assert.ok(
        realConflict,
        "Pulling main into enoki's fork must really conflict on src/pond.ts",
      );
      const conflicted = await readFile(
        `${enokiDirectory}/src/pond.ts`,
        "utf8",
      );
      // Keep enoki's own twilight take; discard main's incoming colour. The
      // closing marker's label is git-version-dependent (the literal
      // "FETCH_HEAD" or its resolved commit hash), so match it loosely.
      const resolved = conflicted.replace(
        /<<<<<<< HEAD\n([\s\S]*?)\n=======\n[\s\S]*?\n>>>>>>> .*\n/u,
        "$1\n",
      );
      assert.notEqual(
        resolved,
        conflicted,
        "The real conflict markers must be present to resolve",
      );
      await writeFile(`${enokiDirectory}/src/pond.ts`, resolved);
      // README.md conflicts too: both morel's and enoki's sections were
      // appended at the same spot. Unlike the colour pick, keep both --
      // they're additive documentation, not competing values.
      const conflictedReadme = await readFile(
        `${enokiDirectory}/README.md`,
        "utf8",
      );
      const resolvedReadme = conflictedReadme.replace(
        /<<<<<<< HEAD\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> .*\n/u,
        "$1\n$2\n",
      );
      assert.notEqual(
        resolvedReadme,
        conflictedReadme,
        "The real README conflict markers must be present to resolve",
      );
      await writeFile(`${enokiDirectory}/README.md`, resolvedReadme);
      await runGit(["add", "-A"], enokiDirectory);
      await runGit(
        [
          "-c",
          "user.name=enoki",
          "-c",
          "user.email=enoki@agents.bonsai",
          "commit",
          "-qm",
          "Resolve the twilight palette conflict with main",
        ],
        enokiDirectory,
      );
      await runGit(
        ["push", "-q", gitUrl(`koi-pond--enoki`), "main"],
        enokiDirectory,
        agentKeys.enoki,
      );
      // Nothing has tried this head against main yet, and the box says so.
      await expect(readinessOf(liveApp)).toContainText(
        "Conflicts are checked when you merge",
        { timeout: 15_000 },
      );
      await expect(readinessOf(liveApp)).not.toContainText(
        "Conflicts with main",
      );
      await expect(mergeButton(liveApp)).toBeEnabled({ timeout: 15_000 });
      await mergeButton(liveApp).click();
      await expectMerged(liveApp);
      // The owner pushes their own branch directly and opens a Change on it;
      // as the Team's sole member, their own Approve records as self.
      const topicDirectory = `${work}/topic`;
      await runGit(
        ["clone", "-q", gitUrl("koi-pond"), topicDirectory],
        work,
        key,
      );
      await runGit(["checkout", "-q", "-b", "topic"], topicDirectory);
      await writeFile(
        `${topicDirectory}/TOPIC.md`,
        "# Topic\n\nThe owner's own branch, merged without another reviewer.\n",
      );
      await runGit(["add", "."], topicDirectory);
      await runGit(
        [
          "-c",
          "user.name=owner",
          "-c",
          "user.email=owner@bonsai.local",
          "commit",
          "-qm",
          "Add a topic note",
        ],
        topicDirectory,
      );
      await runGit(
        ["push", "-q", gitUrl("koi-pond"), "topic"],
        topicDirectory,
        key,
      );
      // The pushed branch can briefly lag the repo's own read-copy; retry
      // until the backend actually sees "topic", instead of racing it.
      let topicChange = null;
      let topicOpenFailure = null;
      for (let attempt = 0; attempt < 20; attempt++) {
        const response = await globalThis.fetch(
          `${origin}/apps/bonsai/methods/changes.open`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              repo: "koi-pond",
              sourceRef: "topic",
              title: "Add a topic note",
            }),
            signal: globalThis.AbortSignal.timeout(30_000),
          },
        );
        if (response.status === 200) {
          topicChange = changeRecord.parse(await response.json());
          break;
        }
        topicOpenFailure = await response.text();
        await delay(250);
      }
      assert.ok(
        topicChange,
        `changes.open for the owner's topic branch never succeeded: ${topicOpenFailure}`,
      );
      await openChange(livePage, liveApp, topicChange);
      await approve(liveApp);
      assert.deepEqual(
        (await detailOf(topicChange.number)).review.approvals.map(
          ({ kind }) => kind,
        ),
        ["self"],
        "The sole member's own approval records as self",
      );
      await mergeButton(liveApp).click();
      await expectMerged(liveApp);
      await livePage.close();
    }
    // A fresh probe repository can be deleted outright; the canonical
    // koi-pond, which still has forks, refuses.
    const probeName = `probe-${randomBytes(4).toString("hex")}`;
    const createdProbe = await callBonsai(
      "repos.create",
      { name: probeName },
      repoSummary,
      key,
    );
    assert.equal(createdProbe.name, probeName);
    const listedWithProbe = await callBonsai("repos.list", {}, repoPage, key);
    assert.ok(listedWithProbe.repos.some((repo) => repo.name === probeName));
    const deletedProbe = await callBonsai(
      "repos.delete",
      { repo: probeName },
      repositoryDeletion,
      key,
    );
    assert.equal(deletedProbe.deleted, true);
    const listedWithoutProbe = await callBonsai(
      "repos.list",
      {},
      repoPage,
      key,
    );
    assert.ok(
      !listedWithoutProbe.repos.some((repo) => repo.name === probeName),
    );
    let probeCloneRefusal = null;
    try {
      await runGit(
        ["clone", "-q", gitUrl(probeName), `${work}/probe-clone`],
        work,
        key,
      );
    } catch (cause) {
      probeCloneRefusal = String(cause.stderr ?? cause.message ?? "");
    }
    assert.ok(probeCloneRefusal, "A deleted repository must refuse a clone");
    const probeCloneStatus = await globalThis.fetch(
      `${gitUrl(probeName)}/info/refs?service=git-upload-pack`,
      { headers: { Authorization: `Bearer ${key}` } },
    );
    assert.equal(
      probeCloneStatus.status,
      404,
      "A deleted repository must refuse a clone with 404",
    );
    const koiPondDeleteResponse = await globalThis.fetch(
      `${origin}/apps/bonsai/methods/repos.delete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ repo: "koi-pond" }),
      },
    );
    assert.equal(
      koiPondDeleteResponse.status,
      409,
      "Deleting a repository that still has forks must be refused",
    );
    log(
      `PASS public-interface Bonsai demo: three agents, nine commits, passed check, owner merge, open Change, conflict, repeat no-op. Evidence: ${work}`,
    );
    return { ok: true };
  } catch (cause) {
    // Give the worker's own stdout/stderr pipe a moment to flush before the
    // finally block below kills it, so the captured receipt isn't missing
    // whatever it just logged about this exact failure.
    await delay(500);
    if (browser) {
      for (const context of browser.contexts())
        for (const page of context.pages()) {
          await page.screenshot({
            path: `${work}/failure.png`,
            fullPage: true,
          });
        }
    }
    // Native host output can contain its ephemeral owner key; redact before receipt.
    await writeFile(
      `${work}/worker.log`,
      output.split(key).join("[redacted]"),
      {
        mode: 0o600,
      },
    );
    error(
      `Local demo proof failed: ${cause instanceof Error ? cause.message.split(key).join("[redacted]") : "unknown failure"}. Receipt: ${work}`,
    );
    return { ok: false };
  } finally {
    await browser?.close();
    worker.kill("SIGTERM");
    await stopped;
    await provider.close();
  }
}
const result = await runProof();
if (!result.ok) process.exitCode = 1;
