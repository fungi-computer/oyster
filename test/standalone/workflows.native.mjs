import { monitorEventLoopDelay } from "node:perf_hooks";
import { loadavg } from "node:os";
import { labComputer } from "./lab-computer.fixture.mjs";
import {
  nativeWorkflowRoot,
  nativeAppClient,
  until,
  loadScaledMs,
} from "./workflow-native.fixture.mjs";
import process from "node:process";
import { log } from "node:console";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";

import { URL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

import { probeDeclaration } from "./workflow-probe/declaration.ts";
import { printsDeclaration } from "./workflow-prints/declaration.ts";

import { installRelease } from "@fungi.computer/oyster/pack";
import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { appBackend as workflowsBackend } from "../../../../apps/trellis/backend/methods.ts";
import workflowsMetadata from "../../../../apps/trellis/package.json" with { type: "json" };
import { appBackend as bonsaiBackend } from "../../../../apps/bonsai/backend/methods.ts";
import bonsaiMetadata from "../../../../apps/bonsai/package.json" with { type: "json" };
import { appBackend as shedBackend } from "../../../../apps/shed/backend/methods.ts";
import shedMetadata from "../../../../apps/shed/package.json" with { type: "json" };
import { appBackend as chatBackend } from "../../../../apps/grove/backend/methods.ts";
import chatMetadata from "../../../../apps/grove/package.json" with { type: "json" };
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { starterRelease } from "./starter-release.fixture.mjs";
const workflowsDeclaration = buildAppDeclaration(
  workflowsBackend,
  workflowsMetadata.fungi.app,
);
const bonsaiDeclaration = buildAppDeclaration(
  bonsaiBackend,
  bonsaiMetadata.fungi.app,
);
const shedDeclaration = buildAppDeclaration(
  shedBackend,
  shedMetadata.fungi.app,
);
const chatDeclaration = buildAppDeclaration(
  chatBackend,
  chatMetadata.fungi.app,
);

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));

// Releases and per-App artifacts are separate resources in this isolated proof.

// wrangler.celld.jsonc has no AI binding (unneeded until this proof's Agent
// Sessions); wrangler.jsonc's real preview config declares exactly this, so
// mirror it here rather than editing the shared celld config for one proof.

// Shed's real exec (the checks template's "tests" node) needs a real
// Computer process backend, the same fixture contract as
// shed-terminal-proof.mjs and storyboard.native.mjs: a private, mode-0600
// env file naming an already-running on-box lab VM (owned and torn down by
// whoever stood it up, never this script). Optional: with no
// OYSTER_PROOF_ENV_FILE, every scenario that never dispatches to Shed still
// runs; the checks-template run then fails for the known, pre-existing
// reason (no Computer backend attached) rather than being silently skipped.

// The lab vmd's /ws callback targets a fixed worker slot port baked into
// its own config at bring-up (COMPUTER_PROOF_PORT in the fixture), not
// whatever free port this script happens to pick -- picking our own means
// the guest's /ws upgrade can never reach this Worker.

// The seeded tenant lives at an HTTPS origin. Wrangler presents loopback
// requests to the Worker at that origin, as TLS termination does in production.

const gitEnvironment = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  ),
  GIT_TERMINAL_PROMPT: "0",
};
// The Git step proof runs Git natively: a supplied lab VM, otherwise the
// local Computer platform container on this box.
const labVm = await labComputer({ required: false });
// Stream into a private, unique file as well as the existing failure snapshot:
// an external proof time bound may stop the process before its catch runs.
await mkdir(`${root}.botanical/workflow-reviews`, {
  recursive: true,
  mode: 0o700,
});
const workerLog = `${root}.botanical/workflow-reviews/host-${Date.now()}-${process.pid}.log`;
log(JSON.stringify({ proof: "workflow-host-trace-file", path: workerLog }));
const nativeHost = await nativeWorkflowRoot({
  root,
  prefix: "workflows-native-",
  main: "workflows-root.fixture.ts",
  artifactBucket: "workflow-proof-app-artifacts",
  workerLog,
  computer: labVm ?? "platform-container",
  ai: true,
});
const { work, runtime, tenantOrigin, key, origin, auth } = nativeHost;

const { publish, call, persistBytes, install, installFirstParty, approve } =
  nativeAppClient(origin, auth, { key });

