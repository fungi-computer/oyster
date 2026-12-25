import { permissionCatalog } from "@fungi.computer/nacre/app-permissions";
import * as Result from "effect/Result";
import type {
  AppCapabilityId,
  AppDeclaration,
} from "@fungi.computer/puffball/app";
import { deriveDeclaredOperations } from "../apps/index.js";
import {
  applyInstallationCommand,
  type CapabilityOperationDescriptor,
  type Installation,
  type ResourceRef,
} from "@fungi.computer/nacre/app-permissions";

/** Build fixture state through the same approval owner used by installation routes. */
export async function approvedInstallation(
  input: Readonly<{
    release: Installation["release"];
    declaration: AppDeclaration;
    installationId: string;
    instanceId: Installation["instanceId"];
    descriptors?: readonly CapabilityOperationDescriptor[];
    /** Narrow these capabilities to exactly these resources, as the owner's picker does. */
    selected?: Partial<Record<AppCapabilityId, readonly ResourceRef[]>>;
    /** Approve only these operations of a capability, not all it declares. */
    operations?: Partial<Record<AppCapabilityId, readonly string[]>>;
  }>,
): Promise<Installation> {
  const result = applyInstallationCommand(
    null,
    {
      kind: "install",
      release: input.release,
      releasePin: "pinned",
    },
    {
      by: { kind: "member", memberId: "fixture-owner" },
      role: "owner",
      expectedVersion: null,
      declaration: input.declaration,
      declaredOperations: await deriveDeclaredOperations(
        input.release,
        input.declaration,
        input.descriptors ?? [],
      ),
      now: 1000,
      identity: {
        installationId: input.installationId,
        instanceId: input.instanceId,
      },
    },
  );
  if (Result.isFailure(result)) throw new Error(result.failure.code);
  const installed = result.success.next;
  const declaredOperations = await deriveDeclaredOperations(
    input.release,
    input.declaration,
    input.descriptors ?? [],
  );
  const selected = input.selected ?? {};
  const changes = declaredOperations.capabilities
    .filter(
      ({ capability }) =>
        permissionCatalog[capability].consent === "ask" ||
        selected[capability] !== undefined ||
        input.operations?.[capability] !== undefined,
    )
    .map(
      ({ capability, operations }) =>
        ({
          capability,
          grant: {
            operations:
              input.operations?.[capability] === undefined
                ? operations
                : operations.filter((name) =>
                    input.operations?.[capability]?.includes(name),
                  ),
            resources: selected[capability] ?? "tenant-scope",
          },
        }) satisfies import("@fungi.computer/nacre/app-permissions").GrantChange,
    );
  if (changes.length === 0) return installed;
  const approved = applyInstallationCommand(
    installed,
    { kind: "change-grants", changes },
    {
      by: { kind: "member", memberId: "fixture-owner" },
      role: "owner",
      expectedVersion: installed.authority.authorityVersion,
      declaration: input.declaration,
      declaredOperations,
      now: 1001,
      identity: installed,
    },
  );
  if (Result.isFailure(approved)) throw new Error(approved.failure.code);
  return approved.success.next;
}
