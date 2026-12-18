import type { DatabaseSync } from "node:sqlite";
import { expect, vi } from "vitest";

// Three deliveries per timestamp in each of eight interleaved histories.
// The cutoff splits a tie, and IDs sort opposite to insertion order.
export const historyRows = `WITH RECURSIVE rows(n) AS (
  VALUES(0) UNION ALL SELECT n + 1 FROM rows WHERE n < 32767
), history AS (
  SELECT printf('%05d', 32768 - n) AS id, n % 8 AS scope, n / 24 AS updated
  FROM rows
)`;

export function expectBoundedHistory(
  database: DatabaseSync,
  read: (scope: string) => string[],
  expected: string[],
) {
  const scope = "0";
  const prepare = vi.spyOn(database, "prepare");
  const actual = read(scope);
  const statement = prepare.mock.calls[0]?.[0];
  prepare.mockRestore();
  expect(actual).toEqual(expected);
  if (!statement) throw new Error("Missing history query");
  const plan = database
    .prepare(`EXPLAIN QUERY PLAN ${statement}`)
    .all(scope)
    .map((row) => String(row.detail));
  // Count candidates before filtering, including any discarded by a sort.
  let visits = 0;
  database.function("visit", () => {
    visits++;
    return 1;
  });
  database
    .prepare(statement.replace("WHERE ", "WHERE visit() AND "))
    .all(scope);
  expect({ visits, plan }).toEqual({
    visits: 50,
    plan: [expect.stringMatching(/^SEARCH /u)],
  });
}
