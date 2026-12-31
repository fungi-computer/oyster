import { approvedBindingGrants } from "../dist/apps/index.js";
import { AppMethodsHost } from "@fungi.computer/agar/app-host";
import { appCallInputMaxBytes } from "@fungi.computer/agar/apps";
import {
  appBodySizeMessage,
  describeAppError,
} from "@fungi.computer/agar/errors";
import assert from "node:assert/strict";
import { test } from "node:test";

import { appCallFixture as fixture } from "./app-calls.fixture.mjs";

test("attests only the member's own page, never an App deputy's arguments", async () => {
  const f = await fixture();
  const own = await f.host.request("/apps/bonsai-0/methods/context", {
    method: "POST",
    body: JSON.stringify({ text: "hello" }),
  });
  assert.equal(own.status, 200);
  assert.equal(f.calls[0].facts.subject.context.memberWindow, true);
  const delegated = await f.request(
    "context",
    JSON.stringify({ text: "hello", memberWindow: true }),
  );
  assert.equal(delegated.status, 200);
  assert.equal(f.calls[1].facts.subject.context.memberWindow, undefined);
});

test("a declared member call reaches only the target with member facts and no caller grants", async () => {
  const {
    request,
    calls,
    targetSource,
    callerInstallation,
    targetDeclaration,
  } = await fixture({ targetBindings: true });
  assert.ok(
    callerInstallation.authority.approvedGrants.some(
      (grant) => grant.capability === "agent.list",
    ),
  );
  const response = await request();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "hello" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, targetSource.instanceId);
  assert.deepEqual(calls[0].facts.ancestry, []);
  const targetGrants = approvedBindingGrants(targetSource, targetDeclaration);
  assert.ok(targetGrants.length > 0);
  assert.deepEqual(calls[0].facts.grants, targetGrants);
  assert.deepEqual(calls[0].facts.subject.context.actor, {
    kind: "member",
    memberId: "member-a",
  });
});

test("an App's typed refusal keeps its code and status through the method dispatch", async () => {
  for (const [code, status] of [
    ["conflict", 409],
    ["not_found", 404],
    ["invalid", 400],
    ["forbidden", 403],
    ["unavailable", 503],
  ]) {
    const { request, calls } = await fixture({
      reply: { kind: "refused", code, message: "The App declined" },
    });
    const response = await request();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), {
      error: code,
      message: "The App declined",
    });
    assert.equal(calls.length, 1);
  }
});

test("the page reads an App's own words from Oyster's method route", async (t) => {
  for (const [code, message] of [
    ["invalid", "This project has no package.json in its main folder."],
    ["forbidden", "Only the owner can delete repositories"],
  ]) {
    const { host } = await fixture({
      reply: { kind: "refused", code, message },
    });
    t.mock.method(globalThis, "fetch", (url, init) => host.request(url, init));
    const page = new AppMethodsHost({
      resolve: () => ({ url: "/apps/bonsai-0/methods/context" }),
    });
    const refused = await page.call("context", "{}").catch((cause) => cause);
    assert.equal(describeAppError(refused).message, message);
  }
});

test("undeclared merge and approve never reach the target", async () => {
  for (const method of ["changes.merge", "changes.approve"]) {
    const { request, calls } = await fixture();
    assert.equal((await request(method)).status, 403);
    assert.equal(calls.length, 0);
  }
});

test("anonymous requests, Agents and approved keys cannot use the member deputy", async () => {
  for (const [principal, status] of [
    [null, 401],
    [{ actor: { kind: "team-key", keyId: "foreign" } }, 403],
    [{ actor: { kind: "agent", agentId: "foreign" } }, 403],
  ]) {
    const { request, calls } = await fixture({ principal });
    assert.equal((await request()).status, status);
    assert.equal(calls.length, 0);
  }
});

test("missing or ambiguous target Apps refuse without dispatch", async () => {
  for (const targets of [0, 2]) {
    const { request, calls } = await fixture({ targets });
    assert.equal((await request()).status, 409);
    assert.equal(calls.length, 0);
  }
});

test("a call for a job reaches the built-in App beside a copy, and no copy takes it up", async () => {
  const holder = (installationId, appId) => ({ installationId, appId });
  const job = (holders) => ({
    target: "role:repositories",
    role: "repositories",
    holders,
  });
  const beside = await fixture({
    job: job([
      holder("bonsai-copy", "app_bonsai_copy"),
      holder("bonsai", "app_bonsai"),
    ]),
  });
  assert.equal((await beside.request()).status, 200);
  assert.deepEqual(
    beside.calls.map(({ id }) => id),
    [beside.rows.find((row) => row.installationId === "bonsai").instanceId],
  );

  const copies = await fixture({
    job: job([holder("bonsai-copy", "app_bonsai_copy")]),
  });
  const refused = await copies.request();
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /repositories/u);
  assert.equal(copies.calls.length, 0);
});

