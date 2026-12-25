/* global Request, Response, console, DOMException */
// Guest Apps produce ordinary HTTP responses. They must never control the
// browser's Oyster session, origin policy, or service-worker scope.
import assert from "node:assert/strict";
import { withBackendConstruction } from "./boot-construction.fixture.ts";
import { test } from "node:test";
import { createOyster } from "../dist/host.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { failureDiagnostic } from "../dist/cause-class.js";
import { describeAppError, readAppFailure } from "@fungi.computer/agar/errors";
import { AppFailure } from "@fungi.computer/agar/failure-effect";
import { computerHost } from "./computer-host.fixture.mjs";
import { registerHooks } from "node:module";
import { URL } from "node:url";
import { setImmediate } from "node:timers/promises";
import * as Schema from "effect/Schema";
import {
  gitPushSubject,
  invocationFactsSchema,
  APP_INVOCATION_CEILING_MS,
} from "../dist/invocation.js";

const installation = {
  installationId: "guest",
  instanceId: instanceIds.instance.generate(),
  release: { appId: "app_guest", releaseId: "rel_guest" },
  authorityVersion: 1,
  status: "enabled",
};
const hostileHeaders = {
  "Set-Cookie": "oyster_session=guest; Path=/",
  "Set-Cookie2": "session=guest; Path=/",
  "Clear-Site-Data": '"*"',
  "Strict-Transport-Security": "max-age=0",
  "Public-Key-Pins": 'pin-sha256="guest"',
  "Service-Worker-Allowed": "/",
  "Content-Security-Policy": "default-src * 'unsafe-inline'",
  "Content-Security-Policy-Report-Only": "report-uri https://guest.invalid/",
  "Access-Control-Allow-Origin": "*",
  Location: "https://guest.invalid/",
  Refresh: "0;url=https://guest.invalid/",
  "X-Guest-Extension": "must not pass by default",
};
const guestResponse = () =>
  new Response("guest payload", {
    status: 202,
    headers: {
      ...hostileHeaders,
      "Content-Type": "text/plain",
      "Content-Language": "en",
    },
  });
async function server() {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const installed = await host.installations.get("context-probe");
  return createOyster({
    ...host,
    auth: {
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
      login: async () =>
        new Response(null, {
          status: 303,
          headers: {
            "Set-Cookie": "host_session=trusted; Path=/",
            Location: "/",
          },
        }),
    },
    installations: {
      get: async () => ({ ...installed, installationId: "guest" }),
      list: async () => [{ ...installed, installationId: "guest" }],
    },
    instances: { get: () => ({ fetch: async () => guestResponse() }) },
  });
}
test("guest backend responses retain content but cannot set host headers", async () => {
  const response = await (
    await server()
  ).request("/apps/guest/backend", {
    method: "PUT",
    body: "input",
  });
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "guest payload");
  assert.equal(response.headers.get("Content-Type"), "text/plain");
  assert.equal(response.headers.get("Content-Language"), "en");
  for (const name of Object.keys(hostileHeaders)) {
    if (name === "Content-Security-Policy") continue;
    assert.equal(response.headers.get(name), null, `guest controlled ${name}`);
  }
  assert.equal(
    response.headers.get("Content-Security-Policy"),
    "sandbox; default-src 'none'",
  );
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  const login = await (await server()).request("/login", { method: "POST" });
  assert.equal(login.headers.get("Set-Cookie"), "host_session=trusted; Path=/");
});

// The native loader is the system boundary: its configuration is what the
// runtime enforces, for both HTTP and RPC guest entrypoints.
const { DatabaseSync } = await import("node:sqlite");
const Effect = await import("effect/Effect");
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
const {
  cloudflareAppGuest,
  createCloudflareAppInstance,
  createCloudflareInvocationGate,
} = await import("../dist/cloudflare.js");
hooks.deregister();
const readMethod = {
  description: "Read",
  input: { type: "object" },
  output: { type: "object" },
  effect: "read",
  requires: [],
};
const readMethodFacts = { method: { name: "read.one", effect: "read" } };

