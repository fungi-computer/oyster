import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { startTrialComputer } from "../../src/standalone/trial-computer.js";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(source?: string) {
  const scratch = resolve(".botanical");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, "trial-cli-"));
  directories.push(directory);
  const binary = join(directory, "runtime.mjs");
  if (source !== undefined)
    await writeFile(binary, `#!/usr/bin/env node\n${source}`, { mode: 0o700 });
  vi.stubEnv("FUNGI_LOCAL_COMPUTER", binary);
  return {
    directory,
    url: "https://oyster.test",
    key: "test-owner-key",
    signal: new AbortController().signal,
  };
}

it("returns typed no_runtime when the published CLI is missing", async () => {
  const input = await fixture();
  await expect(startTrialComputer(input)).rejects.toMatchObject({
    code: "no_runtime",
  });
});

it("keeps the native spawn failure as the unavailable runtime's cause", async () => {
  const input = await fixture();
  await expect(startTrialComputer(input)).rejects.toMatchObject({
    code: "no_runtime",
    cause: { code: "ENOENT" },
  });
});

it("starts the real child early and withholds credentials until desktop migration finishes", async () => {
  const input = await fixture(`
import {writeFileSync} from 'node:fs';
writeFileSync(new URL('./spawned', import.meta.url), 'yes');
let text = '';
for await (const chunk of process.stdin) text += chunk;
const config = JSON.parse(text);
writeFileSync(config.folderPath + '/attached', 'yes');
const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => clearInterval(timer));
process.stdout.write('{"kind":"online"}\\n');
`);
  const desktop = Promise.withResolvers<undefined>();
  let atGate = false;
  const delayed = {
    ...input,
    beforeAttach: () => {
      atGate = true;
      return desktop.promise;
    },
  };
  const starting = startTrialComputer(delayed);
  try {
    await expect.poll(() => atGate).toBe(true);
    await expect
      .poll(() => existsSync(join(input.directory, "spawned")))
      .toBe(true);
    expect(existsSync(join(input.directory, "computer/attached"))).toBe(false);
    desktop.resolve(undefined);
    const computer = await starting;
    await computer.stop();
    expect(
      await readFile(join(input.directory, "computer/attached"), "utf8"),
    ).toBe("yes");
  } finally {
    desktop.resolve(undefined);
    const computer = await starting;
    await computer.stop();
  }
});

it("passes credentials only over stdin and waits for runtime cleanup", async () => {
  const input = await fixture(`
import { writeFileSync } from 'node:fs';
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const config = JSON.parse(input);
if (process.argv.length !== 3 || process.argv[2] !== 'attach') process.exit(2);
if (config.ownerKey !== 'test-owner-key' || config.computerId !== 'workspace') process.exit(3);
const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { writeFileSync(config.folderPath + '/stopped', 'yes'); clearInterval(timer); });
process.stdout.write('{"kind":"online"}\\n');
`);
  const runtime = await startTrialComputer(input);
  await runtime.stop();
  expect(
    await readFile(join(input.directory, "computer/stopped"), "utf8"),
  ).toBe("yes");
});

it("rejects a runtime that exits before attachment becomes ready", async () => {
  const input = await fixture("process.exit(1);");
  await expect(startTrialComputer(input)).rejects.toMatchObject({
    code: "no_runtime",
  });
});

it("rejects a runtime refusal without exposing its diagnostic output", async () => {
  const input = await fixture(
    `process.stderr.write('test-owner-key'); process.stdout.write('{"kind":"no_runtime"}\\n');`,
  );
  await expect(startTrialComputer(input)).rejects.toThrow(
    /The Truffle local runtime could not start/,
  );
});

