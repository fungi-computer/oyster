import { memoryOwnerSessions } from "./memory-owner-sessions.mjs";
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { createOyster } from "../dist/host.js";
import { ownerKeyAuth } from "../dist/auth.js";
import { startSignInLink } from "../dist/standalone/sign-in-link.js";
import { computerHost } from "./computer-host.fixture.mjs";
import { skippedAppsFixture } from "./skipped-apps.fixture.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";
import { routes } from "../dist/authorization.js";
import { computerSlots } from "../dist/computer.js";
import { wasmAssetHost } from "./asset-app-host.fixture.mjs";

const key = "oooooooooooooooooooooooooooooooo";
const documentHeaders = { Accept: "text/html" };
const { Request, URLSearchParams, fetch } = globalThis;

// The host renders these pages on the server, where a layout effect does
// nothing and React prints a warning into the owner's terminal.
const printed = mock.method(globalThis.console, "error");
after(() => {
  assert.deepEqual(
    printed.mock.calls
      .map(({ arguments: [message] }) => String(message))
      .filter((message) => message.includes("useLayoutEffect")),
    [],
  );
});

test("capability APIs and transport children preserve their refusals even when a browser asks for HTML", async () => {
  const capabilities = Object.values(computerSlots).map((slot) => ({
    ...slot,
    permission: "computer.execute",
    routes: routes(),
  }));
  const host = await computerHost(
    { actor: { kind: "member", memberId: "fixture" }, role: "owner" },
    null,
    {},
    capabilities,
  );
  const app = createOyster(host);
  for (const path of [
    "/computer/ports",
    "/computer/processes",
    "/computer/terminal",
    "/computer/terminal/events",
  ]) {
    const machine = await app.request(path, {
      headers: { Accept: "application/json" },
    });
    const browser = await app.request(path, { headers: documentHeaders });
    assert.equal(browser.status, machine.status, path);
    assert.ok(browser.status >= 400, path);
    assert.equal(
      browser.headers.get("Content-Type"),
      machine.headers.get("Content-Type"),
      path,
    );
    assert.equal(await browser.text(), await machine.text(), path);
  }
});

test("a browser gets the accessible wrong-key form; machine login keeps its original refusal", async () => {
  const host = await computerHost(null, null);
  const app = createOyster({
    ...host,
    auth: ownerKeyAuth(key, "owner", memoryOwnerSessions()),
  });
  for (const headers of [{}, documentHeaders]) {
    const response = await app.request("/login", {
      method: "POST",
      headers,
      body: new URLSearchParams({ key: "private-wrong-key" }),
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.has("Set-Cookie"), false);
    const body = await response.text();
    assert.equal(body.includes("private-wrong-key"), false);
    if (headers.Accept) {
      assert.match(body, /That key didn’t open it/);
      assert.match(body, /role="alert"/);
      assert.match(body, /name="key"/);
      assert.match(body, /type="submit"/);
      assert.match(body, /action="\/login"/);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    } else assert.equal(body, "Wrong key");
  }
  const malformed = await app.request("/login", {
    method: "POST",
    headers: { ...documentHeaders, "Content-Type": "text/plain" },
    body: key,
  });
  assert.equal(malformed.status, 400);
  assert.match(await malformed.text(), /That key didn’t open it/);
  const signedIn = await app.request("/login", {
    method: "POST",
    headers: documentHeaders,
    body: new URLSearchParams({ key }),
  });
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get("Location"), "/");
  // The app's default origin is http://localhost: loopback HTTP, no Secure.
  assert.match(
    signedIn.headers.get("Set-Cookie"),
    /oyster_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict/,
  );
  assert.doesNotMatch(signedIn.headers.get("Set-Cookie"), /Secure/);
  const overHttps = await app.request("https://owner.example.test/login", {
    method: "POST",
    headers: documentHeaders,
    body: new URLSearchParams({ key }),
  });
  assert.equal(overHttps.status, 303);
  assert.match(
    overHttps.headers.get("Set-Cookie"),
    /HttpOnly; Secure; SameSite=Strict/,
  );
});

