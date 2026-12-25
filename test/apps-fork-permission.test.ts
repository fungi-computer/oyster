import { expect, it } from "vitest";
import * as Schema from "effect/Schema";
import { appDeclarationSchema } from "@fungi.computer/puffball/app";
import { approvedInstallation } from "../src/testing/installation.js";
import {
  deriveDeclaredOperations,
  appForkOperation,
} from "../src/apps/operations.js";
import { admits, type GateFacts } from "../src/apps/gate.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { release } from "./apps-fixture.js";

it("declares the UI fork operation in the real install consent and denies it after its grant is removed", async () => {
  const declaration = Schema.decodeUnknownSync(appDeclarationSchema)({
    capabilities: ["apps.fork"],
    roles: [],
    handlers: [],
  });
  const declaredOperations = await deriveDeclaredOperations(
    release,
    declaration,
    [],
  );
  expect(
    declaredOperations.capabilities.find(
      (row) => row.capability === "apps.fork",
    )?.operations,
  ).toEqual([appForkOperation]);
  const installation = await approvedInstallation({
    release,
    declaration,
    installationId: "bazaar",
    instanceId: instanceIds.instance.generate(),
  });
  const facts: GateFacts = {
    principal: {
      actor: { kind: "member", memberId: "fixture-owner" },
      role: "owner",
    },
    installation: {
      ...installation,
      artifactDigest: release.artifact.artifactDigest,
    },
    declaration,
    declaredOperations,
    api: null,
    access: null,
  };
  const request = {
    kind: "capability-route",
    capability: "apps.fork",
    operation: appForkOperation,
    effect: "write",
  } as const;
  for (const decision of [
    request,
    {
      kind: "capability",
      capability: "apps.fork",
      resource: "any",
      operation: appForkOperation,
    } as const,
  ]) {
    expect(admits(facts, decision).kind).toBe("admitted");
    const authority = facts.installation.authority;
    for (const approvedGrants of [
      [],
      authority.approvedGrants.map((grant) => ({ ...grant, operations: [] })),
    ]) {
      expect(
        admits(
          {
            ...facts,
            installation: {
              ...facts.installation,
              authority: { ...authority, approvedGrants },
            },
          },
          decision,
        ),
      ).toMatchObject({ kind: "refused", code: "not_approved" });
    }
  }
});
