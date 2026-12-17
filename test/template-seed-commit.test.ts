import { expect, it } from "vitest";
import {
  isTemplateSeedHistory,
  type TemplateSeedCommit,
} from "../src/source/template-seed-commit.js";

const identity = {
  name: "Botanical App Source",
  email: "app-source@botanical.invalid",
};
const hash = (digit: string) => digit.repeat(40);
const commit = (
  id: string,
  parents: readonly string[],
  change: Partial<TemplateSeedCommit> = {},
): TemplateSeedCommit => ({
  hash: hash(id),
  message: `Seed app_shed from git:${hash("e")}\n`,
  author: identity,
  committer: identity,
  parents: parents.map(hash),
  authoredAt: 0,
  committedAt: 0,
  ...change,
});
const root = commit("1", []);
const head = commit("2", ["1"]);

it("accepts one line of this App's seeds down to its first commit", () => {
  expect(isTemplateSeedHistory("app_shed", [root])).toBe(true);
  expect(isTemplateSeedHistory("app_shed", [head, root])).toBe(true);
});

it.each<[string, readonly TemplateSeedCommit[]]>([
  ["no commits", []],
  ["a history that stops before its first commit", [head]],
  ["a gap between commits", [commit("3", ["2"]), root]],
  ["a merge", [commit("2", ["1", "4"]), root]],
  [
    "another author",
    [commit("2", ["1"], { author: { ...identity, name: "Someone" } }), root],
  ],
  [
    "another committer",
    [commit("2", ["1"], { committer: { ...identity, email: "a@b.c" } }), root],
  ],
  ["a real date", [commit("2", ["1"], { committedAt: 1_797_000_000 }), root]],
  ["another message", [commit("2", ["1"], { message: "Fix a bug" }), root]],
  [
    "text after the seed message",
    [
      commit("2", ["1"], {
        message: `Seed app_shed from git:${hash("e")}\n\nEdited`,
      }),
      root,
    ],
  ],
  [
    "a foreign first commit",
    [head, commit("1", [], { message: "Initial commit" })],
  ],
])("refuses %s", (_name, history) => {
  expect(isTemplateSeedHistory("app_shed", history)).toBe(false);
});

it("refuses another App's seeds, including one whose name starts the same", () => {
  expect(isTemplateSeedHistory("app_inkcap", [head, root])).toBe(false);
  expect(isTemplateSeedHistory("app_she", [head, root])).toBe(false);
});
