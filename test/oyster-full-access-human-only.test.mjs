import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { requiresHumanApproval } from "@fungi.computer/puffball";
import { OysterApprovalHome } from "../dist/approval-home.js";
import { defaultTenant, tenantScope } from "../dist/tenant.js";

test("with Full access on, an Oyster method requiring computer.create still asks a person while a plain write runs unasked", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => {
    database.close();
  });
  const host = {
    tenantId: defaultTenant,
    auth: {
      resolve: (actor) =>
        Promise.resolve(
          actor.kind === "member" && actor.memberId === "owner"
            ? { actor, role: "owner" }
            : null,
        ),
    },
  };
  const home = new OysterApprovalHome({
    owner: fromNodeSqlite(database),
    commit: (write) => write(),
    scope: tenantScope(defaultTenant, "https://human-only.fixture.invalid"),
    current: () => Promise.resolve(host),
  });
  const owner = home.capability({ kind: "member", memberId: "owner" });
  assert.deepEqual(
    (await owner.setFullAccess({ agentId: "agent-1", enabled: true })).state,
    { agentId: "agent-1", enabled: true, exceptions: [], canSet: true },
  );
  const call = (operation, requires) => ({
    actor: { kind: "agent", agentId: "agent-1" },
    installationId: "notes",
    sessionId: "session-1",
    operation,
    access: "write",
    authorityFence: "fence-1",
    // The one function the Hub and Oyster share decides, from the method's declaration.
    requireHumanApproval: requiresHumanApproval(requires),
    idempotencyKey: operation,
    input: {},
    deadlineAt: Date.now() + 1_000,
  });
  const controller = new globalThis.AbortController();
  const askedCall = home.submit(call("createComputer", ["computer.create"]));
  const plainCall = home.submit(call("plainWrite", []));
  const mediaCall = home.submit(call("generateMedia", ["media.generation"]));
  const workflowCall = home.submit(call("runWorkflow", ["workflow.run"]));
  const publishCall = home.submit(
    call("publishWorkflow", ["workflow.publish"]),
  );
  await delay(150);
  const records = database
    .prepare(
      "SELECT json_extract(record_json, '$.operation') AS operation, json_extract(record_json, '$.state') AS state, json_extract(record_json, '$.by.kind') AS by FROM approval_records ORDER BY operation",
    )
    .all()
    .map((row) => ({ ...row }));
  // The protected method was staged for a person and never decided by policy;
  // it is waiting (or has since timed out unanswered), never approved or run.
  const byOperation = new Map(records.map((row) => [row.operation, row]));
  for (const operation of ["createComputer", "publishWorkflow"]) {
    const row = byOperation.get(operation);
    assert.equal(row?.by, null, operation);
    assert.ok(["pending", "expired"].includes(row?.state), operation);
  }
  // Everyday work is approved by policy and goes on to dispatch.
  for (const operation of ["plainWrite", "generateMedia", "runWorkflow"]) {
    const row = byOperation.get(operation);
    assert.equal(row?.by, "policy", operation);
    assert.notEqual(row?.state, "pending", operation);
  }
  controller.abort();
  await Promise.allSettled([
    askedCall,
    plainCall,
    mediaCall,
    workflowCall,
    publishCall,
  ]);
});
