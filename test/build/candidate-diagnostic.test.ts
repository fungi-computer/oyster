import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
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
  expect(detail).toMatch(
    /^registry refused \(install failed; compile failed bearer /u,
  );
  expect(detail).not.toContain("secret-123456789012345678901234");
  expect(detail.length).toBeLessThanOrEqual(200);
});

it("starts with the innermost cause, however many steps passed it on", () => {
  const steps = ["one", "two", "three", "four", "five"];
  const thrown = steps.reduce(
    (cause, step) => new Error(step, { cause }),
    new Error("disk full"),
  );
  expect(candidateFailureDiagnostic(thrown)).toBe("disk full (one; two)");
});

it("ends when an error is its own cause", () => {
  const thrown = new Error("loop");
  thrown.cause = thrown;
  expect(candidateFailureDiagnostic(thrown)).toBe("loop (loop; loop)");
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
  expect(diagnostic).toBe("Error: real failure X (HTML command exited 1)");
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
    "Could not compile main.ts Missing import (HTML command exited 2)",
  );
});

it("names the bundler's reason and place, not its closing stack", async () => {
  const { build } = await import("vite");
  const root = await mkdtemp(join(tmpdir(), "oyster-bundler-reason-"));
  try {
    await writeFile(
      join(root, "index.html"),
      '<script type="module" src="./App.ts"></script>',
    );
    await writeFile(join(root, "App.ts"), "export {};\nconst broken = ;\n");
    const failure: unknown = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: { write: false },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    // Node prints an uncaught error with its stack and fields, as here.
    const printed = `${inspect(failure)}\n\nNode.js v24.24.0\n`;
    const diagnostic = await failedCommandDiagnostic(
      `process.stderr.write(${JSON.stringify(printed)}); process.exitCode = 1`,
    );
    expect(diagnostic).toMatch(
      /^Unexpected token \(.*App\.ts:2:16\) \(HTML command exited 1\)$/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
