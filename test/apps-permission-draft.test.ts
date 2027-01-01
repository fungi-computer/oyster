import { expect, it } from "vitest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  appAuthoritySchema,
  applyGrantCommand,
} from "@fungi.computer/nacre/app-permissions";
import {
  draftOf,
  deletedReachNote,
  editPermissions,
  grantReach,
  pendingCapabilities,
  permissionScreen,
  planGrantChange,
  rebaseDraft,
} from "@fungi.computer/nacre/app-permissions";
import { deriveDeclaredOperations } from "../src/apps/operations.js";
import { standalonePermissionResources } from "../src/standalone/permission-resources.js";
import { appDeclarationSchema } from "@fungi.computer/puffball/app";
import { seededAvatar } from "@fungi.computer/sprite/avatar";
import { declaration, descriptors, release } from "./apps-fixture.js";

const baseline = appAuthoritySchema.parse({
  authorityVersion: 2,
  declaredOperationsDigest: release.artifact.artifactDigest,
  approvedGrants: [
    {
      capability: "computer.readFile",
      capabilityApproved: true,
      operations: ["binding:COMPUTER:read"],
      fingerprints: {
        "binding:COMPUTER:read":
          '["app.computer.read","read",["computer.readFile"]]',
      },
      resources: [{ kind: "computer", id: "c1" }],
    },
    {
      capability: "computer.writeFile",
      capabilityApproved: true,
      operations: ["binding:COMPUTER:write"],
      fingerprints: {
        "binding:COMPUTER:write":
          '["app.computer.write","write",["computer.writeFile"]]',
      },
      resources: "tenant-scope",
    },
  ],
  approval: null,
});

/** What the host has now. */
const known = [
  { kind: "computer", id: "c1", label: "Studio" },
  { kind: "computer", id: "c2", label: "Website" },
];

it("no edit sends no changes, including narrowed saved operations", () => {
  expect(planGrantChange(baseline, draftOf(baseline), known)).toEqual([]);
});

it("editing another capability never echoes broader declared read operations", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  expect(
    declared.capabilities.find((row) => row.capability === "computer.readFile")
      ?.operations.length,
  ).toBeGreaterThan(1);
  const draft = editPermissions(
    draftOf(baseline),
    { kind: "switch", capability: "computer.writeFile", on: false },
    declared,
  );
  expect(planGrantChange(baseline, draft, known)).toEqual([
    { capability: "computer.writeFile", grant: null },
  ]);
  expect(draft.get("computer.readFile")).toEqual(
    draftOf(baseline).get("computer.readFile"),
  );
});

it("scope edits retain saved operations; removing the final resource revokes", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const draft = editPermissions(
    draftOf(baseline),
    {
      kind: "resource",
      capability: "computer.readFile",
      resource: { kind: "computer", id: "c2" },
      on: true,
    },
    declared,
  );
  expect(draft.get("computer.readFile")).toEqual({
    operations: ["binding:COMPUTER:read"],
    resources: [
      { kind: "computer", id: "c1" },
      { kind: "computer", id: "c2" },
    ],
  });
  const off = editPermissions(
    draftOf(baseline),
    {
      kind: "resource",
      capability: "computer.readFile",
      resource: { kind: "computer", id: "c1" },
      on: false,
    },
    declared,
  );
  expect(planGrantChange(baseline, off, known)).toEqual([
    { capability: "computer.readFile", grant: null },
  ]);
});

it("a change to a permission drops what was deleted, and still saves", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const left = known.slice(1);
  const resource = (id: string) => ({ kind: "computer" as const, id });
  const add = (id: string) =>
    editPermissions(
      draftOf(baseline),
      {
        kind: "resource",
        capability: "computer.readFile",
        resource: resource(id),
        on: true,
      },
      declared,
    );
  const changes = planGrantChange(baseline, add("c2"), left);
  expect(changes).toEqual([
    {
      capability: "computer.readFile",
      grant: {
        operations: ["binding:COMPUTER:read"],
        resources: [resource("c2")],
      },
    },
  ]);
  expect(grantReach(changes, left)?.get("computer.readFile")).toEqual([
    "Website",
  ]);
  expect(deletedReachNote(changes, baseline, left)).toBe(
    "A deleted Computer no longer exists and is removed from this list.",
  );
  // Another permission's change leaves it alone and says nothing.
  const other = planGrantChange(
    baseline,
    editPermissions(
      draftOf(baseline),
      { kind: "switch", capability: "computer.writeFile", on: false },
      declared,
    ),
    left,
  );
  expect(other).toHaveLength(1);
  expect(deletedReachNote(other, baseline, left)).toBeNull();
  // An App sends its own changes: a made-up one beside it stays refused.
  expect(
    grantReach(
      [
        {
          capability: "computer.readFile",
          grant: {
            operations: ["binding:COMPUTER:read"],
            resources: [resource("c2"), resource("made-up")],
          },
        },
      ],
      left,
    ),
  ).toBeNull();
});

