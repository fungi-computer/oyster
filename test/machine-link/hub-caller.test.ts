import assert from "node:assert/strict";
import test from "node:test";
import {
  hubCaller,
  machineLinkCallerSchema,
} from "../../src/machine-link/authority.js";

void test("no request can ask to be the Hub itself", () => {
  // Every request caller is read with this schema, and the Hub is not in it.
  assert.equal(
    machineLinkCallerSchema.safeParse({ kind: "hub", agentId: "agent" })
      .success,
    false,
  );
  assert.equal(
    machineLinkCallerSchema.safeParse({ kind: "hosted", agentId: "agent" })
      .success,
    true,
  );
});

void test("the Hub names itself only through its own code path", () => {
  assert.deepEqual(hubCaller("agent"), { kind: "hub", agentId: "agent" });
  assert.throws(() => hubCaller(""));
});