test("every host page stands alone from the tabs its Apps open; App documents and data are left alone", async () => {
  const app = await wasmAssetHost("");
  const policy = async (path, headers = documentHeaders) => {
    const response = await app.request(path, { headers });
    assert.equal(response.status, 200, path);
    return response.headers.get("Cross-Origin-Opener-Policy");
  };
  for (const path of ["/apps/wasm-probe/", "/login"])
    assert.equal(await policy(path), "same-origin", path);
  assert.equal(await policy("/ui/wasm-probe/rel_wasmprobe/"), null);
  assert.equal(
    await policy("/apps/wasm-probe/", { Accept: "application/json" }),
    null,
  );
});

test("the sign-in page welcomes a first visit, welcomes a returning browser back, and explains a used link", async () => {
  const host = await computerHost(null, null);
  const app = createOyster({
    ...host,
    auth: ownerKeyAuth(key, "owner", memoryOwnerSessions()),
  });
  const first = await (
    await app.request("/login", { headers: documentHeaders })
  ).text();
  assert.match(first, /Welcome\./);
  assert.doesNotMatch(first, /Welcome back/);
  assert.doesNotMatch(first, /This link was already used/);
  const signedIn = await app.request("/login", {
    method: "POST",
    headers: documentHeaders,
    body: new URLSearchParams({ key }),
  });
  assert.match(signedIn.headers.get("Set-Cookie") ?? "", /oyster_returning=1/);
  const returning = await (
    await app.request("/login?link=used", {
      headers: { ...documentHeaders, Cookie: "oyster_returning=1" },
    })
  ).text();
  assert.match(returning, /Welcome back\./);
  assert.match(
    returning,
    /This link was already used\. Paste the key from <code>\.oyster-owner<\/code>/,
  );
  const missing = await (
    await app.request("/missing", { headers: documentHeaders })
  ).text();
  assert.match(missing, /Page not found/);
  assert.doesNotMatch(missing, /We’ll reconnect/);
  // An absence is a pane: a fact, one line, ghost rows. No mascot card,
  // display headline, ability steps or cute copy.
  assert.match(missing, /class="pane-title"[^>]*>Page not found</);
  assert.match(missing, /class="pane-row"[^>]*href="\/"/);
  assert.doesNotMatch(missing, /caps-trading-card|ability-steps|card-holder/);
  assert.doesNotMatch(missing, /class="[^"]*\bheading\b/);
  assert.doesNotMatch(missing, /Nothing growing here|Off the map/);
});

test("document 404s and failures are designed, while API and App asset bodies keep their contracts", async () => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "fixture" }, role: "owner" },
    null,
  );
  const app = createOyster(host);
  for (const path of ["/missing", "/apps/missing/", "/apps/%ZZ/"]) {
    const response = await app.request(path, { headers: documentHeaders });
    assert.equal(response.status, 404);
    assert.match(await response.text(), /Page not found/);
  }
  for (const path of [
    "/api/missing",
    "/ui/missing/rel_missing/index.html",
    "/_oyster/assets/missing/missing.css",
  ]) {
    const response = await app.request(path, { headers: documentHeaders });
    assert.equal(response.status, 404);
    assert.equal(
      (response.headers.get("Content-Type") ?? "").includes("text/html"),
      false,
    );
    assert.equal((await response.text()).includes("Page not found"), false);
  }
  for (const accept of [
    "application/json, text/html;q=0.5",
    "text/html;q=0, application/json",
  ]) {
    const response = await app.request("/apps/missing/", {
      headers: { Accept: accept },
    });
    assert.match(response.headers.get("Content-Type"), /application\/json/u);
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
  const broken = createOyster({
    ...host,
    installations: {
      ...host.installations,
      get: () => {
        throw new Error("fixture-private-diagnostic");
      },
    },
  });
  const error = await broken.request("/apps/context-probe/", {
    headers: documentHeaders,
  });
  assert.equal(error.status, 500);
  const errorBody = await error.text();
  assert.match(errorBody, /That didn’t go through/);
  assert.equal(errorBody.includes("fixture-private-diagnostic"), false);
  const unavailable = createOyster({
    ...host,
    pageAssets: () => Promise.reject(new Error("fixture-private-assets")),
  });
  const response = await unavailable.request("/login", {
    headers: documentHeaders,
  });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /That didn’t go through/);
});