it("an archived Agent keeps its access through another change, until it is back", async () => {
  const agent = (id: string) => ({ kind: "agent" as const, id });
  const archived = new Set(["gardener", "attic"]);
  // What this Oyster itself lists for its owner's permission page.
  const list = standalonePermissionResources(
    {
      computerFleet: () => Promise.resolve({ computers: [], nextOffset: null }),
    },
    {
      list: (options) =>
        Promise.resolve(
          ["scout", "gardener", "attic"]
            .filter((id) => archived.has(id) === (options?.archived === true))
            .map((id) => ({
              agentId: id,
              name: id,
              avatar: seededAvatar(id),
              sessionOperations: [],
              hosting: "hosted",
            })),
        ),
    },
  );
  const owner = {
    actor: { kind: "member" as const, memberId: "owner" },
    role: "owner" as const,
  };
  const authorityOf = (ids: readonly string[]) =>
    appAuthoritySchema.parse({
      ...baseline,
      approvedGrants: [
        {
          capability: "agent.list",
          capabilityApproved: true,
          operations: ["binding:AGENTS:list"],
          fingerprints: { "binding:AGENTS:list": "list" },
          resources: ids.map(agent),
        },
      ],
    });
  const declaredOperations = {
    ...(await deriveDeclaredOperations(release, declaration, descriptors)),
    capabilities: [
      {
        capability: "agent.list" as const,
        operations: ["binding:AGENTS:list"],
        fingerprints: { "binding:AGENTS:list": "list" },
      },
    ],
  };
  const rows = async (ids: readonly string[]) =>
    permissionScreen({
      authority: authorityOf(ids),
      declaredOperations,
      canEdit: true,
      resources: await list(owner),
    }).groups.flatMap((group) => group.rows.map((row) => row.label));
  // It shows where it has something, and is offered nowhere else.
  expect(await rows(["gardener"])).toEqual([
    "All Agents",
    "scout",
    "gardener (archived)",
  ]);
  const saved = authorityOf(["gardener"]);
  const known = await list(owner);
  const changes = planGrantChange(
    saved,
    editPermissions(
      draftOf(saved),
      {
        kind: "resource",
        capability: "agent.list",
        resource: agent("scout"),
        on: true,
      },
      declaredOperations,
    ),
    known,
  );
  expect(changes).toEqual([
    {
      capability: "agent.list",
      grant: {
        operations: ["binding:AGENTS:list"],
        resources: [agent("gardener"), agent("scout")],
      },
    },
  ]);
  expect(deletedReachNote(changes, saved, known)).toBeNull();
  expect(grantReach(changes, known)?.get("agent.list")).toEqual([
    "gardener (archived)",
    "scout",
  ]);
  archived.delete("gardener");
  expect(await rows(["gardener", "scout"])).toEqual([
    "All Agents",
    "scout",
    "gardener",
  ]);
});

it("a wrong resource kind and undeclared capability cannot edit authority", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const draft = draftOf(baseline);
  expect(
    editPermissions(
      draft,
      {
        kind: "resource",
        capability: "computer.readFile",
        resource: { kind: "agent", id: "a1" },
        on: true,
      },
      declared,
    ),
  ).toBe(draft);
  expect(
    editPermissions(
      draft,
      { kind: "switch", capability: "computer.execute", on: true },
      declared,
    ),
  ).toBe(draft);
});

it("rebase keeps touched revocation and adopts concurrent untouched narrowing", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const draft = editPermissions(
    draftOf(baseline),
    { kind: "switch", capability: "computer.writeFile", on: false },
    declared,
  );
  const current = appAuthoritySchema.parse({
    ...baseline,
    authorityVersion: 3,
    approvedGrants: baseline.approvedGrants.map((grant) =>
      grant.capability === "computer.readFile"
        ? { ...grant, operations: [], fingerprints: {} }
        : grant,
    ),
  });
  const rebased = rebaseDraft(draft, baseline, current);
  expect(rebased.get("computer.readFile")?.operations).toEqual([]);
  expect(planGrantChange(current, rebased, known)).toEqual([
    { capability: "computer.writeFile", grant: null },
  ]);
});