function nativeFixture(
  t,
  limits,
  initialFailure,
  bootUi = () => Promise.resolve(null),
) {
  let failure = initialFailure;
  const aborts = [];
  /** Invocations parked until the test settles them, oldest first. */
  const holds = [];
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const configurations = [];
  const ids = [];
  const selected = {
    instanceId: installation.instanceId,
    appId: "app_guest",
    releaseId: "rel_guest",
    authorityVersion: 1,
    owner: { kind: "installation", id: "guest" },
  };
  const context = {
    id: { name: selected.instanceId },
    storage: {
      sql: {
        exec: (query, ...args) => {
          const rows = database.prepare(query).all(...args);
          return { toArray: () => rows };
        },
      },
    },
    facets: {
      get: (_name, prepare) => {
        prepare();
        return {
          http: async () => {
            if (failure) throw failure;
            const response = guestResponse();
            return {
              status: response.status,
              statusText: response.statusText,
              headers: [...response.headers],
              body: response.body,
            };
          },
          invoke: async () => {
            const hold = holds.shift();
            const answer = await (hold?.entered(), hold?.settled);
            if (failure) throw failure;
            if (answer !== undefined) return answer.reply;
            return { kind: "ok", value: { ok: true } };
          },
        };
      },
      abort: (name, reason) => {
        aborts.push([name, reason]);
      },
      delete: () => undefined,
    },
  };
  const construction = withBackendConstruction(context.facets, {
    get: (id, configure) => {
      ids.push(id);
      configurations.push(configure());
      return { getDurableObjectClass: () => ({}) };
    },
  });
  // The gate and the Instance share one guest, as OysterInstance wires them.
  const guest = cloudflareAppGuest(construction.facets);
  const instance = createCloudflareAppInstance(
    { ...context, facets: construction.facets },
    construction.loader,
    () =>
      Effect.succeed({
        release: installation.release,
        digest: `sha256:${"a".repeat(64)}`,
        backend: {
          compatibilityDate: "2026-09-04",
          exportName: "Guest",
          code: "export class Guest {}",
          runtime: { kind: "durable-facet", stateSchema: 1 },
        },
      }),
    () => ({}),
    bootUi,
    limits,
    undefined,
    guest,
  );
  // Ordinary cohort-end stops are recorded here; a stop that cancels live
  // calls retires the shared guest, which records in `aborts`.
  const stops = [];
  const gate = createCloudflareInvocationGate(
    { facets: { abort: (name) => stops.push(name) } },
    () => Promise.resolve(),
    guest,
  );
  const run = (work, declared = {}) =>
    gate.run(
      Schema.decodeUnknownSync(invocationFactsSchema)({
        instanceId: selected.instanceId,
        selection: selected,
        artifactDigest: `sha256:${"a".repeat(64)}`,
        grants: [],
        ancestry: [],
        deadlineAt: Date.now() + APP_INVOCATION_CEILING_MS,
        subject: {
          kind: "call",
          ...declared,
          context: {
            scope: { kind: "standalone", tenant: "default" },
            computerId: null,
            actor: { kind: "member", memberId: "owner" },
          },
        },
      }),
      {},
      (frame) => Effect.runPromise(work(frame)),
    );
  return {
    instance,
    selected,
    configurations,
    ids,
    aborts,
    stops,
    probes: construction.probes,
    run,
    revoke: () => gate.revoke(),
    spend: guest.spend,
    fail: (cause) => {
      failure = cause;
    },
    /** Park the next guest invocation until `release` or `reject` settles it. */
    hold: () => {
      const { promise: entered, resolve: enter } = Promise.withResolvers();
      const { promise: settled, resolve, reject } = Promise.withResolvers();
      holds.push({ entered: enter, settled });
      return { entered, release: resolve, reject };
    },
  };
}

test("Instance HTTP responses also isolate host headers for non-Oyster callers", async (t) => {
  const { instance, selected, run } = nativeFixture(t);
  await Effect.runPromise(instance.apply({ ...selected, status: "enabled" }));
  const response = await run((frame) =>
    instance.fetch(frame, new Request("https://guest.internal/")),
  );
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("Clear-Site-Data"), null);
  assert.equal(await response.text(), "guest payload");
});