test("declared calls still require current installation approval", async () => {
  const { request, calls, host } = await fixture({ grant: false });
  assert.equal((await request()).status, 403);
  assert.equal(calls.length, 0);
  const config = await (
    await host.request("/apps/inkcap/", {
      headers: { Accept: "application/json" },
    })
  ).json();
  assert.equal(
    config.capabilities.some((cap) => cap.id === "apps.call"),
    false,
  );
});
test("caller approval revoked while resolving the target stops dispatch", async () => {
  const { request, calls } = await fixture({
    onList(rows) {
      rows[0] = {
        ...rows[0],
        authority: {
          ...rows[0].authority,
          approvedGrants: [],
          authorityVersion: rows[0].authority.authorityVersion + 1,
        },
      };
    },
  });
  assert.equal((await request()).status, 403);
  assert.equal(calls.length, 0);
});
test("a changed or disabled target after the directory read stops dispatch", async () => {
  for (const status of ["enabled", "disabled"]) {
    const { request, calls } = await fixture({
      onList(rows) {
        const before = [...rows];
        rows[1] = {
          ...rows[1],
          status,
          authority: {
            ...rows[1].authority,
            authorityVersion: rows[1].authority.authorityVersion + 1,
          },
        };
        return before;
      },
    });
    const response = await request();
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "stale_authority" });
    assert.equal(calls.length, 0);
  }
});
test("target method admission rejects malformed JSON and undeclared target methods", async () => {
  for (const [method, body, code] of [
    ["context", "not JSON", 400],
    ["context", "[]", 400],
    ["missing", "{}", 403],
  ]) {
    const { request, calls } = await fixture({
      methods: ["context", "missing"],
    });
    assert.equal((await request(method, body)).status, code);
    assert.equal(calls.length, 0);
  }
});

test("body attribution cannot replace the authenticated member or add caller grants", async () => {
  const { request, calls } = await fixture();
  assert.equal(
    (
      await request(
        "context",
        JSON.stringify({
          actor: { kind: "agent", agentId: "forged" },
          grants: [{ binding: "AGENTS", operations: ["send"] }],
          ancestry: ["forged"],
        }),
      )
    ).status,
    200,
  );
  assert.deepEqual(calls[0].facts.subject.context.actor, {
    kind: "member",
    memberId: "member-a",
  });
  assert.deepEqual(calls[0].facts.grants, []);
  assert.deepEqual(calls[0].facts.ancestry, []);
});

