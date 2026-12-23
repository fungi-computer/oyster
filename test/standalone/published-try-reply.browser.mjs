// Exercise the published smoke's entire reply action on real standalone Oyster,
// Tourtois and Grove. The existing modelSource port replaces only inference.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "playwright";
import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import { installRelease, packRelease } from "@fungi.computer/oyster/pack";
import { standaloneAppSet } from "@fungi.computer/oyster/starter-apps";
import { committedAppRecipe } from "./committed-app-recipe.fixture.mjs";
import {
  nativeArtifactBucket,
  nativeFixtureWorkspace,
  nativeWorkflowHost,
} from "./workflow-native.fixture.mjs";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { sendPublishedTryReply } from "../../../../tooling/release/published-try-desktop.mjs";
import {
  createPublishedTryTimings,
  publishedTryFailure,
  redactPublishedTryText,
} from "../../../../tooling/release/published-try-diagnostics.mjs";
import { recordJourneyNetwork } from "../../../../tooling/deployment/journey-failure-capture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const { work, config } = await nativeFixtureWorkspace(root, "published-reply-");
config.main = join(root, "test/standalone/published-try-reply.fixture.ts");
nativeArtifactBucket(config, "published-reply-artifacts");
for (const binding of config.durable_objects.bindings)
  if (binding.class_name === "StandaloneAgent")
    binding.class_name = "PublishedTryReplyAgent";
for (const migration of config.migrations)
  migration.new_sqlite_classes = migration.new_sqlite_classes?.map((name) =>
    name === "StandaloneAgent" ? "PublishedTryReplyAgent" : name,
  );
config.vars = {
  ...config.vars,
  OYSTER_HOME_INSTALLATION: "tourtois",
  AI_GATEWAY_AUTH_TOKEN: "fixture-not-a-real-credential",
  AI_GATEWAY_ACCOUNT_ID: "fixture-account",
  AI_GATEWAY_ID: "fixture-gateway",
};
const host = await nativeWorkflowHost({
  root,
  work,
  config,
  oysterOrigin: "https://oyster.test",
});
let browser;
let page;
let grove;
let network;
const browserProblems = [];
const redact = (text) => redactPublishedTryText(text, [host.key]);
try {
  await host.ready();
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  const store = execFileSync("pnpm", ["store", "path"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  for (const id of ["tourtois", "grove"]) {
    const app = standaloneAppSet.find(
      ({ installationId }) => installationId === id,
    );
    assert.ok(app);
    // Only immutable App artifacts are reused, pinned to this exact commit.
    // Host state, the owner key and the browser remain fresh on every run.
    const directory = join(
      repository,
      ".botanical/oyster-first-reply/releases",
      revision,
      id,
    );
    if (!existsSync(join(directory, "release.json")))
      await packRelease({
        appId: app.appId,
        sourceDirectory: repository,
        sourceRevision: `git:${revision}`,
        packageStoreDirectory: store,
        recipe: committedAppRecipe(repository, app, revision),
        outDirectory: directory,
      });
    const response = await installRelease({
      url: host.origin,
      key: host.key,
      installationId: id,
      directory,
    });
    assert.equal(response.status, 201, host.redact(await response.text()));
  }
  browser = await launchIsolatedChromium(chromium, portsOf(host.origin));
  page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) => {
    const message = redact(String(error));
    browserProblems.push(message);
    process.stderr.write(`Controlled browser error: ${message}\n`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      const shown = redact(message.text());
      browserProblems.push(shown);
      process.stderr.write(`Controlled browser console: ${shown}\n`);
    }
  });
  network = recordJourneyNetwork(
    page.context(),
    host.origin,
    () => "controlled Oyster reply",
  );
  await page.goto(`${host.origin}/login`);
  await page.getByLabel("Owner key").fill(host.key);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.goto(host.origin);
  const launcher = page.getByRole("button", { name: "Apps", exact: true });
  await launcher.waitFor();
  await launcher.click();
  await page
    .getByRole("group", { name: "Apps", exact: true })
    .getByRole("button", { name: "Grove", exact: true })
    .click();
  grove = page.frameLocator('iframe[title="Grove"]');
  await grove.locator("#grove-agent-rail").waitFor();
  const timing = createPublishedTryTimings();
  await sendPublishedTryReply(grove, timing);
  assert.equal(
    await page
      .getByText("Your first Agent couldn't be set up:", { exact: false })
      .count(),
    0,
    "A successful empty directory read must not claim a starter failure",
  );
  const chat = grove.locator('[data-parakeet="standalone"]');
  const mouseReply = "Oyster reply by mouse.";
  await chat
    .getByLabel("Message", { exact: true })
    .fill(`Reply with exactly: ${mouseReply}`);
  await chat.getByRole("button", { name: "Send message", exact: true }).click();
  await chat
    .locator('[data-parakeet-entry="assistant_message"]')
    .getByText(mouseReply, { exact: true })
    .waitFor();
  const result = timing.snapshot();
  assert.ok(
    result.replyMs !== null && result.replyMs >= result.phasesMs.messageSent,
  );
  const shots = join(repository, ".botanical/oyster-first-reply");
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, "controlled-reply.png") });
  process.stdout.write(
    `PASS real Oyster → Grove → controlled supplier → visible reply ${JSON.stringify(result)}\n`,
  );
} catch (cause) {
  // Only this fresh controlled App's body: never the owner's sign-in form.
  if (grove !== undefined) {
    try {
      await writeFile(
        join(
          repository,
          ".botanical/oyster-first-reply/controlled-failure-grove.txt",
        ),
        redact(await grove.locator("body").innerText({ timeout: 3000 })),
        { mode: 0o600 },
      );
      const field = grove.locator('[data-parakeet="standalone"] textarea');
      const action = grove.locator(
        '[data-parakeet="standalone"] [data-send-state]',
      );
      await writeFile(
        join(
          repository,
          ".botanical/oyster-first-reply/controlled-failure-browser.json",
        ),
        JSON.stringify(
          {
            browserProblems,
            draftLength: (await field.inputValue({ timeout: 3000 })).length,
            sendState: await action.getAttribute("data-send-state", {
              timeout: 3000,
            }),
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      await writeFile(
        join(
          repository,
          ".botanical/oyster-first-reply/controlled-failure-shell.txt",
        ),
        redact(await page.locator("body").innerText({ timeout: 3000 })),
        { mode: 0o600 },
      );
    } catch (captureCause) {
      reportCatchFailure("capture controlled Grove diagnostics", captureCause);
    }
  }
  // Playwright's action log can include the fixture owner key typed at sign-in.
  throw await publishedTryFailure({
    cause,
    step: "controlled Oyster reply",
    directory: join(
      repository,
      ".botanical/oyster-first-reply/controlled-failure",
    ),
    project: work,
    previousKey: host.key,
    previousOutput: "",
    output: host.output(),
    page,
    network,
    upgrade: false,
  });
} finally {
  network?.dispose();
  try {
    await browser?.close();
  } finally {
    await host.close();
  }
}
