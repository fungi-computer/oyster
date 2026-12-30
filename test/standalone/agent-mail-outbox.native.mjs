import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { Watchdog } from "@fungi.computer/watchdog";
import { createFleetCorrespondence } from "@fungi.computer/shiitake/fleet";
import { AgentDelegation } from "@fungi.computer/shiitake/delegation";
import { machineWorkRefusalText } from "@fungi.computer/seam/machine-link-protocol";
import { agentMail } from "../../src/standalone/agent-mail.ts";

for (const interruptedDrain of [false, true])
  await test(`a failed first delivery returns custody and retries once (interrupted drain: ${interruptedDrain})`, async () => {
    const database = new DatabaseSync(":memory:");
    const owner = fromNodeSqlite(database);
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    let executor;
    let attempts = 0;
    const letters = new Set();
    try {
      const watchdog = await Watchdog.make({
        owner,
        concurrentLane: "post",
        isAlive: async () => false,
        retryPolicy: (job) => executor.retryPolicy(job),
        execute: (job, signal, attempt) =>
          executor.execute(job, signal, attempt),
        wake: { recompute: async () => undefined },
      });
      const mail = agentMail({
        storage: owner,
        identity: () => ({ scopeId: "team", agentId: "parent" }),
        recipientInTeam: async () => true,
        replySettlement: async () => undefined,
        wake: async () => undefined,
        namespace: {
          getByName: () => ({
            deliver: async (envelope) => {
              attempts++;
              if (attempts === 1) throw new Error("first delivery unavailable");
              letters.add(envelope.key);
              return {
                status: "accepted",
                receipt: {
                  status: "accepted",
                  commandId: `work-${envelope.key}`,
                },
              };
            },
          }),
        },
        onUndeliverable: async () => {
          throw new Error("A transient delivery must not become undeliverable");
        },
      });
      executor = mail.host.hostJobs.open({
        transactional: watchdog.transactional,
        readJob: watchdog.read,
        tickConcurrent: async () => {
          const result = await watchdog.tickConcurrent();
          if (interruptedDrain) throw new Error("drain answer unavailable");
          return result;
        },
      });
      const sent = {
        key: "transient-send",
        from: { kind: "agent", agentId: "parent", sessionId: "parent-session" },
        to: { kind: "agent", agentId: "child", sessionId: "child-session" },
        replyTo: [
          { kind: "agent", agentId: "parent", sessionId: "parent-session" },
        ],
        content: "Work once",
        createdAt: now,
      };
      const queued = await mail.deliver(sent);
      assert.equal(
        queued.status,
        "held",
        "durable pending mail is not a failed send",
      );
      assert.equal(attempts, 1);
      assert.equal(letters.size, 0);
      assert.deepEqual(await mail.deliver(sent), queued);
      assert.equal(attempts, 1, "caller retry does not bypass Post backoff");
      now += 300_001;
      await watchdog.tickConcurrent();
      assert.equal(attempts, 2);
      assert.equal(letters.size, 1);
      const accepted = await mail.deliver(sent);
      assert.deepEqual(accepted, {
        status: "accepted",
        commandId: "work-transient-send",
      });
      assert.deepEqual(await mail.deliver(sent), accepted);
      assert.equal(
        letters.size,
        1,
        "the same key never creates a second letter",
      );
      assert.equal(
        (await mail.deliver({ ...sent, key: "intentional-second-letter" }))
          .status,
        "accepted",
      );
      assert.equal(
        letters.size,
        2,
        "a new request intentionally creates new mail",
      );
    } finally {
      Date.now = originalNow;
      database.close();
    }
  });