test("guest HTTP and method execution use explicit safe CPU and subrequest limits", async (t) => {
  const { instance, selected, configurations, ids, probes, run } =
    nativeFixture(t);
  await Effect.runPromise(instance.apply({ ...selected, status: "enabled" }));
  await run((frame) =>
    instance.fetch(frame, new Request("https://guest.internal/")),
  );
  await run((frame) =>
    instance.call(
      frame,
      {
        methods: {
          read: {
            description: "Read",
            input: { type: "object" },
            output: { type: "object" },
            effect: "read",
            requires: [],
          },
        },
      },
      "read",
      {},
    ),
  );
  assert.equal(configurations.length, 3);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].name, "candidate");
  assert.match(probes[0].loaderId, /^boot:/);
  assert.equal(ids[0], probes[0].loaderId);
  assert.equal(probes[0].completed, true);
  assert.equal(probes[0].aborted, true);
  assert.equal(probes[0].deleted, true);
  for (const configuration of configurations) {
    assert.deepEqual(configuration.limits, { cpuMs: 1000, subRequests: 50 });
    assert.equal(configuration.globalOutbound, null);
  }
});

test("createOyster carries custom budgets through its Instance directory to the loader", async (t) => {
  let native;
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const installed = await host.installations.get("context-probe");
  const app = createOyster({
    ...host,
    guestLimits: { cpuMs: 25, subRequests: 3 },
    auth: {
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
    },
    installations: {
      get: async () => ({ ...installed, installationId: "guest" }),
    },
    instances: {
      get: (_id, limits) => {
        native = nativeFixture(t, limits);
        return {
          fetch: async (_selection, request) => {
            await Effect.runPromise(
              native.instance.apply({ ...native.selected, status: "enabled" }),
            );
            return native.run((frame) => native.instance.fetch(frame, request));
          },
        };
      },
    },
  });
  assert.equal(
    (await app.request("/apps/guest/backend", { method: "PUT", body: "input" }))
      .status,
    202,
  );
  assert.equal(native.configurations.length, 2);
  assert.equal(native.probes.length, 1);
  assert.equal(native.probes[0].name, "candidate");
  assert.match(native.probes[0].loaderId, /^boot:/);
  assert.equal(native.ids[0], native.probes[0].loaderId);
  for (const configuration of native.configurations)
    assert.deepEqual(configuration.limits, { cpuMs: 25, subRequests: 3 });
});

test("different guest budgets cannot reuse the same loader cache entry", async (t) => {
  const a = nativeFixture(t, { cpuMs: 10, subRequests: 0 });
  const b = nativeFixture(t, { cpuMs: 20, subRequests: 1 });
  for (const fixture of [a, b]) {
    await Effect.runPromise(
      fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
    );
    await fixture.run((frame) =>
      fixture.instance.fetch(frame, new Request("https://guest.internal/")),
    );
  }
  for (const fixture of [a, b]) {
    assert.equal(fixture.ids.length, 2);
    assert.equal(fixture.probes.length, 1);
    assert.equal(fixture.probes[0].name, "candidate");
    assert.match(fixture.probes[0].loaderId, /^boot:/);
    assert.equal(fixture.ids[0], fixture.probes[0].loaderId);
  }
  assert.notEqual(a.ids[0], b.ids[0]);
  assert.notEqual(a.ids[1], b.ids[1]);
  for (const configuration of a.configurations)
    assert.deepEqual(configuration.limits, { cpuMs: 10, subRequests: 0 });
  for (const configuration of b.configurations)
    assert.deepEqual(configuration.limits, { cpuMs: 20, subRequests: 1 });
});

test("invalid guest budgets fail closed before an Oyster can accept requests", () => {
  for (const guestLimits of [
    { cpuMs: 0 },
    { cpuMs: Infinity },
    { cpuMs: 1.5 },
    { subRequests: -1 },
    { subRequests: NaN },
  ]) {
    assert.throws(() => createOyster({ guestLimits }));
  }
});

