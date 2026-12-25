import assert from "node:assert/strict";
import console from "node:console";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { URL, URLSearchParams } from "node:url";
import { computerHost } from "../computer-host.fixture.mjs";
import { memoryOwnerSessions } from "../memory-owner-sessions.mjs";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: new URL("../../dist/testing/workers-runtime.js", import.meta.url)
          .href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { standaloneComputerCapabilities } =
  await import("../../dist/standalone/computer.js");
hooks.deregister();
const { createOyster } = await import("../../dist/host.js");
const { ownerOrKeyAuth } = await import("../../dist/auth.js");

const origin = "https://oyster.example";
const ownerKey = "fixture owner ".repeat(3);

/** One end of a socket pair: what it was told to close with. */
class Socket extends globalThis.EventTarget {
  static OPEN = 1;
  readyState = 1;
  closed = null;
  sent = [];
  accept() {
    this.accepted = true;
  }
  send(data) {
    this.sent.push(data);
  }
  close(code, reason) {
    if (this.readyState !== Socket.OPEN) return;
    this.readyState = 3;
    this.closed = { code, reason };
  }
}

/** Node has no 101 Response; this one carries the socket as workerd's does. */
const NativeResponse = globalThis.Response;
class UpgradeResponse extends NativeResponse {
  // The host tells a refusal from an admission by `instanceof Response`.
  static [Symbol.hasInstance](value) {
    return value instanceof NativeResponse;
  }
  constructor(body, init = {}) {
    super(body, { ...init, status: init.status === 101 ? 200 : init.status });
    if (init.status === 101)
      Object.defineProperties(this, {
        status: { value: 101 },
        webSocket: { value: init.webSocket },
      });
  }
}

/** The whole host with the real owner, session and key sign-in. */
async function oyster(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const real = {
    Response: globalThis.Response,
    WebSocket: globalThis.WebSocket,
    WebSocketPair: globalThis.WebSocketPair,
  };
  t.after(() => Object.assign(globalThis, real));
  t.mock.method(console, "warn", () => undefined);
  const pairs = [];
  Object.assign(globalThis, {
    Response: UpgradeResponse,
    WebSocket: Socket,
    WebSocketPair: class {
      0 = new Socket();
      1 = new Socket();
      constructor() {
        pairs.push(this);
      }
    },
  });
  const env = {
    COMPUTER: {
      getByName: () => ({
        fetch: async () =>
          new UpgradeResponse(null, { status: 101, webSocket: new Socket() }),
      }),
    },
  };
  const host = await computerHost(
    null,
    "host-workspace",
    {},
    standaloneComputerCapabilities(env, { computerId: "host-workspace" }, {}),
  );
  const keys = new Set(["laptop"]);
  const computers = new Set(["laptop"]);
  /** Keys that may change an App's data, not only read it. */
  const writers = new Set(["laptop"]);
  const failures = { sessions: false };
  const sessions = memoryOwnerSessions();
  const auth = ownerOrKeyAuth(
    ownerKey,
    "owner",
    {
      ...sessions,
      owner: (digest, now) =>
        failures.sessions
          ? Promise.reject(new Error("Session store is busy"))
          : sessions.owner(digest, now),
    },
    // The key store's answers, as `OysterKeys` gives them.
    () => ({
      verify: async () =>
        keys.has("laptop")
          ? {
              kind: "ok",
              value: {
                keyId: "laptop",
                owner: "owner",
                scope: {
                  grants: [
                    { capability: "apps.use", targets: { kind: "all" } },
                  ],
                },
              },
            }
          : { kind: "error", error: { code: "invalid_key" } },
      touch: async () => ({ kind: "ok" }),
    }),
  );
  host.auth = auth;
  host.publicOrigin = origin;
  host.keys = {
    live: async (keyId) =>
      keys.has(keyId)
        ? {
            keyId,
            owner: "owner",
            grantVersion: 1,
            grants: [
              {
                capability: writers.has(keyId) ? "apps.use" : "apps.read",
                targets: { kind: "all" },
              },
              ...(computers.has(keyId)
                ? [{ capability: "computer.use", targets: { kind: "all" } }]
                : []),
            ],
          }
        : null,
  };
  host.appToolPolicy = async () => ({
    level: "write",
    revision: "fixture-key-1",
    grantedBy: "owner",
  });
  const app = createOyster(host);
  /** Sign in, from a browser that may still hold an earlier sign-in. */
  const signIn = async (previous) => {
    const headers = { Origin: origin };
    if (previous !== undefined) headers.Cookie = previous;
    const response = await auth.login(
      new globalThis.Request(`${origin}/login`, {
        method: "POST",
        headers,
        body: new URLSearchParams({ key: ownerKey }),
      }),
    );
    return response.headers.get("Set-Cookie").split(";")[0];
  };
  const terminal = async (credential) => {
    const response = await app.request(
      `${origin}/computer/terminal?session=one&cols=80&rows=24&oysterInstallation=context-probe`,
      { headers: { Upgrade: "websocket", Origin: origin, ...credential } },
    );
    assert.equal(response.status, 101, await response.clone().text());
    return pairs.at(-1)[1];
  };
  /** Let `seconds` pass, settling each access check as it falls due. */
  const pass = async (seconds) => {
    for (let second = 0; second < seconds; second += 1) {
      t.mock.timers.tick(1000);
      // A check hashes the session on the thread pool: each digest of our
      // own queues behind it, so the check has settled when the last returns.
      for (let turn = 0; turn < 5; turn += 1) {
        await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(1));
        await nextTurn();
      }
    }
  };
  return {
    host,
    auth,
    keys,
    computers,
    writers,
    failures,
    signIn,
    terminal,
    pass,
  };
}