for (const [refused, queued] of [
  ["another_member", true],
  ["wider_mode", true],
  [undefined, true],
  ["another_member", false],
])
  await test(`a later refusal settles held mail once across a physical reopen (${refused ?? "unlinked"}, queued: ${queued})`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "agent-mail-refusal-"));
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    let database;
    let attempts = 0;
    const notices = [];
    const receipt = refused === undefined ? undefined : { refused };
    const open = async () => {
      database = new DatabaseSync(join(directory, "sender.sqlite"));
      const owner = fromNodeSqlite(database);
      const watchdog = await Watchdog.make({
        owner,
        concurrentLane: "post",
        isAlive: async () => false,
        retryPolicy: (job) => executor.retryPolicy(job),
        execute: (job, signal, attempt) =>
          executor.execute(job, signal, attempt),
        wake: { recompute: async () => undefined },
      });
      const mail = agentMail({
        storage: owner,
        identity: () => ({ scopeId: "team", agentId: "parent" }),
        recipientInTeam: async () => true,
        replySettlement: async () => undefined,
        wake: async () => undefined,
        namespace: {
          getByName: () => ({
            deliver: async () => {
              attempts++;
              if (queued && attempts === 1)
                throw new Error("first delivery unavailable");
              return receipt === undefined
                ? "refused"
                : { status: "refused", receipt };
            },
          }),
        },
        onUndeliverable: (original, reply) =>
          delegation.localUndeliverable(original, reply),
      });
      const executor = mail.host.hostJobs.open({
        transactional: watchdog.transactional,
        readJob: watchdog.read,
        tickConcurrent: watchdog.tickConcurrent,
      });
      const fleet = createFleetCorrespondence({
        storage: owner,
        open: async () => {
          throw new Error("Addressed mail does not borrow a recipient");
        },
        deliver: (original) => mail.deliver(original),
      });
      const delegation = new AgentDelegation({
        storage: owner,
        identity: () => ({ scopeId: "team", agentId: "parent" }),
        expiresAt: () => now + 1_000_000_000,
        directory: () => ({
          list: async () => [
            { agentId: "parent", name: "Parent" },
            { agentId: "child", name: "Child" },
          ],
          open: async () => {
            throw new Error("A system disposition does not borrow a recipient");
          },
        }),
        isOutsideSession: () => false,
        deliver: (original) => mail.deliver(original),
        prepare: async () => undefined,
        stageAcceptedNotice: () => {
          throw new Error("A system disposition creates no recipient Session");
        },
        accept: async (notice) => {
          notices.push(notice);
          return { status: "accepted", commandId: "undeliverable-notice" };
        },
      });
      return { watchdog, fleet, mail };
    };
    const grant = {
      agents: ["parent", "child"],
      actions: ["delegate"],
      expiresAt: now + 1_000_000_000,
      provenance: {
        actor: "parent",
        session: { agentId: "parent", sessionId: "parent-session" },
      },
    };
    const task = {
      requestId: "refused-after-queue",
      agentId: "child",
      delivery: "followUp",
      text: "Work once",
    };
    try {
      let sender = await open();
      if (queued) {
        assert.equal((await sender.fleet.start(grant, task)).status, "held");
        assert.equal(notices.length, 0);
        database.close();
        sender = await open();
        now += 300_001;
        await sender.watchdog.tickConcurrent();
        assert.equal(notices.length, 1, "held work gets one terminal notice");
        assert.equal(notices[0].reply.outcome, "undeliverable");
        assert.ok(
          notices[0].content.includes(
            machineWorkRefusalText(receipt) ??
              "The letter was refused and will not be delivered.",
          ),
        );
        await assert.rejects(sender.fleet.start(grant, task), /not delivered/u);
      } else {
        await assert.rejects(
          sender.fleet.start(grant, task),
          /personal computer/u,
        );
        assert.equal(
          notices.length,
          0,
          "the first call already reports refusal",
        );
      }
      database.close();
      sender = await open();
      now += 300_001;
      await sender.watchdog.tickConcurrent();
      await assert.rejects(
        sender.fleet.start(grant, task),
        queued ? /not delivered/u : /personal computer/u,
      );
      assert.equal(notices.length, queued ? 1 : 0);
      assert.equal(attempts, queued ? 2 : 1);
    } finally {
      database?.close();
      Date.now = originalNow;
      rmSync(directory, { recursive: true, force: true });
    }
  });

