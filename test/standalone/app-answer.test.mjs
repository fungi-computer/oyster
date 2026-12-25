import assert from "node:assert/strict";
import test from "node:test";

import { copyRebuilding } from "@fungi.computer/agar/roles/files";

import { appAnswer } from "./app-answer.fixture.mjs";

test("a files App answer that asks for a rebuild is not taken as the answer", async () => {
  const replies = [
    copyRebuilding,
    { done: false, cursor: "page-2" },
    copyRebuilding,
    { done: true, cursor: null },
    { text: "landed\n" },
  ];
  const calls = [];
  const answer = await appAnswer(
    async (app, method, input) => {
      calls.push([app, method, input]);
      return replies.shift();
    },
    "bonsai",
    "files.read",
    { repo: "pond", path: "hello.txt" },
  );
  assert.deepEqual(answer, { text: "landed\n" });
  const read = ["bonsai", "files.read", { repo: "pond", path: "hello.txt" }];
  assert.deepEqual(calls, [
    read,
    ["bonsai", "rebuildCopies", { repo: "pond", cursor: null }],
    read,
    ["bonsai", "rebuildCopies", { repo: "pond", cursor: "page-2" }],
    read,
  ]);
});

test("a copy that never comes back fails with the answer it kept giving", async () => {
  await assert.rejects(
    appAnswer(
      async (_app, method) =>
        method === "rebuildCopies"
          ? { done: true, cursor: null }
          : copyRebuilding,
      "bonsai",
      "files.read",
      { repo: "pond" },
      Date.now() + 20,
    ),
    /files\.read still answers rebuilding/u,
  );
});