it("turning on a new capability starts at its declared operations", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      capabilities: [...declaration.capabilities, "computer.execute"],
    }),
    descriptors,
  );
  const draft = editPermissions(
    draftOf(baseline),
    { kind: "switch", capability: "computer.execute", on: true },
    declared,
  );
  expect(draft.get("computer.execute")).toEqual({
    operations: declared.capabilities.find(
      (row) => row.capability === "computer.execute",
    )?.operations,
    resources: "tenant-scope",
  });
});

it("the screen shows per-permission scopes and keeps saved unavailable resources removable", async () => {
  const declaredOperations = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const screen = permissionScreen({
    authority: baseline,
    declaredOperations,
    canEdit: true,
    resources: [{ kind: "computer", id: "c2", label: "Second Computer" }],
  });
  const computers = screen.groups.find((group) => group.id === "computers");
  expect(computers?.rows.map((row) => row.label)).toEqual([
    "All Computers",
    "Second Computer",
    "A deleted Computer",
  ]);
  expect(
    computers?.rows.find(
      (row) => row.resource !== "all" && row.resource.id === "c2",
    )?.cells,
  ).toEqual([
    { capability: "computer.readFile", state: "off" },
    { capability: "computer.writeFile", state: "via-all" },
  ]);
  expect(
    computers?.rows.find(
      (row) => row.resource !== "all" && row.resource.id === "c1",
    )?.cells[0],
  ).toEqual({ capability: "computer.readFile", state: "on" });
});

it("a single Apps.call edit never enables other declared methods", async () => {
  const declared = await deriveDeclaredOperations(
    release,
    Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      capabilities: [...declaration.capabilities, "apps.call"],
      calls: [{ appId: "app_bonsai", methods: ["files.read", "files.save"] }],
    }),
    descriptors,
  );
  const draft = draftOf(baseline);
  const off = editPermissions(
    draft,
    {
      kind: "operation",
      capability: "apps.call",
      operation: "route:apps.call:app_bonsai:files.read",
      on: false,
    },
    declared,
  );
  expect(planGrantChange(baseline, off, known)).toEqual([]);
  const on = editPermissions(
    draft,
    {
      kind: "operation",
      capability: "apps.call",
      operation: "route:apps.call:app_bonsai:files.read",
      on: true,
    },
    declared,
  );
  expect(on.get("apps.call")?.operations).toEqual([
    "route:apps.call:app_bonsai:files.read",
  ]);
});
it("the grant reducer changes only named capabilities and preserves narrowed approvals", async () => {
  const { applyGrantCommand, grantCommandSchema } =
    await import("@fungi.computer/nacre/app-permissions");
  const Result = await import("effect/Result");
  const declaredOperations = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const authority = {
    ...baseline,
    declaredOperationsDigest: declaredOperations.digest,
  };
  const result = applyGrantCommand(
    authority,
    grantCommandSchema.parse({
      kind: "change-grants",
      changes: [{ capability: "computer.writeFile", grant: null }],
    }),
    {
      principal: {
        actor: { kind: "member", memberId: "owner" },
        role: "owner",
      },
      expectedVersion: authority.authorityVersion,
      declaration,
      declaredOperations,
      now: 1000,
    },
  );
  if (Result.isFailure(result)) throw new Error(result.failure.code);
  expect(result.success.approvedGrants).toEqual([authority.approvedGrants[0]]);
});

it("the grant reducer rejects a wrong resource kind instead of minting unusable authority", async () => {
  const { applyGrantCommand, grantCommandSchema } =
    await import("@fungi.computer/nacre/app-permissions");
  const Result = await import("effect/Result");
  const declaredOperations = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const authority = {
    ...baseline,
    declaredOperationsDigest: declaredOperations.digest,
  };
  const result = applyGrantCommand(
    authority,
    grantCommandSchema.parse({
      kind: "change-grants",
      changes: [
        {
          capability: "computer.readFile",
          grant: { operations: [], resources: [{ kind: "agent", id: "a1" }] },
        },
      ],
    }),
    {
      principal: {
        actor: { kind: "member", memberId: "owner" },
        role: "owner",
      },
      expectedVersion: authority.authorityVersion,
      declaration,
      declaredOperations,
      now: 1000,
    },
  );
  expect(Result.isFailure(result) ? result.failure.code : null).toBe(
    "invalid_command",
  );
});

