import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { workflowWebhookIngress } from "../../src/webhook-ingress.ts";
const { Request, ReadableStream } = globalThis;

test("an unknown address is refused before any of its body is read", async () => {
  let pulled = 0;
  const ingress = workflowWebhookIngress({
    known: () => false,
    deliver: assert.fail,
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const response = await ingress(
    "stranger",
    new Request("https://owner.test/hook", {
      method: "POST",
      duplex: "half",
      body: new ReadableStream(
        {
          pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(1024));
          },
        },
        { highWaterMark: 0 },
      ),
    }),
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: "refused",
    reason: "authentication_failed",
  });
  assert.equal(pulled, 0);
});

test("more senders than are read at once wait their turn and none is refused", async () => {
  let reading = 0;
  let most = 0;
  const ingress = workflowWebhookIngress({
    limits: { bodiesAtOnce: 2 },
    known: () => true,
    deliver: async () => ({ status: "accepted", deliveryId: "delivery" }),
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const responses = await Promise.all(
    Array.from({ length: 50 }, () =>
      ingress(
        "binding",
        new Request("https://owner.test/hook", {
          method: "POST",
          duplex: "half",
          body: new ReadableStream(
            {
              async pull(controller) {
                most = Math.max(most, ++reading);
                await delay(1);
                reading--;
                controller.enqueue(new Uint8Array(1));
                controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
        }),
      ),
    ),
  );
  assert.deepEqual(
    responses.map((response) => response.status),
    responses.map(() => 202),
  );
  assert.equal(most, 2);
});

test("senders that stall one address do not hold up a Team's other webhooks", async () => {
  const stalled = [];
  const ingress = workflowWebhookIngress({
    limits: { bodiesAtOnce: 4, bodiesAtOncePerAddress: 2 },
    known: () => true,
    deliver: async () => ({ status: "accepted", deliveryId: "delivery" }),
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const flood = Array.from({ length: 20 }, () =>
    ingress(
      "flooded",
      new Request("https://owner.test/hook", {
        method: "POST",
        duplex: "half",
        body: new ReadableStream({
          start(controller) {
            stalled.push(controller);
          },
        }),
      }),
    ),
  );
  const other = await ingress(
    "other",
    new Request("https://owner.test/hook", { method: "POST", body: "{}" }),
  );
  assert.equal(other.status, 202);
  for (const controller of stalled) controller.close();
  await Promise.all(flood);
});

test("streaming byte cap refuses before verification even with false Content-Length", async () => {
  let lookups = 0;
  const ingress = workflowWebhookIngress({
    limits: {
      bodyBytes: 3,
      headerBytes: 1024,
      headerCount: 16,
      readMilliseconds: 100,
    },
    known: () => true,
    deliver: async () => {
      lookups++;
      return { status: "accepted", deliveryId: "delivery" };
    },
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const response = await ingress(
    "binding",
    new Request("https://owner.test/hook", {
      method: "POST",
      headers: { "content-length": "1" },
      body: new Uint8Array(4),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal(lookups, 0);
});

test("read deadline refuses a stalled sender without verifying", async () => {
  let lookups = 0;
  let cancelled = false;
  const ingress = workflowWebhookIngress({
    limits: {
      bodyBytes: 32,
      headerBytes: 1024,
      headerCount: 16,
      readMilliseconds: 5,
    },
    known: () => true,
    deliver: async () => {
      lookups++;
      return { status: "accepted", deliveryId: "delivery" };
    },
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const response = await ingress(
    "binding",
    new Request("https://owner.test/hook", {
      method: "POST",
      duplex: "half",
      body: new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal(lookups, 0);
  assert.equal(cancelled, true);
});

test("header byte and count limits independently refuse before verification", async () => {
  for (const { name, headerBytes, headerCount, headers } of [
    {
      name: "header bytes",
      headerBytes: 8,
      headerCount: 16,
      headers: { "x-sender": "too-long" },
    },
    {
      name: "header count",
      headerBytes: 1024,
      headerCount: 1,
      headers: { x: "1", y: "2" },
    },
  ]) {
    let lookups = 0;
    const ingress = workflowWebhookIngress({
      limits: {
        bodyBytes: 32,
        headerBytes,
        headerCount,
        readMilliseconds: 50,
      },
      known: () => true,
      deliver: async () => {
        lookups++;
        return { status: "accepted", deliveryId: "delivery" };
      },
      reportReadFailure: assert.fail,
      reportOwnerFailure: assert.fail,
    });
    const response = await ingress(
      "binding",
      new Request("https://owner.test/hook", {
        method: "POST",
        headers,
      }),
    );
    assert.equal(response.status, 403, name);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "refused",
      reason: "invalid_request",
    });
    assert.equal(lookups, 0, name);
  }
});

test("a private owner refusal projects only the fixed public status, headers and body", async () => {
  const bindingId = "binding";
  const ingress = workflowWebhookIngress({
    limits: {
      bodyBytes: 32,
      headerBytes: 1024,
      headerCount: 16,
      readMilliseconds: 50,
    },
    known: () => true,
    deliver: async () => ({
      status: "refused",
      reason: "authentication_failed",
    }),
    reportReadFailure: assert.fail,
    reportOwnerFailure: assert.fail,
  });
  const response = await ingress(
    bindingId,
    new Request("https://owner.test/hook", { method: "POST" }),
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    error: "refused",
    reason: "authentication_failed",
  });
});

test("unknown private owner failures are unavailable, not refusal, without exposing exception text", async () => {
  let failures = 0;
  const ingress = workflowWebhookIngress({
    limits: {
      bodyBytes: 32,
      headerBytes: 1024,
      headerCount: 16,
      readMilliseconds: 50,
    },
    known: () => true,
    deliver: async () => {
      throw new Error("private signing key material");
    },
    reportReadFailure: assert.fail,
    reportOwnerFailure: () => {
      failures++;
    },
  });
  const response = await ingress(
    "binding",
    new Request("https://owner.test/hook", { method: "POST" }),
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    error: "unavailable",
    reason: "service_unavailable",
  });
  assert.equal(failures, 1);
});
