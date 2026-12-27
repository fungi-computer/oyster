// Real MCP -> Trellis -> Bonsai repository boundary at Oyster's deployed heap.
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";
import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { nativeMcpConnector } from "../native-mcp-client.fixture.mjs";
import {
  nativeArtifactBucket,
  nativeWorkflowHost,
  nativeAppClient,
  nativeFixtureWorkspace,
  until,
  runNativeGit,
} from "./workflow-native.fixture.mjs";
import { appBackend as trellis } from "../../../../apps/trellis/backend/methods.ts";
import trellisMetadata from "../../../../apps/trellis/package.json" with { type: "json" };
import { appBackend as bonsai } from "../../../../apps/bonsai/backend/methods.ts";
import bonsaiMetadata from "../../../../apps/bonsai/package.json" with { type: "json" };

const root = fileURLToPath(new URL("../../", import.meta.url));
const { work, config } = await nativeFixtureWorkspace(
  root,
  "workflow-repository-scope-",
);
config.main = `${root}test/standalone/workflows-root.fixture.ts`;
nativeArtifactBucket(config, "workflow-repository-scope-app-artifacts");
const host = await nativeWorkflowHost({
  root,
  work,
  config,
  oysterOrigin: "https://oyster.test",
});
const { call, installFirstParty, approve, publish } = nativeAppClient(
  host.origin,
  host.auth,
  { key: host.key, installationMilliseconds: 60_000 },
);
let session;
try {
  await host.ready();
  await installFirstParty(
    "trellis",
    buildAppDeclaration(trellis, trellisMetadata.fungi.app),
  );
  const bonsaiDeclaration = buildAppDeclaration(
    bonsai,
    bonsaiMetadata.fungi.app,
  );
  await installFirstParty("bonsai", bonsaiDeclaration);
  await approve("trellis");
  await approve("bonsai");
  for (const name of ["pond", "secret"])
    await call("bonsai", "repos.create", { name });
  const catalog = await call("trellis", "catalog", {
    installationId: "bonsai",
  });
  const counts = catalog.app.methods["changes.counts"];
  const definition = {
    format: "fungi.workflow/v1",
    title: "Repository boundary",
    apps: { bonsai: { appId: "app_bonsai" } },
    input: counts.input,
    nodes: [
      {
        id: "counts",
        kind: "app",
        app: "bonsai",
        method: "changes.counts",
        methodDigest: counts.digest,
        values: { repo: { from: { node: "$input", port: "repo" } } },
      },
    ],
    edges: [],
    output: { open: { node: "counts", port: "open" } },
  };
  const workflowId = "repository-boundary";
  const saved = await call("trellis", "saveDraft", {
    workflowId,
    expectedRevision: 0,
    draft: { definition, layout: {} },
  });
  assert.equal(saved.kind, "saved", JSON.stringify(saved));
  const published = await publish(workflowId, saved.revision);
  assert.equal(published.kind, "published");
  await test("a push to the Workflows library is refused in words git shows, not with a 500", async () => {
    const owner = ["-c", `http.extraHeader=Authorization: Bearer ${host.key}`];
    await host.git(
      ...owner,
      "clone",
      "-q",
      `${host.origin}/git/trellis/trellis.git`,
      "library",
    );
    await host.git(
      "-C",
      "library",
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=owner@test.invalid",
      "commit",
      "-qm",
      "By hand",
      "--allow-empty",
    );
    const pushed = await runNativeGit(
      [...owner, "-C", "library", "push", "origin", "HEAD:main"],
      { cwd: work, env: process.env },
    );
    assert.notEqual(pushed.status, 0, pushed.stderr);
    assert.match(
      pushed.stderr,
      /remote rejected.*this App does not accept pushes/u,
    );
  });
  const created = await globalThis.fetch(`${host.origin}/api/keys`, {
    method: "POST",
    headers: { ...host.auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "repository-scope-proof",
      grants: [
        {
          capability: "apps.use",
          targets: { kind: "selected", ids: ["trellis"] },
        },
        {
          capability: "apps.read",
          targets: { kind: "selected", ids: ["bonsai"] },
        },
        {
          capability: "repos.use",
          targets: { kind: "selected", ids: ["bonsai/pond"] },
        },
      ],
    }),
  });
  assert.equal(created.status, 201);
  const issued = await created.json();
  const keyHeaders = { Authorization: `Bearer ${issued.plaintext}` };
  session = await nativeMcpConnector({
    origin: host.origin,
    name: "repository scope proof",
  })(issued.plaintext, true);
  const execute = async (code) => {
    const result = await session.execute(code);
    assert.notEqual(result.isError, true, result.text);
    return JSON.parse(JSON.parse(result.text)[0].text);
  };
  await test("a scoped key's MCP Workflow has the direct repository refusal, while its allowed repository completes", async () => {
    const direct = await globalThis.fetch(
      `${host.origin}/apps/bonsai/methods/changes.counts`,
      {
        method: "POST",
        headers: { ...keyHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ repo: "secret" }),
      },
    );
    const message = "This key can't use that repository";
    assert.equal(direct.status, 403);
    assert.equal((await direct.json()).message, message);
    // The library is a repository of its own, and this key did not choose it.
    for (const [method, input] of [
      ["listWorkflows", { limit: 10 }],
      ["loadWorkflow", { workflowId, at: "draft" }],
    ]) {
      const library = await globalThis.fetch(
        `${host.origin}/apps/trellis/methods/${method}`,
        {
          method: "POST",
          headers: { ...keyHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      assert.equal(library.status, 403, method);
      assert.equal((await library.json()).message, message, method);
    }
    const terminal = async (repo) => {
      const args = {
        workflowId,
        commit: published.commit,
        requestId: `repository-${repo}`,
        bindings: { bonsai: "bonsai" },
        input: { repo },
      };
      const started = await execute(
        `return await env.TRELLIS.runWorkflow(${JSON.stringify(args)})`,
      );
      assert.equal(started.kind, "started", JSON.stringify(started));
      return until(
        () =>
          call("trellis", "runStatus", { runId: started.runId }, keyHeaders),
        (status) => status.status === "complete" || status.status === "errored",
        `repository ${repo}`,
      );
    };
    const denied = await terminal("secret");
    assert.equal(
      denied.status,
      "errored",
      "Workflow cannot borrow the owner's repository access",
    );
    assert.ok(
      JSON.stringify(denied).includes(message),
      "the Workflow keeps the direct refusal cause",
    );
    const allowed = await terminal("pond");
    assert.equal(allowed.status, "complete", JSON.stringify(allowed));
    assert.deepEqual(allowed.output, { open: 0 });
    assert.equal(session.asked(), 0);
  });
} catch (cause) {
  await host.recordFailure({
    diagnostic: `${root}.botanical/workflow-reviews/repository-scope.log`,
    description: "Repository scope proof failed",
  });
  throw cause;
} finally {
  try {
    await session?.close();
  } finally {
    await host.close();
  }
}
