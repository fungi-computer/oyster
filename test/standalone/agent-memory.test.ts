import { expect, it } from "vitest";

import { agentMemory } from "../../src/standalone/agent-memory.js";

it("bounds an Agent deployed to a Worker isolate and not the local trial", () => {
  expect(agentMemory({})).toBe("isolate");
  expect(agentMemory({ OYSTER_COMPUTER_BACKEND: "local" })).toBe("machine");
});
