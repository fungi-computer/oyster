import { DatabaseSync } from "node:sqlite";
import {
  ApprovalLedger,
  type ApprovalRequest,
} from "@fungi.computer/approvals";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { OysterApprovalHome } from "../../src/approval-home.js";
import {
  ApprovalChannelRecords,
  CHANNEL_APPROVAL_LIMIT_MESSAGE,
} from "../../src/channels/approval-records.js";
import { defaultTenant, tenantScope } from "../../src/tenant.js";

const request: ApprovalRequest = {
  requester: {
    principalId: "agent:worker",
    agentId: "worker",
    sessionId: "session:one",
    displayName: "Worker",
  },
  module: "app:notes",
  operation: "notes.create",
  access: "write",
  reversibility: "reversible",
  authorityFence: "grant-generation:1",
  idempotencyKey: "request:0",
  inputJson: "{}",
  requireHumanApproval: true,
  source: { kind: "channel", provider: "discord" },
};

/** Stage the way both hosts do: admission and provenance in the ledger's own transaction. */
function stager(database: DatabaseSync, now: () => number) {
  const owner = fromNodeSqlite(database);
  const channels = new ApprovalChannelRecords(owner);
  const ledger = new ApprovalLedger({
    owner,
    home: { kind: "oyster", id: "channel-cap" },
    now,
  });
  return (bindingId: string, input: ApprovalRequest) =>
    ledger.request(
      input,
      undefined,
      () => channels.admission(bindingId, now()),
      (record) => {
        if (record.state === "pending")
          channels.park(record.recordId, bindingId, now());
      },
    );
}

it("a channel binding cannot hold more than five open approvals, and a replay takes no slot", async () => {
  const database = new DatabaseSync(":memory:");
  onTestFinished(() => {
    database.close();
  });
  const stage = stager(database, () => 10);
  const first = await stage("binding:a", request);
  expect(first.kind).toBe("record");
  for (let n = 1; n < 5; n++)
    expect(
      (
        await stage("binding:a", {
          ...request,
          idempotencyKey: `request:${String(n)}`,
        })
      ).kind,
    ).toBe("record");
  expect(
    await stage("binding:a", { ...request, idempotencyKey: "over-cap" }),
  ).toEqual({
    kind: "refused",
    reason: "pending",
    refusalCode: "channel_approval_limit",
    refusalDetail: CHANNEL_APPROVAL_LIMIT_MESSAGE,
  });
  expect(await stage("binding:a", request)).toEqual({
    ...first,
    created: false,
  });
  expect(
    (
      await stage("binding:b", {
        ...request,
        idempotencyKey: "other-binding",
      })
    ).kind,
  ).toBe("record");
});

it("channel capacity survives a restart, and a pending request frees its slot at expiresAt", async () => {
  const database = new DatabaseSync(":memory:");
  onTestFinished(() => {
    database.close();
  });
  let now = 10;
  const input = { ...request, expiresAt: 20 };
  const before = stager(database, () => now);
  for (let n = 0; n < 5; n++)
    await before("binding:races", {
      ...input,
      idempotencyKey: `first:${String(n)}`,
    });
  // A new process reads the same durable reservations.
  const after = stager(database, () => now);
  expect(
    await after("binding:races", { ...input, idempotencyKey: "sixth" }),
  ).toMatchObject({ refusalCode: "channel_approval_limit" });
  now = 20;
  expect(
    (
      await after("binding:races", {
        ...input,
        expiresAt: 30,
        idempotencyKey: "after-expiry",
      })
    ).kind,
  ).toBe("record");
});

