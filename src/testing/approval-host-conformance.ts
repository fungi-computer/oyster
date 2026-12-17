import { AppApprovalsHandle } from "../approval-handles.js";
import type { AppHostLaunch } from "@fungi.computer/agar/host";
import assert from "node:assert/strict";
import * as Schema from "effect/Schema";
import { DatabaseSync } from "node:sqlite";
import {
  ApprovalLedger,
  type Approvals,
  type ApprovalRecord,
} from "@fungi.computer/approvals";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";

/** Real home state exercised by both page/HTTP host adapters. */
export type ApprovalHostState = Disposable & {
  owner: Approvals;
  record: ApprovalRecord;
  foreign: { owner: Approvals; record: ApprovalRecord };
  policy(): boolean;
  advance(ms: number): void;
  fail(): void;
};
/** The native ledger is the collaborator; only authentication and remote dispatch are host ports. */
export async function createApprovalHostState(
  kind: "team" | "oyster",
  homeId = "approval-contract",
  memberId = "owner",
): Promise<ApprovalHostState> {
  const database = new DatabaseSync(":memory:");
  let closed = false;
  const close = () => {
    if (!closed) {
      database.close();
      closed = true;
    }
  };
  let now = 1_000;
  const ledger = new ApprovalLedger({
    owner: fromNodeSqlite(database),
    home: { kind, id: homeId },
    now: () => now,
  });
  try {
    const request = {
      requester: {
        principalId: "agent",
        agentId: "agent",
        sessionId: "session",
        displayName: "Agent",
      },
      module: "notes",
      operation: "save",
      access: "write" as const,
      reversibility: "reversible" as const,
      authorityFence: "grant:one",
      idempotencyKey: "approval-contract",
      inputJson: "{}",
      expiresAt: 61_000,
      requireHumanApproval: true,
    };
    const staged = await ledger.request(request);
    const foreignLedger = new ApprovalLedger({
      owner: fromNodeSqlite(database),
      home: { kind, id: `${homeId}-foreign` },
      now: () => now,
    });
    const foreign = await foreignLedger.request(request);
    assert.equal(foreign.kind, "record");
    assert.equal(staged.kind, "record");
    const authority = {
      actor: () =>
        Promise.resolve({
          kind: "human" as const,
          memberId,
          role: "owner" as const,
          actingForAgent: false,
          mayUseOperation: true,
          mayManageAgent: true,
        }),
      setter: () =>
        Promise.resolve({
          kind: "human" as const,
          memberId,
          role: "owner" as const,
          actingForAgent: false,
          mayUseOperation: true,
          mayManageAgent: true,
        }),
      decision: () => Promise.resolve(),
    };
    const owner = ledger.capability(authority);
    return {
      owner,
      record: staged.record,
      foreign: {
        owner: foreignLedger.capability(authority),
        record: foreign.record,
      },
      policy: () =>
        ledger.selectAutoApprove({
          agentId: "agent",
          module: "notes",
          access: "write",
        }),
      advance: (ms) => {
        now += ms;
      },
      fail: close,
      [Symbol.dispose]: close,
    };
  } catch (cause) {
    close();
    throw cause;
  }
}
/** An admitted page and its native approval home, observed at the HTTP boundary. */
export type ApprovalHostHarness = Disposable & {
  page: Approvals;
  state: ApprovalHostState;
  requests: { url: URL; init: RequestInit }[];
  mount: AbortController;
  revoke(): Promise<void>;
};
/** A runner-neutral public-contract law. */
export type HostConformanceCase<H> = {
  name: string;
  run(host: H): Promise<void>;
};
/** Run one law against a fresh host and always release its native resources. */
export async function runHostConformance<H extends Disposable>(
  law: HostConformanceCase<H>,
  create: () => Promise<H>,
): Promise<void> {
  const host = await create();
  try {
    await law.run(host);
  } finally {
    host[Symbol.dispose]();
  }
}
/** Both real page factories run this exact suite against their actual HTTP routes and SQLite. */
export const approvalHostConformance: readonly HostConformanceCase<ApprovalHostHarness>[] =
  [
    {
      name: "approvals list and get retain the real ledger view and native request policy",
      async run(h) {
        const page = await h.page.list({ limit: 1 });
        assert.equal(page.items[0]?.record.recordId, h.state.record.recordId);
        assert.equal(page.nextCursor, null);
        const view = await h.page.get({ recordId: h.state.record.recordId });
        assert.ok(view);
        assert.equal(view.record.state, "pending");
        assert.equal(view.inputJson, "{}");
        for (const { init } of h.requests) {
          assert.equal(init.method, "POST");
          assert.equal(init.cache, "no-store");
          assert.equal(
            Schema.decodeUnknownSync(
              Schema.Struct({ credentials: Schema.String }),
            )(init).credentials,
            "same-origin",
          );
          assert.equal(init.redirect, "error");
          assert.equal(
            new Headers(init.headers).get("Content-Type"),
            "application/json",
          );
          assert.ok(init.signal instanceof AbortSignal);
        }
      },
    },
    {
      name: "approvals concurrent answers preserve one revision-pinned decision",
      async run(h) {
        const input = {
          recordId: h.state.record.recordId,
          expectedRevision: h.state.record.revision,
          decision: "approve" as const,
        };
        const answers = await Promise.all([
          h.page.answer(input),
          h.page.answer(input),
        ]);
        assert.equal(answers.filter((x) => x.kind === "answered").length, 1);
        assert.deepEqual(
          answers.filter((x) => x.kind === "refused").map((x) => x.reason),
          ["already-answered"],
        );
        assert.equal(
          (await h.state.owner.get({ recordId: input.recordId }))?.record.state,
          "approved",
        );
      },
    },
    {
      name: "approvals hide records from another home and refuse foreign answers",
      async run(h) {
        const record = h.state.foreign.record;
        assert.notEqual(record.recordId, h.state.record.recordId);
        assert.ok(
          await h.state.foreign.owner.get({ recordId: record.recordId }),
        );
        assert.equal(await h.page.get({ recordId: record.recordId }), null);
        assert.deepEqual(
          await h.page.answer({
            recordId: record.recordId,
            expectedRevision: record.revision,
            decision: "approve",
          }),
          { kind: "refused", reason: "not-found" },
        );
        assert.equal(
          (await h.state.foreign.owner.get({ recordId: record.recordId }))
            ?.record.state,
          "pending",
        );
        assert.equal(
          (await h.state.owner.get({ recordId: h.state.record.recordId }))
            ?.record.state,
          "pending",
        );
      },
    },
    {
      name: "approvals refuse an explicit stale revision without changing the pending record",
      async run(h) {
        const record = h.state.record;
        assert.deepEqual(
          await h.page.answer({
            recordId: record.recordId,
            // A valid wire revision that does not match this pending record.
            expectedRevision: record.revision + 1,
            decision: "approve",
          }),
          { kind: "refused", reason: "stale-revision" },
        );
        const view = await h.page.get({ recordId: record.recordId });
        assert.equal(view?.record.state, "pending");
        assert.equal(view.record.revision, record.revision);
      },
    },
    {
      name: "approvals policy changes persist through the native owner",
      async run(h) {
        for (const enabled of [false, true]) {
          const rule = {
            scope: { agentId: null },
            family: { module: null, access: "write" as const },
            enabled,
          };
          assert.deepEqual(await h.page.setAutoApprove(rule), {
            kind: "updated",
            rule,
          });
          assert.equal(h.state.policy(), enabled);
        }
      },
    },
    {
      name: "approvals Full access reads and changes one Agent through the native owner",
      async run(h) {
        const before = await h.page.getFullAccess({ agentId: "agent" });
        assert.equal(before.canSet, true);
        for (const enabled of [!before.enabled, before.enabled]) {
          assert.deepEqual(
            await h.page.setFullAccess({ agentId: "agent", enabled }),
            {
              kind: "updated",
              state: {
                agentId: "agent",
                enabled,
                exceptions: [],
                canSet: true,
              },
            },
          );
          assert.equal(
            (await h.page.getFullAccess({ agentId: "agent" })).enabled,
            enabled,
          );
        }
        const forged = { agentId: "agent", enabled: true, memberId: "forged" };
        await assert.rejects(h.page.setFullAccess(forged));
      },
    },
    {
      name: "approvals reject actor-bearing input before egress with a typed cause",
      async run(h) {
        const forged = {
          recordId: h.state.record.recordId,
          expectedRevision: h.state.record.revision,
          decision: "approve" as const,
          actor: "other-member",
        };
        await assert.rejects(h.page.answer(forged), (cause: unknown) => {
          assert.ok(cause instanceof Error && "code" in cause);
          assert.equal(cause.code, "INVALID_ARGUMENT");
          assert.ok(cause.cause);
          return true;
        });
        assert.equal(h.requests.length, 0);
        assert.equal(
          (await h.state.owner.get({ recordId: forged.recordId }))?.record
            .state,
          "pending",
        );
      },
    },
    {
      name: "approvals stop a retained page handle after mount cancellation",
      async run(h) {
        h.mount.abort();
        await assert.rejects(h.page.list({}), { name: "AbortError" });
        assert.equal(h.requests.length, 0);
      },
    },
    {
      name: "approvals recheck revoked grants before changing a record",
      async run(h) {
        await h.revoke();
        await assert.rejects(
          h.page.answer({
            recordId: h.state.record.recordId,
            expectedRevision: h.state.record.revision,
            decision: "approve",
          }),
          { code: "CAPABILITY_DENIED" },
        );
        assert.equal(
          (await h.state.owner.get({ recordId: h.state.record.recordId }))
            ?.record.state,
          "pending",
        );
      },
    },
    {
      name: "approvals expired records remain unanswerable through both page hosts",
      async run(h) {
        h.state.advance(60_000);
        assert.deepEqual(
          await h.page.answer({
            recordId: h.state.record.recordId,
            expectedRevision: h.state.record.revision,
            decision: "approve",
          }),
          { kind: "refused", reason: "expired" },
        );
      },
    },
    {
      name: "approvals host failures retain the HTTP cause in plain words",
      async run(h) {
        h.state.fail();
        await assert.rejects(h.page.list({}), (cause: unknown) => {
          assert.ok(cause instanceof Error && "code" in cause);
          assert.equal(cause.code, "HOST_FAILURE");
          assert.match(cause.message, /503/);
          assert.ok(cause.cause);
          return true;
        });
      },
    },
  ];

/** Both page factories must use the shared approval owner, including after future host edits. */
export function assertApprovalContractHandle(
  handle: AppHostLaunch["capabilities"][number]["handle"] | undefined,
): asserts handle is AppApprovalsHandle {
  assert.ok(
    handle instanceof AppApprovalsHandle,
    "page must register Oyster's shared approvals handle",
  );
}