test("approved shells redirect; ordinary, missing, disabled and unapproved homes leave owner recovery", async () => {
  const approved = await homePageFixture({ shellModule: true, approved: true });
  assert.equal(
    (await approved.request("/")).headers.get("Location"),
    "/apps/desktop/",
  );
  const host = await computerHost(
    { actor: { kind: "member", memberId: "fixture" }, role: "owner" },
    null,
    { displayName: "Hello <mushroom>" },
  );
  const ordinary = createOyster({
    ...host,
    homeInstallationId: "context-probe",
  });
  const ordinaryRoot = await ordinary.request("/");
  assert.equal(ordinaryRoot.status, 200);
  assert.equal(ordinaryRoot.headers.get("Location"), null);
  assert.doesNotMatch(
    await ordinaryRoot.text(),
    /App access|Review desktop access|class="app-grid"/,
  );
  const missing = createOyster({ ...host, homeInstallationId: "missing" });
  const body = await (await missing.request("/")).text();
  assert.match(body, /Your desktop can’t open/);
  assert.doesNotMatch(body, /needs a hand|caps-trading-card/);
  assert.match(body, /class="pane-row"/);
  assert.doesNotMatch(
    body,
    /context-probe|App access|Review desktop access|class="app-grid"/,
  );
  assert.equal(body.includes("rel_contextprobe"), false);
  const disabled = createOyster({
    ...host,
    homeInstallationId: "context-probe",
    installations: {
      ...host.installations,
      get: async (id) => {
        const current = await host.installations.get(id);
        return current && { ...current, status: "disabled" };
      },
      list: async () => [],
    },
  });
  assert.match(
    await (await disabled.request("/")).text(),
    /Your desktop can’t open/,
  );
  const unapproved = await homePageFixture({
    shellModule: true,
    approved: false,
  });
  const response = await unapproved.request("/");
  assert.equal(response.status, 200);
  const unapprovedBody = await response.text();
  assert.match(
    unapprovedBody,
    /Your desktop needs approval before it can open/,
  );
  assert.match(
    unapprovedBody,
    /href="\/api\/installations\/desktop\/grants"[^>]*>Review desktop access/,
  );
  assert.doesNotMatch(unapprovedBody, /class="app-grid"|>App access</);
  const memberBody = await (
    await unapproved.request("/", { headers: { "x-who": "member" } })
  ).text();
  assert.doesNotMatch(memberBody, /Review desktop access/);
});

test("the helper remains single-use, with a real manual POST and a key-free used-link page", async () => {
  const helper = await startSignInLink({
    oysterUrl: "http://127.0.0.1:8787",
    key,
  });
  try {
    assert.equal(helper.url.includes(key), false);
    const first = await fetch(helper.url);
    assert.equal(first.status, 200);
    const body = await first.text();
    assert.match(body, /Opening your Oyster/);
    assert.match(body, /action="http:\/\/127.0.0.1:8787\/login"/);
    assert.match(body, /type="submit"/);
    assert.ok(body.includes(key));
    const second = await fetch(helper.url, { redirect: "manual" });
    assert.equal(second.status, 302);
    assert.equal(
      second.headers.get("Location"),
      "http://127.0.0.1:8787/login?link=used",
    );
    assert.equal(second.headers.get("Cache-Control"), "no-store");
    assert.equal((await second.text()).includes(key), false);
    assert.equal(
      (await fetch(new Request(helper.url, { method: "POST" }))).status,
      404,
    );
  } finally {
    await helper.close();
  }
});

