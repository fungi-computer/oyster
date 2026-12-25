import { runWorkflowWebhookConformance } from "../workflow-webhook-conformance.mjs";
import { log, error } from "node:console";
import assert from "node:assert/strict";

import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { workflowNativeFixture, until } from "./workflow-native.fixture.mjs";
import { appBackend as workflowsBackend } from "../../../../apps/trellis/backend/methods.ts";
import workflowsMetadata from "../../../../apps/trellis/package.json" with { type: "json" };
const workflowsDeclaration = buildAppDeclaration(
  workflowsBackend,
  workflowsMetadata.fungi.app,
);
const fixture = await workflowNativeFixture({
  main: "loader-workflows-root.fixture.ts",
  oysterOrigin: "https://oyster.test",
  installationMilliseconds: 60_000,
  configure(config) {
    config.services = [
      ...(config.services ?? []),
      {
        binding: "CANONICAL_ROOT",
        service: config.name,
        entrypoint: "CanonicalRoot",
      },
    ];
  },
});
const { origin, auth, provider, runtime, call, approve, installFirstParty } =
  fixture;
try {
  await installFirstParty("trellis", workflowsDeclaration);
  await approve("trellis");
  const draft = {
    definition: {
      format: "fungi.workflow/v1",
      title: "Native saved copy",
      apps: {},
      input: {
        type: "object",
        properties: { count: { type: "number" } },
        additionalProperties: false,
      },
      nodes: [],
      edges: [],
      output: {},
      triggers: [
        {
          id: "clock",
          on: "schedule",
          cron: { expression: "0 0 * * *", timeZone: "UTC" },
          input: {},
        },
        {
          id: "hook",
          on: "webhook",
          input: {
            count: { from: { node: "$input", port: "body" }, path: "/count" },
          },
        },
      ],
    },
    layout: {},
  };
  const gitBefore = provider.requests.length;
  const saved = await call("trellis", "saveDraft", {
    workflowId: "pond",
    expectedRevision: 0,
    draft,
  });
  assert.deepEqual(saved, { kind: "saved", revision: 1 });
  const updated = {
    ...draft,
    definition: { ...draft.definition, title: "Second native saved copy" },
  };
  const second = await call("trellis", "saveDraft", {
    workflowId: "pond",
    expectedRevision: 1,
    draft: updated,
  });
  assert.deepEqual(second, { kind: "saved", revision: 2 });
  const stale = await call("trellis", "saveDraft", {
    workflowId: "pond",
    expectedRevision: 1,
    draft,
  });
  assert.deepEqual(stale, {
    kind: "conflict",
    current: { ...updated, revision: 2 },
  });
  assert.equal(
    provider.requests.length,
    gitBefore,
    "draft row saves and stale revision CAS perform zero Git requests",
  );
  log(
    `PASS Workflows saveDraft twice ${runtime}: real backend, revisions 1/2, stale CAS preserves row, zero Git requests`,
  );
  const publication = await call("trellis", "publishWorkflow", {
    workflowId: "pond",
    expectedRevision: 2,
  });
  const published =
    publication.kind === "publishing"
      ? await until(
          () =>
            call("trellis", "publicationStatus", {
              workflowId: "pond",
              publicationId: publication.publicationId,
            }),
          (value) => value.kind !== "publishing",
          "real Trellis publication completion",
        )
      : publication;
  assert.equal(published.kind, "published", JSON.stringify(published));
  const document = await call("trellis", "loadWorkflow", {
    workflowId: "pond",
    at: { commit: published.commit },
  });
  assert.deepEqual(document.definition, updated.definition);
  assert.ok(
    provider.requests.length > gitBefore,
    "the real publisher wrote Git before indexing its immutable publication",
  );
  const target = {
    workflowId: "pond",
    commit: published.commit,
    triggerId: "clock",
    bindings: {},
  };
  const armed = await call("trellis", "arm", target);
  assert.equal(armed.kind, "armed", JSON.stringify(armed));
  log(
    `PASS ${runtime}: actual Trellis publication/index and same-installation Git/Artifacts/Instance schedule admission`,
  );
  await runWorkflowWebhookConformance({
    commit: published.commit,
    deliveryOrigin: "https://oyster.test",
    create: async (verifier) => {
      const response = await globalThis.fetch(
        `${origin}/apps/trellis/methods/webhookControl`,
        {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({
            operation: "create",
            target: { ...target, triggerId: "hook" },
            verifier,
          }),
        },
      );
      assert.equal(response.status, 200);
      assert.equal(
        response.headers.get("cache-control"),
        "no-store",
        "one-time signing keys must not be cached",
      );
      return response.json();
    },
    list: () => call("trellis", "webhookControl", { operation: "list" }),
    revoke: (bindingId) =>
      call("trellis", "webhookControl", { operation: "revoke", bindingId }),
    deliver: (bindingId, body, headers) =>
      globalThis.fetch(
        `${origin}/api/installations/trellis/workflows/webhooks/${bindingId}`,
        { method: "POST", body, headers },
      ),
    runs: () => call("trellis", "listRuns", { workflowId: "pond" }),
    restart: () => fixture.restart(),
    settle: (runId) =>
      until(
        () => call("trellis", "runStatus", { runId }),
        (status) => status.status === "complete",
        "signed workflow completes",
      ),
  });
  log(
    `PASS ${runtime}: shared webhook conformance through the actual Trellis App and standalone host`,
  );
} catch (cause) {
  error(fixture.diagnostics());
  throw cause;
} finally {
  await fixture.close();
}