it("empty selected resources revoke, while empty operations retain capability consent", async () => {
  const { applyGrantCommand, grantCommandSchema } =
    await import("@fungi.computer/nacre/app-permissions");
  const Result = await import("effect/Result");
  const declaredOperations = await deriveDeclaredOperations(
    release,
    declaration,
    descriptors,
  );
  const authority = {
    ...baseline,
    declaredOperationsDigest: declaredOperations.digest,
  };
  const result = applyGrantCommand(
    authority,
    grantCommandSchema.parse({
      kind: "change-grants",
      changes: [
        {
          capability: "computer.readFile",
          grant: { operations: [], resources: [] },
        },
        {
          capability: "computer.writeFile",
          grant: { operations: [], resources: "tenant-scope" },
        },
      ],
    }),
    {
      principal: {
        actor: { kind: "member", memberId: "owner" },
        role: "owner",
      },
      expectedVersion: authority.authorityVersion,
      declaration,
      declaredOperations,
      now: 1000,
    },
  );
  if (Result.isFailure(result)) throw new Error(result.failure.code);
  expect(result.success.approvedGrants).toEqual([
    {
      capability: "computer.writeFile",
      capabilityApproved: true,
      operations: [],
      fingerprints: {},
      resources: "tenant-scope",
    },
  ]);
});

it("a release declaring COMPUTER remove keeps every approved operation and asks once for computer.writeFile", async () => {
  const principal = {
    actor: { kind: "member" as const, memberId: "owner" },
    role: "owner" as const,
  };
  const declare = (operations: string[]) =>
    Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      backend: { bindings: [{ name: "COMPUTER", operations }] },
    });
  const before = declare(["read", "write", "move"]);
  const beforeOperations = await deriveDeclaredOperations(
    release,
    before,
    descriptors,
  );
  const installed = applyGrantCommand(
    null,
    { kind: "install" },
    {
      principal,
      expectedVersion: null,
      declaration: before,
      declaredOperations: beforeOperations,
      now: 1,
    },
  );
  if (Result.isFailure(installed)) throw new Error(installed.failure.code);
  const owner = applyGrantCommand(
    installed.success,
    {
      kind: "change-grants",
      changes: (["computer.readFile", "computer.writeFile"] as const).map(
        (capability) => ({
          capability,
          grant: {
            operations:
              beforeOperations.capabilities.find(
                (row) => row.capability === capability,
              )?.operations ?? [],
            resources: "tenant-scope" as const,
          },
        }),
      ),
    },
    {
      principal,
      expectedVersion: 1,
      declaration: before,
      declaredOperations: beforeOperations,
      now: 2,
    },
  );
  if (Result.isFailure(owner)) throw new Error(owner.failure.code);
  expect(pendingCapabilities(owner.success, before, beforeOperations)).toEqual(
    [],
  );
  const after = declare(["read", "write", "move", "remove"]);
  const afterOperations = await deriveDeclaredOperations(
    release,
    after,
    descriptors,
  );
  const selected = applyGrantCommand(
    owner.success,
    { kind: "select-release" },
    {
      principal,
      expectedVersion: 2,
      declaration: after,
      declaredOperations: afterOperations,
      now: 3,
    },
  );
  if (Result.isFailure(selected)) throw new Error(selected.failure.code);
  // Nothing already approved is lost; only the new operation waits.
  const carried = selected.success.approvedGrants.find(
    (grant) => grant.capability === "computer.writeFile",
  );
  expect(carried?.operations).toEqual(
    beforeOperations.capabilities.find(
      (row) => row.capability === "computer.writeFile",
    )?.operations,
  );
  expect(carried?.operations).not.toContain("binding:COMPUTER:remove");
  expect(pendingCapabilities(selected.success, after, afterOperations)).toEqual(
    ["computer.writeFile"],
  );
  expect(
    planGrantChange(selected.success, draftOf(selected.success), known),
  ).toEqual([]);
  // One approval of the declared operations settles it.
  const approved = applyGrantCommand(
    selected.success,
    {
      kind: "change-grants",
      changes: [
        {
          capability: "computer.writeFile",
          grant: {
            operations:
              afterOperations.capabilities.find(
                (row) => row.capability === "computer.writeFile",
              )?.operations ?? [],
            resources: "tenant-scope",
          },
        },
      ],
    },
    {
      principal,
      expectedVersion: 3,
      declaration: after,
      declaredOperations: afterOperations,
      now: 4,
    },
  );
  if (Result.isFailure(approved)) throw new Error(approved.failure.code);
  expect(pendingCapabilities(approved.success, after, afterOperations)).toEqual(
    [],
  );
});
