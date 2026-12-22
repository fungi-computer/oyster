/* global fetch, AbortController */
import { URL } from "node:url";
import assert from "node:assert/strict";
import console from "node:console";
import { registerHooks } from "node:module";
import process from "node:process";
import { z } from "zod";
const origin = z.url({ protocol: /^http$/ }).parse(process.argv[2]);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === "cloudflare:workers" ||
      specifier === "cloudflare:workflows"
    )
      return {
        shortCircuit: true,
        url: import.meta
          .resolve("@fungi.computer/oyster/testing/workers-runtime"),
      };
    return next(specifier, context);
  },
});
const { computerControlSpecs } = await import("@fungi.computer/oyster/mcp");
const { computerStateSchema } = await import("@fungi.computer/computer/fleet");
hooks.deregister();
const state = computerStateSchema.parse(
  await (await fetch(new URL("/recovery-state", origin))).json(),
);
assert.equal(state.state, "running");
assert.ok("reason" in state);
const unused = () => {
  throw new Error("Unused Computer recovery proof operation");
};
const spec = computerControlSpecs({
  list: unused,
  state: async () => state,
  start: unused,
  stop: unused,
  delete: unused,
  create: unused,
  backends: unused,
  attachLocal: unused,
  detachLocal: unused,
}).state;
const context = {
  executionId: "crash-proof",
  deadlineAt: null,
  signal: new AbortController().signal,
};
const plain = spec.output.parse(
  await spec.execute(spec.input.parse({ computerId: "proof-home" }), context),
);
assert.deepEqual(plain, { state: "running" });
assert.deepEqual(
  await spec.execute(
    spec.input.parse({ computerId: "proof-home", reason: true }),
    context,
  ),
  state,
);
console.log(JSON.stringify({ proof: "computer-recovery-mcp", ...plain }));