/** The production MCP route controls the same runs as the installed App. */
async function proveWorkflowMcp(completedRunId, pendingRunId) {
  const client = new Client(
    { name: "Workflow control parity", version: "1" },
    { capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler("elicitation/create", () => ({
    action: "accept",
    content: { approve: true },
  }));
  const transport = new StreamableHTTPClientTransport(
    new URL(`${origin}/mcp`),
    {
      requestInit: { headers: auth },
    },
  );
  await client.connect(transport);
  try {
    const execute = async (code) => {
      const result = await client.callTool({
        name: "execute",
        arguments: { code },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      return JSON.stringify(result.content);
    };
    assert.match(
      await execute('return await forage.describe({path: "workflows.status"})'),
      /runId/u,
    );
    await execute(`
      const result = await env.workflows.status({runId: ${JSON.stringify(completedRunId)}});
      if (result.kind !== "found" || result.snapshot.runId !== ${JSON.stringify(completedRunId)})
        throw new Error("MCP did not observe the App's completed run");
      const completed = await env.workflows.cancel({runId: ${JSON.stringify(completedRunId)}});
      if (completed.kind !== "terminal") throw new Error("Completed cancellation was not terminal");
      return result;
    `);
    await execute(`
      const input = {runId: ${JSON.stringify(pendingRunId)}};
      const first = await env.workflows.cancel(input);
      if (first.kind !== "cancelled") throw new Error("MCP did not cancel the active App run");
      const replay = await env.workflows.cancel(input);
      if (replay.kind !== "terminal") throw new Error("Cancellation replay was not terminal");
      const status = await env.workflows.status(input);
      if (status.kind !== "found" || status.snapshot.outcome !== "cancelled")
        throw new Error("MCP cancellation was not visible at the run owner");
      return status;
    `);
  } finally {
    try {
      await transport.terminateSession();
    } finally {
      await client.close();
    }
  }
}
let reviewServer;
let reviewBrowser;
/** The one vite server and isolated Chromium the browser proofs share. */
async function reviewHarness() {
  if (!reviewServer) {
    const { createServer: createViteServer } = await import("vite");
    const { chromium } = await import("playwright");
    reviewServer = await createViteServer({
      root: fileURLToPath(
        new URL("../../../../apps/trellis/", import.meta.url),
      ),
      server: { host: "127.0.0.1", port: 0 },
    });
    await reviewServer.listen();
    reviewBrowser = await launchIsolatedChromium(chromium, [
      reviewServer.httpServer.address().port,
      ...portsOf(origin),
    ]);
  }
}
async function answerInRunView(runId, workflowId, approved, reviewedValue) {
  await reviewHarness();
  const width = approved ? 1440 : 390;
  const page = await reviewBrowser.newPage({
    viewport: { width, height: 960 },
  });
  const requests = [];
  const pageErrors = [];
  page.on("pageerror", (cause) => pageErrors.push(cause.message));
  await page.route("**/standalone-review-rpc/*", (route) => {
    const request = route.request();
    const method = new URL(request.url()).pathname.split("/").at(-1);
    const operation = (async () => {
      const reply = await call("trellis", method, request.postDataJSON());
      await route.fulfill({ json: reply });
    })();
    requests.push(operation);
    return operation;
  });
  const proof = await Promise.allSettled([
    (async () => {
      const { expect } = await import("playwright/test");
      const target = new URL(
        "test/standalone-review.html",
        reviewServer.resolvedUrls.local[0],
      );
      target.searchParams.set("runId", runId);
      target.searchParams.set("workflowId", workflowId);
      await page.goto(target.href);
      await page.evaluate(
        async (theme) => {
          globalThis.document.documentElement.dataset.theme = theme;
          await globalThis.document.fonts.ready;
        },
        approved ? "latte" : "mocha",
      );
      await expect(
        page.getByRole("heading", { name: "Approve this result" }),
      ).toBeVisible();
      await expect(page.locator('[aria-label="Review"] pre')).toContainText(
        reviewedValue.title,
      );
      await expect(page.locator('[aria-label="Review"] pre')).toContainText(
        reviewedValue.summary,
      );
      await expect(page.locator(".wf-run-canvas")).toBeVisible();
      await expect(
        page.getByText("Workflow input", { exact: true }),
      ).toBeVisible();
      const evidence =
        process.env.WORKFLOW_REVIEW_EVIDENCE ??
        `${root}.botanical/workflow-reviews/shots`;
      await mkdir(evidence, { recursive: true });
      await page.screenshot({
        path: `${evidence}/pending-${width}.png`,
        fullPage: true,
      });
      const reply = page.waitForResponse((response) =>
        response.url().endsWith("/answerReview"),
      );
      await page
        .getByRole("button", {
          name: approved ? "Approve" : "Reject",
          exact: true,
        })
        .click();
      assert.deepEqual(await (await reply).json(), { result: "accepted" });
      await expect(
        page.getByRole("heading", { name: "Approve this result" }),
      ).toHaveCount(0);
      await expect(
        page
          .locator(".wf-run-detail > header")
          .getByText("complete", { exact: true }),
      ).toBeVisible();
      await expect(
        page.locator('.wf-run-canvas [data-state="complete"]'),
      ).toBeVisible();
      await expect(
        page.locator('[aria-label="Steps"] [data-state="complete"]'),
      ).toBeVisible();
      await expect(page.locator(".wf-run-choice")).toContainText("complete");
      await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
      await expect(page.locator('[aria-label="Steps"]')).toContainText(
        approved ? "Approved" : "Rejected",
      );
      await expect(page.locator('[aria-label="Steps"] pre')).toContainText(
        reviewedValue.title,
      );
      await expect(page.locator(".wf-graph-result pre")).toContainText(
        reviewedValue.title,
      );
      await expect(
        page.getByText("No output was recorded for this step.", {
          exact: true,
        }),
      ).toHaveCount(0);
      await page.screenshot({
        path: `${evidence}/answered-${width}.png`,
        fullPage: true,
      });
      assert.deepEqual(pageErrors, []);
    })(),
  ]);
  const unrouted = await Promise.allSettled([
    page.unrouteAll({ behavior: "wait" }),
  ]);
  const cleanup = await Promise.allSettled([page.close(), ...requests]);
  const failures = [...proof, ...unrouted, ...cleanup]
    .filter((outcome) => outcome.status === "rejected")
    .map((outcome) => outcome.reason);
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "Standalone review browser proof failed",
    );
}

/**
 * Hero B in the real editor over the real host: Test workflow lists the step
 * that really calls Prints, nothing runs until the person says yes, the run's
 * recorded image previews on the canvas, and the review stops it.
 */
async function testHeroBInEditor(workflowId) {
  await reviewHarness();
  const page = await reviewBrowser.newPage({
    viewport: { width: 1440, height: 960 },
  });
  const requests = [];
  const pageErrors = [];
  page.on("pageerror", (cause) => pageErrors.push(cause.message));
  await page.route("**/test-step-rpc/*", (route) => {
    const request = route.request();
    const method = new URL(request.url()).pathname.split("/").at(-1);
    const operation = (async () => {
      const reply = await call("trellis", method, request.postDataJSON());
      await route.fulfill({ json: reply });
    })();
    requests.push(operation);
    return operation;
  });
  const proof = await Promise.allSettled([
    (async () => {
      const { expect } = await import("playwright/test");
      const target = new URL(
        "test/test-step.html",
        reviewServer.resolvedUrls.local[0],
      );
      target.searchParams.set("workflowId", workflowId);
      await page.goto(target.href);
      await page.evaluate(async () => {
        globalThis.document.documentElement.dataset.theme = "latte";
        await globalThis.document.fonts.ready;
      });
      const evidence =
        process.env.WORKFLOW_REVIEW_EVIDENCE ??
        `${root}.botanical/workflow-reviews/shots`;
      await mkdir(evidence, { recursive: true });
      await expect(
        page.getByText("Cover prompt", { exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "More", exact: true }).click();
      const testItem = page.getByRole("menuitem", {
        name: "Test workflow",
        exact: true,
      });
      await expect(testItem).toBeEnabled();
      await testItem.click();
      // Prints really writes or reaches out: the test asks before it runs it.
      const confirm = page.getByRole("alertdialog", {
        name: "Run write steps",
      });
      await expect(confirm).toContainText("Make the cover");
      await expect(confirm).toContainText("generateImage");
      assert.deepEqual(await call("prints", "received", {}), []);
      await page.screenshot({
        path: `${evidence}/test-step-confirm.png`,
        fullPage: true,
      });
      await confirm.getByRole("button", { name: "Run them for real" }).click();
      // The fake Prints answered; the run stops at the review like a live one.
      // The test polls the run; Prints and the review answer in a few seconds.
      await expect(
        page.getByRole("heading", { name: "Use this cover?" }),
      ).toBeVisible({ timeout: 30_000 });
      for (const choice of ["Use it", "Make another", "Skip this week"])
        await expect(
          page.getByRole("button", { name: choice, exact: true }),
        ).toBeVisible();
      await expect(
        page.locator('.react-flow__node[data-id="cover"] img'),
      ).toBeVisible();
      await expect(page.locator(".wf-test-line")).toContainText(
        "Testing the whole workflow",
      );
      await page.locator('.react-flow__node[data-id="cover"]').click();
      const io = page.getByRole("region", { name: "Input and output" });
      await expect(io).toContainText("A quiet moss-covered forest path");
      await expect(io).toContainText("Flux 1 Schnell");
      // Nothing triggered this: no trigger or starter is named in the test.
      const text = await page.locator(".wf-test").innerText();
      assert.doesNotMatch(text, /schedule|monday|started by|trigger/iu);
      await page.screenshot({
        path: `${evidence}/test-step-review.png`,
        fullPage: true,
      });
      const answered = page.waitForResponse((response) =>
        response.url().endsWith("/answerReview"),
      );
      await page.getByRole("button", { name: "Use it", exact: true }).click();
      assert.deepEqual(await (await answered).json(), { result: "accepted" });
      await expect(page.locator(".wf-test-line")).toContainText("done", {
        timeout: loadScaledMs(30_000),
      });
      await page.screenshot({
        path: `${evidence}/test-step-done.png`,
        fullPage: true,
      });
      assert.deepEqual(pageErrors, []);
    })(),
  ]);
  if (proof.some((outcome) => outcome.status === "rejected")) {
    // What the page showed when the proof stopped, for whoever reads the failure.
    const [shot, text] = await Promise.allSettled([
      page.screenshot({
        path: `${process.env.WORKFLOW_REVIEW_EVIDENCE ?? `${root}.botanical/workflow-reviews/shots`}/test-step-failed.png`,
        fullPage: true,
      }),
      page.locator("body").innerText(),
    ]);
    log(
      JSON.stringify({
        proof: "test-step-page",
        screenshot: shot.status,
        text: text.status === "fulfilled" ? text.value : "",
        pageErrors,
      }),
    );
  }
  const unrouted = await Promise.allSettled([
    page.unrouteAll({ behavior: "wait" }),
  ]);
  const cleanup = await Promise.allSettled([page.close(), ...requests]);
  const failures = [...proof, ...unrouted, ...cleanup]
    .filter((outcome) => outcome.status === "rejected")
    .map((outcome) => outcome.reason);
  if (failures.length !== 0)
    throw new AggregateError(failures, "Hero B test browser proof failed");
}

// Agent management is a host capability route (packages/oyster/src/host.ts):
// it requires an X-Oyster-Installation naming an installation whose OWN
// declaration includes agent.manage/agent.read/agent.send. "chat" (Grove)
// is installed below for exactly this -- see its install() call.
const capabilityAuth = { ...auth, "X-Oyster-Installation": "chat" };
/** The owner's generic Agent + Session creation, as Grove's own routes do it. */
async function createAgent(name, requestId) {
  const response = await globalThis.fetch(`${origin}/agents`, {
    method: "POST",
    headers: { ...capabilityAuth, "Content-Type": "application/json" },
    body: JSON.stringify({ name, requestId }),
  });
  // packages/oyster/src/agents.ts's POST /agents replies with a plain
  // Response.json (no status override), so 200 -- unlike session creation
  // below, which explicitly replies 201.
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text);
}
async function createAgentSession(agentId, requestId) {
  const response = await globalThis.fetch(
    `${origin}/agents/${agentId}/sessions`,
    {
      method: "POST",
      headers: { ...capabilityAuth, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId }),
    },
  );
  const text = await response.text();
  assert.equal(response.status, 201, text);
  return JSON.parse(text);
}
/** A user-set title, so the Session carries a recognizable name into the Inbox. */
async function titleAgentSession(agentId, sessionId, title) {
  const response = await globalThis.fetch(
    `${origin}/agents/${agentId}/sessions/${sessionId}/command`,
    {
      method: "POST",
      headers: { ...capabilityAuth, "Content-Type": "application/json" },
      body: JSON.stringify({ command: { type: "title", title } }),
    },
  );
  assert.equal(response.status, 204, await response.text());
}
async function readAgentSession(agentId, sessionId) {
  const response = await globalThis.fetch(
    `${origin}/agents/${agentId}/sessions/${sessionId}`,
    { headers: capabilityAuth },
  );
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text);
}
const stepFailures = [];
let allStepsAttempted = false;
let scheduleTiming;
async function step(name, body) {
  const timing =
    name === "agent-schedule-delivery"
      ? monitorEventLoopDelay({ resolution: 20 })
      : null;
  timing?.enable();
  const started = Date.now();
  try {
    await body();
    log(
      JSON.stringify({
        proof: "standalone-workflow-step",
        step: name,
        status: "passed",
      }),
    );
  } catch (cause) {
    stepFailures.push({ name, cause });
    log(
      JSON.stringify({
        proof: "standalone-workflow-step",
        step: name,
        status: "failed",
      }),
    );
  } finally {
    timing?.disable();
    if (timing) {
      scheduleTiming = {
        proof: "workflow-client-timing",
        step: name,
        elapsedMs: Date.now() - started,
        eventLoopMaxMs: timing.max / 1e6,
        load1: loadavg()[0],
      };
      log(JSON.stringify(scheduleTiming));
    }
  }
}
const status = (runId) => call("trellis", "runStatus", { runId });
const stamps = () => call("probe", "stamps", {});
// Git runs asynchronously so the Worker's piped logs keep draining.
const gitRunIn = async (env, ...args) => {
  const child = spawn("git", ["-C", `${work}/checkout`, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  child.stdout.on("data", (chunk) => {
    text += chunk;
  });
  child.stderr.on("data", (chunk) => {
    text += chunk;
  });
  const timer = globalThis.setTimeout(() => child.kill("SIGKILL"), 60_000);
  // "exit" can come before the last output has been read; "close" cannot.
  const status = await new Promise((resolve) => child.once("close", resolve));
  globalThis.clearTimeout(timer);
  return { status, text: text.replaceAll(key, "[key]") };
};
const gitRun = (...args) => gitRunIn(gitEnvironment, ...args);
const git = async (...args) => {
  const { status, text } = await gitRun(...args);
  assert.equal(status, 0, text);
};
try {
  await nativeHost.ready();
  await install(
    "probe",
    new URL("./workflow-probe/index.fixture.ts", import.meta.url),
    "WorkflowProbe",
    probeDeclaration,
  );
  // Installing is not consent: the owner approves each App's declared grants.
  await approve("probe");
  // The real built UI, so this one installation is also the Tourtois-embedded
  // App the browser proof below opens — not a second, UI-less copy.
  const workflowsUi = {
    ...(await persistBytes(
      await readFile(
        fileURLToPath(
          new URL("../../../../apps/trellis/dist/index.html", import.meta.url),
        ),
      ),
    )),
    mediaType: "text/html; charset=utf-8",
  };
  await installFirstParty("trellis", workflowsDeclaration, workflowsUi);
  await approve("trellis");
  await install(
    "other",
    new URL("../../../../apps/trellis/backend/index.ts", import.meta.url),
    "Trellis",
    workflowsDeclaration,
  );
  const catalog = await call("trellis", "catalog", {});
  const selected = catalog.apps.find((item) => item.installationId === "probe");
  assert.ok(
    selected,
    "real installed probe is visible in the Workflow catalog",
  );
  const reviewedValue = {
    title: "Lanterns after rain",
    summary:
      "A traveler crosses the lantern-lit garden. A bird lifts from the wet branches, then the traveler finds the light waiting at home.",
  };
  const reviewDefinition = {
    format: "fungi.workflow/v1",
    title: "Standalone human review",
    apps: {},
    input: {
      type: "object",
      properties: {
        proposal: {
          type: "object",
          properties: {
            title: { type: "string" },
            summary: { type: "string" },
          },
          required: ["title", "summary"],
          additionalProperties: false,
        },
      },
      required: ["proposal"],
      additionalProperties: false,
    },
    nodes: [
      {
        id: "look",
        kind: "review",
        title: "Approve this result",
        show: [{ node: "$input", port: "proposal" }],
        reviewers: "runner",
        timeout: 60_000,
      },
    ],
    edges: [],
    output: {
      reviewed: { node: "look", port: "approved" },
      choice: { node: "look", port: "choice" },
      note: { node: "look", port: "note" },
    },
  };
  for (const approved of [true, false]) {
    await step(`review-${approved ? "approve" : "reject"}`, async () => {
      const reviewDraft = await call("trellis", "saveDraft", {
        workflowId: `review-${approved ? "approve" : "reject"}-proof`,
        expectedRevision: 0,
        draft: {
          definition: {
            ...reviewDefinition,
            output: {
              ...reviewDefinition.output,
              reviewed: {
                node: "look",
                port: approved ? "approved" : "rejected",
              },
            },
          },
          layout: {},
        },
      });
      assert.equal(reviewDraft.kind, "saved");
      const reviewPublished = await publish(
        `review-${approved ? "approve" : "reject"}-proof`,
        reviewDraft.revision,
      );
      assert.equal(reviewPublished.kind, "published");
      const reviewStarted = await call("trellis", "runWorkflow", {
        workflowId: `review-${approved ? "approve" : "reject"}-proof`,
        commit: reviewPublished.commit,
        requestId: `review-owner-${approved ? "approve" : "reject"}`,
        bindings: {},
        input: { proposal: reviewedValue },
      });
      assert.equal(reviewStarted.kind, "started");
      const reviewStatus = () =>
        call("trellis", "runStatus", { runId: reviewStarted.runId });
      const waitingReview = await until(
        reviewStatus,
        (value) => {
          assert.notEqual(value.status, "errored", JSON.stringify(value));
          return (
            value.reviews.some((row) => row.status === "pending") &&
            value.events.some(
              (event) => event.nodeId === "look" && event.state === "waiting",
            )
          );
        },
        "standalone review waiting",
      );
      assert.equal(waitingReview.reviews.length, 1);
      if (process.env.OYSTER_REVIEW_VISUALS === "1") {
        await answerInRunView(
          reviewStarted.runId,
          `review-${approved ? "approve" : "reject"}-proof`,
          approved,
          reviewedValue,
        );
      } else {
        assert.deepEqual(
          await call("trellis", "answerReview", {
            runId: reviewStarted.runId,
            nodeId: "look",
            iteration: "0",
            answer: { approved },
          }),
          { result: "accepted" },
        );
      }
      const reviewCompleted = await until(
        reviewStatus,
        (value) => {
          assert.notEqual(value.status, "errored", JSON.stringify(value));
          return value.status === "complete";
        },
        `standalone review resumes on ${approved ? "approval" : "rejection"}`,
      );
      assert.deepEqual(reviewCompleted.output, {
        reviewed: reviewedValue,
        choice: approved ? "approved" : "rejected",
        note: "",
      });
      assert.equal(reviewCompleted.reviews[0].status, "delivered");
    });
  }
  await step("test-step-hero-b", async () => {
    // A stand-in for Prints' catalog; the host, the Workflow backend, the run
    // owner and (under OYSTER_REVIEW_VISUALS) the browser are all real.
    await install(
      "prints",
      new URL("./workflow-prints/index.fixture.ts", import.meta.url),
      "FakePrints",
      printsDeclaration,
    );
    await approve("prints");
    const fakePrints = (await call("trellis", "catalog", {})).apps.find(
      (item) => item.installationId === "prints",
    );
    assert.ok(fakePrints, "the fake Prints catalog is visible to Workflows");
    const coverPrompt =
      "A quiet moss-covered forest path at dawn, soft light, flat illustration";
    const heroB = {
      format: "fungi.workflow/v1",
      title: "Weekly cover image",
      apps: { prints: { appId: fakePrints.appId } },
      input: {
        type: "object",
        properties: { scheduledAt: { type: "string" } },
        required: ["scheduledAt"],
        additionalProperties: false,
      },
      triggers: [
        {
          id: "monday",
          on: "schedule",
          cron: { expression: "0 9 * * 1", timeZone: "Europe/London" },
          input: {
            scheduledAt: { from: { node: "$input", port: "scheduledAt" } },
          },
        },
      ],
      nodes: [
        {
          id: "prompt",
          kind: "transform",
          title: "Cover prompt",
          fields: { prompt: { literal: coverPrompt } },
        },
        {
          id: "cover",
          kind: "app",
          title: "Make the cover",
          app: "prints",
          method: "generateImage",
          methodDigest: fakePrints.methods.generateImage.digest,
          values: {
            model: { literal: "Flux 1 Schnell" },
            width: { literal: 1536 },
            height: { literal: 864 },
          },
        },
        {
          id: "approve",
          kind: "review",
          title: "Use this cover?",
          show: [{ node: "cover", port: "image" }],
          reviewers: "runner",
          timeout: 60_000,
          choices: [
            { id: "use", label: "Use it" },
            { id: "another", label: "Make another" },
            { id: "skip", label: "Skip this week" },
          ],
        },
      ],
      edges: [
        {
          from: { node: "prompt", port: "prompt" },
          to: { node: "cover", port: "prompt" },
        },
      ],
      output: { cover: { node: "approve", port: "use" } },
    };
    const saved = await call("trellis", "saveDraft", {
      workflowId: "hero-b",
      expectedRevision: 0,
      draft: {
        definition: heroB,
        layout: {
          $input: { x: 0, y: 0 },
          prompt: { x: 256, y: 0 },
          cover: { x: 512, y: 0 },
          approve: { x: 768, y: 0 },
        },
      },
    });
    assert.equal(saved.kind, "saved", JSON.stringify(saved));
    const test = {
      workflowId: "hero-b",
      expectedRevision: saved.revision,
      bindings: { prints: "prints" },
      input: { scheduledAt: "" },
    };
    // The step really calls Prints, so nothing runs without a yes.
    const asked = await call("trellis", "testDraft", {
      ...test,
      requestId: "hero-b-ask",
    });
    assert.equal(asked.kind, "writes_need_confirmation", JSON.stringify(asked));
    assert.deepEqual(
      asked.steps.map((item) => `${item.node}:${item.method}`),
      ["cover:generateImage"],
    );
    assert.deepEqual(await call("prints", "received", {}), []);
    assert.deepEqual(
      await call("trellis", "listRuns", { workflowId: "hero-b" }),
      [],
    );
    if (process.env.OYSTER_REVIEW_VISUALS === "1")
      await testHeroBInEditor("hero-b");
    else {
      const started = await call("trellis", "testDraft", {
        ...test,
        requestId: "hero-b-run",
        allowWrites: true,
      });
      assert.equal(started.kind, "started", JSON.stringify(started));
      await until(
        () => status(started.runId),
        (value) => value.reviews.some((row) => row.status === "pending"),
        "the test stops at the review",
      );
      assert.deepEqual(
        await call("trellis", "answerReview", {
          runId: started.runId,
          nodeId: "approve",
          iteration: "0",
          answer: { choice: "use" },
        }),
        { result: "accepted" },
      );
    }
    // Either way: one run, marked Test, never started by the schedule, and
    // the fake Prints really received the prompt exactly once.
    const runs = await call("trellis", "listRuns", { workflowId: "hero-b" });
    assert.equal(runs.length, 1, JSON.stringify(runs));
    assert.equal(runs[0].source, "test");
    assert.equal(runs[0].draftRevision, saved.revision);
    assert.equal("triggerId" in runs[0], false);
    const finished = await until(
      () => status(runs[0].runId),
      (value) => value.status === "complete",
      "the tested review answer resumes the test",
    );
    assert.deepEqual(
      finished.events
        .filter((item) => item.state === "complete")
        .map((item) => item.nodeId),
      ["prompt", "cover", "approve"],
    );
    assert.deepEqual(await call("prints", "received", {}), [
      { prompt: coverPrompt },
    ]);
  });
  await step("pending-replay-cancel-isolation-mcp", async () => {
    const definition = {
      format: "fungi.workflow/v1",
      title: "Standalone Pending proof",
      apps: { probe: { appId: "app_probe", role: "probe" } },
      input: {
        type: "object",
        properties: { wait: { type: "boolean" } },
        required: ["wait"],
        additionalProperties: false,
      },
      nodes: [
        {
          id: "poll",
          kind: "app",
          app: "probe",
          method: "poll",
          methodDigest: selected.methods.poll.digest,
          values: {
            text: { literal: "published on standalone" },
            wait: { from: { node: "$input", port: "wait" } },
          },
        },
      ],
      edges: [],
      output: {
        text: { node: "poll", port: "text" },
        calls: { node: "poll", port: "calls" },
        keys: { node: "poll", port: "keys" },
      },
    };
    const draft = await call("trellis", "saveDraft", {
      workflowId: "pending",
      expectedRevision: 0,
      draft: { definition, layout: {} },
    });
    assert.equal(draft.kind, "saved", JSON.stringify(draft));
    const request = {
      workflowId: "pending",
      version: 1,
      requestId: "success",
      bindings: { probe: "probe" },
      input: { wait: false },
    };
    assert.deepEqual(await call("trellis", "runWorkflow", request), {
      error: "not_found",
    });
    const published = await publish("pending", draft.revision);
    assert.equal(published.kind, "published", JSON.stringify(published));
    const started = await call("trellis", "runWorkflow", request);
    assert.equal(started.kind, "started", JSON.stringify(started));
    const installations = await (
      await globalThis.fetch(`${origin}/api/installations`, { headers: auth })
    ).json();
    const current = installations.find(
      (row) => row.installationId === "trellis",
    );
    assert.ok(current);
    const reapproval = await (
      await globalThis.fetch(origin + "/api/installations/trellis/grants", {
        headers: { ...auth, Accept: "application/json" },
      })
    ).json();
    const reapproved = await globalThis.fetch(
      `${origin}/api/installations/trellis/grants`,
      {
        method: "PUT",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          storeGeneration: reapproval.storeGeneration,
          authorityVersion: reapproval.permissions.authority.authorityVersion,
          artifactDigest: current.release.artifact.artifactDigest,
          declaredOperationsDigest:
            reapproval.permissions.declaredOperations.digest,
          command: {
            kind: "change-grants",
            changes: reapproval.permissions.declaredOperations.capabilities.map(
              ({ capability, operations }) => ({
                capability,
                grant: { operations, resources: "tenant-scope" },
              }),
            ),
          },
        }),
      },
    );
    assert.equal(reapproved.status, 200, await reapproved.text());
    const completed = await until(
      () => status(started.runId),
      (value) => {
        assert.notEqual(value.status, "errored", JSON.stringify(value));
        return value.status === "complete";
      },
      "completed Pending run",
    );
    assert.equal(completed.outcome, "terminal");
    assert.equal(completed.output.text, "published on standalone");
    assert.equal(completed.output.calls, 3);
    assert.equal(
      new Set(completed.output.keys).size,
      1,
      "polls reuse a stable App call key",
    );
    assert.deepEqual(
      completed.events
        .filter((event) => event.state === "running")
        .map((event) => event.poll),
      [0, 1, 2],
    );
    assert.deepEqual(
      completed.events
        .filter((event) => event.state === "waiting")
        .map((event) => event.poll),
      [0, 1],
    );
    const counts = await call("probe", "counts", {});
    assert.equal(
      (await call("trellis", "runWorkflow", request)).kind,
      "replay",
    );
    assert.deepEqual(
      await call("probe", "counts", {}),
      counts,
      "replay cannot re-execute completed App calls",
    );
    assert.deepEqual(
      await call("trellis", "cancel", { runId: started.runId }),
      {
        kind: "terminal",
      },
    );
    assert.deepEqual(
      await call("other", "runStatus", { runId: started.runId }),
      {
        error: "not_found",
      },
    );
    assert.deepEqual(await call("other", "cancel", { runId: started.runId }), {
      kind: "refused",
      reason: "denied",
    });
    const pending = await call("trellis", "runWorkflow", {
      ...request,
      requestId: "cancel",
      input: { wait: true },
    });
    assert.equal(pending.kind, "started");
    await until(
      () => status(pending.runId),
      (value) => value.events.some((event) => event.state === "waiting"),
      "Pending before cancel",
    );
    await proveWorkflowMcp(started.runId, pending.runId);
    assert.deepEqual(
      await call("trellis", "cancel", { runId: pending.runId }),
      {
        kind: "terminal",
      },
    );
    const afterCancel = await call("probe", "counts", {});
    await delay(2200);
    assert.deepEqual(
      await call("probe", "counts", {}),
      afterCancel,
      "terminated instance cannot poll again",
    );
    const cancelled = await status(pending.runId);
    assert.equal(cancelled.outcome, "cancelled");
    assert.equal(cancelled.output, null);
    assert.ok(!cancelled.events.some((event) => event.state === "complete"));
  });
  await step("code-replay", async () => {
    const names = { type: "array", items: { type: "string" }, maxItems: 50 };
    const codeDefinition = {
      format: "fungi.workflow/v1",
      title: "Standalone Code proof",
      apps: {},
      input: {
        type: "object",
        properties: { names },
        required: ["names"],
        additionalProperties: false,
      },
      nodes: [
        {
          id: "trim",
          kind: "code",
          source:
            "const names = await env.INPUT.read({}); return names.map(name => name.trim());",
          input: names,
          output: names,
          values: { value: { from: { node: "$input", port: "names" } } },
        },
      ],
      edges: [],
      output: { names: { node: "trim", port: "value" } },
    };
    const codeDraft = await call("trellis", "saveDraft", {
      workflowId: "code",
      expectedRevision: 0,
      draft: { definition: codeDefinition, layout: {} },
    });
    assert.equal(codeDraft.kind, "saved", JSON.stringify(codeDraft));
    const codePublished = await publish("code", codeDraft.revision);
    assert.equal(
      codePublished.kind,
      "published",
      JSON.stringify(codePublished),
    );
    const codeRequest = {
      workflowId: "code",
      commit: codePublished.commit,
      requestId: "code-success",
      bindings: {},
      input: { names: [" Garden ", " Moss "] },
    };
    const codeStarted = await call("trellis", "runWorkflow", codeRequest);
    assert.equal(codeStarted.kind, "started", JSON.stringify(codeStarted));
    const codeCompleted = await until(
      () => status(codeStarted.runId),
      (value) => {
        assert.notEqual(value.status, "errored", JSON.stringify(value));
        return value.status === "complete";
      },
      "published Code completion",
    );
    assert.deepEqual(codeCompleted.output, { names: ["Garden", "Moss"] });
    assert.equal(codeCompleted.outcome, "terminal");
    assert.equal(
      (await call("trellis", "runWorkflow", codeRequest)).kind,
      "replay",
    );
    assert.deepEqual(
      (await status(codeStarted.runId)).events,
      codeCompleted.events,
    );
  });
  await step("schedule-fire-drift-rearm-disarm", async () => {
    // Scheduled triggers fire from the host alarm as the arming owner, outlive a
    // new grant version, pause on a withdrawn approval and stop on disarm.
    const scheduledDraft = await call("trellis", "saveDraft", {
      workflowId: "scheduled",
      expectedRevision: 0,
      draft: {
        definition: {
          format: "fungi.workflow/v1",
          title: "Standalone schedule proof",
          apps: { probe: { appId: "app_probe", role: "probe" } },
          input: {
            type: "object",
            properties: {
              scheduledAt: { type: "string" },
              eventId: { type: "string" },
            },
            required: ["scheduledAt", "eventId"],
            additionalProperties: false,
          },
          nodes: [
            {
              id: "stamp",
              kind: "app",
              app: "probe",
              method: "stamp",
              methodDigest: selected.methods.stamp.digest,
              values: { at: { from: { node: "$input", port: "scheduledAt" } } },
            },
          ],
          edges: [],
          output: { at: { node: "stamp", port: "at" } },
          triggers: [
            {
              id: "clock",
              on: "schedule",
              cron: { expression: "*/5 * * * *", timeZone: "UTC" },
            },
          ],
        },
        layout: {},
      },
    });
    assert.equal(scheduledDraft.kind, "saved", JSON.stringify(scheduledDraft));
    const scheduledPublished = await publish(
      "scheduled",
      scheduledDraft.revision,
    );
    assert.equal(scheduledPublished.kind, "published");
    const scheduleTarget = {
      workflowId: "scheduled",
      commit: scheduledPublished.commit,
      triggerId: "clock",
      bindings: { probe: "probe" },
    };
    const triggers = async (scheduleId) =>
      (await call("trellis", "listTriggers", {})).schedules.find(
        (row) => row.scheduleId === scheduleId,
      );
    assert.deepEqual(await stamps(), []);
    const armed = await call("trellis", "arm", scheduleTarget);
    assert.equal(armed.kind, "armed", JSON.stringify(armed));
    const fired = await until(
      stamps,
      (rows) => rows.length >= 2,
      "two scheduled deliveries from the host alarm",
    );
    for (const row of fired) {
      const caller = JSON.parse(row.caller);
      assert.equal(caller.actor.kind, "member");
      assert.equal(caller.workflow.workflowId, "scheduled");
      assert.deepEqual(caller.workflow.armedBy, caller.actor);
    }
    assert.equal(new Set(fired.map((row) => row.at)).size, fired.length);
    assert.deepEqual(
      { ...(await triggers(armed.scheduleId)), nextDueAt: 0 },
      {
        scheduleId: armed.scheduleId,
        installationId: "trellis",
        workflowId: "scheduled",
        // The version it starts, and the Apps it was switched on with.
        commit: scheduleTarget.commit,
        bindings: scheduleTarget.bindings,
        triggerId: "clock",
        cron: { expression: "*/5 * * * *", timeZone: "UTC" },
        nextDueAt: 0,
        state: "active",
        lastError: null,
      },
    );
    const settled = async (label) => {
      // A run admitted just before a state change may still finish.
      await delay(5000);
      const before = (await stamps()).length;
      await delay(5000);
      assert.equal((await stamps()).length, before, label);
    };
    const library = (
      await (
        await globalThis.fetch(`${origin}/api/installations`, { headers: auth })
      ).json()
    ).find((row) => row.installationId === "trellis");
    /** The owner approves every declared capability, except those withheld. */
    const approveLibrary = async (withheld) => {
      const review = await (
        await globalThis.fetch(origin + "/api/installations/trellis/grants", {
          headers: { ...auth, Accept: "application/json" },
        })
      ).json();
      const changed = await globalThis.fetch(
        `${origin}/api/installations/trellis/grants`,
        {
          method: "PUT",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({
            storeGeneration: review.storeGeneration,
            authorityVersion: review.permissions.authority.authorityVersion,
            artifactDigest: library.release.artifact.artifactDigest,
            declaredOperationsDigest:
              review.permissions.declaredOperations.digest,
            command: {
              kind: "change-grants",
              changes: review.permissions.declaredOperations.capabilities.map(
                ({ capability, operations }) => ({
                  capability,
                  grant:
                    capability === withheld
                      ? null
                      : { operations, resources: "tenant-scope" },
                }),
              ),
            },
          }),
        },
      );
      assert.equal(changed.status, 200, await changed.text());
    };
    const fires = async (label) => {
      const before = (await stamps()).length;
      await until(stamps, (rows) => rows.length > before, label);
    };
    // A new grant version alone, as an App update makes, keeps it firing.
    await approveLibrary(null);
    await fires("the schedule outlives a new grant version");
    assert.equal((await triggers(armed.scheduleId)).state, "active");
    for (const withheld of ["workflow.arm", "git.repository"]) {
      await approveLibrary(withheld);
      await settled(`no firing once ${withheld} is withdrawn`);
      await approveLibrary(null);
      const paused = await triggers(armed.scheduleId);
      assert.equal(paused.state, "paused", withheld);
      assert.equal(
        paused.lastError,
        "Workflow, Git or Computer access was withdrawn from the member or from Workflows; restore it, then turn this trigger on again",
      );
      assert.deepEqual(await call("trellis", "arm", scheduleTarget), armed);
      await fires(`the re-armed schedule fires after ${withheld} returns`);
    }
    assert.deepEqual(
      await call("trellis", "disarm", { scheduleId: armed.scheduleId }),
      { kind: "disarmed" },
    );
    assert.equal((await triggers(armed.scheduleId)).state, "cancelled");
    await settled("a disarmed schedule never fires");
  });
  await step("bonsai-push-event", async () => {
    // A real Bonsai push on this root starts the Workflow armed on git.push.
    await installFirstParty("bonsai", bonsaiDeclaration);
    await approve("bonsai");
    await call("bonsai", "repos.create", { name: "pond" });
    const bonsaiCatalog = (await call("trellis", "catalog", {})).apps.find(
      (item) => item.installationId === "bonsai",
    );
    assert.ok(
      bonsaiCatalog?.events?.["git.push"],
      "the standalone catalog lists Bonsai's declared git.push event",
    );
    const pushedDraft = await call("trellis", "saveDraft", {
      workflowId: "pushed",
      expectedRevision: 0,
      draft: {
        definition: {
          format: "fungi.workflow/v1",
          title: "Standalone push proof",
          apps: {
            bonsai: { appId: "app_bonsai" },
            probe: { appId: "app_probe", role: "probe" },
          },
          input: {
            type: "object",
            properties: { repository: { type: "string" } },
            required: ["repository"],
            additionalProperties: false,
          },
          nodes: [
            {
              id: "stamp",
              kind: "app",
              app: "probe",
              method: "stamp",
              methodDigest: selected.methods.stamp.digest,
              values: { at: { from: { node: "$input", port: "repository" } } },
            },
          ],
          edges: [],
          output: { at: { node: "stamp", port: "at" } },
          triggers: [
            {
              id: "pushed",
              on: "event",
              app: "bonsai",
              event: "git.push",
              eventDigest: bonsaiCatalog.events["git.push"].digest,
              input: {
                repository: {
                  from: { node: "$input", port: "payload" },
                  path: "/data/repository/name",
                },
              },
            },
          ],
        },
        layout: {},
      },
    });
    assert.equal(pushedDraft.kind, "saved", JSON.stringify(pushedDraft));
    const pushedPublished = await publish("pushed", pushedDraft.revision);
    assert.equal(pushedPublished.kind, "published");
    const eventArmed = await call("trellis", "armEventTrigger", {
      workflowId: "pushed",
      commit: pushedPublished.commit,
      triggerId: "pushed",
      bindings: { bonsai: "bonsai", probe: "probe" },
    });
    assert.equal(eventArmed.kind, "armed", JSON.stringify(eventArmed));
    const pushedStamps = async () =>
      (await stamps()).filter(
        (row) => JSON.parse(row.caller).workflow.workflowId === "pushed",
      );
    assert.deepEqual(await pushedStamps(), []);
    await mkdir(`${work}/checkout`);
    await git("init", "-q", "-b", "main");
    await writeFile(`${work}/checkout/hello.txt`, "hello\n");
    await git("add", "hello.txt");
    await git(
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=owner@test.invalid",
      "commit",
      "-qm",
      "Start pond",
    );
    await git(
      "-c",
      `http.extraHeader=Authorization: Bearer ${key}`,
      "push",
      `${origin}/git/bonsai/pond.git`,
      "main",
    );
    const delivered = await until(
      pushedStamps,
      (rows) => rows.length === 1,
      "the Bonsai push starts the armed Workflow",
    );
    assert.equal(delivered[0].at, "pond");
    const pushCaller = JSON.parse(delivered[0].caller);
    assert.equal(pushCaller.actor.kind, "member");
    assert.deepEqual(pushCaller.workflow.armedBy, pushCaller.actor);
    const listedEvents = await call("trellis", "eventTriggers", {});
    assert.deepEqual(
      listedEvents.eventTriggers.map((row) => [row.workflowId, row.state]),
      [["pushed", "active"]],
    );
    assert.deepEqual(
      await call("trellis", "disarmEventTrigger", {
        eventTriggerId: eventArmed.eventTriggerId,
      }),
      { kind: "disarmed" },
    );
  });
  await step("workflow-git-native-carriage-and-close", async () => {
    // A published Git step's native commands receive a credential for its
    // declared branch only, and only while each command runs.
    const saverDraft = await call("trellis", "saveDraft", {
      workflowId: "saver",
      expectedRevision: 0,
      draft: {
        definition: {
          format: "fungi.workflow/v1",
          title: "Standalone Git step proof",
          apps: {
            probe: { appId: "app_probe", role: "probe" },
            bonsai: { appId: "app_bonsai" },
          },
          input: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          nodes: [
            {
              id: "save",
              kind: "app",
              app: "probe",
              method: "save",
              methodDigest: selected.methods.save.digest,
              values: {},
              gitAccess: {
                binding: "bonsai",
                repository: "pond",
                branches: ["refs/heads/storyboards"],
              },
            },
            {
              id: "hold",
              kind: "app",
              app: "probe",
              method: "poll",
              methodDigest: selected.methods.poll.digest,
              values: {
                text: { literal: "holding the run open" },
                wait: { from: { node: "save", port: "saved" } },
              },
            },
          ],
          edges: [],
          output: { text: { node: "hold", port: "text" } },
          triggers: [
            {
              id: "clock",
              on: "schedule",
              cron: { expression: "*/5 * * * *", timeZone: "UTC" },
            },
          ],
        },
        layout: {},
      },
    });
    assert.equal(saverDraft.kind, "saved", JSON.stringify(saverDraft));
    const saverPublished = await publish("saver", saverDraft.revision);
    assert.equal(saverPublished.kind, "published");
    // Arming a trigger on a Workflow with a Git step mints that step's pass
    // through this host's existing Workflow Git pass store (B-4/W-2): the
    // stale stub used to refuse every such arm with a misleading "You do not
    // have Git write access" denial.
    const saverArmed = await call("trellis", "arm", {
      workflowId: "saver",
      commit: saverPublished.commit,
      triggerId: "clock",
      bindings: { probe: "probe", bonsai: "bonsai" },
    });
    assert.equal(saverArmed.kind, "armed", JSON.stringify(saverArmed));
    assert.deepEqual(
      await call("trellis", "disarm", {
        scheduleId: saverArmed.scheduleId,
      }),
      { kind: "disarmed" },
    );
    const saving = await call("trellis", "runWorkflow", {
      workflowId: "saver",
      commit: saverPublished.commit,
      requestId: "save-once",
      bindings: { probe: "probe", bonsai: "bonsai" },
      input: {},
    });
    assert.equal(saving.kind, "started", JSON.stringify(saving));
    const [save] = await until(
      () => call("probe", "saves", {}),
      (rows) => rows.length === 1,
      "the Git step's native commands report their pushes",
    );
    // Each native command carried its own credential, only for its branch.
    assert.notEqual(save.outside, 0, "the credential is scoped to its branch");
    assert.equal(save.saved, 0, "the Git step pushes its granted branch");
    // Bonsai observes the accepted push through its own push lifecycle.
    const storyboards = async () =>
      (await call("bonsai", "repos.get", { repo: "pond" })).refs.find((ref) =>
        ref.name.endsWith("storyboards"),
      )?.hash;
    const savedHash = await until(
      storyboards,
      (hash) => hash !== undefined,
      "the Save step's branch lands in Bonsai",
    );
    // The step's App call has returned; its still-live child process keeps
    // its own credential and pushes again.
    await until(
      storyboards,
      (hash) => hash !== undefined && hash !== savedHash,
      "a live child pushes after its App call returned",
    );
    // The ordinary remote alone grants nothing.
    const pondRemote = new URL(
      new URL(`${tenantOrigin}/git/bonsai/pond.git`).pathname,
      origin,
    );
    const anonymous = await gitRun(
      "push",
      pondRemote.href,
      "HEAD:refs/heads/storyboards",
    );
    assert.notEqual(anonymous.status, 0, "the remote alone grants nothing");
    assert.deepEqual(await call("trellis", "cancel", { runId: saving.runId }), {
      kind: "cancelled",
    });
    // No credential reached probe storage, host Git output or the Worker log.
    const credential = /wgp\.[^.\s]+\.[0-9a-f]{64}/u;
    for (const [where, text] of [
      ["probe storage", JSON.stringify(await call("probe", "saves", {}))],
      ["git output", anonymous.text],
      ["Worker log", nativeHost.output()],
    ])
      assert.doesNotMatch(text, credential, `credential leaked into ${where}`);
    if (runtime === "workerd")
      assert.ok(
        nativeHost
          .output()
          .includes("CPU limits are not enforced in local dev"),
      );
  });
  // ---- Browser-driven UI proof: the real "trellis" installation, opened
  // ---- as a Tourtois-embedded App (not the vite standalone-review harness
  // ---- above). Templates -> Publish, Triggers arm on a real Bonsai Change,
  // ---- Runs badges/Started-by, Fork-as-draft, and Agent delivery.
  const templateWorkflowId = "bonsai-checks-1";
  await install(
    "shed",
    new URL("../../../../apps/shed/backend/index.ts", import.meta.url),
    "Shed",
    shedDeclaration,
  );
  // Agent management is a host capability route gated on the calling
  // installation's OWN declared capabilities (packages/oyster/src/apps/
  // gate.ts's "capability-route" admission); "chat" (Grove) is the real App
  // that declares agent.manage, so it is the real installation to call it
  // through, not a fixture -- the demo Team runs with Grove installed too.
  await install(
    "chat",
    new URL("../../../../apps/grove/backend/index.ts", import.meta.url),
    "Grove",
    chatDeclaration,
  );
  const agent = await createAgent("Report chat", "ui-report-agent");
  const session = await createAgentSession(agent.agentId, "ui-report-session");
  await titleAgentSession(
    agent.agentId,
    session.sessionId,
    "Workflow report chat",
  );
  const delivery = { agentId: agent.agentId, sessionId: session.sessionId };
  const followUpReaches = (runId) =>
    until(
      () => readAgentSession(agent.agentId, session.sessionId),
      (read) => JSON.stringify(read).includes(`run ${runId})`),
      `the run ${runId}'s follow-up reaches the report chat`,
    );
  await step("ui-report-publication", async () => {
    // A tiny, App-free workflow so the UI's Fork/Run/Agent-delivery path is
    // provable with no Bonsai or Shed execution in the loop.
    const uiReportDraft = await call("trellis", "saveDraft", {
      workflowId: "ui-report",
      expectedRevision: 0,
      draft: {
        definition: {
          format: "fungi.workflow/v1",
          title: "UI report proof",
          apps: {},
          input: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          nodes: [
            {
              id: "stamp",
              kind: "code",
              input: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
              output: {
                type: "object",
                properties: { ok: { type: "boolean" } },
                required: ["ok"],
                additionalProperties: false,
              },
              source: "return { ok: true };",
              values: {},
            },
          ],
          edges: [],
          output: { ok: { node: "stamp", port: "ok" } },
        },
        layout: {},
      },
    });
    assert.equal(uiReportDraft.kind, "saved", JSON.stringify(uiReportDraft));
    const uiReportPublished = await publish(
      "ui-report",
      uiReportDraft.revision,
    );
    assert.equal(uiReportPublished.kind, "published");
  });
  let scheduleRun;
  await step("agent-schedule-delivery", async () => {
    // A second, App-free workflow proves the schedule leg of Agent delivery
    // without depending on the Change/Shed path below.
    const uiScheduleDraft = await call("trellis", "saveDraft", {
      workflowId: "ui-schedule-report",
      expectedRevision: 0,
      draft: {
        definition: {
          format: "fungi.workflow/v1",
          title: "UI schedule report proof",
          apps: {},
          input: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          nodes: [
            {
              id: "stamp",
              kind: "code",
              input: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
              output: {
                type: "object",
                properties: { ok: { type: "boolean" } },
                required: ["ok"],
                additionalProperties: false,
              },
              source: "return { ok: true };",
              values: {},
            },
          ],
          edges: [],
          output: { ok: { node: "stamp", port: "ok" } },
          triggers: [
            {
              id: "clock",
              on: "schedule",
              cron: { expression: "*/5 * * * *", timeZone: "UTC" },
              // Without an explicit (even empty) input mapping, a schedule
              // trigger's run input defaults to {scheduledAt, eventId}
              // (packages/braid/src/triggers.ts), which this workflow's
              // strict empty input schema refuses on every real fire.
              input: {},
            },
          ],
        },
        layout: {},
      },
    });
    assert.equal(
      uiScheduleDraft.kind,
      "saved",
      JSON.stringify(uiScheduleDraft),
    );
    const uiSchedulePublished = await publish(
      "ui-schedule-report",
      uiScheduleDraft.revision,
    );
    assert.equal(uiSchedulePublished.kind, "published");
    const uiScheduleArmed = await call("trellis", "arm", {
      workflowId: "ui-schedule-report",
      commit: uiSchedulePublished.commit,
      triggerId: "clock",
      bindings: {},
      delivery,
    });
    assert.equal(
      uiScheduleArmed.kind,
      "armed",
      JSON.stringify(uiScheduleArmed),
    );
    try {
      scheduleRun = await until(
        () => call("trellis", "listRuns", { workflowId: "ui-schedule-report" }),
        (rows) => rows.length > 0,
        "the armed schedule starts ui-schedule-report",
      ).then((rows) => rows[0]);
    } catch (cause) {
      // A paused/refused schedule (e.g. its trigger input mapping disagrees
      // with the workflow's declared input) never shows up as a run; surface
      // its live state so a real failure here is diagnosable, not a bare
      // "stayed empty" timeout.
      const live = await call("trellis", "listTriggers", {});
      throw new Error(
        `ui-schedule-report never fired; live schedule state: ${JSON.stringify(live)}`,
        { cause },
      );
    }
    assert.equal(scheduleRun.source, "schedule");
    // ui-schedule-report is App-free: no Shed, no network step. A failure to
    // finish and report is a real regression, never a flaky external leg.
    let scheduleFailure;
    try {
      const scheduleStatus = await until(
        () => call("trellis", "runStatus", { runId: scheduleRun.runId }),
        (status) => status.outcome !== "active",
        "the scheduled run reaches a terminal outcome",
      );
      assert.equal(
        scheduleStatus.outcome,
        "terminal",
        JSON.stringify(scheduleStatus),
      );
      assert.deepEqual(scheduleStatus.output, { ok: true });
      await followUpReaches(scheduleRun.runId);
    } catch (cause) {
      // Record it for the finally's cleanup below, then rethrow immediately:
      // the finally still runs before this propagates, and this is itself the
      // real failure (never a silently swallowed one).
      scheduleFailure = cause;
      throw cause;
    } finally {
      // Ordinary cleanup: disarm regardless of the outcome above, but never let
      // a cleanup problem hide a real failure already captured from the try.
      await call("trellis", "disarm", {
        scheduleId: uiScheduleArmed.scheduleId,
      }).then(
        (result) => {
          if (scheduleFailure === undefined)
            assert.deepEqual(result, { kind: "disarmed" });
        },
        (cause) => {
          if (scheduleFailure === undefined) scheduleFailure = cause;
          else log(`Schedule disarm cleanup also failed: ${cause.message}`);
        },
      );
    }
    if (scheduleFailure !== undefined) throw scheduleFailure;
  });
  await step("trusted-home-release-and-consent", async () => {
    // Without a real "tourtois" home installation, "/" falls back to the bare
    // Oyster installation list (no Open Apps, no real App frame) -- the real
    // Tourtois shell UI is itself a packaged release, not a lightweight
    // esbuild bundle, so install it the same way tourtois-home.browser.mjs
    // does: a real packRelease from its own committed package manifest.
    const tourtoisRelease = await starterRelease({
      repository,
      installationId: "tourtois",
      revision: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repository,
        encoding: "utf8",
      }).trim(),
    });
    const tourtoisInstalled = await installRelease({
      url: origin,
      key,
      installationId: "tourtois",
      directory: tourtoisRelease,
    });
    assert.equal(tourtoisInstalled.status, 201, await tourtoisInstalled.text());
    const homeConfiguration = async () => {
      const response = await globalThis.fetch(`${origin}/apps/tourtois/`, {
        headers: { ...auth, Accept: "application/json" },
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    // The operator's fresh owner-direct home install receives its declared
    // Shell grant (the built-in standalone Shell approval in the Tourtois ADR).
    const approvedHome = await homeConfiguration();
    assert.equal(
      approvedHome.workbench,
      true,
      "the fresh home install carries the built-in Shell grant",
    );
    assert.ok(
      approvedHome.shellModuleUrl,
      "the real home Release supplies its shell module",
    );
  });
  if (!reviewBrowser) {
    const { chromium } = await import("playwright");
    reviewBrowser = await launchIsolatedChromium(chromium, portsOf(origin));
  }
  const { expect: playwrightExpect } = await import("playwright/test");
  // Waits are wall time on a shared host: raise the 5 s default to 15 s and stretch each
  // explicit limit below with host load.
  const expectUi = playwrightExpect.configure({
    timeout: loadScaledMs(15_000),
  });
  const uiPage = await reviewBrowser.newPage({
    viewport: { width: 390, height: 844 },
  });
  const uiPageErrors = [];
  uiPage.on("pageerror", (cause) => uiPageErrors.push(cause.message));
  const workflowsPane = uiPage.locator(
    '.tourtois-app-pane[aria-label="Trellis"]',
  );
  const workflowsFrame = workflowsPane.frameLocator(
    ".tourtois-pane-body iframe",
  );
  // Publication is a durable job the editor observes (a status read every
  // second, then a paused "Publication is still running" note). Wait for that
  // outcome, not for a wall-clock guess a loaded host overruns.
  // On a phone the host header keeps the first primary command as a button
  // and moves the rest, such as Publish beside Publish & run, into its menu.
  const paneCommand = async (name) => {
    const button = workflowsPane.getByRole("button", { name, exact: true });
    if (await button.isVisible()) {
      await button.click();
      return;
    }
    await workflowsPane
      .getByRole("button", { name: "More for Trellis", exact: true })
      .click();
    await uiPage.getByRole("menuitem", { name, exact: true }).click();
  };
  // An editable draft offers Publish, or Publish & run beside a run panel.
  const publishOffered = () =>
    workflowsPane.getByRole("button", { name: /^Publish/u }).first();
  const publishAndAwaitRun = async () => {
    await paneCommand("Publish");
    const run = workflowsPane.getByRole("button", {
      name: "Run",
      exact: true,
      disabled: false,
    });
    const stopped = workflowsFrame.locator(
      '.wf-bar-note[role="alert"], .wf-bar-note[role="status"]',
    );
    // A frame locator cannot join a page locator, so poll both.
    await expectUi
      .poll(async () => (await run.count()) + (await stopped.count()) > 0, {
        message: "publication finished",
        timeout: 0,
      })
      .toBe(true);
    await expectUi(run, "publication enabled Run").toHaveCount(1);
  };
  // Trellis publishes navigation into its host header; content stays framed.
  // Its root views (Workflows, Runs) are host header views. A workflow opens
  // on its canvas: Start owns the triggers, and Runs is a workflow command.
  const views = workflowsPane.locator(".caps-window-views");
  const chooseScope = async (name) => {
    // A deeper place has no views, and a phone's crumbs do not always reach
    // the root: go Back until the root's views return.
    const crumbs = workflowsPane.locator("[data-caps-window-crumb]");
    const place = async () =>
      (await views.isVisible())
        ? "root"
        : (await crumbs.allInnerTexts()).join("/");
    await expectUi(views.or(crumbs).first()).toBeVisible();
    while (!(await views.isVisible())) {
      const from = await place();
      await workflowsPane
        .getByRole("button", { name: "Back in Trellis", exact: true })
        .click();
      await expectUi.poll(place).not.toBe(from);
    }
    // The header swaps tabs for a menu once it has measured itself, so click
    // whichever is there and then see which it was.
    const tab = views.getByRole("tab", { name, exact: true });
    await tab.or(views.getByRole("button", { name: /^View: /u })).click();
    const option = uiPage.getByRole("menuitemradio", { name, exact: true });
    await expectUi(
      views.getByRole("tab", { name, exact: true, selected: true }).or(option),
    ).toBeVisible();
    if (await option.isVisible()) await option.click();
  };
  // On a phone a workflow's own commands sit on its canvas, not in the header.
  const openRuns = () =>
    workflowsFrame
      .locator(".wf-editor-host:not([hidden])")
      .getByRole("button", { name: "Runs", exact: true })
      .click();
  const openStart = async () => {
    const editor = workflowsFrame.locator(".wf-editor-host:not([hidden])");
    await editor
      .getByRole("button", { name: "Fit to screen", exact: true })
      .click();
    await editor.locator('.react-flow__node[data-id="$input"]').click();
  };
  const chooseWorkflow = async (workflowId) => {
    await chooseScope("Workflows");
    await workflowsFrame
      .locator(`[data-workflow-id="${workflowId}"] button.wf-home-name`)
      .click();
  };
  const expectPublishedV1 = async () => {
    await paneCommand("Version history…");
    const history = workflowsFrame.getByRole("dialog", {
      name: "Version history",
      exact: true,
    });
    await expectUi(history.getByRole("button", { name: /^v1 / })).toBeVisible();
    await history.press("Escape");
    await expectUi(history).toHaveCount(0);
  };
  try {
    await step("shell-open-trellis", async () => {
      await uiPage.goto(`${origin}/login`);
      await uiPage.getByLabel("Owner key").fill(key);
      await uiPage
        .getByRole("button", { name: "Sign in", exact: true })
        .click();
      await uiPage.goto(origin);
      try {
        const openApps = uiPage.getByRole("button", {
          name: "Apps",
          exact: true,
        });
        // The "other" installation is also named "Trellis" (no UI, so it
        // renders as an unavailable, opacity-55 grid item); pick the real one.
        if (await openApps.isVisible()) {
          await openApps.click();
          await uiPage
            .getByRole("group", { name: "Apps", exact: true })
            .locator(
              'button.caps-app-grid-item:not(.opacity-55)[aria-label="Trellis"]',
            )
            .click();
        } else {
          await uiPage
            .locator(".tourtois-gill-body")
            .locator(
              'button.caps-app-grid-item:not(.opacity-55)[aria-label="Trellis"]',
            )
            .click();
        }
      } catch (cause) {
        const evidence =
          process.env.WORKFLOW_UI_EVIDENCE ??
          `${root}.botanical/workflow-ui-shots`;
        await mkdir(evidence, { recursive: true });
        await uiPage.screenshot({
          path: `${evidence}/open-app-failure.png`,
          fullPage: true,
        });
        await writeFile(
          `${evidence}/open-app-failure.html`,
          await uiPage.content(),
        );
        throw cause;
      }
      // Trellis opens on its Workflows table; the runs are one scope away.
      await expectUi(workflowsFrame.locator("main.wf-home")).toBeVisible({
        timeout: loadScaledMs(30_000),
      });
      // The page outline that stands while the list loads is a "wf-home" too;
      // the header has its views only once the list is there.
      await expectUi(views).toBeVisible({ timeout: loadScaledMs(30_000) });
      const scope = workflowsPane.locator('[data-caps-window-crumb="scope"]');
      await expectUi(scope).toHaveCount(0);
      await chooseScope("Runs");
      await expectUi(workflowsFrame.locator("main.wf-runs")).toBeVisible();
      // A root view is named by the header views, not by a path crumb.
      await expectUi(scope).toHaveCount(0);
      await expectUi(
        workflowsFrame.locator("main.wf-runs [data-run-id]").first(),
      ).toBeVisible();
    });
    await step("ui-template-publish-change-checks-event-run", async () => {
      // New workflow -> Bonsai checks -> Use template -> Publish version 1.
      await paneCommand("New workflow");
      // The template's card is the button that uses it, named by its title.
      await workflowsFrame
        .getByRole("button", { name: "Bonsai checks", exact: true })
        .click();
      try {
        await expectUi(publishOffered()).toBeVisible({
          timeout: loadScaledMs(15_000),
        });
      } catch (cause) {
        const evidence =
          process.env.WORKFLOW_UI_EVIDENCE ??
          `${root}.botanical/workflow-ui-shots`;
        await mkdir(evidence, { recursive: true });
        await uiPage.screenshot({
          path: `${evidence}/use-template-failure.png`,
          fullPage: true,
        });
        await writeFile(
          `${evidence}/use-template-failure.html`,
          await workflowsFrame.locator("body").innerHTML(),
        );
        throw cause;
      }
      await publishAndAwaitRun();
      await expectPublishedV1();
      // Triggers: report to the real chat, then arm on the Change event.
      await openStart();
      await expectUi(
        workflowsFrame.locator('[data-trigger-id="opened"]'),
      ).toBeVisible({ timeout: loadScaledMs(15_000) });
      await workflowsFrame
        .getByLabel("Report to chat")
        // The editor stays mounted, hidden, beside the other tools.
        .filter({ visible: true })
        .selectOption({ label: "Workflow report chat" });
      // One On switch arms every published trigger of the workflow.
      await workflowsFrame.getByRole("switch", { name: "Workflow on" }).click();
      await expectUi(
        workflowsFrame
          .locator('[data-trigger-id="opened"]')
          .getByText("On", { exact: true }),
      ).toBeVisible({ timeout: loadScaledMs(15_000) });
      // A real Bonsai Change (fork + push + open), never a bare push: the
      // template's own triggers fire on Change lifecycle events, not git.push.
      await call("bonsai", "repos.create", { name: "checks" });
      const pushAsOwner = (from, remoteRef) =>
        git(
          "-c",
          `http.extraHeader=Authorization: Bearer ${key}`,
          "push",
          `${origin}/git/bonsai/checks.git`,
          `${from}:refs/heads/${remoteRef}`,
        );
      await pushAsOwner("HEAD", "main");
      await git("checkout", "-qb", "ui-checks-feature");
      await writeFile(
        `${work}/checkout/package.json`,
        JSON.stringify({
          name: "checks",
          version: "1.0.0",
          private: true,
          scripts: { test: 'node -e "process.exit(0)"' },
        }),
      );
      await git("add", "package.json");
      await git(
        "-c",
        "user.name=Owner",
        "-c",
        "user.email=owner@test.invalid",
        "commit",
        "-qm",
        "Add a fast-passing test",
      );
      const featureHead = (await gitRun("rev-parse", "HEAD")).text.trim();
      await pushAsOwner("HEAD", "ui-checks-feature");
      // Bonsai observes the accepted push through its own push lifecycle (the
      // same reason the earlier "pond" push waits before acting on it); open
      // the Change only once the branch is visible, not on a bare race.
      await until(
        () => call("bonsai", "repos.get", { repo: "checks" }),
        (repoDetail) =>
          repoDetail.refs?.some(
            (ref) =>
              ref.name === "refs/heads/ui-checks-feature" &&
              ref.hash === featureHead,
          ),
        "the feature branch push lands in Bonsai",
      );
      const changeOpened = await call("bonsai", "changes.open", {
        repo: "checks",
        sourceRef: "ui-checks-feature",
        targetRef: "main",
        title: "Checks proof",
      });
      assert.ok(!("error" in changeOpened), JSON.stringify(changeOpened));
      const eventRuns = await until(
        () => call("trellis", "listRuns", { workflowId: templateWorkflowId }),
        (rows) => rows.some((row) => row.source === "event"),
        "the armed Bonsai Change trigger starts the checks workflow",
      );
      const eventRun = eventRuns.find((row) => row.source === "event");
      assert.equal(eventRun.triggerId, "opened");
      await until(
        () => call("trellis", "runStatus", { runId: eventRun.runId }),
        (status) => JSON.stringify(status.events).includes(featureHead),
        "the Change event's head reaches the checks workflow's change node",
      );
      // The real checks journey runs through Shed; assert its real outcome
      // against the real producer. The template's declared output is
      // reported.value, i.e. checks.report's own OUTPUT -- {kind: "recorded" |
      // "moved" | "settled" | "refused"} (apps/bonsai/shared/contract.ts's
      // checkReportResult) -- never a "passed"/"failed" status; that status is
      // the Check's own persisted field, read back through Bonsai's existing
      // changes.get, not invented from the run's output.
      const eventStatus = await until(
        () => call("trellis", "runStatus", { runId: eventRun.runId }),
        (status) => status.outcome !== "active",
        "the checks run reaches a terminal outcome",
      );
      assert.equal(
        eventStatus.outcome,
        "terminal",
        JSON.stringify(eventStatus),
      );
      assert.equal(eventStatus.error, null, JSON.stringify(eventStatus));
      assert.equal(
        eventStatus.output?.report?.kind,
        "recorded",
        JSON.stringify(eventStatus),
      );
      const checksDetail = await call("bonsai", "changes.get", {
        repo: "checks",
        number: changeOpened.number,
      });
      const tests = checksDetail.review?.checks?.find(
        (item) => item.head === featureHead && item.name === "tests",
      );
      assert.ok(tests, JSON.stringify(checksDetail));
      // The pushed repo's test script exits 0, so the real Check settles passed.
      assert.equal(tests.status, "passed", JSON.stringify(tests));
      await followUpReaches(eventRun.runId);
      // Select this workflow's Runs through the host's Scope and Tool.
      await chooseWorkflow(templateWorkflowId);
      await openRuns();
      const eventRow = workflowsFrame
        .locator(`[data-run-id="${eventRun.runId}"]`)
        .first();
      // The runs table names what started each run in its last column.
      await expectUi(eventRow.locator("td").last()).toHaveText("Event", {
        timeout: loadScaledMs(15_000),
      });
      await eventRow.getByRole("button").click();
      await expectUi(
        workflowsFrame.locator(`.wf-run-view[data-run-id="${eventRun.runId}"]`),
      ).toContainText("Started by change.opened");
    });
    await step("ui-schedule-run", async () => {
      assert.ok(scheduleRun, "the scheduled delivery step produced a real run");
      // Independent of whichever scope the preceding event journey reached.
      await chooseWorkflow("ui-schedule-report");
      await openRuns();
      const scheduleRow = workflowsFrame
        .locator(`[data-run-id="${scheduleRun.runId}"]`)
        .first();
      // The runs table names what started each run in its last column.
      await expectUi(scheduleRow.locator("td").last()).toHaveText("Schedule", {
        timeout: loadScaledMs(15_000),
      });
      await scheduleRow.getByRole("button").click();
      await expectUi(
        workflowsFrame.locator(
          `.wf-run-view[data-run-id="${scheduleRun.runId}"]`,
        ),
      ).toContainText("Started by schedule");
    });
    await step("ui-fork-publish-manual-run-delivery", async () => {
      // Fork as draft from the host menu, then run with Agent delivery.
      await chooseWorkflow("ui-report");
      await paneCommand("Fork");
      await expectUi(
        workflowsFrame.getByText("Fork a published workflow"),
      ).toBeVisible({ timeout: loadScaledMs(15_000) });
      await workflowsFrame.getByLabel("New workflow ID").fill("ui-report-fork");
      await workflowsFrame
        .getByRole("button", { name: "Fork as draft", exact: true })
        .click();
      await workflowsFrame
        .getByRole("button", { name: "Open draft", exact: true })
        .click();
      await expectUi(publishOffered()).toBeVisible({
        timeout: loadScaledMs(15_000),
      });
      await publishAndAwaitRun();
      await expectPublishedV1();
      await workflowsPane
        .getByRole("button", { name: "Run", exact: true })
        .click();
      await workflowsFrame
        .getByLabel("Report to chat")
        // The editor stays mounted, hidden, beside the other tools.
        .filter({ visible: true })
        .selectOption({ label: "Workflow report chat" });
      await workflowsFrame
        .getByRole("button", { name: "Run v1", exact: true })
        .click();
      // Running v1 opens the workflow's Runs with the real run selected.
      await expectUi(workflowsFrame.locator("main.wf-runs")).toBeVisible({
        timeout: loadScaledMs(15_000),
      });
      await expectUi(workflowsFrame.locator(".wf-run-view")).toBeVisible();
      const manualRunId = await workflowsFrame
        .locator(".wf-run-view")
        .getAttribute("data-run-id");
      assert.ok(manualRunId, "the manual run auto-selects in Runs");
      const manualRuns = await call("trellis", "listRuns", {
        workflowId: "ui-report-fork",
      });
      assert.equal(
        manualRuns.find((run) => run.runId === manualRunId)?.source,
        "manual",
        "the selected run has a real manual source",
      );
      await expectUi(
        workflowsFrame.locator(`.wf-run-view[data-run-id="${manualRunId}"]`),
      ).toContainText("Started by You");
      const manualStatus = await until(
        () => call("trellis", "runStatus", { runId: manualRunId }),
        (status) => status.outcome !== "active",
        "the manual run reaches a terminal outcome",
      );
      // ui-report-fork is App-free too: the delivery-arrival proof stays
      // separate from execution success, so assert the run actually succeeded.
      assert.equal(
        manualStatus.outcome,
        "terminal",
        JSON.stringify(manualStatus),
      );
      assert.deepEqual(manualStatus.output, { ok: true });
      await followUpReaches(manualRunId);
    });
    const evidence =
      process.env.WORKFLOW_UI_EVIDENCE ?? `${root}.botanical/workflow-ui-shots`;
    await mkdir(evidence, { recursive: true });
    await uiPage.screenshot({
      path: `${evidence}/workflows-runs.png`,
      fullPage: true,
    });
    await step("browser-page-errors", async () => {
      assert.deepEqual(uiPageErrors, []);
    });
  } finally {
    await uiPage.close();
  }

  allStepsAttempted = true;
  if (stepFailures.length > 0)
    throw new AggregateError(
      stepFailures.map(({ cause }) => cause),
      `Standalone Workflow steps failed: ${stepFailures.map(({ name }) => name).join(", ")}`,
    );
  log(
    `Browser UI proof on ${runtime}: New workflow -> Publish, real Bonsai Change arm/fire, Runs badges + Started by, Fork-as-draft + Run, Agent delivery follow-ups for manual/schedule/event all confirmed`,
  );
  log(
    `PASS standalone ${runtime}: real publish/run/review approve+reject/Pending/replay/cancel, Code, scheduled alarm firing with withdrawn approval/re-arm/disarm, Bonsai push event trigger, Workflow Git pass for a branch-scoped Save step, and installation isolation`,
  );
} catch (cause) {
  log(
    JSON.stringify({
      proof: "standalone-workflow-failure-summary",
      failedSteps: [
        ...stepFailures.map(({ name }) => name),
        ...(!allStepsAttempted ? ["shared-fixture"] : []),
      ],
      allStepsAttempted,
    }),
  );
  // One log per failed run: a rerun must not overwrite the Worker's request
  // timings and console output from the failure being diagnosed.
  const failedAt = new Date().toISOString().replaceAll(":", "-");
  const diagnostic = `${root}.botanical/workflow-reviews/native-${runtime}-${failedAt}.log`;
  await nativeHost.recordFailure({
    diagnostic,
    description: "Native Workflow proof failed",
  });
  if (scheduleTiming)
    await appendFile(diagnostic, `\n${JSON.stringify(scheduleTiming)}\n`);
  throw cause;
} finally {
  if (reviewBrowser) await reviewBrowser.close();
  if (reviewServer) await reviewServer.close();
  await nativeHost.close();
}
