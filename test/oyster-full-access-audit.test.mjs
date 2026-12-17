/* global console */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { OysterApprovalHome } from "../dist/approval-home.js";
import { defaultTenant, tenantScope } from "../dist/tenant.js";

test("every Oyster Full access change is logged with who, which Agent, on or off and what it dropped; a refusal logs nothing", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => {
    database.close();
  });
  const logged = [];
  t.mock.method(console, "info", (line) => {
    logged.push(JSON.parse(line));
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
    scope: tenantScope(defaultTenant, "https://audit.fixture.invalid"),
    current: () => Promise.resolve(host),
  });
  const owner = home.capability({ kind: "member", memberId: "owner" });
  await owner.setAutoApprove({
    scope: { agentId: "agent-1" },
    family: { module: "notes", access: "write" },
    enabled: true,
  });
  await owner.setFullAccess({ agentId: "agent-1", enabled: false });
  await owner.setFullAccess({ agentId: "agent-1", enabled: true });
  const stranger = home.capability({ kind: "member", memberId: "stranger" });
  assert.deepEqual(
    await stranger.setFullAccess({ agentId: "agent-1", enabled: false }),
    { kind: "refused", reason: "not-eligible" },
  );
  assert.deepEqual(logged, [
    {
      event: "oyster_agent_full_access_changed",
      level: "info",
      tenantId: defaultTenant,
      agentId: "agent-1",
      memberId: "owner",
      enabled: false,
      dropped: ["notes:write:allow"],
    },
    {
      event: "oyster_agent_full_access_changed",
      level: "info",
      tenantId: defaultTenant,
      agentId: "agent-1",
      memberId: "owner",
      enabled: true,
      dropped: [],
    },
  ]);
});
