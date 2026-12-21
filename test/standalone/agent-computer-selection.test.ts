import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { afterEach, expect, it } from "vitest";
import {
  chooseAgentComputer,
  createAgentComputers,
} from "../../src/agent-computers.js";
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});
function directory() {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  return createAgentComputers({
    sql: fromNodeSqlite(database).sql,
    transactionSync: (body) => {
      database.exec("BEGIN");
      try {
        const result = body();
        database.exec("COMMIT");
        return result;
      } catch (cause) {
        database.exec("ROLLBACK");
        throw cause;
      }
    },
    revoke: () => undefined,
    readComputerName: () => "Studio",
  });
}
const choice = { computerId: "studio", name: "Studio", createdAt: 1 };
it("reuses an existing attachment identity when switching the same Computer concurrently", async () => {
  const owner = directory();
  owner.attachComputer({
    agentId: "a",
    computerId: "studio",
    attachmentId: "original-home",
    requestId: "original",
  });
  const host = {
    choices: () => Promise.resolve([{ ...choice, size: "small" }]),
    read: () => Promise.resolve(owner.read("a")),
    attach: (input: Parameters<typeof owner.attachComputer>[0]) =>
      Promise.resolve({
        kind: "ok" as const,
        projection: owner.attachComputer(input),
      }),
  };
  const input = { agentId: "a", computerId: "studio", requestId: "choose" };
  expect(
    await Promise.all([
      chooseAgentComputer(input, host),
      chooseAgentComputer(input, host),
    ]),
  ).toEqual([choice, choice]);
  expect(
    owner
      .read("a")
      .attachments.map((a) => ({ id: a.attachmentId, version: a.version })),
  ).toEqual([{ id: "original-home", version: 1 }]);
});
it("names a revoked Computer and refuses an unavailable choice before attaching", async () => {
  const owner = directory();
  let attempts = 0;
  const host = {
    choices: () => Promise.resolve([choice]),
    read: () => Promise.resolve(owner.read("a")),
    attach: () => {
      attempts++;
      return Promise.resolve({
        kind: "refused" as const,
        reason: "not_granted" as const,
      });
    },
  };
  expect(
    await chooseAgentComputer(
      { agentId: "a", computerId: "gone", requestId: "missing" },
      host,
    ),
  ).toEqual({ error: "That Computer is no longer available" });
  expect(attempts).toBe(0);
  expect(
    await chooseAgentComputer(
      { agentId: "a", computerId: "studio", requestId: "revoked" },
      host,
    ),
  ).toEqual({ error: "You are not allowed to attach this Computer" });
  expect(owner.read("a").attachments).toEqual([]);
});