test("permissions documents show identity and a safe exit before scripts load; JSON remains the grant contract", async () => {
  const app = await homePageFixture({ approved: false });
  const path = "/api/installations/desktop/grants";
  const before = await (
    await app.request(path, { headers: { Accept: "application/json" } })
  ).json();
  const response = await app.request(path, { headers: documentHeaders });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Choose what this App can do/);
  assert.match(html, /Back to Apps/);
  assert.match(html, /<noscript>/);
  assert.match(html, /Needs review/);
  assert.match(html, /Full access to your Team and every App/);
  assert.match(html, /Only pick a shell you trust/);
  // A switch saves at once, so the page never speaks of leaving without saving.
  assert.match(html, /To decline, return to Apps\./);
  assert.ok(html.includes(before.artifactDigest));
  // The card's steps name only what the page shows before Details opens.
  assert.match(html, /Check the App’s name; id and Release are in Details\./);
  // The permission comes first; ids and the Release hash wait under Details.
  const details = html.indexOf("<summary>Details</summary>");
  assert.ok(details > html.indexOf("Needs review"));
  assert.ok(html.indexOf(before.artifactDigest) > details);
  assert.match(html, /login-fonts\.css/);
  assert.equal(
    html.includes('action="/api/installations/desktop/grants"'),
    false,
  );
  const after = await (
    await app.request(path, { headers: { Accept: "application/json" } })
  ).json();
  assert.deepEqual(
    after,
    before,
    "viewing or leaving consent grants no authority",
  );
});

test("a port preview opens only from the owner's click on a styled confirm page", async () => {
  const host = await computerHost(null, null);
  const path = "/computers/workspace/ports/5173";
  assert.equal(
    (await createOyster(host).request(path, { headers: documentHeaders }))
      .status,
    404,
  );
  const response = await createOyster({
    ...host,
    portPreviewEntry: true,
  }).request(path, { headers: documentHeaders });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Referrer-Policy"), "same-origin");
  assert.equal(
    response.headers.get("Cross-Origin-Opener-Policy"),
    "same-origin",
  );
  const policy = response.headers.get("Content-Security-Policy") ?? "";
  // Only the host's own same-origin illustration module may run.
  assert.match(policy, /script-src 'self';/);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-ancestors 'none'/);
  const body = await response.text();
  assert.match(body, /Open this preview\?/);
  assert.match(body, /port-preview\.js/);
  // The owner checks the real target: the port and Computer from the route.
  assert.match(
    body,
    /An App asked to open port 5173 on Computer workspace, signed in as you\./,
  );
  assert.match(body, /rel="stylesheet"/);
  assert.match(
    body,
    /method="post" action="\/computers\/workspace\/ports\/5173"/,
  );
  assert.match(
    body,
    /type="submit"[^>]*disabled[^>]*><span class="contents">Open preview</,
  );
  for (const invalid of [
    "/computers/workspace/ports/0",
    "/computers/workspace/ports/05173",
    "/computers/workspace/ports/70000",
  ])
    assert.equal(
      (
        await createOyster({ ...host, portPreviewEntry: true }).request(
          invalid,
          { headers: documentHeaders },
        )
      ).status,
      404,
      invalid,
    );
  const escaped = await createOyster({
    ...host,
    portPreviewEntry: true,
  }).request("/computers/a%3Cb/ports/5173", { headers: documentHeaders });
  assert.equal(escaped.status, 200);
  assert.match(await escaped.text(), /a&lt;b/);
  // Nothing on the page submits the form for the owner: no inline script runs.
  for (const script of body.match(/<script[^>]*>/g) ?? [])
    assert.match(script, /src="[^"]+"/);
});

test("preview Computer names are shown only to the selected Computer's owner", async () => {
  const name = "Levi’s <Studio> Computer";
  for (const [principal, target, named] of [
    [null, "workspace", false],
    [
      { actor: { kind: "member", memberId: "owner" }, role: "owner" },
      "workspace",
      true,
    ],
    [
      { actor: { kind: "member", memberId: "member" }, role: "member" },
      "workspace",
      false,
    ],
    [
      { actor: { kind: "member", memberId: "owner" }, role: "owner" },
      "other",
      false,
    ],
  ]) {
    const host = await computerHost(principal, "workspace");
    const response = await createOyster({
      ...host,
      computerName: name,
      portPreviewEntry: true,
    }).request(`/computers/${target}/ports/5173`, { headers: documentHeaders });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.equal(
      body.includes('data-computer-name="Levi’s &lt;Studio&gt; Computer"'),
      named,
    );
    assert.equal(body.includes("Levi’s <Studio> Computer"), false);
    const metadata = await createOyster({
      ...host,
      computerName: name,
      portPreviewEntry: true,
    }).request(`/computers/${target}/ports/5173`, {
      headers: { Accept: "application/json" },
    });
    assert.equal(metadata.headers.get("Cache-Control"), "no-store");
    assert.equal(
      (await metadata.json()).computerName,
      named ? name : undefined,
    );
  }
});

