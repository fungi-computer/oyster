import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { agarV2AppSource } from "../../../tooling/proof-runner/agar-v2-app.fixture.mjs";
import { agarV2HostSource } from "./agar-v2-host.fixture.mjs";
import { agarV3HostSource } from "./agar-v3-host.fixture.mjs";
import { Hono } from "hono";
import {
  createAppBuild,
  emptyAppDeclaration,
} from "@fungi.computer/puffball/app";
import { assetBuildMediaType } from "@fungi.computer/puffball/assets";
import { createOyster } from "../dist/host.js";
import { sha256 } from "../dist/release.js";
import { computerSlots } from "../dist/computer.js";
import { computerHost } from "./computer-host.fixture.mjs";
import { approvedInstallation } from "../dist/testing/index.js";
import { instanceIds } from "../dist/index.js";

async function wasmAssetHost(mainSource, capabilities = [], named = {}) {
  const artifacts = new Map();
  const encode = (text) => new globalThis.TextEncoder().encode(text);
  async function put(bytes) {
    const digest = await sha256(bytes);
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    artifacts.set(artifactRef, bytes);
    return { artifactRef, digest, version: digest, byteLength: bytes.length };
  }
  const assets = [];
  for (const [path, contentType, bytes] of [
    [
      "/index.html",
      "text/html; charset=utf-8",
      encode(
        '<!doctype html><body><script type="module" src="./main.js"></script>',
      ),
    ],
    [
      "/main.js",
      "text/javascript",
      encode(
        mainSource ??
          `
        const result = {};
        try {
          const response = await fetch("./module.wasm");
          await WebAssembly.instantiateStreaming(response);
          result.wasm = true;
        } catch { result.wasm = false; }
        for (const url of ["/outside", "https://external.invalid/probe"]) {
          try { await fetch(url); result[url] = "allowed"; }
          catch { result[url] = "blocked"; }
        }
        try { new Function("return 1")(); result.eval = "allowed"; }
        catch { result.eval = "blocked"; }
        document.body.textContent = JSON.stringify(result);
      `,
      ),
    ],
    // Valid, empty WASM module: the browser must fetch and compile real bytes.
    [
      "/module.wasm",
      "application/wasm",
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
    ],
  ]) {
    assets.push({ path, contentType, ...(await put(bytes)) });
  }
  const ui = await put(
    encode(JSON.stringify({ format: "fungi-assets-v1", base: "./", assets })),
  );
  const declaration = { ...emptyAppDeclaration, capabilities, ...named };
  const root = await put(
    encode(
      JSON.stringify(
        createAppBuild(
          { ...ui, mediaType: assetBuildMediaType },
          null,
          declaration,
        ),
      ),
    ),
  );
  let installation = await approvedInstallation({
    installationId: "wasm-probe",
    instanceId: instanceIds.instance.generate(),
    declaration,
    release: {
      appId: "app_wasmprobe",
      releaseId: "rel_wasmprobe",
      artifact: {
        artifactRef: root.artifactRef,
        artifactDigest: root.digest,
        provenance: {
          sourceRevision: `git:${"a".repeat(40)}`,
          sourceTreeDigest: root.digest,
          buildRecipeDigest: root.digest,
        },
      },
    },
  });
  // Declared rights start unapproved, so the App has something to ask for.
  installation = {
    ...installation,
    authority: { ...installation.authority, approvedGrants: [] },
  };
  return createOyster({
    tenantId: "default",
    bootUi: () => Promise.resolve({ kind: "passed" }),
    auth: {
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
    },
    artifacts: { get: async (ref) => artifacts.get(ref) ?? null },
    installations: {
      generation: async () => "fixture-generation",
      get: async (id) =>
        id === installation.installationId ? installation : null,
      compareAndPut: async (next, expected) => {
        if (expected !== installation.authority.authorityVersion)
          return { ok: false, code: "stale_authority" };
        installation = next;
        return { ok: true };
      },
    },
    instances: {
      get: () => {
        throw new Error("UI assets do not call a backend");
      },
    },
  });
}

test("Oyster assets compile their own WASM while remote fetch and JavaScript eval remain blocked", async () => {
  const app = await wasmAssetHost();
  const url = "http://oyster.test/ui/wasm-probe/rel_wasmprobe/";
  const response = await app.request(url);
  assert.equal(response.status, 200);
  const csp = response.headers.get("Content-Security-Policy");
  assert.ok(csp.includes(`script-src ${url} 'wasm-unsafe-eval'`));
  assert.ok(csp.includes(`connect-src data: ${url};`));
  assert.ok(csp.includes("frame-src 'none';"));
  assert.ok(csp.includes("form-action 'none';"));
  assert.ok(csp.includes("sandbox allow-scripts"));
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const escapedRequests = [];
    await page.route("**/*", async (route) => {
      if (!route.request().url().startsWith(url)) {
        escapedRequests.push(route.request().url());
        await route.abort();
        return;
      }
      const served = await app.request(route.request().url());
      await route.fulfill({
        status: served.status,
        headers: Object.fromEntries(served.headers),
        body: Buffer.from(await served.arrayBuffer()),
      });
    });
    await page.goto(url);
    await page.locator("body").filter({ hasText: '"wasm"' }).waitFor();
    assert.deepEqual(JSON.parse(await page.locator("body").innerText()), {
      wasm: true,
      "/outside": "blocked",
      "https://external.invalid/probe": "blocked",
      eval: "blocked",
    });
    assert.deepEqual(escapedRequests, []);
  } finally {
    await browser.close();
  }
});

