// An owner route that changes something answers only the page it was served
// to: another page in the same browser, even on another local port, is refused.
/* global Request, btoa */
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelKeyRoutes } from "../dist/agents.js";
import { registerHooks } from "node:module";
import { URL } from "node:url";
import { serveHost } from "../dist/authorization.js";
import { createOyster } from "../dist/host.js";
import { ownerKeyAuth } from "../dist/auth.js";
import { memoryOwnerSessions } from "./memory-owner-sessions.mjs";
import { computerHost } from "./computer-host.fixture.mjs";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: new URL("../dist/testing/workers-runtime.js", import.meta.url)
          .href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { oysterWorkerHost } = await import("../dist/workers.js");
hooks.deregister();

const principal = {
  actor: { kind: "member", memberId: "owner" },
  role: "owner",
};
const body = JSON.stringify({
  provider: "anthropic",
  label: "mine",
  apiKey: "sk-test-not-a-real-key",
});

function host(publicOrigin = null) {
  const sealed = [];
  const agents = {
    sealModelKey: async (input) => {
      sealed.push(input);
      return { error: "invalid_key" };
    },
  };
  const routes = serveHost(
    modelKeyRoutes(agents),
    () => Promise.resolve({ kind: "admitted", principal }),
    {
      liveKey: () => Promise.resolve(null),
      appToolPolicy: () => null,
      publicOrigin,
    },
  );
  const post = (url, headers = {}) =>
    routes.fetch(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
    );
  return { sealed, post };
}

const local = "http://127.0.0.1:8787/api/model-keys";

test("a page on another local port cannot add a model key", async () => {
  const { sealed, post } = host();
  const response = await post(local, { origin: "http://127.0.0.1:9999" });
  assert.equal(response.status, 403);
  assert.deepEqual(sealed, []);
});

