import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

/**
 * One failure-transport contract, run against each host's real HTTP boundary.
 * @param {{deny(): Promise<Response>, originStage: string, storageFail(operation: string): Promise<Response>, fail(code: string): Promise<Response>, logs(): Promise<Array<{code: string, ref: string, stage: string}>>}} host
 */
export async function runHostConformance(host) {
  const cases = [
    ["invalid_principal", 403],
    ["wrong_team", 404],
    ["actor_not_allowed", 403],
    ["suspended", 403],
    ["app_rail_unconfigured", 503],
    ["unavailable", 503],
  ];
  const readAfter = async (previous, added) => {
    const deadline = Date.now() + 10_000;
    let events = await host.logs();
    while (events.length < previous.length + added && Date.now() < deadline) {
      await delay(25);
      events = await host.logs();
    }
    assert.equal(
      events.length,
      previous.length + added,
      "one log per new failure",
    );
    const retained = new Map();
    for (const event of previous) {
      const key = JSON.stringify(event);
      retained.set(key, (retained.get(key) ?? 0) + 1);
    }
    return events.filter((event) => {
      const key = JSON.stringify(event);
      const count = retained.get(key) ?? 0;
      if (count === 0) return true;
      retained.set(key, count - 1);
      return false;
    });
  };
  let last;
  for (const [code, status] of cases) {
    const before = await host.logs();
    const response = await host.fail(code);
    assert.equal(response.status, status);
    const body = await response.json();
    const [event] = await readAfter(before, 1);
    assert.equal(event.code, code);
    if (status === 404) {
      assert.deepEqual(body, { error: "Not found", code: "not_found" });
    } else {
      assert.equal(body.code, code);
      assert.equal(body.ref, event.ref, "HTTP identifies the original RPC log");
      assert.match(body.ref, /^[\da-f-]{36}$/u);
    }
    last = body;
  }
  const beforeReplay = await host.logs();
  assert.deepEqual(await (await host.fail("replay")).json(), last);
  await readAfter(beforeReplay, 0);

  const beforeForged = await host.logs();
  const forged = await host.fail("forged");
  assert.equal(
    forged.status,
    503,
    "a provider-shaped exception cannot impersonate a denial",
  );
  const forgedBody = await forged.json();
  assert.equal(forgedBody.code, "unavailable");
  const [forgedEvent] = await readAfter(beforeForged, 1);
  assert.equal(forgedEvent.ref, forgedBody.ref);
  assert.equal(forgedEvent.stage, host.originStage);

  const beforeRace = await host.logs();
  const raced = await Promise.all([
    host.fail("unavailable"),
    host.fail("unavailable"),
  ]);
  const bodies = await Promise.all(raced.map((response) => response.json()));
  assert.notEqual(
    bodies[0].ref,
    bodies[1].ref,
    "concurrent failures have independent identities",
  );
  const events = await readAfter(beforeRace, 2);
  assert.deepEqual(
    events.map(({ ref }) => ref).sort(),
    bodies.map(({ ref }) => ref).sort(),
  );

  for (const operation of ["list", "create", "async"]) {
    const before = await host.logs();
    const response = await host.storageFail(operation);
    assert.equal(
      response.status,
      503,
      `${operation}: a production source boundary reports storage failure before RPC`,
    );
    const body = await response.json();
    assert.equal(body.code, "unavailable");
    const [event] = await readAfter(before, 1);
    assert.equal(
      body.ref,
      event.ref,
      "HTTP keeps the original production storage report",
    );
    assert.ok(!JSON.stringify(body).includes("missing_codec_proof_table"));
  }

  const beforeDenied = await host.logs();
  const denied = await host.deny();
  assert.equal(
    denied.status,
    403,
    "the actual producer rejects an unadmitted caller",
  );
  const deniedBody = await denied.json();
  assert.equal(deniedBody.code, "actor_not_allowed");
  const [denial] = await readAfter(beforeDenied, 1);
  assert.equal(deniedBody.ref, denial.ref);

  const beforeRaw = await host.logs();
  const transport = await host.fail("raw");
  assert.equal(transport.status, 500);
  const body = await transport.json();
  assert.equal(body.error, "internal_error");
  assert.match(body.requestId, /^[\da-f-]{36}$/u);
  assert.ok(!JSON.stringify(body).includes("native RPC transport failure"));
  const [event] = await readAfter(beforeRaw, 1);
  assert.equal(event.ref, body.requestId);
}