it("Oyster's approval home refuses a sixth channel request with the named limit", async () => {
  const database = new DatabaseSync(":memory:");
  onTestFinished(() => {
    database.close();
  });
  const home = new OysterApprovalHome({
    owner: fromNodeSqlite(database),
    scope: tenantScope(defaultTenant, "https://oyster.test"),
    current: () => Promise.reject(new Error("No App may run in this proof")),
    commit: (write) => write(),
    discord: {
      channel: () =>
        Promise.resolve({
          bindingId: "binding:oyster",
          applicationId: "1",
          guildId: "2",
          channelId: "3",
        }),
      linked: () => Promise.resolve(false),
      send: () => Promise.resolve("delivered"),
      report: () => undefined,
      owner: () => Promise.resolve(null),
      binding: () => Promise.resolve(null),
      guildLimiter: null,
      openUrl: "https://oyster.test",
    },
  });
  const call = (n: number) => ({
    actor: { kind: "agent" as const, agentId: "worker" },
    installationId: "notes",
    sessionId: "session:one",
    operation: "saveNote",
    access: "write" as const,
    authorityFence: "generation-1",
    idempotencyKey: `call:${String(n)}`,
    requireHumanApproval: true,
    input: { n },
    deadlineAt: Date.now() + 60_000,
  });
  // Writes wait for a person, as they do for any owner who has not opted in.
  home.ledger.setAutoApprove(
    {
      scope: { agentId: null },
      family: { module: null, access: "write" },
      enabled: false,
    },
    {
      kind: "human",
      memberId: "owner",
      role: "owner",
      actingForAgent: false,
      mayUseOperation: true,
    },
  );
  const failures: unknown[] = [];
  const waiting = [0, 1, 2, 3, 4].map((n) =>
    home.submit(call(n)).catch((cause: unknown) => {
      failures.push(cause);
      return null;
    }),
  );
  onTestFinished(async () => {
    for (const n of [0, 1, 2, 3, 4]) await home.cancel(call(n));
    await Promise.allSettled(waiting);
  });
  const parked = () =>
    z
      .object({ n: z.number() })
      .parse(
        database
          .prepare("SELECT COUNT(*) AS n FROM approval_channel_records")
          .get(),
      ).n;
  for (let attempt = 0; attempt < 200 && parked() < 5; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(failures).toEqual([]);
  expect(parked()).toBe(5);
  expect(await home.submit(call(5))).toMatchObject({
    kind: "refused",
    reason: "pending",
    refusalCode: "channel_approval_limit",
    refusalDetail: CHANNEL_APPROVAL_LIMIT_MESSAGE,
  });
});

it("a request that needs no person is not counted against a full channel, and a failed channel lookup refuses by name", async () => {
  const database = new DatabaseSync(":memory:");
  onTestFinished(() => {
    database.close();
  });
  const owner = fromNodeSqlite(database);
  const channels = new ApprovalChannelRecords(owner);
  const ledger = new ApprovalLedger({
    owner,
    home: { kind: "oyster", id: "cap-auto" },
    now: () => 10,
  });
  const stage = (input: ApprovalRequest) =>
    ledger.request(
      input,
      undefined,
      () => channels.admission("binding:one", 10),
      (record) => {
        if (record.state === "pending")
          channels.park(record.recordId, "binding:one", 10);
      },
    );
  for (let n = 0; n < 5; n++)
    expect(
      (await stage({ ...request, idempotencyKey: `wait:${String(n)}` })).kind,
    ).toBe("record");
  expect(await stage({ ...request, idempotencyKey: "wait:5" })).toMatchObject({
    kind: "refused",
    refusalCode: "channel_approval_limit",
  });
  // A policy-approved write waits for nobody, so a full channel cannot refuse it.
  const approved = await stage({
    ...request,
    idempotencyKey: "policy",
    requireHumanApproval: false,
    prefixPolicyApproved: true,
  });
  expect(approved).toMatchObject({ kind: "record", created: true });

  const lookupFailure = new OysterApprovalHome({
    owner: fromNodeSqlite(new DatabaseSync(":memory:")),
    scope: tenantScope(defaultTenant, "https://oyster.test"),
    current: () => Promise.reject(new Error("No App may run in this proof")),
    commit: (write) => write(),
    discord: {
      channel: () => Promise.reject(new Error("directory unavailable")),
      linked: () => Promise.resolve(false),
      send: () => Promise.resolve("delivered"),
      report: () => undefined,
      owner: () => Promise.resolve(null),
      binding: () => Promise.resolve(null),
      guildLimiter: null,
      openUrl: "https://oyster.test",
    },
  });
  const refused = await lookupFailure.submit({
    actor: { kind: "agent", agentId: "worker" },
    installationId: "notes",
    sessionId: "session:one",
    operation: "saveNote",
    access: "write",
    authorityFence: "generation-1",
    idempotencyKey: "call:lookup",
    requireHumanApproval: true,
    input: {},
    deadlineAt: Date.now() + 60_000,
  });
  expect(refused).toMatchObject({ kind: "refused", reason: "pending" });
  expect(
    refused.kind === "refused" ? refused.refusalDetail : undefined,
  ).toContain("Discord channel");
});