test("the emitted App page launches Agar with the admitted Computer ID and name or null", () =>
  assertContextLaunch(false));
test("a published protocol-2 App mounts on Oyster without computerName", () =>
  assertContextLaunch(true));

test("a current App negotiates protocol 2 with a frozen old host without computerName", () =>
  assertFrozenHost(agarV2HostSource, 2));
test("a current App negotiates protocol 3 with a frozen v3 host and accepts its context", () =>
  assertFrozenHost(agarV3HostSource, 3));

async function assertFrozenHost(hostSource, version) {
  const bundles = await Promise.all(
    [
      hostSource,
      `import { connectApp } from "@fungi.computer/agar-browser";
      try {
        const app = await connectApp({host:"parent"});
        await app.ui.notify({tone:"info", title:"The App is running", reach:"desktop"});
        const context = app.context.get();
        window.parent.postMessage({type:"fixture.result", value:{
          status:"running", context,
          hasName:Object.hasOwn(context, "computerName"),
          nameIsUndefined:context.computerName === undefined,
        }}, "*");
      } catch (cause) {
        window.parent.postMessage({type:"fixture.result",
          value:{status:"failed", error:String(cause)}}, "*");
      }`,
    ].map((contents) =>
      build({
        stdin: {
          contents,
          resolveDir: new globalThis.URL("..", import.meta.url).pathname,
        },
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
      }),
    ),
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", async (route) => {
      const url = new globalThis.URL(route.request().url());
      const host = url.hostname === "old-host.test";
      await route.fulfill(
        url.pathname === "/main.js"
          ? {
              contentType: "text/javascript",
              body: bundles[host ? 0 : 1].outputFiles[0].text,
            }
          : {
              contentType: "text/html",
              body: `<!doctype html><body>${host ? "<iframe></iframe>" : ""}<script type="module" src="/main.js"></script>`,
            },
      );
    });
    await page.goto("http://old-host.test/");
    await page.waitForFunction(
      () =>
        globalThis.window.frozenHost?.status === "failed" ||
        globalThis.window.guestResult,
    );
    const result = await page.evaluate(() => ({
      host: globalThis.window.frozenHost,
      app: globalThis.window.guestResult,
    }));
    assert.equal(result.host.status, "connected", result.host.error);
    assert.deepEqual(result.host.readyVersions, [version]);
    assert.deepEqual(result.host.connectVersions, [version]);
    assert.equal(result.app.status, "running", result.app.error);
    assert.equal(result.app.context.computerId, "old-host-computer");
    assert.equal(result.app.hasName, version !== 2);
    assert.equal(result.app.nameIsUndefined, version === 2);
    if (version === 3)
      assert.equal(result.app.context.computerName, "Old host Workshop");
    assert.equal(result.host.toasts[0].message, "The App is running");
  } finally {
    await browser.close();
  }
}

