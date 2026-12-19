import {
  nativeWorkflowHost,
  nativeAppClient,
  nativeFixtureWorkspace,
  until,
} from "./workflow-native.fixture.mjs";
import { committedAppRecipe } from "./committed-app-recipe.fixture.mjs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { existsSync } from "node:fs";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { log, error } from "node:console";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { readFile } from "node:fs/promises";

import { packRelease, installRelease } from "@fungi.computer/oyster/pack";
import { standaloneAppSet } from "@fungi.computer/oyster/starter-apps";

const root = fileURLToPath(new URL("../../", import.meta.url));

const { work, config } = await nativeFixtureWorkspace(
  root,
  "workflows-native-",
);

config.main = `${root}test/standalone/workflows-root.fixture.ts`;

const runtime = process.env.CELLD_PLATFORM_CELLD ? "celld" : "workerd";

const nativeHost = await nativeWorkflowHost({
  root,
  work,
  config,
  oysterOrigin: "https://oyster.test",
});
const { key, provider, origin, auth } = nativeHost;

const { approve } = nativeAppClient(origin, auth);
async function installWorkflows() {
  const repository = fileURLToPath(new URL("../../../../", import.meta.url));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  const app = standaloneAppSet.find(
    (candidate) => candidate.installationId === "trellis",
  );
  assert.ok(app);
  const directory = `${root}.botanical/workflows-copy-release/${revision}`;
  if (!existsSync(`${directory}/release.json`))
    await packRelease({
      appId: app.appId,
      sourceDirectory: repository,
      sourceRevision: `git:${revision}`,
      packageStoreDirectory: execFileSync("pnpm", ["store", "path"], {
        cwd: repository,
        encoding: "utf8",
      }).trim(),
      recipe: committedAppRecipe(repository, app, revision),
      outDirectory: directory,
    });
  const release = Schema.decodeUnknownSync(
    Schema.fromJsonString(releaseSchema),
  )(await readFile(`${directory}/release.json`, "utf8"));
  assert.equal(release.artifact.provenance.sourceRevision, `git:${revision}`);
  const response = await installRelease({
    directory,
    url: origin,
    key,
    installationId: "trellis",
  });
  assert.equal(response.status, 201, await response.text());
}

try {
  await until(
    async () =>
      globalThis
        .fetch(`${origin}/login`, {
          signal: globalThis.AbortSignal.timeout(1000),
        })
        .then(
          (r) => r.ok,
          () => false,
        ),
    (ready) => ready,
    "standalone root readiness",
  );
  await installWorkflows();
  const attempt = async (method, input) => {
    const response = await globalThis.fetch(
      `${origin}/apps/trellis/methods/${method}`,
      {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: globalThis.AbortSignal.timeout(30_000),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  // Before consent every library read is refused.
  for (const method of ["listWorkflows", "rebuildCopies"]) {
    const refused = await attempt(method, { limit: 100, cursor: null });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.body, { error: "requires_not_granted" });
  }
  // The same installation, with no reload and no restart, is admitted the
  // moment the owner approves: the host re-derives grants on every call.
  await approve("trellis");
  const listed = await attempt("listWorkflows", { limit: 100 });
  assert.deepEqual(listed.body, { kind: "unindexed" });
  const rebuilt = await attempt("rebuildCopies", { cursor: null });
  assert.deepEqual(rebuilt.body, { done: true, cursor: null });
  const after = await attempt("listWorkflows", { limit: 100 });
  assert.deepEqual(after.body, { items: [] });
  log(
    `PASS Trellis library admitted without a restart after approval ${runtime}`,
  );
} catch (cause) {
  error(nativeHost.output().replaceAll(key, "[redacted]"));
  error(provider.requests);
  throw cause;
} finally {
  await nativeHost.close();
}