test("backend fetch and call log only a closed cause class and reject as the App's own failure", async (t) => {
  const privateName = new Error("synthetic private message");
  privateName.name = "synthetic private name";
  const cases = [
    [privateName, "Error"],
    [new TypeError("synthetic private message"), "TypeError"],
    [new RangeError("synthetic private message"), "RangeError"],
    [new SyntaxError("synthetic private message"), "SyntaxError"],
    [new DOMException("synthetic private message", "AbortError"), "AbortError"],
    [
      new DOMException("synthetic private message", "TimeoutError"),
      "TimeoutError",
    ],
    [
      new DOMException("synthetic private message", "synthetic private name"),
      "Other",
    ],
  ];
  const logs = [];
  t.mock.method(console, "error", (...args) => {
    logs.push(args);
  });
  for (const [cause, causeClass] of cases) {
    const { instance, selected, run } = nativeFixture(t, undefined, cause);
    await Effect.runPromise(instance.apply({ ...selected, status: "enabled" }));
    for (const operation of [
      (frame) => instance.fetch(frame, new Request("https://guest.internal/")),
      (frame) =>
        instance.call(
          frame,
          {
            methods: {
              read: {
                description: "Read",
                input: { type: "object" },
                output: { type: "object" },
                effect: "read",
                requires: [],
              },
            },
          },
          "read",
          {},
        ),
    ]) {
      logs.length = 0;
      let failure;
      await assert.rejects(run(operation), (error) => {
        failure = error;
        return (
          error instanceof AppFailure &&
          error.reason === "backend_error" &&
          error.cause === cause
        );
      });
      // One log line, under the ref the person sees.
      assert.deepEqual(logs, [
        [
          "AppInstance failure",
          {
            stage: "backend_execution",
            ref: failure.ref,
            reason: "backend_error",
            code: "failed",
            causeClass,
            recycled: true,
          },
        ],
      ]);
      // The Instance's own failure log never reads text a guest produced.
      assert.deepEqual(failureDiagnostic(cause), { causeClass });
    }
  }
});

test("a failed guest invocation is retired so the next frame loads a fresh isolate", async (t) => {
  // Live 2026-10-15: after one Bonsai merge call was canceled mid-invocation
  // (and one Workflows runWorkflow failed), every later call on that Instance
  // failed until the Durable Object was evicted, because each new facet was
  // rebuilt from the same memoized Loader isolate.
  const stuck = new Error("synthetic stuck isolate");
  const fixture = nativeFixture(t, undefined, stuck);
  await Effect.runPromise(
    fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
  );
  const read = (frame) =>
    fixture.instance.call(
      frame,
      {
        methods: {
          read: {
            description: "Read",
            input: { type: "object" },
            output: { type: "object" },
            effect: "read",
            requires: [],
          },
        },
      },
      "read",
      {},
    );
  const logs = [];
  t.mock.method(console, "error", (...args) => {
    logs.push(args);
  });
  // Applying the owner state already aborted the facet once.
  fixture.aborts.length = 0;
  await assert.rejects(
    fixture.run(read),
    (error) => error instanceof AppFailure && error.cause === stuck,
  );
  assert.equal(fixture.aborts.length, 1);
  assert.equal(fixture.aborts[0][0], "app");
  fixture.fail(undefined);
  await fixture.run(read);
  await fixture.run(read);
  assert.equal(fixture.probes.length, 1);
  assert.equal(fixture.probes[0].completed, true);
  assert.equal(fixture.probes[0].aborted, true);
  assert.equal(fixture.probes[0].deleted, true);
  assert.equal(fixture.ids.length, 4);
  assert.equal(fixture.probes[0].name, "candidate");
  assert.match(fixture.probes[0].loaderId, /^boot:/);
  assert.equal(fixture.ids[0], fixture.probes[0].loaderId);
  // The healthy-path loader id is unchanged: instance, digest and budget only.
  assert.equal(
    fixture.ids[1],
    `${fixture.selected.instanceId}:sha256:${"a".repeat(64)}:1000:50`,
  );
  assert.notEqual(fixture.ids[2], fixture.ids[1]);
  // A healthy guest keeps its isolate; only failures rotate the loader id.
  assert.equal(fixture.ids[3], fixture.ids[2]);
  assert.equal(fixture.aborts.length, 1);
  assert.equal(logs.length, 1);
});

