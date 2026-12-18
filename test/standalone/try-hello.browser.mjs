// The first-run promise of `oyster try`: sign in, click Hello on the Tourtois
// desktop, and the App's page is visible. Then the stranger's next step,
// `oyster install-apps` against that local Oyster, refuses once in plain words
// (its local Computer has no hosted App build backend) instead of seven raw HTTP 500s. Runs the
// real CLI from an installed
// package (a packed tarball of this checkout, or the published spec), with a
// fresh HOME and project, on a free loopback port.
//
//   OYSTER_TRY_PACKAGE=<tarball or npm spec> [OYSTER_TRY_SHOT=<png>] \
//     pnpm run proof:try-hello
import { signalProcessGroup } from "../../../../tooling/proof-runner/process-group.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright/test";

const spec = process.env.OYSTER_TRY_PACKAGE;
assert.ok(spec, "Set OYSTER_TRY_PACKAGE to a tarball path or npm spec");
const shot = process.env.OYSTER_TRY_SHOT;

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => {
        resolve(port);
      });
    });
  });

const work = await mkdtemp(join(tmpdir(), "oyster-try-hello-"));
const port = await freePort();
const project = join(work, "project");
// Timestamp the CLI's actual progress boundaries. Keep only fixed labels:
// output may contain a one-time sign-in link.
const phases = new Map([
  ["banner", "your own Apps, running on this machine"],
  ["serverStart", "Starting Oyster"],
  ["serverReady", "Starting Oyster · done in"],
  ["helloStart", "Installing Hello"],
  ["helloUpload", "Installing Hello · uploading and installing"],
  ["helloReady", "Installing Hello · done in"],
  ["desktopStart", "Installing Tourtois"],
  ["desktopBuild", "Installing Tourtois · building Tourtois"],
  ["desktopUpload", "Installing Tourtois · uploading and installing"],
  ["desktopReady", "Installing Tourtois · done in"],
  ["computerStart", "Starting the local Computer"],
  ["waiting", "Starting the local Computer · waiting for Hello and Tourtois"],
  [
    "attaching",
    "Starting the local Computer · attaching to the installed Apps",
  ],
  ["online", "Starting the local Computer · done in"],
  ["running", "Oyster is running"],
]);
const marks = new Map();
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const started = performance.now();
const mark = (name) => {
  if (!marks.has(name))
    marks.set(name, Math.round(performance.now() - started));
};
const ready = Promise.withResolvers();
const child = spawn(
  "npx",
  [
    "-y",
    "--package",
    spec,
    "oyster",
    "try",
    project,
    "--port",
    String(port),
    "--no-open",
    "--package",
    spec,
  ],
  {
    cwd: work,
    detached: true,
    env: { ...process.env, HOME: join(work, "home"), CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
for (const input of [child.stdout, child.stderr])
  createInterface({ input }).on("line", (line) => {
    for (const [name, text] of phases) if (line.includes(text)) mark(name);
    if (marks.has("running")) ready.resolve();
  });
child.once("exit", () =>
  ready.reject(new Error("oyster try exited before readiness")),
);
child.once("error", ready.reject);
// A group that already exited is the goal, not a failure.
const stopGroup = (signal) => {
  try {
    signalProcessGroup(child.pid, signal);
  } catch (cause) {
    if (cause?.code !== "ESRCH") throw cause;
  }
};
const timeout = setTimeout(
  () => ready.reject(new Error("oyster try never started")),
  600_000,
);
try {
  await ready.promise;
  clearTimeout(timeout);
  const origin = `http://127.0.0.1:${String(port)}`;
  const key = (await readFile(join(project, ".oyster-owner"), "utf8")).trim();
  const signedIn = await page.context().request.post(`${origin}/login`, {
    form: { key },
    maxRedirects: 0,
  });
  assert.equal(signedIn.status(), 303, "the owner key signs in");
  await page.goto(`${origin}/apps/tourtois/`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "Apps", exact: true }).waitFor();
  mark("apps");
  for (const name of phases.keys())
    assert.ok(marks.has(name), `Missing trial phase: ${name}`);
  process.stdout.write(
    JSON.stringify({
      elapsedMs: Object.fromEntries(marks),
      attachmentWaitMs: marks.get("attaching") - marks.get("waiting"),
      bannerToRunningMs: marks.get("running") - marks.get("banner"),
    }) + "\n",
  );
  await page
    .getByText("Hello", { exact: true })
    .locator("visible=true")
    .first()
    .click();
  // The App's page sits in nested sandboxed frames; any frame may show it.
  const shown = async () => {
    for (const frame of page.frames())
      if (
        await frame
          .getByRole("heading", { name: "Hello from my first Oyster App" })
          .isVisible()
      )
        return true;
    return false;
  };
  const until = Date.now() + 20_000;
  while (!(await shown())) {
    if (Date.now() > until) {
      if (shot) await page.screenshot({ path: shot });
      throw new Error("Hello never became visible");
    }
    await delay(250);
  }
  assert.equal(
    await page.getByText("didn't respond in time").count(),
    0,
    "the window shows no open error",
  );
  if (shot) await page.screenshot({ path: shot });
  const installApps = spawnSync(
    "npx",
    ["-y", "--package", spec, "oyster", "install-apps"],
    {
      cwd: work,
      env: {
        ...process.env,
        HOME: join(work, "home"),
        CI: "1",
        OYSTER_URL: origin,
        OYSTER_OWNER_KEY: key,
      },
      encoding: "utf8",
      timeout: 300_000,
    },
  );
  const said = `${installApps.stdout}${installApps.stderr}`;
  assert.equal(installApps.status, 1, "install-apps must refuse");
  assert.ok(
    /no hosted App build backend/u.test(said),
    "install-apps names the missing hosted build backend",
  );
  assert.ok(
    !/\b500\b|Internal Server Error/u.test(said),
    "install-apps reports a domain refusal",
  );
} finally {
  clearTimeout(timeout);
  await browser.close();
  stopGroup("SIGTERM");
  await delay(3000);
  stopGroup("SIGKILL");
  await rm(work, { recursive: true, force: true });
}
