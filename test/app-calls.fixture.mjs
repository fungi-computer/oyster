import { DatabaseSync } from "node:sqlite";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { createOysterRootData } from "../dist/root-data.js";
import { createOyster } from "../dist/host.js";
import { verifyRelease } from "../dist/release.js";
import { approvedInstallation } from "../dist/testing/index.js";
import { computerHost } from "./computer-host.fixture.mjs";

export async function appCallFixture({
  principal = {
    actor: { kind: "member", memberId: "member-a" },
    role: "owner",
  },
  methods = ["context"],
  targets = 1,
  grant = true,
  onList = null,
  targetBindings = false,
  targetApi,
  // The job the caller asks for in place of one App's id, and the
  // installations that can do it.
  job = null,
  reply = { kind: "ok", value: { text: "hello" } },
} = {}) {
  const caller = await computerHost(principal, null, {
    capabilities: ["apps.call", "agent.list"],
    backend: { bindings: [{ name: "AGENTS", operations: ["list"] }] },
    calls: [{ appId: job?.target ?? "app_contextprobe", methods }],
  });
  const targetDisplay = {};
  if (targetBindings) {
    targetDisplay.capabilities = ["agent.read"];
    targetDisplay.backend = {
      bindings: [{ name: "INBOX", operations: ["page"] }],
    };
  }
  if (targetApi !== undefined) targetDisplay.api = targetApi;
  if (job !== null) targetDisplay.roles = [job.role];
  const target = await computerHost(
    principal,
    null,
    targetDisplay,
    [],
    targetBindings ? ["agent.read"] : [],
  );
  const targetDeclaration = (
    await verifyRelease(
      target.artifacts,
      (await target.installations.get("context-probe")).release,
    )
  ).declaration;
  let resolvedPrincipal = principal;
  const source = await caller.installations.get("context-probe");
  const targetSource = await target.installations.get("context-probe");
  const declared = (await verifyRelease(caller.artifacts, source.release))
    .declaration;
  const callerInstallation = await approvedInstallation({
    installationId: "inkcap",
    instanceId: source.instanceId,
    release: { ...source.release, appId: "app_inkcap" },
    declaration: declared,
    descriptors: [],
  });
  if (!grant) callerInstallation.authority.approvedGrants = [];
  const targetInstallations =
    job === null
      ? Array.from({ length: targets }, (_, i) => ({
          ...targetSource,
          installationId: `bonsai-${i}`,
        }))
      : job.holders.map(({ installationId, appId }) => ({
          ...targetSource,
          installationId,
          instanceId: instanceIds.instance.generate(),
          release: { ...targetSource.release, appId },
        }));
  const rows = [callerInstallation, ...targetInstallations];
  const calls = [];
  let targetReads = 0;
  const artifacts = {
    get: async (ref) =>
      (await caller.artifacts.get(ref)) ?? (await target.artifacts.get(ref)),
  };
  const installations = {
    get: async (id) => rows.find((row) => row.installationId === id) ?? null,
    list: async () => {
      targetReads += 1;
      const snapshot = [...rows];
      onList?.(rows);
      return snapshot;
    },
  };
  const rootData =
    job === null
      ? undefined
      : createOysterRootData({
          artifacts,
          installations,
          resolveRelease: async (release) => ({
            declaration: (await verifyRelease(artifacts, release)).declaration,
            ui: { kind: "html" },
          }),
          sql: fromNodeSqlite(new DatabaseSync(":memory:")).sql,
          commit: (body) => body(),
        });
  const host = createOyster({
    ...caller,
    auth: { ...caller.auth, resolve: async () => resolvedPrincipal },
    appToolPolicy: () => ({
      level: "write",
      revision: "owner-approved",
      grantedBy: "member-a",
    }),
    artifacts,
    installations,
    workbench: rootData,
    instances: {
      get: (id) => ({
        call: async (facts, _api, method, input) => {
          calls.push({ id, facts, method, input });
          return { ok: true, value: reply };
        },
      }),
    },
  });
  const request = (method = "context", body = "{}") => {
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    };
    if (body instanceof globalThis.ReadableStream) init.duplex = "half";
    const to = encodeURIComponent(job?.target ?? "app_contextprobe");
    return host.request(`/apps/inkcap/calls/${to}/${method}`, init);
  };
  return {
    request,
    calls,
    targetReads: () => targetReads,
    targetSource,
    callerInstallation,
    host,
    rows,
    artifacts,
    resolved: () => resolvedPrincipal,
    targetDeclaration,
    setResolved: (value) => {
      resolvedPrincipal = value;
    },
  };
}
