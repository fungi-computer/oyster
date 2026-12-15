import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import * as z from "zod";
import { expect, it, vi } from "vitest";
import { unstable_startWorker } from "wrangler";
import {
  createTrialOwner,
  prepareTrialPrivateState,
} from "../../src/standalone/try-custody.js";
import { trialWorkerConfiguration } from "../../src/standalone/try-worker.js";

it("delivers active and retained wrapping keys as private Worker bindings", () => {
  const configuration = trialWorkerConfiguration({
    directory: "/synthetic",
    port: 8787,
    key: "owner",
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
  const reservation = createServer();
  await new Promise<void>((resolve) =>
    reservation.listen(0, "127.0.0.1", resolve),
  );
  const { port } = z.object({ port: z.number() }).parse(reservation.address());
  await new Promise<void>((resolve, reject) =>
    reservation.close((cause) => {
      if (cause) reject(cause);
      else resolve();
    }),
  );
  let worker: Awaited<ReturnType<typeof unstable_startWorker>> | undefined;
  try {
    // A standalone trial owns its working directory. Running local Artifacts
    // from Botanical's checkout instead makes its private Git initialization
    // inherit the repository's hook guard, which correctly refuses it.
    process.chdir(directory);
    await writeFile(
      join(directory, "wrangler.jsonc"),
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
    worker = await unstable_startWorker({
      ...trialWorkerConfiguration({
        directory,
        port,
        key: "synthetic-owner",
        credentialKeyring: {
          activeKeyId: "local",
          keys: { local: "A".repeat(43) },
        },
      }),
      // This lifecycle fixture supplies its own handler to observe private bindings.
      entrypoint: join(directory, "worker.js"),
    });
    await worker.ready;
    const url = `http://127.0.0.1:${String(port)}`;
    expect(
      await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json(),
    ).toMatchObject({ admitted: false });
    expect(
      await (
        await fetch(url, {
          headers: { Authorization: "Bearer synthetic-owner" },
          signal: AbortSignal.timeout(5000),
        })
      ).json(),
    ).toEqual({ admitted: true, origin: url, backend: "local" });
    // Git storage runs in Wrangler's local simulator: a trial needs no Cloudflare account.
    const git = await fetch(`${url}/git`, {
      signal: AbortSignal.timeout(15_000),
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
      fetch(url, { signal: AbortSignal.timeout(5000) }),
    ).rejects.toThrow();
  } finally {
    await worker?.dispose();
    process.chdir(previousCwd);
    await rm(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 30_000);