test("a failed read lets the reads beside it finish, and the next one gets a fresh isolate", async (t) => {
  const fixture = nativeFixture(t);
  await Effect.runPromise(
    fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
  );
  t.mock.method(console, "error", () => undefined);
  const read = (frame) =>
    fixture.instance.call(
      frame,
      { methods: { "read.one": readMethod } },
      "read.one",
      {},
    );
  fixture.aborts.length = 0;
  const [failing, beside] = [fixture.hold(), fixture.hold()];
  const failed = fixture.run(read, readMethodFacts);
  const kept = fixture.run(read, readMethodFacts);
  await Promise.all([failing.entered, beside.entered]);
  const shared = fixture.ids.at(-1);
  failing.reject(new Error("one App call threw"));
  await assert.rejects(failed, AppFailure);
  assert.equal(fixture.aborts.length, 0, "the read beside it still runs");
  // A read that arrives now waits: the guest is replaced before it enters.
  const later = fixture.run(read, readMethodFacts);
  await setImmediate();
  assert.equal(fixture.ids.at(-1), shared);
  beside.release();
  assert.deepEqual(await kept, { kind: "ok", value: { ok: true } });
  assert.deepEqual(await later, { kind: "ok", value: { ok: true } });
  assert.equal(fixture.aborts.length, 1, "retired once, between the two");
  assert.notEqual(fixture.ids.at(-1), shared);
});

test("a push that asks to come again leaves the guest and the call beside it alone", async (t) => {
  const fixture = nativeFixture(t);
  await Effect.runPromise(
    fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
  );
  t.mock.method(console, "warn", () => undefined);
  fixture.aborts.length = 0;
  const [deferred, beside] = [fixture.hold(), fixture.hold()];
  const deliver = (eventId) =>
    fixture.run(
      (frame) =>
        fixture.instance.onGitPush(frame, {
          repository: "garden",
          writer: {
            kind: "actor",
            actor: { kind: "member", memberId: "owner" },
          },
          updates: [
            {
              ref: "refs/heads/main",
              before: "0".repeat(40),
              after: "a".repeat(40),
            },
          ],
          eventId,
        }),
      gitPushSubject({ runsBeside: ["git.push"] }, eventId),
    );
  const [again, landed] = [deliver("push_one"), deliver("push_two")];
  await Promise.all([deferred.entered, beside.entered]);
  deferred.release({
    reply: { kind: "again", reason: "Another push landed first." },
  });
  await assert.rejects(again, {
    code: "push_deferred",
    message: "The App asks for this push again later",
  });
  const shared = fixture.ids.at(-1);
  // Still the same running App: a third push enters beside the second.
  const third = fixture.hold();
  const last = deliver("push_three");
  await third.entered;
  assert.equal(fixture.ids.at(-1), shared);
  assert.equal(fixture.aborts.length, 0);
  for (const held of [beside, third]) held.release({ reply: undefined });
  await Promise.all([landed, last]);
});

test("a new budget lets the running calls finish and then replaces the guest once", async (t) => {
  const fixture = nativeFixture(t);
  await Effect.runPromise(
    fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
  );
  const read = (frame) =>
    fixture.instance.call(
      frame,
      { methods: { "read.one": readMethod } },
      "read.one",
      {},
    );
  fixture.aborts.length = 0;
  const running = fixture.hold();
  const kept = fixture.run(read, readMethodFacts);
  await running.entered;
  fixture.spend();
  assert.equal(fixture.aborts.length, 0);
  running.release();
  assert.deepEqual(await kept, { kind: "ok", value: { ok: true } });
  assert.equal(fixture.aborts.length, 1);
  // An idle guest is replaced as well, before the next call enters.
  const before = fixture.ids.at(-1);
  fixture.spend();
  await fixture.run(read, readMethodFacts);
  assert.equal(fixture.aborts.length, 2);
  assert.notEqual(fixture.ids.at(-1), before);
});

