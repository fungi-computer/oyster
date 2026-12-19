import { selfSignalScript } from "../../../../tooling/proof-runner/process-group.mjs";
import * as Effect from "effect/Effect";
import { runHtmlCommand } from "../../src/build/local-build.js";
import { expect, it } from "vitest";
import { candidateFailureDiagnostic } from "../../src/build/candidate-diagnostic.js";

it("shows a bounded, redacted builder exception and its causes", () => {
  const thrown = new Error(
    "compile failed bearer secret-123456789012345678901234",
    {
      cause: new Error("install failed", {
        cause: new Error("registry refused"),
      }),
    },
  );
  const detail = candidateFailureDiagnostic(thrown);
  expect(detail).toContain("compile failed");
  expect(detail).toContain("Caused by: install failed");
  expect(detail).toContain("Caused by: registry refused");
  expect(detail).not.toContain("secret-123456789012345678901234");
  expect(detail.length).toBeLessThanOrEqual(200);
});

async function failedCommandDiagnostic(script: string) {
  const command = runHtmlCommand(
    ["-e", script],
    process.cwd(),
    process.env,
    process.execPath,
  );
  return candidateFailureDiagnostic(
    await Effect.runPromise(Effect.flip(command)),
  );
}

it("reports the HTML command error after a long warning", async () => {
  const diagnostic = await failedCommandDiagnostic(
    'console.error("w".repeat(300)); throw new Error("real failure X")',
  );
  expect(diagnostic).toContain("HTML command exited 1: Error: real failure X");
});

it("names the signal that killed the HTML command", async () => {
  const diagnostic = await failedCommandDiagnostic(selfSignalScript("SIGKILL"));
  expect(diagnostic).toBe("HTML command was killed by SIGKILL");
});

it("keeps the final command explanation and drops earlier warnings", async () => {
  const diagnostic = await failedCommandDiagnostic(
    'console.error("w".repeat(300)); console.error("Could not compile main.ts\\nMissing import\\n"); process.exitCode = 2',
  );
  expect(diagnostic).toBe(
    "HTML command exited 2: Could not compile main.ts Missing import",
  );
});