test("owner directory names skipped Apps, keeps healthy Apps usable and clears after ordinary Release selection", async () => {
  const fixture = await skippedAppsFixture();
  const response = await fixture.app.request("/api/workbench/directory");
  assert.equal(response.status, 200);
  const directory = await response.json();
  assert.deepEqual(directory.needsUpdate, [
    {
      installationId: "old-notes",
      appId: "app_oldnotes",
      displayName: "Old Notes",
      icon: "inkcap",
      reinstallCommand:
        "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id old-notes",
      reinstallHint: "Build again; put the folder path after install.",
      cause: "invalid_release",
    },
  ]);
  assert.deepEqual(directory.apps.map((app) => app.displayName).sort(), [
    "Diary",
    "Notes",
    "Tourtois",
  ]);
  assert.equal((await fixture.app.request("/apps/notes/")).status, 200);
  for (const [who, status] of [
    ["key", 403],
    ["member", 403],
    ["guest", 401],
  ]) {
    const refused = await fixture.app.request("/api/workbench/directory", {
      headers: { "x-who": who },
    });
    assert.equal(refused.status, status);
    assert.equal((await refused.text()).includes("old-notes"), false);
  }
  const catalog = await fixture.catalog();
  assert.equal(catalog.grants["computer:workspace"], "write");
  assert.equal(catalog.grants["oyster-app:notes"], "write");
  assert.equal(catalog.grants["oyster-app:diary"], "write");
  assert.equal(catalog.grants["oyster-app:old-notes"], undefined);
  await fixture.assertRetained();
  await fixture.correctSelection();
  const refreshed = await (
    await fixture.app.request("/api/workbench/directory")
  ).json();
  assert.equal(refreshed.needsUpdate?.length ?? 0, 0);
  assert.equal(
    refreshed.apps.some((app) => app.displayName === "Old Notes"),
    true,
  );
  assert.equal(
    (await fixture.catalog()).grants["oyster-app:old-notes"],
    "write",
  );
  await fixture.assertRetained();
});

test("a trial still installing its desktop shows progress and watches for readiness", async () => {
  const app = await homePageFixture({
    home: "tourtois",
    rootDirectory: (directory) => ({
      ...directory,
      roles: {},
      installing: [
        {
          installationId: "tourtois",
          displayName: "Tourtois",
          state: "installing",
        },
      ],
    }),
  });
  const response = await app.request("/");
  const body = await response.text();
  assert.match(body, /Preparing your desktop/);
  assert.match(body, /data-desktop-installing="tourtois"/);
  assert.doesNotMatch(body, /Your desktop can’t open/);
});

test("desktop preparation does not present unrelated App access as an approval blocker", async () => {
  for (const approved of [true, false]) {
    const app = await homePageFixture({
      home: "tourtois",
      approved,
      rootDirectory: (directory) => ({
        ...directory,
        roles: {},
        installing: [
          {
            installationId: "tourtois",
            displayName: "Tourtois",
            state: "installing",
          },
        ],
      }),
    });
    const body = await (await app.request("/")).text();
    assert.match(body, /Preparing your desktop/);
    assert.doesNotMatch(body, /class="app-grid"|App access/);
  }
});

test("desktop recovery keeps the App directory on the ordinary host home", async () => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "fixture" }, role: "owner" },
    null,
    { displayName: "Notes" },
  );
  const app = createOyster(host);
  const body = await (await app.request("/")).text();
  assert.match(body, /class="app-grid"/);
  assert.match(body, /App access/);
});