async function assertContextLaunch(previous) {
  const guest = await build({
    stdin: {
      contents: previous
        ? agarV2AppSource
        : `import { connectApp } from "@fungi.computer/agar-browser";
        const app = await connectApp({ host: "parent" });
        document.body.textContent = JSON.stringify(app.context.get());`,
      resolveDir: new globalThis.URL("..", import.meta.url).pathname,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    for (const [
      computerId,
      principal,
      expected,
      computerName,
      expectedName,
    ] of [
      [
        "host-selected-computer",
        { actor: { kind: "member", memberId: "owner" }, role: "owner" },
        "host-selected-computer",
        "Workshop",
        "Workshop",
      ],
      [
        "host-selected-computer",
        { actor: { kind: "member", memberId: "owner" }, role: "owner" },
        "host-selected-computer",
        undefined,
        null,
      ],
      [
        undefined,
        { actor: { kind: "member", memberId: "owner" }, role: "owner" },
        null,
        "Not selected",
        null,
      ],
    ]) {
      const host = await computerHost(principal, computerId);
      const app = createOyster({
        ...host,
        computerName,
        capabilities: [
          {
            ...computerSlots.ports,
            permission: "computer.execute",
            admits: () => true,
            routes: new Hono(),
          },
        ],
      });
      const page = await browser.newPage();
      try {
        await page.route("http://oyster.test/**", async (route) => {
          const url = new globalThis.URL(route.request().url());
          if (url.pathname.startsWith("/ui/")) {
            await route.fulfill({
              contentType: "text/html",
              body: `<body><script type="module">${guest.outputFiles[0].text}</script></body>`,
            });
            return;
          }
          const response = await app.request(url.href);
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: await response.text(),
          });
        });
        await page.goto(
          "http://oyster.test/apps/context-probe/?computerId=guest-computer",
        );
        const frame = page.frameLocator("#oyster-app").locator("body");
        await frame.filter({ hasText: /"computerId"|"PROTOCOL"/ }).waitFor();
        const result = JSON.parse(await frame.innerText());
        if (previous)
          assert.equal(result.status, "connected", JSON.stringify(result));
        const context = previous ? result.context : result;
        assert.equal(context.computerId, expected);
        assert.equal(context.computerName, previous ? undefined : expectedName);
        if (previous)
          assert.equal(Object.hasOwn(context, "computerName"), false);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

async function directAppGuest(contents, capabilities, named) {
  const guest = await build({
    stdin: {
      contents,
      resolveDir: new globalThis.URL("..", import.meta.url).pathname,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  return wasmAssetHost(guest.outputFiles[0].text, capabilities, named);
}

async function openDirectApp(browser, app, width, height = 900) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.route("https://oyster.test/**", async (route) => {
    const request = route.request();
    const response = await app.request(request.url(), {
      method: request.method(),
      headers: request.headers(),
      body: request.postDataBuffer() ?? undefined,
    });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto("https://oyster.test/apps/wasm-probe/");
  await page
    .frameLocator("#oyster-app")
    .locator("output")
    .filter({ hasText: "ready" })
    .waitFor();
  return page;
}

test("an App opened on its own page shows the path and commands it publishes, on a desktop and a phone", async () => {
  const app = await directAppGuest(`
    import { connectApp } from "@fungi.computer/agar-browser";
    const app = await connectApp({ host: "parent" });
    const output = document.createElement("output");
    document.body.append(output);
    const { navigation } = app.window;
    navigation.onBack(() => {
      output.textContent = "back";
      void navigation.publish({ canGoBack: false, canGoForward: true });
      return true;
    });
    navigation.onForward(() => false);
    navigation.onActivate((activation) => {
      output.textContent = activation.actionId ?? activation.crumbId;
      return true;
    });
    await navigation.publish({
      canGoBack: true,
      canGoForward: false,
      crumbs: [{ id: "home", label: "Bonsai" }, { id: "change", label: "#2" }],
      primary: [
        { id: "approve", label: "Approve", variant: "outline" },
        { id: "merge", label: "Merge into main", variant: "primary" },
      ],
      menu: [{ id: "new", label: "New repository" }],
    });
    output.textContent = "ready";
  `);
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    for (const width of [1440, 390]) {
      const page = await openDirectApp(browser, app, width);
      const output = page.frameLocator("#oyster-app").locator("output");
      const heard = (text) => output.filter({ hasText: text }).waitFor();
      const header = page.locator("header.caps-window-header");
      await header.waitFor();
      const [bar, frame] = await Promise.all([
        header.boundingBox(),
        page.locator("#oyster-app").boundingBox(),
      ]);
      assert.ok(bar.height <= 32, `the header is one row at ${width}px`);
      assert.equal(frame.y, bar.height, "the App starts under its header");
      assert.equal(frame.y + frame.height, 900, "the App fills the rest");
      await header.getByRole("button", { name: "Approve" }).click();
      await heard("approve");
      if (width === 1440) {
        await header.getByRole("button", { name: "Merge into main" }).click();
        await heard("merge");
      }
      await header.getByRole("button", { name: "More", exact: true }).click();
      const folded = width === 390 ? "Merge into main" : "New repository";
      await page.getByRole("menuitem", { name: folded, exact: true }).click();
      await heard(width === 390 ? "merge" : "new");
      await header.getByRole("button", { name: "Bonsai", exact: true }).click();
      await heard("home");
      // Back asks the App. At its first place the button is off, and the
      // browser's own page never moved.
      const before = await page.evaluate(() => [
        globalThis.location.href,
        globalThis.history.length,
      ]);
      const back = header.getByRole("button", { name: /^Back in / });
      await back.click();
      await heard("back");
      await header
        .getByRole("button", { name: /^Back in /, disabled: true })
        .waitFor();
      assert.deepEqual(
        await page.evaluate(() => [
          globalThis.location.href,
          globalThis.history.length,
        ]),
        before,
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("an App opened on its own page shows and answers its status bar, in one row on a phone", async () => {
  const app = await directAppGuest(`
    import { connectApp } from "@fungi.computer/agar-browser";
    const app = await connectApp({ host: "parent" });
    const output = document.createElement("output");
    document.body.append(output);
    app.ui.onStatusAction((action) => {
      output.textContent = JSON.stringify(action);
      if (action.itemId === "clear") void app.ui.reportStatus([]);
      return true;
    });
    await app.ui.reportStatus([
      { kind: "button", id: "agents", text: "Agents and conversations", opens: "dialog", expanded: false },
      { kind: "menu", id: "sort", text: "Sort", options: [{ id: "new", text: "Newest", checked: true }, { id: "old", text: "Oldest", checked: false }] },
      { kind: "text", id: "files", text: "3 open files", priority: "low" },
      { kind: "button", id: "clear", text: "Clear" },
      { kind: "text", id: "save", text: "2 unsaved", end: true },
    ]);
    output.textContent = "ready";
  `);
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    for (const width of [1440, 390]) {
      const page = await openDirectApp(browser, app, width);
      const output = page.frameLocator("#oyster-app").locator("output");
      const bar = page.getByRole("contentinfo", { name: "wasm-probe status" });
      await bar.getByText("2 unsaved").waitFor();
      const [row, frame] = await Promise.all([
        bar.boundingBox(),
        page.locator("#oyster-app").boundingBox(),
      ]);
      assert.ok(row.height <= 32, `the status bar is one row at ${width}px`);
      assert.equal(row.y + row.height, 900, "it sits at the page's foot");
      assert.equal(frame.y + frame.height, row.y, "the App ends above it");
      assert.equal(
        await bar.getByText("3 open files").count(),
        width === 390 ? 0 : 1,
        "a phone drops what the App calls low priority",
      );

      const agents = bar.getByRole("button", {
        name: "Agents and conversations",
      });
      const key = await agents.boundingBox();
      await agents.click();
      await output.filter({ hasText: '"itemId":"agents"' }).waitFor();
      assert.deepEqual(JSON.parse(await output.textContent()), {
        itemId: "agents",
        anchor: { start: key.x, width: key.width },
      });
      await bar.getByRole("button", { name: "Sort" }).click();
      await page.getByRole("menuitemradio", { name: "Oldest" }).click();
      await output.filter({ hasText: '"optionId":"old"' }).waitFor();

      await bar.getByRole("button", { name: "Clear" }).click();
      await bar.waitFor({ state: "detached" });
      assert.equal(
        (await page.locator("#oyster-app").boundingBox()).height,
        900,
        "an App that reports nothing gets the whole page",
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("an App asking for access on its own page gets only what the owner saves", async () => {
  const source = `
    import { connectApp } from "@fungi.computer/agar-browser";
    const app = await connectApp({ host: "parent" });
    const output = document.createElement("output");
    document.body.append(output);
    app.window.navigation.onActivate(() => {
      output.textContent = "asking";
      app.ui.requestAppPermissions({ workflows: ["workflow.run"] }).then(
        (outcome) => { output.textContent = outcome; },
        (cause) => { output.textContent = cause.message; },
      );
      return true;
    });
    await app.window.navigation.publish({
      canGoBack: false,
      canGoForward: false,
      primary: [{ id: "access", label: "Approve access", variant: "primary" }],
    });
    output.textContent = "ready";
  `;
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    for (const width of [1440, 390]) {
      const app = await directAppGuest(source, ["workflow.run"]);
      const page = await openDirectApp(browser, app, width);
      const output = page.frameLocator("#oyster-app").locator("output");
      const ask = page.getByRole("button", { name: "Approve access" });
      const dialog = page.getByRole("dialog");
      const approved = async () =>
        (
          await (
            await app.request(
              "https://oyster.test/api/installations/wasm-probe/grants",
              { headers: { Accept: "application/json" } },
            )
          ).json()
        ).permissions.authority.approvedGrants.map((row) => row.capability);

      const choose = (name) =>
        dialog.getByRole("button", { name, exact: true }).click();
      const answer = (text) => output.filter({ hasText: text }).waitFor();

      // The sheet names the App and each right before anything is saved, and
      // a click already under way cannot land on Approve.
      await ask.click();
      await dialog.getByText("Approve wasm-probe's permissions?").waitFor();
      await dialog.getByText("start Workflows.").waitFor();
      assert.ok(
        await dialog
          .getByRole("button", { name: "Approve", exact: true })
          .isDisabled(),
      );
      assert.equal(
        await dialog
          .getByRole("button", { name: "Not now" })
          .evaluate((button) => button === globalThis.document.activeElement),
        true,
      );
      await choose("Not now");
      await answer("declined");
      assert.deepEqual(await approved(), [], "Not now approves nothing");

      // Customize opens the same editor as desktop Settings.
      await ask.click();
      await choose("Customize…");
      await answer("customize");
      await dialog.getByText("1 permission needs your OK").waitFor();
      await choose("Done");

      await ask.click();
      await choose("Approve");
      await answer("granted");
      assert.deepEqual(await approved(), ["workflow.run"]);

      await ask.click();
      await output.filter({ hasText: "granted" }).waitFor();
      assert.equal(await dialog.count(), 0, "a saved right is not asked twice");
      await page.close();
    }
    // A right the Release never declared is refused without a question, and
    // an App that keeps hearing no stops being able to ask.
    const app = await directAppGuest(source, ["git.repository"]);
    const page = await openDirectApp(browser, app, 1440);
    const output = page.frameLocator("#oyster-app").locator("output");
    await page.getByRole("button", { name: "Approve access" }).click();
    await output.filter({ hasText: "declined" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.close();
    const eager = await directAppGuest(source, ["workflow.run"]);
    const nagged = await openDirectApp(browser, eager, 1440);
    const ask = nagged.getByRole("button", { name: "Approve access" });
    const later = nagged.getByRole("button", { name: "Not now", exact: true });
    for (let asked = 0; asked < 5; asked += 1) {
      await ask.click();
      await later.click();
      await later.waitFor({ state: "detached" });
    }
    await ask.click();
    const told = nagged.getByText("can't ask for access again until");
    await told.waitFor();
    assert.equal(await later.count(), 0);
    await ask.click();
    await nagged.waitForTimeout(300);
    assert.equal(await told.count(), 1, "the owner hears it once");
  } finally {
    await browser.close();
  }
});

/** An App with one header command per step, each writing its outcome. */
const steppedApp = (steps) => `
  import { connectApp } from "@fungi.computer/agar-browser";
  const app = await connectApp({ host: "parent" });
  const output = document.createElement("output");
  document.body.append(output);
  const ask = (right) =>
    app.ui.requestAppPermissions(
      right === "start" ? { workflows: ["workflow.run"] } : { events: ["app.events.emit"] },
    );
  const steps = { ${steps} };
  app.window.navigation.onActivate(({ actionId }) => {
    output.textContent = "working";
    steps[actionId]().then(
      (outcome) => { output.textContent = String(outcome); },
      (cause) => { output.textContent = "failed: " + cause.message; },
    );
    return true;
  });
  await app.window.navigation.publish({
    canGoBack: false,
    canGoForward: false,
    primary: Object.keys(steps).slice(0, 2).map((id) => ({ id, label: id, variant: "outline" })),
    menu: Object.keys(steps).slice(2).map((id) => ({ id, label: id })),
  });
  output.textContent = "ready";
`;

test("an App's notices stay off the screen while its permission question or the editor is open", async () => {
  const app = await directAppGuest(
    steppedApp(`
      Ask: async () => {
        await app.ui.notify({ tone: "error", title: "Before the question" });
        const asked = ask("start");
        setTimeout(() => {
          void app.ui.notify({ tone: "error", title: "Press Approve to continue" });
        }, 400);
        return asked;
      },
    `),
    ["workflow.run"],
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await openDirectApp(browser, app, 375, 600);
    const notices = page.locator("[data-sonner-toast]");
    const dialog = page.getByRole("dialog");
    const choose = (name) =>
      dialog.getByRole("button", { name, exact: true }).click();
    const both = async () => {
      await notices.filter({ hasText: "Before the question" }).waitFor();
      await notices.filter({ hasText: "Press Approve to continue" }).waitFor();
    };
    /** Long enough for a sent notice to arrive and a dismissed one to leave. */
    const settle = () => page.waitForTimeout(1_000);

    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await dialog.getByText("Approve wasm-probe's permissions?").waitFor();
    await settle();
    assert.equal(await notices.count(), 0, "no App notice over the question");

    // The editor takes the question's place, and the notices still wait.
    await choose("Customize…");
    await dialog.getByText("1 permission needs your OK").waitFor();
    await settle();
    assert.equal(await notices.count(), 0, "no App notice over the editor");
    await choose("Done");
    await both();

    // The host's own words are never held back.
    await page.route("**/grants", async (route) => {
      if (route.request().method() === "PUT")
        await route.fulfill({ status: 503, body: "" });
      else await route.fallback();
    });
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await choose("Approve");
    await notices
      .filter({ hasText: "Access could not be saved: Oyster answered with" })
      .waitFor();
    assert.equal(await dialog.count(), 1, "a failure worth a retry stays open");
    assert.equal(await notices.count(), 1);
  } finally {
    await browser.close();
  }
});

/** An App with its own Save and Copy buttons, beside its header commands. */
const savingApp = (steps) => `${steppedApp(steps)}
  const bytes = new TextEncoder().encode("{}");
  const act = {
    Save: () => app.ui.requestBrowserAction({ kind: "saveFile", name: "pond.json", mime: "application/json", bytes }),
    Copy: () => app.ui.requestBrowserAction({ kind: "copyText", text: "Pond" }),
  };
  for (const label of Object.keys(act)) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = async () => {
      const started = performance.now();
      const outcome = await act[label]();
      output.textContent = JSON.stringify({ ...outcome, ms: performance.now() - started });
    };
    // Before the outcome, whose length would move it.
    output.before(button);
  }
`;

/** Read an outcome without Playwright's own read counting as a press first. */
async function outcomeOf(page) {
  const output = page.frameLocator("#oyster-app").locator("output");
  await output.filter({ hasText: "kind" }).waitFor();
  return JSON.parse(await output.innerText());
}

test("the click that answers a permission question authorizes no copy or download", async () => {
  const app = await directAppGuest(
    savingApp(`
      Ask: async () => {
        await ask("start");
        window.focus();
        const outcomes = [await act.Copy(), await act.Save()];
        return JSON.stringify({ kind: "both", outcomes });
      },
    `),
    ["workflow.run"],
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
    channel: "chromium",
  });
  try {
    for (const answer of ["Not now", "Approve"]) {
      const page = await openDirectApp(browser, app, 1440);
      const downloads = [];
      page.on("download", (download) => downloads.push(download));
      // Opening the page read the App's frame, which counts as a press in it.
      await page.waitForTimeout(5_500);
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: answer, exact: true })
        .click();
      await page.waitForTimeout(1_000);
      const refusal = { kind: "refused", reason: "no-user-gesture" };
      assert.deepEqual((await outcomeOf(page)).outcomes, [refusal, refusal]);
      assert.equal(downloads.length, 0);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("Copy and Save work on the first press right after a click on the host's header", async () => {
  const app = await directAppGuest(
    savingApp(`Ready: () => Promise.resolve("primed")`),
    [],
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
    channel: "chromium",
  });
  try {
    for (const [label, kind] of [
      ["Copy", "copied"],
      ["Save", "saved"],
    ]) {
      const page = await openDirectApp(browser, app, 1440);
      const button = page
        .frameLocator("#oyster-app")
        .getByRole("button", { name: label, exact: true });
      const at = await button.boundingBox();
      await page.getByRole("button", { name: "Ready", exact: true }).click();
      await page.waitForTimeout(100);
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await page.waitForTimeout(600);
      const { ms, ...outcome } = await outcomeOf(page);
      assert.deepEqual(outcome, { kind });
      assert.ok(ms < 300, `${label} took ${String(ms)} ms`);
      assert.equal(await page.getByRole("dialog").count(), 0);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("a save the browser can't vouch for is asked about after a host click, and Cancel ends it", async () => {
  const app = await directAppGuest(
    savingApp(`Ready: () => Promise.resolve("primed")`),
    [],
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
    channel: "chromium",
  });
  try {
    for (const width of [1440, 390]) {
      const page = await openDirectApp(browser, app, width);
      // What Firefox and Safari do, and what an App that sends no evidence gets.
      await page.evaluate(() => {
        delete globalThis.MessageEvent.prototype.userActivation;
      });
      const downloads = [];
      page.on("download", (download) => downloads.push(download));
      const button = page
        .frameLocator("#oyster-app")
        .getByRole("button", { name: "Save", exact: true });
      const at = await button.boundingBox();
      const pressSave = () =>
        page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      const dialog = page.getByRole("dialog");
      const choose = (name) =>
        dialog.getByRole("button", { name, exact: true });

      await page.getByRole("button", { name: "Ready", exact: true }).click();
      await pressSave();
      await dialog.getByText("Save “pond.json” from wasm-probe?").waitFor();
      assert.equal(downloads.length, 0, "the question comes before the file");
      assert.equal(await choose("Save").isDisabled(), true);
      assert.equal(
        await choose("Cancel").evaluate(
          (element) =>
            element === globalThis.document.activeElement &&
            element.matches(":focus-visible"),
        ),
        true,
        "Cancel has focus, and shows it, though a click opened the question",
      );
      await choose("Cancel").click();
      await dialog.waitFor({ state: "detached" });
      assert.equal((await outcomeOf(page)).reason, "denied");

      // The press on Cancel buys no second question.
      await page.waitForTimeout(300);
      await pressSave();
      await page.waitForTimeout(600);
      assert.equal(await dialog.count(), 0);
      assert.equal((await outcomeOf(page)).reason, "no-user-gesture");

      // Once that press has expired, the App's own press saves at once.
      await page.waitForTimeout(5_500);
      await pressSave();
      await page.waitForTimeout(600);
      assert.equal((await outcomeOf(page)).kind, "saved");
      assert.equal(downloads.length, 1);

      await page.getByRole("button", { name: "Ready", exact: true }).click();
      await pressSave();
      await choose("Save").click();
      await page.waitForTimeout(300);
      assert.equal((await outcomeOf(page)).kind, "saved");
      assert.equal(downloads.length, 2);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("only the owner's own approval lets an App that keeps hearing no ask again", async () => {
  const app = await directAppGuest(
    steppedApp(`Start: () => ask("start"), Publish: () => ask("publish")`),
    ["workflow.run", "app.events.emit"],
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await openDirectApp(browser, app, 1440);
    const output = page.frameLocator("#oyster-app").locator("output");
    const dialog = page.getByRole("dialog");
    const step = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    const hear = (text) => output.filter({ hasText: text }).waitFor();
    const answer = async (name, outcome) => {
      await dialog.getByRole("button", { name, exact: true }).click();
      await hear(outcome);
      await dialog.waitFor({ state: "detached" });
    };
    for (let asked = 0; asked < 4; asked += 1) {
      await step("Publish");
      await answer("Not now", "declined");
    }
    await step("Start");
    await answer("Approve", "granted");
    // The approval starts the count again; an answer already given does not.
    for (let asked = 0; asked < 5; asked += 1) {
      await step("Publish");
      await answer("Not now", "declined");
      await step("Start");
      await hear("granted");
    }
    await step("Publish");
    await page.getByText("can't ask for access again until").waitFor();
    assert.equal(await dialog.count(), 0);
  } finally {
    await browser.close();
  }
});

test("Approve waits until the owner has had the page in front of them", async () => {
  const app = await directAppGuest(steppedApp(`Ask: () => ask("start")`), [
    "workflow.run",
  ]);
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await openDirectApp(browser, app, 1440);
    const approve = page
      .getByRole("dialog")
      .getByRole("button", { name: "Approve", exact: true });
    /** Put another window in front of this page, or take it away. */
    const front = (focused) =>
      page.evaluate((value) => {
        globalThis.document.hasFocus = () => value;
        globalThis.dispatchEvent(
          new globalThis.Event(value ? "focus" : "blur"),
        );
      }, focused);
    await front(false);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await approve.waitFor();
    await page.waitForTimeout(900);
    assert.equal(await approve.isDisabled(), true, "time away does not count");
    await front(true);
    assert.equal(await approve.isDisabled(), true, "coming back starts it");
    await page.waitForTimeout(900);
    assert.equal(await approve.isDisabled(), false);
    await front(false);
    await front(true);
    assert.equal(await approve.isDisabled(), true, "and starts it again");
  } finally {
    await browser.close();
  }
});

test("a save the host refuses tells the owner why once and the App only that it was declined", async () => {
  const app = await directAppGuest(steppedApp(`Ask: () => ask("start")`), [
    "workflow.run",
  ]);
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    for (const [status, reason] of [
      [409, "changed somewhere else, so nothing was saved"],
      [403, "only an owner can approve this"],
      [401, "you're signed out"],
    ]) {
      const page = await openDirectApp(browser, app, 1440);
      await page.route("**/grants", async (route) => {
        if (route.request().method() === "PUT")
          await route.fulfill({ status, body: "" });
        else await route.fallback();
      });
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Approve", exact: true })
        .click();
      const notices = page.locator("[data-sonner-toast]");
      await notices.filter({ hasText: reason }).waitFor();
      assert.equal(await notices.count(), 1);
      const output = page.frameLocator("#oyster-app").locator("output");
      await output.filter({ hasText: /^declined$/ }).waitFor();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.close();
    }
    // The editor names the same causes when it cannot read or save.
    for (const [status, method, reason] of [
      [401, "GET", "Permissions could not be loaded: you're signed out"],
      [403, "GET", "Permissions could not be loaded: only an owner can"],
      [401, "PUT", "could not be confirmed: you're signed out"],
      [403, "PUT", "Only an owner may approve"],
    ]) {
      const page = await openDirectApp(browser, app, 1440);
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Approve wasm-probe's permissions?").waitFor();
      await page.route("**/grants", async (route) => {
        if (route.request().method() === method)
          await route.fulfill({ status, body: "" });
        else await route.fallback();
      });
      await dialog.getByRole("button", { name: "Customize…" }).click();
      if (method === "PUT") {
        await dialog.getByText("1 permission needs your OK").waitFor();
        await dialog
          .getByRole("button", { name: /^Allow/u })
          .first()
          .click();
      }
      await page.getByText(reason).first().waitFor();
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("an App stored with a disguised name still opens, and is asked about by its cleaned name", async () => {
  const app = await directAppGuest(
    steppedApp(`Ask: () => ask("start")`),
    ["workflow.run"],
    { displayName: "Notes\u202e\n by Fungi" },
  );
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await openDirectApp(browser, app, 1440);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const title = page.getByRole("dialog").getByRole("heading").first();
    await title.waitFor();
    assert.equal(
      await title.textContent(),
      "Approve Notes by Fungi's permissions?",
    );
  } finally {
    await browser.close();
  }
});

test("an App that publishes no path or commands keeps the whole page", async () => {
  const app = await directAppGuest(`
    import { connectApp } from "@fungi.computer/agar-browser";
    await connectApp({ host: "parent" });
    const output = document.createElement("output");
    output.textContent = "ready";
    document.body.append(output);
  `);
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
  });
  try {
    const page = await openDirectApp(browser, app, 1440);
    assert.equal(await page.locator("header").count(), 0);
    assert.equal((await page.locator("#oyster-app").boundingBox()).height, 900);
  } finally {
    await browser.close();
  }
});

test("host browser actions save exact bytes and copy text from an opaque App click", async () => {
  const guest = await build({
    stdin: {
      contents: `import { connectApp } from "@fungi.computer/agar-browser";
        const app = await connectApp({ host: "parent" });
        const output = document.createElement("output");
        document.body.append(output);
        for (const [label, request] of [
          ["Save", { kind: "saveFile", name: "workflow.json", mime: "application/json", bytes: new TextEncoder().encode('{"title":"Pond 🌿"}\\n') }],
          ["Copy", { kind: "copyText", text: '{"title":"Pond 🌿"}\\n' }],
        ]) {
          const button = document.createElement("button");
          button.textContent = label;
          button.onclick = async () => {
            try { output.textContent = JSON.stringify(await app.ui.requestBrowserAction(request)); }
            catch (cause) { output.textContent = JSON.stringify({ error: cause.message }); }
          };
          document.body.append(button);
        }
        const fullscreen = document.createElement("button");
        fullscreen.textContent = "Fullscreen";
        fullscreen.onclick = () => {
          void document.documentElement.requestFullscreen().catch((cause) => {
            output.textContent = JSON.stringify({ error: cause.message });
          });
        };
        document.body.append(fullscreen);`,
      resolveDir: new globalThis.URL("..", import.meta.url).pathname,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const app = await wasmAssetHost(guest.outputFiles[0].text);
  // Full Chromium supplies native clipboard permissions; headless-shell denies
  // even a direct trusted-page copy without an artificial permission grant.
  const browser = await launchIsolatedChromium(chromium, [], {
    headless: true,
    channel: "chromium",
  });
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.route("https://oyster.test/**", async (route) => {
      const response = await app.request(route.request().url());
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const policy = await app.request(
      "https://oyster.test/ui/wasm-probe/rel_wasmprobe/",
    );
    assert.ok(
      policy.headers
        .get("content-security-policy")
        .includes("sandbox allow-scripts"),
    );
    assert.ok(
      !policy.headers
        .get("content-security-policy")
        .includes("allow-downloads"),
    );
    assert.ok(
      !policy.headers
        .get("content-security-policy")
        .includes("allow-same-origin"),
    );
    const documentResponse = await page.goto(
      "https://oyster.test/apps/wasm-probe/",
    );
    assert.equal(documentResponse?.status(), 200);
    const frame = page.frameLocator("#oyster-app");
    const output = frame.locator("output");
    assert.equal(
      await page
        .locator("#oyster-app")
        .evaluate((element) => element.allowFullscreen),
      true,
    );
    assert.equal(
      await page.locator("#oyster-app").evaluate((element) => element.allow),
      "clipboard-write",
    );
    await frame
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        globalThis.document.fullscreenElement ===
        globalThis.document.querySelector("#oyster-app"),
    );
    assert.equal(
      await frame.locator("body").evaluate(() => globalThis.origin),
      "null",
      "the fullscreen App retains its opaque origin under the real document CSP",
    );
    await page.evaluate(() => globalThis.document.exitFullscreen());
    await page.waitForFunction(
      () => globalThis.document.fullscreenElement === null,
    );
    const downloads = [];
    page.on("download", (download) => downloads.push(download));
    await frame.getByRole("button", { name: "Save", exact: true }).click();
    await output.filter({ hasText: /./ }).waitFor();
    assert.deepEqual(JSON.parse(await output.innerText()), { kind: "saved" });
    const downloaded = downloads[0] ?? (await page.waitForEvent("download"));
    assert.equal(downloads.length, 1);
    assert.equal(downloaded.suggestedFilename(), "workflow.json");
    assert.equal(
      await readFile(await downloaded.path(), "utf8"),
      '{"title":"Pond 🌿"}\n',
    );
    await output.evaluate((element) => {
      element.textContent = "";
    });
    await frame.getByRole("button", { name: "Copy", exact: true }).click();
    await output.filter({ hasText: /./ }).waitFor();
    assert.deepEqual(JSON.parse(await output.innerText()), { kind: "copied" });
    await context.grantPermissions(["clipboard-read"], {
      origin: "https://oyster.test",
    });
    assert.equal(
      await page.evaluate(() => globalThis.navigator.clipboard.readText()),
      '{"title":"Pond 🌿"}\n',
    );
    assert.equal(
      await frame.locator("body").evaluate(() => globalThis.origin),
      "null",
    );
  } finally {
    await browser.close();
  }
});