test("a cross-site fetch is refused whatever its Origin says", async () => {
  const { sealed, post } = host();
  const response = await post(local, {
    origin: "http://127.0.0.1:8787",
    "sec-fetch-site": "cross-site",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(sealed, []);
});

test("the Oyster's own page, a command-line call and a request naming no Origin still work", async () => {
  for (const [url, headers] of [
    [local, { origin: "http://127.0.0.1:8787" }],
    [local, {}],
    [
      "https://oyster.shiit.app/api/model-keys",
      { origin: "https://oyster.shiit.app", "sec-fetch-site": "same-origin" },
    ],
  ]) {
    const { sealed, post } = host();
    await post(url, headers);
    assert.equal(sealed.length, 1, `${url} ${JSON.stringify(headers)}`);
  }
});

test("a page on another port of the same machine is refused even though the browser calls it same-site", async () => {
  const { sealed, post } = host();
  const response = await post(local, {
    origin: "http://127.0.0.1:9999",
    "sec-fetch-site": "same-site",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(sealed, []);
});

test("an address typed by hand with an Origin is refused", async () => {
  const { sealed, post } = host();
  const response = await post(local, {
    origin: "http://127.0.0.1:8787",
    "sec-fetch-site": "none",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(sealed, []);
});

test("a proxy that rewrites the Host still passes the Oyster's own page", async () => {
  // The Worker sees http://localhost:8787; the browser's page is the public origin.
  const { sealed, post } = host();
  await post("http://localhost:8787/api/model-keys", {
    origin: "https://oyster.shiit.app",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(sealed.length, 1);
});

test("without Sec-Fetch-Site an Origin must be the request's own or the configured public one", async () => {
  const internal = "http://localhost:8787/api/model-keys";
  const configured = host("https://oyster.shiit.app");
  await configured.post(internal, { origin: "https://oyster.shiit.app" });
  assert.equal(configured.sealed.length, 1);
  const other = host("https://oyster.shiit.app");
  const response = await other.post(internal, {
    origin: "https://evil.example",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(other.sealed, []);
});

test("behind a proxy that strips Sec-Fetch-Site: the public origin and the request's own origin work, any other is refused", async () => {
  const publicOrigin = "https://oyster.shiit.app";
  const cases = [
    // (a) the configured public origin, the proxy reaching the Oyster by an internal address
    ["http://10.0.0.5:8787/api/model-keys", publicOrigin, true],
    // (b) the request's own origin: the proxy forwards the public Host
    [`${publicOrigin}/api/model-keys`, publicOrigin, true],
    // (b) the same with no public origin configured
    ["https://oyster.example/api/model-keys", "https://oyster.example", true],
    // (c) anything else
    ["http://10.0.0.5:8787/api/model-keys", "https://evil.example", false],
    [`${publicOrigin}/api/model-keys`, "https://evil.example", false],
    ["http://10.0.0.5:8787/api/model-keys", "null", false],
  ];
  for (const [url, origin, allowed] of cases) {
    const { sealed, post } = host(
      url.startsWith("https://oyster.example") ? null : publicOrigin,
    );
    const response = await post(url, { origin });
    assert.equal(response.status === 403, !allowed, `${origin} to ${url}`);
    assert.equal(sealed.length, allowed ? 1 : 0, `${origin} to ${url}`);
  }
});

test("the Worker host carries OYSTER_ORIGIN, so its own public page is accepted behind a rewritten address", async () => {
  const key = "same-origin-owner-secret-123456789";
  const native = oysterWorkerHost(
    {
      OYSTER_OWNER_KEY: key,
      OYSTER_ORIGIN: "https://oyster.test",
      RELEASES: {},
      REGISTRY: { getByName: () => ({ get: () => null }) },
    },
    ownerKeyAuth(key, "owner", memoryOwnerSessions()),
  );
  const base = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
    { capabilities: ["approvals"] },
    native.capabilities,
  );
  const app = createOyster({
    ...base,
    auth: native.auth,
    publicOrigin: native.publicOrigin,
  });
  const list = (origin) =>
    app.request("http://127.0.0.1:8787/approvals/list", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "X-Oyster-Installation": "context-probe",
        "Content-Type": "application/json",
        Origin: origin,
      },
      body: JSON.stringify({ limit: 1 }),
    });
  assert.notEqual((await list("https://oyster.test")).status, 403);
  const foreign = await list("https://elsewhere.test");
  assert.equal(foreign.status, 403);
  assert.deepEqual(await foreign.json(), {
    error: "origin_mismatch",
    message: "This request didn't come from your Oyster's page.",
  });
});

test("the Git door refuses a change another page sends whatever credential rides along, and never challenges it", async () => {
  const base = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
    {},
    [],
  );
  let looked = 0;
  const app = createOyster({
    ...base,
    auth: {
      ...base.auth,
      authenticate: (request) => {
        looked += 1;
        return base.auth.authenticate(request);
      },
    },
    publicOrigin: "https://oyster.test",
    git: { writerOf: () => null, git: () => null },
  });
  const push = async (headers) => {
    looked = 0;
    const response = await app.request(
      "https://oyster.test/git/probe/repo.git/git-receive-pack",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-git-receive-pack-request",
          ...headers,
        },
        body: "0000",
      },
    );
    return { response, looked };
  };
  const elsewhere = {
    origin: "http://127.0.0.1:9999",
    "sec-fetch-site": "same-site",
  };
  const key = `Bearer ${"k".repeat(20)}`;
  // A remembered Basic login or session another page makes the browser resend.
  const basic = `Basic ${btoa(`owner:${"k".repeat(20)}`)}`;
  for (const credential of [
    {},
    { authorization: key },
    { authorization: basic },
    { cookie: "oyster_session=remembered" },
  ]) {
    const { response, looked } = await push({ ...credential, ...elsewhere });
    assert.equal(response.status, 403, JSON.stringify(credential));
    assert.deepEqual(await response.json(), {
      error: "origin_mismatch",
      message: "This request didn't come from your Oyster's page.",
    });
    assert.equal(response.headers.get("www-authenticate"), null);
    assert.equal(looked, 0, "no credential is read");
  }
  // Reads too: a 401 would let another page make the browser ask for the key.
  const read = async (headers) => {
    looked = 0;
    const response = await app.request(
      "https://oyster.test/git/probe/repo.git/info/refs?service=git-receive-pack",
      { headers },
    );
    return { response, looked };
  };
  for (const headers of [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site", authorization: basic },
    elsewhere,
  ]) {
    const { response, looked } = await read(headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assert.equal(response.headers.get("www-authenticate"), null);
    assert.equal(looked, 0, "no credential is read");
  }
  // The git command line, and the owner typing the address, are still asked.
  for (const headers of [{}, { "sec-fetch-site": "none" }]) {
    const { response } = await read(headers);
    assert.equal(response.status, 401, JSON.stringify(headers));
    assert.match(response.headers.get("www-authenticate") ?? "", /^Basic /u);
  }
  // The Oyster's own page, and the git command line (no Origin, no
  // Sec-Fetch-Site) with a key: the credential is read.
  for (const headers of [
    { origin: "https://oyster.test", "sec-fetch-site": "same-origin" },
    { authorization: key },
    { authorization: basic },
  ]) {
    const { response, looked } = await push(headers);
    assert.equal(response.status, 401, JSON.stringify(headers));
    assert.equal(looked, 1);
  }
});