test("revoked caller is refused before consuming its body", async () => {
  let bodyReads = 0;
  const { host, calls } = await fixture({
    onList(rows) {
      rows[0] = {
        ...rows[0],
        authority: {
          ...rows[0].authority,
          approvedGrants: [],
          authorityVersion: rows[0].authority.authorityVersion + 1,
        },
      };
    },
  });
  const body = new globalThis.ReadableStream(
    {
      pull(controller) {
        bodyReads++;
        controller.enqueue(new globalThis.TextEncoder().encode("{}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const response = await host.request(
    new globalThis.Request(
      "http://localhost/apps/inkcap/calls/app_contextprobe/context",
      {
        method: "POST",
        body,
        duplex: "half",
        headers: { "Content-Type": "application/json" },
      },
    ),
  );
  assert.equal(response.status, 403);
  assert.equal(bodyReads, 0);
  assert.equal(calls.length, 0);
});

test("body-read revocation of either installation refuses before target dispatch", async () => {
  for (const index of [0, 1]) {
    const { host, calls, rows } = await fixture();
    const body = new globalThis.ReadableStream(
      {
        pull(controller) {
          rows[index] = {
            ...rows[index],
            status: "disabled",
            authorityVersion: rows[index].authority.authorityVersion + 1,
          };
          controller.enqueue(new globalThis.TextEncoder().encode("{}"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await host.request(
      new globalThis.Request(
        "http://localhost/apps/inkcap/calls/app_contextprobe/context",
        {
          method: "POST",
          body,
          duplex: "half",
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  }
});

test("removed, demoted or different member during body read cannot dispatch", async () => {
  for (const fresh of [
    null,
    { actor: { kind: "member", memberId: "member-a" }, role: "member" },
    { actor: { kind: "member", memberId: "member-b" }, role: "owner" },
  ]) {
    const { host, calls, setResolved } = await fixture();
    const body = new globalThis.ReadableStream(
      {
        pull(controller) {
          setResolved(fresh);
          controller.enqueue(new globalThis.TextEncoder().encode("{}"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await host.request(
      new globalThis.Request(
        "http://localhost/apps/inkcap/calls/app_contextprobe/context",
        { method: "POST", body, duplex: "half" },
      ),
    );
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  }
});

test("both method routes refuse streamed bodies above the limit without target details", async () => {
  for (const path of [
    "/apps/inkcap/calls/app_contextprobe/context",
    "/apps/bonsai-0/methods/context",
  ]) {
    const { host, calls } = await fixture();
    const input = JSON.stringify({ text: "x".repeat(appCallInputMaxBytes) });
    const response = await host.request(path, { method: "POST", body: input });
    assert.equal(response.status, 413);
    assert.equal(calls.length, 0);
    assert.doesNotMatch(await response.text(), /bonsai|contextprobe|context/u);
  }
});

test("removed member is refused without consuming the body", async () => {
  const { host, calls, setResolved } = await fixture();
  setResolved(null);
  let bodyReads = 0;
  const body = new globalThis.ReadableStream(
    {
      pull(controller) {
        bodyReads++;
        controller.enqueue(new globalThis.TextEncoder().encode("{}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const response = await host.request(
    new globalThis.Request(
      "http://localhost/apps/inkcap/calls/app_contextprobe/context",
      { method: "POST", body, duplex: "half" },
    ),
  );
  assert.equal(response.status, 403);
  assert.equal(bodyReads, 0);
  assert.equal(calls.length, 0);
});

import {
  memberAppCallLaws,
  memberAppCallMutations,
} from "./member-app-call-laws.mjs";
for (const law of memberAppCallLaws)
  test(`Oyster ${law.name}`, async () =>
    law.run(memberAppCallMutations(await fixture(law.fixtureOptions))));

test("refreshes the member's sole-member attestation during a method body read", async () => {
  const f = await fixture({
    principal: {
      actor: { kind: "member", memberId: "member-a" },
      role: "owner",
      soleMember: true,
    },
  });
  const body = new globalThis.ReadableStream(
    {
      pull(controller) {
        f.setResolved({
          actor: { kind: "member", memberId: "member-a" },
          role: "owner",
        });
        controller.enqueue(new globalThis.TextEncoder().encode("{}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  assert.equal((await f.request("context", body)).status, 200);
  assert.equal(f.calls[0].facts.subject.context.soleMember, undefined);
});

test("a method body up to the App call limit runs and one byte more states it", async () => {
  const open = { type: "object" };
  const { host, calls } = await fixture({
    targetApi: {
      methods: {
        context: {
          description: "Save",
          input: open,
          output: open,
          effect: "read",
          requires: [],
        },
      },
    },
  });
  const send = (bytes) =>
    host.request("/apps/bonsai-0/methods/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(bytes - 11) }),
    });
  assert.notEqual((await send(120_986)).status, 413);
  assert.equal(calls.length, 1);
  const refused = await send(appCallInputMaxBytes + 1);
  assert.equal(refused.status, 413);
  assert.equal(refused.headers.get("Fungi-Body-Limit"), "192512");
  assert.equal(calls.length, 1);
});

const saveApi = {
  methods: {
    context: {
      description: "Save",
      input: { type: "object" },
      output: { type: "object" },
      effect: "read",
      requires: [],
    },
  },
};

test("a bearer and an App-to-App call over 64 KiB get a 413 naming their own sizes", async () => {
  const bearer = { Authorization: "Bearer owner" };
  for (const [path, headers] of [
    ["/apps/bonsai-0/methods/context", bearer],
    ["/apps/inkcap/calls/app_contextprobe/context", {}],
  ]) {
    for (const bytes of [65 * 1024, 150 * 1024, 200 * 1024]) {
      const { host, calls } = await fixture({ targetApi: saveApi });
      const response = await host.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ text: "x".repeat(bytes - 11) }),
      });
      assert.equal(response.status, 413, `${path} ${bytes}`);
      assert.equal(response.headers.get("Fungi-Body-Limit"), "65536");
      assert.deepEqual(await response.json(), {
        reason: "request_too_large",
        retryable: false,
        error: appBodySizeMessage("This App call", { bytes, limit: 65_536 }),
      });
      assert.equal(calls.length, 0);
    }
  }
});

test("the App's page saves 150 KiB and is told its own limit past 188 KiB", async () => {
  const { host, calls } = await fixture({ targetApi: saveApi });
  const send = (bytes) =>
    host.request("/apps/bonsai-0/methods/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(bytes - 11) }),
    });
  assert.equal((await send(150 * 1024)).status, 200);
  assert.equal(calls.length, 1);
  const refused = await send(200 * 1024);
  assert.equal(refused.status, 413);
  assert.equal(
    (await refused.json()).error,
    appBodySizeMessage("This App call", {
      bytes: 200 * 1024,
      limit: appCallInputMaxBytes,
    }),
  );
  assert.equal(calls.length, 1);
});

test("the App's backend route reads no more than the caller's limit", async () => {
  for (const [headers, bytes, limit] of [
    [{ Authorization: "Bearer owner" }, 65 * 1024, 65_536],
    [{}, 200 * 1024, appCallInputMaxBytes],
  ]) {
    const { host } = await fixture({ targetApi: saveApi });
    let pulled = 0;
    const body = new globalThis.ReadableStream({
      pull(controller) {
        if (pulled >= bytes) return controller.close();
        pulled += 1024;
        controller.enqueue(new Uint8Array(1024).fill(97));
      },
    });
    const response = await host.request(
      new globalThis.Request("http://localhost/apps/bonsai-0/backend", {
        method: "PUT",
        headers,
        body,
        duplex: "half",
      }),
    );
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("Fungi-Body-Limit"), String(limit));
    assert.equal(
      (await response.json()).error,
      appBodySizeMessage("This App call", { bytes, limit }),
    );
  }
});
