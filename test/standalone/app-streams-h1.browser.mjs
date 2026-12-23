// Real standalone Oyster over plain HTTP (HTTP/1.1, as `oyster try` serves it),
// the installed Tourtois desktop and every starter App open at once, with a
// conversation open in Grove. A browser opens at most
// six connections per host on HTTP/1.1, and each open conversation keeps an
// inbox, a session and an Agent browser stream: before they were multiplexed, a
// plain request hung once Prints opened. The long-lived streams of a busy
// desktop must leave room for ordinary requests.
import assert from "node:assert/strict";
import { error, log } from "node:console";
import { readFile, writeFile } from "node:fs/promises";
import { URL, fileURLToPath } from "node:url";
import { chromium } from "playwright/test";
import { installRelease } from "@fungi.computer/oyster/pack";
import { standaloneAppSet } from "@fungi.computer/oyster/starter-apps";
import { grantDeclaredAppCapabilities } from "./owner-grants.fixture.mjs";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import {
  nativeAppClient,
  nativeWorkflowRoot,
} from "./workflow-native.fixture.mjs";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const host = await nativeWorkflowRoot({
  root,
  prefix: "app-streams-h1-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "app-streams-h1-app-artifacts",
  computer: null,
  ai: true,
});
let browser;
try {
  await host.ready();
  const revision = headRevision(repository);
  for (const app of standaloneAppSet) {
    const directory = await starterRelease({
      repository,
      installationId: app.installationId,
      revision,
    });
    const installed = await installRelease({
      url: host.origin,
      key: host.key,
      installationId: app.installationId,
      directory,
    });
    assert.equal(installed.status, 201, await installed.text());
    await grantDeclaredAppCapabilities({
      origin: host.origin,
      installationId: app.installationId,
      headers: host.auth,
    });
    log(`installed ${app.installationId}`);
  }
  await nativeAppClient(host.origin, host.auth, { key: host.key }).approve(
    "tourtois",
  );
  const configPath = `${host.work}/wrangler.json`;
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.vars.OYSTER_HOME_INSTALLATION = "tourtois";
  await writeFile(configPath, JSON.stringify(config));
  await host.restart();

  // One Agent with a conversation, so the Grove window opens its session stream too.
  const jsonAuth = { ...host.auth, "Content-Type": "application/json" };
  const owner = (path, init = {}) =>
    globalThis.fetch(`${host.origin}${path}`, {
      ...init,
      headers: { ...jsonAuth, ...init.headers },
    });
  const created = await owner("/agents", {
    method: "POST",
    body: JSON.stringify({
      name: "Stream proof",
      requestId: "app-streams-agent",
    }),
  });
  assert.equal(created.status, 200, await created.clone().text());
  const { agentId } = await created.json();
  // Sessions are an App's door: Grove creates it, as its own installation.
  const session = await owner(`/agents/${agentId}/sessions`, {
    method: "POST",
    headers: { "X-Oyster-Installation": "grove" },
    body: JSON.stringify({ requestId: "app-streams-session" }),
  });
  assert.ok(session.ok, await session.clone().text());

  browser = await launchIsolatedChromium(chromium, portsOf(host.origin));
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(30_000);
  // Long-lived responses: the event streams an open App keeps against the host.
  const streams = new Map();
  page.on("response", (response) => {
    const type = response.headers()["content-type"] ?? "";
    if (type.startsWith("text/event-stream"))
      streams.set(response.request(), response.url());
  });
  // Every connection the page opens to the shared stream route, with how many
  // watches it carries and how it ended.
  const shared = [];
  page.on("request", (request) => {
    if (!request.url().includes("/api/workbench/stream-mux")) return;
    shared.push({
      request,
      watches: new URL(request.url()).searchParams.getAll("watch").length,
      urls: new URL(request.url()).searchParams
        .getAll("watch")
        .map((raw) => JSON.parse(raw).url),
      ended: false,
    });
  });
  const endShared = (request) => {
    const entry = shared.find((candidate) => candidate.request === request);
    if (entry) entry.ended = true;
  };
  page.on("requestfinished", endShared);
  page.on("requestfailed", endShared);
  const done = (request) => streams.delete(request);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  await page.goto(`${host.origin}/login`);
  await page.getByLabel("Owner key").fill(host.key);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.goto(host.origin);
  await page.locator("[data-tourtois-shell]").waitFor();
  const snapshot = async (label) => {
    const windows = await page.locator("[data-window-id]").count();
    log(label, "windows", windows, "event streams", streams.size);
    for (const url of streams.values())
      log("   ", url.slice(host.origin.length, host.origin.length + 100));
    return windows;
  };
  const plainRequest = () =>
    page.evaluate(async () => {
      const began = globalThis.performance.now();
      return await Promise.race([
        globalThis
          .fetch("/api/workbench/directory", { cache: "no-store" })
          .then(() => Math.round(globalThis.performance.now() - began)),
        new Promise((wake) => globalThis.setTimeout(() => wake(null), 5000)),
      ]);
    });
  // What a person would see when an App does not open.
  const desktopState = () =>
    page.evaluate(() => {
      const { document } = globalThis;
      const search = document.querySelector('input[aria-label="Search Apps"]');
      return {
        windows: [...document.querySelectorAll("[data-window-id]")].map(
          (item) => item.getAttribute("data-window-id"),
        ),
        focus: document.activeElement?.outerHTML.slice(0, 160),
        search: search === null ? null : search.value,
        launcher: document.querySelector('[aria-label="Speed dial"]')
          ?.textContent,
        notices: [
          ...document.querySelectorAll('[role="alert"],[role="status"]'),
        ].map((item) => item.textContent),
      };
    });
  await page.waitForTimeout(4000);
  await snapshot("desktop only");
  // The premise: this host speaks HTTP/1.1, where six connections are all a page gets.
  const protocols = await page.evaluate(() => [
    ...new Set(
      globalThis.performance
        .getEntriesByType("resource")
        .filter((entry) => entry.name.startsWith(globalThis.location.origin))
        .map((entry) => entry.nextHopProtocol)
        .filter((protocol) => protocol !== ""),
    ),
  ]);
  assert.deepEqual(
    protocols,
    ["http/1.1"],
    "a plain-HTTP Oyster speaks HTTP/1.1",
  );
  let windows = 0;
  for (const name of [
    "Grove",
    "Prints",
    "Inkcap",
    "Trellis",
    "Shed",
    "Bonsai",
  ]) {
    await page.getByRole("button", { name: "Apps", exact: true }).click();
    // The launcher moves focus to its search over a few frames; type into the
    // search itself so no keystroke lands in the previous App's window.
    const search = page.getByRole("searchbox", { name: "Search Apps" });
    await search.fill(name);
    await search.press("Enter");
    // A loaded host can take longer than the streams' settling time to open
    // the window; the next App waits until this one is open.
    await page
      .locator("[data-window-id]")
      .nth(windows)
      .waitFor({ timeout: 30_000 })
      .catch(async (cause) => {
        throw new Error(
          `${name} opened no window: ${JSON.stringify(await desktopState())}`,
          { cause },
        );
      });
    await page.waitForTimeout(2500);
    windows = await snapshot(`after ${name}`);
    // A plain request must still be answered while the streams are open, and
    // the page keeps at least two of its six connections for requests.
    const answered = await plainRequest();
    assert.ok(
      answered !== null && answered < 2000,
      `a plain request after opening ${name} was ${answered === null ? "never answered" : `answered in ${String(answered)} ms`}`,
    );
    assert.ok(
      streams.size <= 4,
      `${String(streams.size)} event streams are open after ${name}; at most 4 leave room for requests`,
    );
  }
  assert.ok(windows >= 6, "every starter App is open");
  // The streams still work: the Grove window opens the conversation it watches.
  await page
    .frameLocator('iframe[title="Grove"]')
    .first()
    .getByPlaceholder(/^Message /u)
    .waitFor();
  assert.ok(
    [...streams.values()].some((url) =>
      url.includes("/api/workbench/stream-mux"),
    ),
    "the streams beyond the page's own share the multiplexed connection",
  );
  assert.ok(
    (await plainRequest()) !== null,
    "a plain request is answered with every conversation open",
  );
  // Events actually arrive: a new Agent shows up live in a Grove window, over
  // whichever stream carries its inbox.
  const agentSeen = async (id) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      for (const frame of page.frames())
        if (
          (await frame
            .locator(`nav[aria-label="Agents"] [data-agent-id="${id}"]`)
            .count()) > 0
        )
          return true;
      await page.waitForTimeout(500);
    }
    return false;
  };
  const makeAgent = async (name) => {
    const response = await owner("/agents", {
      method: "POST",
      body: JSON.stringify({
        name,
        requestId: `app-streams-${name.toLowerCase().replaceAll(" ", "-")}`,
      }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).agentId;
  };
  log("watches carried by the shared connection:", [
    ...new Set(
      shared.flatMap(({ urls }) => urls.map((url) => url.split("?")[0])),
    ),
  ]);
  assert.ok(
    shared.some(({ urls }) =>
      urls.some((url) => url.includes("/inbox/events")),
    ),
    "an inbox watch is carried by the shared connection on this HTTP/1.1 page",
  );
  const live = await makeAgent("Live one");
  assert.ok(
    await agentSeen(live),
    "a new Agent appears in Grove through the open streams",
  );

  // A restarted host: every stream drops and reconnects, and events resume.
  const connectionsBefore = shared.length;
  await host.restart();
  const resumed = await makeAgent("Live two");
  assert.ok(
    await agentSeen(resumed),
    "after the host restarts, events resume and a new Agent appears",
  );
  assert.ok(
    shared.length > connectionsBefore,
    "the page reconnected its shared connection after the restart",
  );
  assert.ok(
    (await plainRequest()) !== null,
    "a plain request is still answered after the restart",
  );
  // Closing the Apps releases their watches: once none is left the page drops
  // its shared connection, so the host stops serving a stream nobody reads.
  assert.ok(shared.length > 0, "the page has opened a shared connection");
  for (let guard = 0; guard < 12; guard += 1) {
    const close = page
      .locator("[data-window-id]")
      .first()
      .getByRole("button", { name: /^Close / });
    if ((await close.count()) === 0) break;
    await close.click();
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(3000);
  assert.equal(
    await page.locator("[data-window-id]").count(),
    0,
    "every window closed",
  );
  log(
    "shared connections (watches, ended):",
    shared.map(({ watches, ended }) => `${String(watches)}${ended ? "x" : ""}`),
  );
  // Closing every window must have released the watches, and the host must serve
  // exactly one shared connection, never a dead one beside it.
  const peak = Math.max(...shared.map(({ watches }) => watches));
  const last = shared.at(-1);
  assert.ok(
    last !== undefined && last.watches < peak,
    `closing every App released its watches (peak ${String(peak)}, left ${String(last?.watches)})`,
  );
  assert.ok(
    shared.slice(0, -1).every(({ ended }) => ended),
    "the host serves one shared connection, not a dead one beside it",
  );
  log(
    "PASS a desktop with every starter App and open conversations leaves plain HTTP/1.1 requests answered",
  );
} catch (cause) {
  error(host.output());
  throw cause;
} finally {
  await browser?.close();
  await host.close();
}