await test("the sender's standalone AgentMail outbox authors one local offline reply after twenty attempts", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  let execute = async () => {
    throw new Error("Agent Post runtime is not open");
  };
  const deliveredLocally = [];
  let receiverCalls = 0;
  let loseOfflineReceipt = true;
  try {
    const watchdog = await Watchdog.make({
      owner,
      concurrentLane: "post",
      isAlive: () => Promise.resolve(false),
      retryPolicy: (job) => executor.retryPolicy(job),
      execute: (job, signal, attempt) => execute(job, signal, attempt),
      wake: { recompute: async () => undefined },
    });
    const hostRuntime = {
      transactional: watchdog.transactional,
      readJob: watchdog.read,
      tickConcurrent: watchdog.tickConcurrent,
    };
    const mail = agentMail({
      storage: owner,
      identity: () => ({ scopeId: "team", agentId: "parent" }),
      recipientInTeam: async () => true,
      replySettlement: async () => undefined,
      wake: async () => undefined,
      namespace: {
        getByName: (agentId) => ({
          deliver: async () => {
            if (agentId === "child") {
              receiverCalls++;
              throw new Error("recipient transport unavailable");
            }
            return "accepted";
          },
        }),
      },
      onUndeliverable: async (original, reply) => {
        if (deliveredLocally.some((entry) => entry.key === reply.key))
          return "refused";
        deliveredLocally.push({
          original: globalThis.structuredClone(original),
          key: reply.key,
          event: globalThis.structuredClone(reply),
        });
        if (loseOfflineReceipt) {
          loseOfflineReceipt = false;
          throw new Error("Offline reply admitted but receipt lost");
        }
        return "accepted";
      },
    });
    const executor = mail.host.hostJobs.open(hostRuntime);
    execute = (job, signal, attempt) => executor.execute(job, signal, attempt);
    const sent = {
      key: "sender-outbox-request",
      from: {
        kind: "agent",
        agentId: "parent",
        sessionId: "parent-session",
      },
      to: { kind: "agent", agentId: "child" },
      replyTo: [
        {
          kind: "agent",
          agentId: "parent",
          sessionId: "parent-session",
        },
      ],
      content: "Work once",
      createdAt: now,
    };
    assert.equal((await mail.deliver(sent)).status, "held");
    for (let attempt = 1; attempt < 20; attempt += 1) {
      now += 300_001;
      await watchdog.tickConcurrent();
    }

    const stored = owner.sql
      .exec(
        "SELECT value FROM carrier_post_rows WHERE key=?",
        "post:sender-outbox-request",
      )
      .one();
    const deadLetter = JSON.parse(stored.value);
    assert.equal(deadLetter.attempts, 20);
    assert.equal(deadLetter.state, "dead");
    assert.equal(deadLetter.reason, "exhausted");
    assert.equal(receiverCalls, 20);
    assert.equal(deliveredLocally.length, 1);
    // The existing domain reply failed after admission; retain the exact work.
    assert.equal(
      owner.sql.exec("SELECT state FROM watchdog_jobs WHERE lane='post'").one()
        .state,
      "queued",
    );
    const reopened = await Watchdog.make({
      owner,
      concurrentLane: "post",
      isAlive: () => Promise.resolve(false),
      retryPolicy: (job) => executor.retryPolicy(job),
      execute: (job, signal, attempt) => executor.execute(job, signal, attempt),
      wake: { recompute: async () => undefined },
    });
    now += 300_001;
    assert.equal((await reopened.tickConcurrent()).status, "settled");
    assert.equal(receiverCalls, 20);
    assert.equal(deliveredLocally.length, 1);
    assert.equal(deliveredLocally[0]?.key, `${sent.key}:reply:0`);
    assert.equal(deliveredLocally[0]?.event.from.kind, "system");
    assert.deepEqual(deliveredLocally[0]?.event.reply, {
      outcome: "undeliverable",
      reason: "recipient_offline",
    });
  } finally {
    Date.now = originalNow;
    database.close();
  }
});