const signedOut = {
  code: 4403,
  reason: "Your sign-in ended. Sign in again.",
};

for (const [name, leave] of [
  ["sign out", "logout"],
  ["sign out everywhere", "logoutEverywhere"],
]) {
  test(`${name} closes an open terminal within one check`, async (t) => {
    const { auth, signIn, terminal, pass } = await oyster(t);
    const Cookie = await signIn();
    const socket = await terminal({ Cookie });
    await auth[leave](
      new globalThis.Request(`${origin}/logout`, {
        method: "POST",
        headers: { Cookie, Origin: origin },
      }),
    );
    await pass(16);
    assert.deepEqual(socket.closed, signedOut);
  });
}

for (const [name, port, reason] of [
  ["revoking it", "keys", "This key was revoked or has expired."],
  [
    "taking its Computer away",
    "computers",
    "This key no longer reaches this Computer.",
  ],
  [
    "narrowing it to reading the App",
    "writers",
    "This key no longer reaches this Computer.",
  ],
]) {
  test(`a key opens a terminal, and ${name} closes that terminal`, async (t) => {
    const fixture = await oyster(t);
    const socket = await fixture.terminal({
      Authorization: "Bearer named-key",
      "X-Oyster-Installation": "context-probe",
    });
    await fixture.pass(40);
    assert.equal(socket.closed, null);
    fixture[port].delete("laptop");
    await fixture.pass(16);
    assert.deepEqual(socket.closed, { code: 4403, reason });
  });
}

for (const [name, change] of [
  ["disabled", (installation) => ({ ...installation, status: "disabled" })],
  ["uninstalled", () => null],
  [
    "no longer allowed computer.execute",
    (installation) => ({
      ...installation,
      authority: { ...installation.authority, approvedGrants: [] },
    }),
  ],
]) {
  test(`an App ${name} loses its open terminal`, async (t) => {
    const { host, signIn, terminal, pass } = await oyster(t);
    const socket = await terminal({ Cookie: await signIn() });
    const installation = await host.installations.get("context-probe");
    host.installations.get = async () => change(installation);
    await pass(16);
    assert.deepEqual(socket.closed, {
      code: 4403,
      reason: "This App no longer has access to the Computer.",
    });
  });
}

test("signing in again ends the old sign-in's terminal, not the new one's", async (t) => {
  const { signIn, terminal, pass } = await oyster(t);
  const first = await signIn();
  const old = await terminal({ Cookie: first });
  const second = await signIn(first);
  await pass(16);
  assert.deepEqual(old.closed, signedOut);
  const again = await terminal({ Cookie: second });
  await pass(40);
  assert.equal(again.closed, null);
});

test("a signed-in owner's terminal stays open across many checks", async (t) => {
  const { signIn, terminal, pass } = await oyster(t);
  const socket = await terminal({ Cookie: await signIn() });
  await pass(200);
  assert.equal(socket.closed, null);
});

test("a check that cannot be read is retried, and only the lease's end closes", async (t) => {
  const { failures, signIn, terminal, pass } = await oyster(t);
  const Cookie = await signIn();
  const recovered = await terminal({ Cookie });
  failures.sessions = true;
  // Three checks fail; the next, inside the lease, succeeds.
  await pass(40);
  assert.equal(recovered.closed, null);
  failures.sessions = false;
  await pass(60);
  assert.equal(recovered.closed, null);
  failures.sessions = true;
  await pass(61);
  assert.deepEqual(recovered.closed, {
    code: 4403,
    reason: "terminal authority ended",
  });
});
