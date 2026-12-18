import manifest from "../package.json" with { type: "json" };
import { expect, it } from "vitest";
import {
  requireSupportedNode,
  UnsupportedNodeRuntime,
  supportedNodeRange,
} from "../src/build/node-runtime.js";

// CI pins one Node release, so this table is the only guard on the boundary.
it.each([
  ["22.13.0", false],
  ["23.11.0", false],
  ["24.0.0", false],
  ["24.1.0", false],
  ["24.2.0", true],
  ["24.20.0", true],
  ["24.21.0", true],
  ["25.0.0", true],
  ["26.0.0-rc.2", true],
  ["26.15.0", true],
])("Node %s supported: %s", (version, supported) => {
  const check = () => {
    requireSupportedNode(version, supportedNodeRange(manifest));
  };
  if (supported) expect(check).not.toThrow();
  else
    expect(check).toThrow(
      `Oyster needs Node 24.2.0 or newer; this is Node ${version}.`,
    );
});

it("takes the range from the package manifest", () => {
  expect(supportedNodeRange(manifest)).toBe(">=24.2");
});

it("identifies the runtime refusal without matching the displayed text", () => {
  const refusal = new UnsupportedNodeRuntime("18.19.0", ">=24.2");
  expect(refusal.code).toBe("unsupported_node_version");
  expect(refusal.requiredRange).toBe(">=24.2");
  expect(refusal.actualVersion).toBe("18.19.0");
});