test("a frame the gate already stopped never retires the guest a later frame runs on", async (t) => {
  // Live 2026-12-18: Inkcap's files.sync preempted Bonsai's background sync
  // replay. The replay's guest call failed only after a files.tree read had
  // connected to the fresh guest, and retiring the guest then aborted that
  // read with "revoked", which Inkcap showed as "HTTP 502".
  const fixture = nativeFixture(t);
  await Effect.runPromise(
    fixture.instance.apply({ ...fixture.selected, status: "enabled" }),
  );
  const read = (frame) =>
    fixture.instance.call(
      frame,
      {
        methods: {
          read: {
            description: "Read",
            input: { type: "object" },
            output: { type: "object" },
            effect: "read",
            requires: [],
          },
        },
      },
      "read",
      {},
    );
  const logs = [];
  t.mock.method(console, "error", (...args) => {
    logs.push(args);
  });
  fixture.aborts.length = 0;
  const stopped = fixture.hold();
  const first = fixture.run(read);
  await stopped.entered;
  const cancelledId = fixture.ids.at(-1);
  await fixture.revoke();
  await assert.rejects(first, { name: "AppInstanceError", code: "revoked" });
  // The gate retired the cancelled guest before any later frame connected.
  assert.equal(fixture.aborts.length, 1);
  assert.equal(fixture.aborts[0][0], "app");
  const successor = fixture.hold();
  const second = fixture.run(read);
  await successor.entered;
  const successorId = fixture.ids.at(-1);
  // The successor never reuses the cancelled call's memoized isolate.
  assert.notEqual(successorId, cancelledId);
  // The cancelled call's guest fault lands late; it is logged, never retired.
  stopped.reject(new Error("boom"));
  await setImmediate();
  assert.equal(fixture.aborts.length, 1);
  successor.release();
  assert.deepEqual(await second, { kind: "ok", value: { ok: true } });
  // A healthy third frame keeps the successor's isolate.
  await fixture.run(read);
  assert.equal(fixture.ids.at(-1), successorId);
  assert.equal(fixture.aborts.length, 1);
  assert.ok(fixture.stops.length >= 1);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].stage, "backend_execution");
});

test("host-side Instance failures keep a bounded message and platform flags", () => {
  const platform = new Error("Too many subrequests.\nsecond line");
  Object.assign(platform, { remote: true, retryable: false, overloaded: true });
  assert.deepEqual(failureDiagnostic(platform), {
    causeClass: "Error",
    platform: ["remote", "overloaded"],
    message: "Too many subrequests.",
  });
  const long = new RangeError(`a\u0007${"x".repeat(400)}`);
  const bounded = failureDiagnostic(long);
  assert.equal(bounded.causeClass, "RangeError");
  assert.equal(bounded.message?.length, 240);
  assert.equal(bounded.message?.startsWith("a x"), true);
  assert.deepEqual(failureDiagnostic(new Error("")), { causeClass: "Error" });
  assert.deepEqual(failureDiagnostic("thrown text"), { causeClass: "Other" });
});

test("a failed execution answers its stated reason and ref, logged once by its producer", async (t) => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  t.after(() => {
    console.error = original;
  });
  const app = createOyster({
    ...host,
    instances: {
      get: () => ({
        call: async () => ({
          ok: false,
          code: "failed",
          causeClass: "RangeError",
          reason: "backend_error",
          ref: "a84992eb-a762-42e5-bb8b-0729433ca7fe",
        }),
      }),
    },
  });
  const response = await app.request("/apps/context-probe/methods/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: "App execution unavailable",
    reason: "backend_error",
    ref: "a84992eb-a762-42e5-bb8b-0729433ca7fe",
  });
  assert.deepEqual(logs, []);
});

test("a failure the owner explained answers the closed refusal body the page words", async () => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const app = createOyster({
    ...host,
    instances: {
      get: () => ({
        call: async () => ({
          ok: false,
          code: "failed",
          causeClass: "ZodError",
          reason: "binding_reply_invalid",
          ref: "frame_fixture",
        }),
      }),
    },
  });
  const response = await app.request("/apps/context-probe/methods/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 500);
  const failure = await readAppFailure(response.clone());
  assert.equal(failure.reason, "binding_reply_invalid");
  assert.equal(failure.ref, "frame_fixture");
  assert.deepEqual(await response.json(), {
    error: "App execution unavailable",
    reason: "binding_reply_invalid",
    ref: "frame_fixture",
  });
  assert.match(
    describeAppError(failure).message,
    /answer we couldn.t read.*ref frame_fixture/,
  );
});

