import { URL } from "node:url";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

/** The same public HTTP and stored-run laws for the Hub and standalone host adapters. */
async function proveVerifier(host, verifier) {
  const binding = await host.create(verifier);
  assert.equal(
    binding.kind,
    "created",
    "an owner can create a published webhook through the App control",
  );
  assert.equal(new URL(binding.url).origin, host.deliveryOrigin);
  const listed = await host.list();
  assert.ok(
    !JSON.stringify(listed).includes(binding.secret),
    "list never rediscloses signing keys",
  );
  const body = JSON.stringify({ event: "published-workflow", count: 1 });
  const eventId = "workflow-delivery-one";
  const signed = (
    id = eventId,
    timestamp = Math.floor(Date.now() / 1000),
    signatureBody = body,
  ) =>
    verifier === "github"
      ? {
          "content-type": "application/json",
          "x-github-delivery": id,
          "x-hub-signature-256": `sha256=${createHmac("sha256", binding.secret).update(signatureBody).digest("hex")}`,
        }
      : {
          "content-type": "application/json",
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": `v1,${createHmac(
            "sha256",
            Buffer.from(binding.secret.slice("whsec_".length), "base64"),
          )
            .update(`${id}.${timestamp}.${signatureBody}`)
            .digest("base64")}`,
        };
  const first = await host.deliver(binding.bindingId, body, signed());
  assert.equal(first.status, 202);
  const receipt = await first.json();
  assert.equal(receipt.accepted, true);
  const deadline = Date.now() + 60_000;
  let runs;
  for (;;) {
    runs = (await host.runs()).filter(
      (row) => row.webhookDelivery?.deliveryId === receipt.deliveryId,
    );
    if (runs.length) break;
    assert.ok(
      Date.now() < deadline,
      "the admitted delivery must become a visible run",
    );
    await delay(100);
  }
  assert.equal(runs.length, 1);
  assert.equal(
    runs[0].commit,
    host.commit,
    "only the selected published commit starts",
  );
  assert.equal(
    runs[0].webhookDelivery.eventId,
    eventId,
    "the sender's verified delivery identity survives mapping",
  );
  assert.equal(runs[0].webhookDelivery.bindingId, binding.bindingId);
  // Model: the set of admitted signed delivery identities has size one under
  // raced retries, including a re-signed delivery with a new valid timestamp.
  const retries = await Promise.all(
    [0, 1, 2].map((n) =>
      host.deliver(
        binding.bindingId,
        body,
        signed(eventId, Math.floor(Date.now() / 1000) + n),
      ),
    ),
  );
  for (const retry of retries) {
    assert.equal(retry.status, 202);
    assert.deepEqual(await retry.json(), receipt);
  }
  const bad = await host.deliver(
    binding.bindingId,
    body,
    signed("bad", undefined, "different bytes"),
  );
  assert.equal(bad.status, 403);
  const refused = await bad.json();
  assert.deepEqual(refused, {
    error: "refused",
    reason: "authentication_failed",
  });
  const unknown = await host.deliver(
    "workflow_hook_unknown",
    body,
    signed("unknown"),
  );
  assert.equal(unknown.status, 403);
  assert.deepEqual(
    await unknown.json(),
    refused,
    "an invalid proof never reveals binding existence",
  );
  if (verifier !== "github") {
    const stale = await host.deliver(
      binding.bindingId,
      body,
      signed("stale", Math.floor(Date.now() / 1000) - 3600),
    );
    assert.equal(stale.status, 403);
    assert.deepEqual(await stale.json(), refused);
  }
  for (const invalidBody of ["{", ""]) {
    const invalid = await host.deliver(
      binding.bindingId,
      invalidBody,
      signed("invalid-json", undefined, invalidBody),
    );
    assert.equal(invalid.status, 403);
    assert.deepEqual(await invalid.json(), {
      error: "refused",
      reason: "invalid_payload",
    });
  }
  const invalidInput = JSON.stringify({ count: "wrong type" });
  const admittedFailure = await host.deliver(
    binding.bindingId,
    invalidInput,
    signed("invalid-input", undefined, invalidInput),
  );
  assert.equal(admittedFailure.status, 202);
  const failedReceipt = await admittedFailure.json();
  const failureDeadline = Date.now() + 60_000;
  for (;;) {
    const current = (await host.list()).bindings.find(
      (row) => row.bindingId === binding.bindingId,
    )?.lastDelivery;
    if (
      current?.deliveryId === failedReceipt.deliveryId &&
      current.status === "refused"
    ) {
      assert.match(current.reason, /input/u);
      assert.equal(
        current.runId,
        null,
        "refused input never fabricates a Workflow run",
      );
      break;
    }
    assert.ok(
      Date.now() < failureDeadline,
      "a failed admitted delivery must retain its reason and identity",
    );
    await delay(100);
  }
  const failedRetry = await host.deliver(
    binding.bindingId,
    invalidInput,
    signed("invalid-input", undefined, invalidInput),
  );
  assert.equal(failedRetry.status, 202);
  assert.deepEqual(await failedRetry.json(), failedReceipt);
  await host.restart();
  const replay = await host.deliver(binding.bindingId, body, signed());
  assert.equal(replay.status, 202);
  assert.deepEqual(await replay.json(), receipt);
  const run = await host.settle(runs[0].runId);
  assert.equal(run.status, "complete");
  const after = (await host.runs()).filter(
    (row) => row.webhookDelivery?.bindingId === binding.bindingId,
  );
  assert.deepEqual(
    after.map((row) => row.runId),
    [runs[0].runId],
    "the identity model admits one run across concurrency, refusal and restart",
  );
  // Switching on again, as a new version does, keeps the sender's address and key.
  const kept = await host.create(verifier);
  assert.deepEqual(kept, {
    kind: "kept",
    bindingId: binding.bindingId,
    url: binding.url,
  });
  // A Team's own burst is never refused for its size, and each event runs once.
  const burst = await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      host.deliver(binding.bindingId, body, signed(`burst-${String(index)}`)),
    ),
  );
  assert.deepEqual(
    burst.map((response) => response.status),
    burst.map(() => 202),
  );
  const ids = await Promise.all(
    burst.map(async (response) => (await response.json()).deliveryId),
  );
  const burstDeadline = Date.now() + 120_000;
  for (;;) {
    const started = (await host.runs()).filter((row) =>
      ids.includes(row.webhookDelivery?.deliveryId),
    );
    if (started.length === ids.length) break;
    assert.ok(
      Date.now() < burstDeadline,
      `${String(started.length)} of ${String(ids.length)} burst events ran`,
    );
    await delay(250);
  }
  assert.equal((await host.revoke(binding.bindingId)).kind, "revoked");
  assert.equal(
    (await host.deliver(binding.bindingId, body, signed("revoked"))).status,
    403,
  );
  return { runId: runs[0].runId, deliveryId: receipt.deliveryId };
}

/** Run identical admission laws against each host, retaining GitHub's accepted weaker freshness. */
export async function runWorkflowWebhookConformance(host) {
  for (const verifier of ["standard-webhooks", "github"])
    await proveVerifier(host, verifier);
}
