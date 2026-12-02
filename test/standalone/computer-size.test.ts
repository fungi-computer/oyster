import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { describe, expect, it } from "vitest";
import { standaloneFleetRequestSchema } from "../../src/standalone/computer-fleet.js";
import { standaloneComputerSize } from "../../src/standalone/computer.js";

describe("a standalone Computer's size", () => {
  it("runs a Computer the fleet never created (the configured or build Computer) at the default size", () => {
    const database = new DatabaseSync(":memory:");
    try {
      expect(standaloneComputerSize(fromNodeSqlite(database).sql)).toBe(
        "default",
      );
    } finally {
      database.close();
    }
  });

  it("keeps the size the fleet fixed at creation", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const { sql } = fromNodeSqlite(database);
      standaloneComputerSize(sql);
      sql.exec(
        "INSERT INTO oyster_computer_size (singleton, size) VALUES (1, 'large')",
      );
      expect(standaloneComputerSize(sql)).toBe("large");
    } finally {
      database.close();
    }
  });
});

it("refuses initialization fields the standalone fleet does not deliver", () => {
  expect(
    standaloneFleetRequestSchema.safeParse({
      operation: "create",
      request: { requestId: "plain" },
    }).success,
  ).toBe(true);
  for (const initialization of [
    { env: { MODE: { secret: false, value: "test" } } },
    { files: [{ path: "/workspace/a", content: "a" }] },
    { setupScript: "echo setup" },
  ])
    expect(
      standaloneFleetRequestSchema.safeParse({
        operation: "create",
        request: { requestId: "unsupported", ...initialization },
      }).success,
    ).toBe(false);
});