test("a reused UI verdict never skips backend construction on prepare or apply", async (t) => {
  let uiReads = 0;
  const recordedUi = () => {
    uiReads++;
    return Promise.resolve({ kind: "passed" });
  };
  for (let index = 0; index < 2; index++) {
    const fixture = nativeFixture(t, undefined, undefined, recordedUi);
    const state = { ...fixture.selected, status: "enabled" };
    assert.deepEqual(await Effect.runPromise(fixture.instance.prepare(state)), {
      kind: "passed",
    });
    await Effect.runPromise(fixture.instance.apply(state));
    assert.equal(fixture.probes.length, 2);
    assert.ok(fixture.probes.every((probe) => probe.completed));
  }
  assert.equal(
    uiReads,
    2,
    "each preparation reads the verdict; apply still constructs without another UI read",
  );
});

test("an approval refusal reaches the App as a named 403 instead of host failure", async () => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const app = createOyster({
    ...host,
    instances: {
      get: () => ({
        call: async () => ({
          ok: false,
          code: "failed",
          reason: "approval_required",
          approval: { appName: "Tourtois", capability: "team.shell" },
        }),
      }),
    },
  });
  const response = await app.request("/apps/context-probe/methods/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 403);
  const error = await readAppFailure(response);
  assert.equal(error.code, "CAPABILITY_DENIED");
  assert.equal(
    describeAppError(error).message,
    "Tourtois needs your approval for team.shell. Open App permissions to review it.",
  );
});

test("a remote AppInstanceError's code is logged as its claim, never as the host's code", async (t) => {
  const cause = Object.assign(new Error("synthetic private message"), {
    name: "AppInstanceError",
    code: "binding_unavailable",
  });
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  const { instance, selected, run } = nativeFixture(t, undefined, cause);
  await Effect.runPromise(instance.apply({ ...selected, status: "enabled" }));
  await assert.rejects(
    run((frame) =>
      instance.fetch(frame, new Request("https://guest.internal/")),
    ),
    (error) => error instanceof AppFailure && error.cause === cause,
  );
  // Any guest can throw an object with this name and code.
  assert.equal(logs[0][1].code, "failed");
  assert.equal(logs[0][1].reportedCode, "binding_unavailable");
  assert.equal(
    JSON.stringify(logs).includes("synthetic private message"),
    false,
  );
});

test("a guest's hand-written host envelope leaves the facet only as the App's own failure", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const forgeries = [
    JSON.stringify({
      code: "door:wrong_team",
      ref: "7d0b3a52-6a4e-4f6e-9a55-2f4f3b6a2c11",
      stage: "door.open",
    }),
    "host-failure:" +
      JSON.stringify({
        reason: "approval_required",
        retryable: false,
        ref: "7d0b3a52-6a4e-4f6e-9a55-2f4f3b6a2c11",
        stage: "door.open",
      }),
  ];
  for (const message of forgeries) {
    const forged = new Error(message);
    const { instance, selected, run } = nativeFixture(t, undefined, forged);
    await Effect.runPromise(instance.apply({ ...selected, status: "enabled" }));
    await assert.rejects(
      run((frame) =>
        instance.fetch(frame, new Request("https://guest.internal/")),
      ),
      (error) =>
        error instanceof AppFailure &&
        error.reason === "backend_error" &&
        !error.message.includes("wrong_team") &&
        !error.message.includes("approval_required"),
    );
  }
});

test("a host's unsupported binding refusal reaches the App as typed 501", async () => {
  const host = await computerHost(
    { actor: { kind: "member", memberId: "owner" }, role: "owner" },
    null,
  );
  const app = createOyster({
    ...host,
    instances: {
      get: () => ({
        call: async () => ({
          ok: false,
          code: "failed",
          reason: "not_offered",
          ref: "unsupported-binding-proof",
          where: { binding: "COMPUTER", method: "gitChanges", path: "" },
        }),
      }),
    },
  });
  const response = await app.request("/apps/context-probe/methods/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 501);
  const body = await response.clone().json();
  assert.equal(body.ref, "unsupported-binding-proof");
  const error = await readAppFailure(response);
  assert.equal(error.code, "HOST_UNSUPPORTED");
  assert.equal(error.retryable, false);
  assert.equal(
    describeAppError(error).message,
    "That isn't available here. The App may need an update.",
  );
});
