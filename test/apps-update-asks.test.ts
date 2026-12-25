import { expect, it } from "vitest";
import { declaredOperationsSchema } from "@fungi.computer/nacre/app-permissions";
import { describeUpdate } from "../src/apps/update-asks.js";

const digest = `sha256:${"0".repeat(64)}`;
const declared = (operations: readonly string[]) =>
  declaredOperationsSchema.parse({
    artifactDigest: digest,
    digest,
    capabilities: [
      {
        capability: "agent.manage",
        operations,
        fingerprints: Object.fromEntries(
          operations.map((operation) => [operation, "same"]),
        ),
      },
    ],
  });

/** What the card says an update adds to an already approved permission. */
async function newLines(added: readonly string[]) {
  const running = ["route:agent.manage:create"];
  const { view } = await describeUpdate(
    { releaseId: "release_next", state: "waiting" },
    [
      {
        capability: "agent.manage",
        capabilityApproved: true,
        operations: running,
        fingerprints: { "route:agent.manage:create": "same" },
        resources: "tenant-scope",
      },
    ],
    declared(running),
    declared([...running, ...added]),
  );
  return view.asks.flatMap((ask) => ask.details);
}

it("says what each new call gets the App, never its operation id", async () => {
  expect(
    await newLines([
      "route:agent.manage:archive",
      "route:agent.manage:restore",
    ]),
  ).toEqual(["Archive Agents", "Restore archived Agents"]);
  expect(
    await newLines(["route:someday.added:zap", "route:someday.added:zot"]),
  ).toEqual(["Do 2 more things under this permission"]);
  expect(await newLines(["route:someday.added:zap"])).toEqual([
    "Do one more thing under this permission",
  ]);
});