it("does not start an attachment after cancellation", async () => {
  const input = await fixture();
  await expect(
    startTrialComputer({ ...input, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("stops a child when attachment is cancelled before readiness", async () => {
  const input = await fixture("setInterval(() => {}, 1000);");
  const controller = new AbortController();
  const starting = startTrialComputer({ ...input, signal: controller.signal });
  const refusal = expect(starting).rejects.toMatchObject({
    name: "AbortError",
  });
  const timer = setTimeout(() => {
    controller.abort();
  }, 50);
  try {
    await refusal;
  } finally {
    clearTimeout(timer);
  }
});

it("refuses malformed runtime status instead of reporting readiness", async () => {
  const input = await fixture("process.stdout.write('not-json\\n');");
  await expect(startTrialComputer(input)).rejects.toMatchObject({
    code: "no_runtime",
  });
});

it("starts the runtime installed in the trial project without a global command", async () => {
  const input = await fixture();
  vi.stubEnv("FUNGI_LOCAL_COMPUTER", undefined);
  const binaries = join(input.directory, ".oyster/runtime/node_modules/.bin");
  await mkdir(binaries, { recursive: true });
  await writeFile(
    join(binaries, "fungi-local-computer"),
    `#!/usr/bin/env node
for await (const chunk of process.stdin) void chunk;
const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => clearInterval(timer));
process.stdout.write('{"kind":"online"}\\n');
`,
    { mode: 0o700 },
  );
  const runtime = await startTrialComputer(input);
  await runtime.stop();
});

it("aborts a deferred attachment when the real child exits before readiness", async () => {
  const input = await fixture("process.exit(7);");
  const gate = Promise.withResolvers<undefined>();
  let attachmentSignal: AbortSignal | undefined;
  let continued = false;
  const starting = startTrialComputer({
    ...input,
    beforeAttach: async (signal?: AbortSignal) => {
      attachmentSignal = signal;
      await gate.promise;
      if (signal?.aborted) return;
      continued = true;
    },
  });
  try {
    await expect(starting).rejects.toMatchObject({
      code: "no_runtime",
      cause: { exitCode: 7 },
    });
  } finally {
    gate.resolve(undefined);
  }
  await Promise.resolve();
  expect(attachmentSignal?.aborted).toBe(true);
  expect(continued).toBe(false);
});

it.each([
  ["node", /Computer needs Node/],
  ["sandbox-install", /sandbox is not installed correctly/],
  ["sandbox-platform", /platform cannot run/],
  ["sandbox-folder", /cannot use this project folder/],
  ["sandbox-start", /sandbox was refused/],
  ["attachment", /refused the Computer attachment/],
] as const)(
  "names the actual Computer prerequisite: %s",
  async (reason, message) => {
    const input = await fixture(
      `process.stderr.write('test-owner-key'); process.stdout.write(JSON.stringify({kind:'no_runtime',reason:'${reason}'}) + '\\n');`,
    );
    await expect(startTrialComputer(input)).rejects.toThrow(message);
  },
);

it.each([
  [
    "sandbox-start",
    "This machine refuses unprivileged user namespaces. Run sysctl.",
  ],
  ["sandbox-start", "The sandbox's startup check failed: timed out"],
  ["sandbox-install", "The bwrap helper is missing."],
  ["sandbox-folder", "The folder is your home directory."],
  ["sandbox-platform", "The sandbox runs on macOS and Linux, not freebsd."],
] as const)(
  "shows the sandbox module's own cause for %s",
  async (reason, detail) => {
    const status = JSON.stringify({ kind: "no_runtime", reason, detail });
    const input = await fixture(
      `process.stdout.write(${JSON.stringify(`${status}\n`)});`,
    );
    const failure = await startTrialComputer(input).then(
      () => new Error("the Computer started"),
      (cause: unknown) => cause,
    );
    const message = failure instanceof Error ? failure.message : "";
    expect(message).toContain(`Cause: ${detail}`);
    expect(message.includes("namespaces")).toBe(detail.includes("namespaces"));
    expect(
      message.includes(join(input.directory, ".oyster", "computer.log")),
    ).toBe(reason === "sandbox-start");
  },
);
