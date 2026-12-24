import { hangLimitMs } from "../../../../tooling/repository/scripts/test-limits.mjs";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import {
  createTrialOwner,
  prepareTrialPrivateState,
  trialRuntimeDirectory,
  trialWorkerConfigurationFile,
} from "../../src/standalone/try-custody.js";
import {
  startTrialWorker,
  TrialWorkerPortError,
  trialWorkerConfiguration,
} from "../../src/standalone/try-worker.js";
import { holdPort, startOnFreePort } from "./free-port.js";

// Miniflare can finish trace-store writes after its runtime has torn down.
// Node retries transient busy/non-empty directories; persistent failures escape.
const trialDirectoryRemoval = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 100,
} as const;

it("delivers active and retained wrapping keys as private Worker bindings", () => {
  const configuration = trialWorkerConfiguration({
    directory: "/synthetic",
    port: 8787,
    key: "owner",
    launchId: crypto.randomUUID(),
    credentialKeyring: {
      activeKeyId: "new",
      keys: { new: "A".repeat(43), old: "B".repeat(43) },
    },
  });
  expect(configuration.bindings?.OYSTER_CREDENTIAL_KEY).toEqual({
    type: "secret_text",
    value: "A".repeat(43),
  });
  expect(configuration.bindings?.OYSTER_CREDENTIAL_KEY_ID).toEqual({
    type: "plain_text",
    value: "new",
  });
  expect(configuration.bindings?.OYSTER_CREDENTIAL_PREVIOUS_KEYS).toEqual({
    type: "secret_text",
    value: JSON.stringify({ old: "B".repeat(43) }),
  });
});

it("starts the shipped Worker without bundling the scaffold", () => {
  const configuration = trialWorkerConfiguration({
    directory: "/synthetic",
    port: 8787,
    key: "owner",
    launchId: crypto.randomUUID(),
    credentialKeyring: {
      activeKeyId: "local",
      keys: { local: "A".repeat(43) },
    },
  });
  expect(configuration.build?.bundle).toBe(false);
  expect(
    configuration.entrypoint?.endsWith(
      join("dist", "standalone", "prebuilt", "worker.js"),
    ),
  ).toBe(true);
});

it("serves a loopback trial with secret custody and no debugger, then closes it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-trial-worker-"));
  const previousCwd = process.cwd();
  vi.stubEnv("HOME", join(directory, "home"));
  let worker: Awaited<ReturnType<typeof startTrialWorker>> | undefined;
  try {
    // A standalone trial owns its working directory. Running local Artifacts
    // from Botanical's checkout instead makes its private Git initialization
    // inherit the repository's hook guard, which correctly refuses it.
    process.chdir(directory);
    await mkdir(trialRuntimeDirectory(directory), { recursive: true });
    await writeFile(
      trialWorkerConfigurationFile(directory),
      JSON.stringify({
        name: "trial-worker-fixture",
        main: "worker.js",
        compatibility_date: "2026-09-04",
        // The trial's Git storage, bound as the scaffolded wrangler.jsonc binds it.
        artifacts: [{ binding: "ARTIFACTS", namespace: "oyster" }],
      }),
    );
    await writeFile(
      join(directory, "worker.js"),
      [
        `export default { async fetch(request, env) {`,
        // Bonsai's first repository and Trellis's library start here; a
        // remote-only Artifacts binding refuses it ("needs to be run remotely").
        `  if (new URL(request.url).pathname === '/git') { const created = await env.ARTIFACTS.create('trial-probe', { setDefaultBranch: 'main' }); const repo = await env.ARTIFACTS.get('trial-probe'); return Response.json({ created: created.name, branch: (await repo.info()).defaultBranch }); }`,
        `  return Response.json({ admitted: request.headers.get('Authorization') === 'Bearer ' + env.OYSTER_OWNER_KEY, origin: env.OYSTER_ORIGIN, backend: env.OYSTER_COMPUTER_BACKEND });`,
        `} };`,
      ].join("\n"),
    );
    await createTrialOwner(directory, "synthetic-owner");
    await prepareTrialPrivateState(directory);
    let url = "";
    worker = await startOnFreePort((port) => {
      url = `http://127.0.0.1:${String(port)}`;
      return startTrialWorker(
        {
          directory,
          port,
          key: "synthetic-owner",
          launchId: crypto.randomUUID(),
          credentialKeyring: {
            activeKeyId: "local",
            keys: { local: "A".repeat(43) },
          },
        },
        // This lifecycle fixture supplies its own handler to observe private bindings.
        { entrypoint: join(directory, "worker.js") },
      );
    });
    expect(
      await (
        await fetch(url, { signal: AbortSignal.timeout(hangLimitMs) })
      ).json(),
    ).toMatchObject({ admitted: false });
    expect(
      await (
        await fetch(url, {
          headers: { Authorization: "Bearer synthetic-owner" },
          signal: AbortSignal.timeout(hangLimitMs),
        })
      ).json(),
    ).toEqual({ admitted: true, origin: url, backend: "local" });
    // Git storage runs in Wrangler's local simulator: a trial needs no Cloudflare account.
    const git = await fetch(`${url}/git`, {
      signal: AbortSignal.timeout(hangLimitMs),
    });
    expect(git.status).toBe(200);
    expect(await git.json()).toEqual({
      created: "trial-probe",
      branch: "main",
    });
    expect(await worker.inspectorUrl).toBeUndefined();
    expect(worker.config.bindings?.OYSTER_OWNER_KEY?.type).toBe("secret_text");
    expect(worker.config.dev.server?.hostname).toBe("127.0.0.1");
    await worker.dispose();
    worker = undefined;
    await expect(
      fetch(url, { signal: AbortSignal.timeout(hangLimitMs) }),
    ).rejects.toThrow();
  } finally {
    await worker?.dispose();
    process.chdir(previousCwd);
    await rm(directory, trialDirectoryRemoval);
    vi.unstubAllEnvs();
  }
});

it("names a taken port, or a Worker that cannot load, instead of waiting forever", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-trial-refused-"));
  const previousCwd = process.cwd();
  vi.stubEnv("HOME", join(directory, "home"));
  try {
    process.chdir(directory);
    await mkdir(trialRuntimeDirectory(directory), { recursive: true });
    await writeFile(
      trialWorkerConfigurationFile(directory),
      JSON.stringify({
        name: "trial-refused-fixture",
        main: "worker.js",
        compatibility_date: "2026-09-04",
      }),
    );
    const entrypoint = join(directory, "worker.js");
    const start = (port: number) =>
      startTrialWorker(
        {
          directory,
          port,
          key: "synthetic-owner",
          launchId: crypto.randomUUID(),
          credentialKeyring: {
            activeKeyId: "local",
            keys: { local: "A".repeat(43) },
          },
        },
        { entrypoint },
      );
    await writeFile(entrypoint, "export default { fetch() {} };");
    await using held = await holdPort();
    const refused = start(held.port);
    await expect(refused).rejects.toBeInstanceOf(TrialWorkerPortError);
    await expect(refused).rejects.toThrow(
      `Port ${String(held.port)} on 127.0.0.1 is already in use`,
    );
    await writeFile(entrypoint, "throw new Error('cannot load');");
    await expect(startOnFreePort(start)).rejects.toThrow(
      "The local Worker runtime failed to start.",
    );
    await rm(entrypoint);
    await expect(startOnFreePort(start)).rejects.toThrow();
  } finally {
    process.chdir(previousCwd);
    await rm(directory, trialDirectoryRemoval);
    vi.unstubAllEnvs();
  }
});
