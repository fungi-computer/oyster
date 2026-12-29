import { appCallInputMaxBytes } from "@fungi.computer/agar/apps";
import { AppInstanceError } from "../index.js";
import { appMethodSchemas } from "@fungi.computer/forage";
import {
  bindingOperationFingerprint,
  bindingOperationKey,
} from "./operations.js";
import * as z from "zod";
import * as Schema from "effect/Schema";
import {
  appBackendBindingKinds,
  appBackendBindingOperation,
  scopeOperationToMethod,
  appApiMethodNameSchema,
  appBackendBindingsSchema,
  appCapabilityIdSchema,
  type AppApi,
  type AppDeclaration,
  type AppRole,
  type OwnerApprovedCapability,
} from "@fungi.computer/puffball/app";
import { appToolAccessSchema, type AppToolAccess } from "./tools.js";
import {
  ownerCodec,
  resourceRefSchema,
  type ResourceRef,
  type DeclaredOperations,
  type HostPrincipal,
  type Installation,
  type ApprovedGrant,
  carryGrant,
  unstampedFingerprint,
  permissionCatalog,
} from "@fungi.computer/nacre/app-permissions";

const bindingNameSchema = ownerCodec(
  Schema.Literals(
    Object.values(appBackendBindingKinds).map((kind) => kind.name),
  ),
);
/** The largest input of a call, unless its host names a larger caller. */
export const automatedCallInputMaxBytes = 64 * 1024;

/**
 * The one caller with the large limit: a signed-in member's own direct call
 * from the App's page. A host names it where it has identified it; every other
 * caller says nothing.
 */
export type CallOrigin = "member-page";

/** The largest input the caller may send. */
export function callInputMaxBytes(origin?: CallOrigin): number {
  return origin === "member-page"
    ? appCallInputMaxBytes
    : automatedCallInputMaxBytes;
}

/**
 * The size and limit of a call too large for its caller. Each host asks where
 * it dispatches to the App's backend, so no route there goes unasked.
 */
export function oversizedCallInput(
  bytes: number,
  origin?: CallOrigin,
): Readonly<{ bytes: number; limit: number }> | undefined {
  const limit = callInputMaxBytes(origin);
  return bytes > limit ? { bytes, limit } : undefined;
}

/** Requests select existing SDK methods, opaque backend calls and derived operation identities. */
export const gateRequestSchema = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("method"),
      name: z.string(),
      input: z.unknown(),
      /** Named only for a signed-in member's own page; see `CallOrigin`. */
      origin: z.literal("member-page").optional(),
      via: z.enum(["ui", "agent", "mcp", "workflow"]),
      resource: resourceRefSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("capability"),
      capability: ownerCodec(appCapabilityIdSchema),
      operation: z.string().min(1).optional(),
      resource: z.union([resourceRefSchema, z.literal("any")]),
    }),
    z.strictObject({
      kind: z.literal("capability-route"),
      capability: ownerCodec(appCapabilityIdSchema),
      operation: z.string().min(1),
      effect: z.enum(["read", "write"]),
    }),
    z.strictObject({
      kind: z.literal("binding"),
      binding: bindingNameSchema,
      operation: z.string().min(1),
    }),
    z.strictObject({ kind: z.literal("list-tools") }),
    z.strictObject({ kind: z.literal("backend") }),
    z.strictObject({ kind: z.literal("background") }),
  ]),
);
/** One decoded method, route, binding or catalog admission request. */
export type GateRequest = z.output<typeof gateRequestSchema>;
/** Immutable values the host already read; resource/grantor freshness remains host-owned. */
export type GateFacts = Readonly<{
  principal: HostPrincipal;
  /** Fresh host decision from the key's grants and the selected verified Release. */
  repositoryScope?: "supported" | "unsupported" | undefined;
  installation: Readonly<
    Pick<Installation, "status" | "instanceId" | "authority"> & {
      artifactDigest: string;
    }
  >;
  declaration: AppDeclaration;
  declaredOperations: DeclaredOperations;
  api: AppApi | null;
  access: AppToolAccess | null;
  pins?: Readonly<{ authorityVersion: number; artifactDigest: string }>;
}>;
/** Binding grants have the exact S2 InvocationFacts shape and its maintained registry grammar. */
export const invocationGrantsSchema = z.lazy(() =>
  z
    .array(
      z.strictObject({
        binding: bindingNameSchema,
        operations: z.array(z.string().min(1)).readonly(),
      }),
    )
    .refine(
      (grants) =>
        Schema.is(appBackendBindingsSchema)(
          grants.map((grant) => ({
            name: grant.binding,
            operations: grant.operations,
          })),
        ),
      "Invalid declared binding operations",
    )
    .readonly(),
);
/** The explicit binding ceiling passed to an invocation frame. */
export type InvocationGrants = z.output<typeof invocationGrantsSchema>;
/** A declared method from the canonical Puffball API grammar. */
export type AppMethodDeclaration = AppApi["methods"][string];
/** Ordered, closed refusal vocabulary; external methods always require approval. */
export const gateRefusalSchema = z.lazy(() =>
  z.strictObject({
    kind: z.literal("refused"),
    code: z.enum([
      "unavailable",
      "repository_scope_unsupported",
      "stale_authority",
      "not_declared",
      "not_approved",
      "level_too_low",
      "approval_required",
      "requires_not_granted",
      "invalid_input",
      "request_too_large",
    ]),
    /** The caller's byte limit and input size, on `request_too_large`. */
    limit: z.number().int().positive().optional(),
    bytes: z.number().int().positive().optional(),
  }),
);
/** Either an admitted scoped ceiling or one closed refusal code. */
export type GateDecision =
  | Readonly<{
      kind: "admitted";
      grants: InvocationGrants;
      method?: AppMethodDeclaration;
    }>
  | z.output<typeof gateRefusalSchema>;

/** Availability uses "any"; a selected target must match both its kind and identity. */
function grantsResource(
  resources: ApprovedGrant["resources"],
  resource: ResourceRef | "any",
): boolean {
  return (
    resources === "tenant-scope" ||
    (resource === "any"
      ? resources.length > 0
      : resources.some(
          (ref) => ref.kind === resource.kind && ref.id === resource.id,
        ))
  );
}

/** The resource a call on one Computer is checked against. A permission the owner
 * limited to named Computers covers only those; other permissions name none. */
export function computerTarget(
  capabilities: readonly ApprovedGrant["capability"][],
  computerId: string | null | undefined,
): ResourceRef | "any" {
  return computerId &&
    capabilities.some(
      (capability) => permissionCatalog[capability].scope === "computer",
    )
    ? { kind: "computer", id: computerId }
    : "any";
}

/** Intersect stored approvals with the current verified Release without widening resource selectors. */
export function grantsFor(
  installation: Pick<
    GateFacts["installation"],
    "status" | "authority" | "artifactDigest"
  >,
  declaration: AppDeclaration,
  snapshot: DeclaredOperations,
  capability: ApprovedGrant["capability"],
  resource: ResourceRef | "any" = "any",
): ApprovedGrant | null {
  if (
    installation.status !== "enabled" ||
    snapshot.artifactDigest !== installation.artifactDigest ||
    !declaration.capabilities.includes(capability)
  )
    return null;
  const approved = installation.authority.approvedGrants.find(
    (grant) => grant.capability === capability,
  );
  if (
    !approved?.capabilityApproved ||
    !grantsResource(approved.resources, resource)
  )
    return null;
  return carryGrant(approved, snapshot);
}

/** A stored fingerprint covers the registry's current one, or awaits its first stamp. */
function approvedFingerprintMatches(
  stored: string | undefined,
  current: string | null,
): boolean {
  return (
    stored === unstampedFingerprint ||
    (stored !== undefined && stored === current)
  );
}

/** Approved binding operations from an already verified declaration. Hosts still pin
 * the selection/version/artifact and compare running frame grants as a subset. */
export function approvedBindingGrants(
  installation: Pick<GateFacts["installation"], "status" | "authority">,
  declaration: AppDeclaration,
  resource: ResourceRef | "any" = "any",
): InvocationGrants {
  if (installation.status !== "enabled") return [];
  const bindings: InvocationGrants[number][] = [];
  for (const binding of declaration.backend?.bindings ?? []) {
    const operations = binding.operations.filter((name) => {
      const operation = appBackendBindingOperation(binding.name, name);
      return (
        operation !== undefined &&
        operation.requires.length > 0 &&
        operation.requires.every((capability) => {
          const approved = installation.authority.approvedGrants.find(
            (grant) => grant.capability === capability,
          );
          return (
            declaration.capabilities.includes(capability) &&
            approved?.capabilityApproved &&
            grantsResource(approved.resources, resource) &&
            approved.operations.includes(
              bindingOperationKey(binding.name, name),
            ) &&
            approvedFingerprintMatches(
              approved.fingerprints[bindingOperationKey(binding.name, name)],
              bindingOperationFingerprint(binding.name, name),
            )
          );
        })
      );
    });
    if (operations.length > 0)
      bindings.push({ binding: binding.name, operations });
  }
  return bindings;
}

/** Narrow captured binding operations to the method's verified requirements and effect.
 * The captured set is the ceiling; this never adds an operation or resource authority. */
export function scopedBindings(
  captured: InvocationGrants,
  method?: AppMethodDeclaration,
  ceiling: "read" | "write" = "write",
): InvocationGrants {
  return captured.flatMap((binding) => {
    const operations = binding.operations.filter((name) => {
      const operation = appBackendBindingOperation(binding.binding, name);
      if (operation === undefined)
        throw new AppInstanceError("invalid_invocation_facts");
      return scopeOperationToMethod(operation, method, ceiling);
    });
    return operations.length > 0
      ? [{ binding: binding.binding, operations }]
      : [];
  });
}

/** Principal ceiling for invocation and metadata capture. Captures must pass this
 * to scopedBindings; its default write ceiling does not encode caller access. */
export function appInvocationCeiling(
  facts: Pick<GateFacts, "access">,
): "read" | "write" {
  return facts.access?.level === "read" ? "read" : "write";
}

function admittedBindings(
  facts: GateFacts,
  method?: AppMethodDeclaration,
): InvocationGrants {
  return scopedBindings(
    approvedBindingGrants(facts.installation, facts.declaration),
    method,
    appInvocationCeiling(facts),
  );
}

/** Permission metadata only: this is neither an invocation grant nor input admission. */
export type AppMethodMetadataDecision =
  | Readonly<{ kind: "admitted"; method: AppMethodDeclaration }>
  | z.output<typeof gateRefusalSchema>;

const refusal = (
  code: z.output<typeof gateRefusalSchema>["code"],
): z.output<typeof gateRefusalSchema> => ({ kind: "refused", code });

function admissionRefusal(
  facts: GateFacts,
): z.output<typeof gateRefusalSchema> | null {
  const { installation, principal } = facts;
  if (installation.status !== "enabled") return refusal("unavailable");
  if (
    facts.declaredOperations.artifactDigest !== installation.artifactDigest ||
    (facts.pins !== undefined &&
      (facts.pins.authorityVersion !==
        installation.authority.authorityVersion ||
        facts.pins.artifactDigest !== installation.artifactDigest))
  )
    return refusal("stale_authority");
  if (
    (principal.actor.kind === "agent" || principal.actor.kind === "team-key") &&
    !Schema.is(appToolAccessSchema)(facts.access)
  )
    return refusal("not_approved");
  if (facts.repositoryScope === "unsupported")
    return refusal("repository_scope_unsupported");
  return null;
}

function methodMetadata(
  facts: GateFacts,
  name: string,
): AppMethodMetadataDecision {
  const { installation } = facts;
  if (installation.instanceId === null) return refusal("unavailable");
  if (
    !Schema.is(appApiMethodNameSchema)(name) ||
    facts.api === null ||
    !Object.hasOwn(facts.api.methods, name)
  )
    return refusal("not_declared");
  const method = facts.api.methods[name];
  if (method === undefined) return refusal("not_declared");
  if (method.effect === "external") return refusal("approval_required");
  if (method.effect === "write" && facts.access?.level === "read")
    return refusal("level_too_low");
  return { kind: "admitted", method };
}

function methodGrantRefusal(
  facts: GateFacts,
  method: AppMethodDeclaration,
  resource: ResourceRef | "any" = "any",
): z.output<typeof gateRefusalSchema> | null {
  const { installation } = facts;
  if (
    method.requires.some(
      (capability) =>
        grantsFor(
          installation,
          facts.declaration,
          facts.declaredOperations,
          capability,
          resource,
        ) === null,
    )
  )
    return refusal("requires_not_granted");
  return null;
}

/** Check a verified method's Release, principal, effect and real capability consent.
 * Captures have no mapped runtime input yet. This result cannot authorize execution:
 * dispatch must still use admits, including its ordinary input validation.
 * Input schemas are not compiled here; execution may still refuse invalid_input.
 * Project captured bindings with appInvocationCeiling(facts).
 */
export function admitMethodMetadata(
  facts: GateFacts,
  name: string,
): AppMethodMetadataDecision {
  const denied = admissionRefusal(facts);
  if (denied !== null) return denied;
  const metadata = methodMetadata(facts, name);
  if (metadata.kind === "refused") return metadata;
  return methodGrantRefusal(facts, metadata.method) ?? metadata;
}

/** Ordered admission only. Host freshness/resource admission and effect execution stay outside this pure gate. */
export function admits(
  facts: GateFacts,
  rawRequest: GateRequest,
): GateDecision {
  const parsed = gateRequestSchema.safeParse(rawRequest);
  if (!parsed.success) return refusal("invalid_input");
  const request = parsed.data;
  const { installation } = facts;
  const denied = admissionRefusal(facts);
  if (denied !== null) return denied;
  switch (request.kind) {
    case "backend":
      // Opaque App requests have no verified method selector; they require write authority.
      if (installation.instanceId === null) return refusal("unavailable");
      if (facts.access?.level === "read") return refusal("level_too_low");
      return { kind: "admitted", grants: admittedBindings(facts) };
    case "background":
    case "method": {
      const call =
        request.kind === "background"
          ? {
              name: facts.declaration.backend?.sync?.method,
              input: {},
              resource: undefined,
            }
          : request;
      if (call.name === undefined) return refusal("not_declared");
      const metadata = methodMetadata(facts, call.name);
      if (metadata.kind === "refused") return metadata;
      const { method } = metadata;
      if (request.kind === "background" && method.effect !== "write")
        return refusal("not_declared");
      // The maintained JSON-Schema compiler can reject unsupported declared schemas.
      // Return the typed input refusal; never leak compiler diagnostics or throw from admission.
      try {
        const input = appMethodSchemas({ methods: { [call.name]: method } })[
          call.name
        ]?.input;
        if (!input?.safeParse(call.input).success)
          return refusal("invalid_input");
        // Refused here before an approval is asked; dispatch decides again.
        const oversized = oversizedCallInput(
          new TextEncoder().encode(JSON.stringify(call.input)).byteLength,
          request.kind === "method" ? request.origin : undefined,
        );
        if (oversized !== undefined)
          return {
            kind: "refused",
            code: "request_too_large",
            ...oversized,
          };
      } catch {
        return refusal("invalid_input");
      }
      // A continuation declares the union of all possible write requirements.
      // Replay claims each sealed origin separately before capability effects;
      // an unapproved, unrelated origin must not prevent an approved job running.
      // The binding ceiling below still contains only current owner approvals.
      if (request.kind === "method") {
        const grantDenied = methodGrantRefusal(facts, method, call.resource);
        if (grantDenied !== null) return grantDenied;
      }
      return {
        kind: "admitted",
        grants: admittedBindings(facts, method),
        method,
      };
    }
    case "capability": {
      if (
        !facts.declaration.capabilities.includes(request.capability) ||
        (request.operation !== undefined &&
          facts.declaredOperations.capabilities
            .find((row) => row.capability === request.capability)
            ?.operations.includes(request.operation) !== true)
      )
        return refusal("not_declared");
      const grant = grantsFor(
        installation,
        facts.declaration,
        facts.declaredOperations,
        request.capability,
        request.resource,
      );
      if (
        grant === null ||
        (request.operation !== undefined &&
          !grant.operations.includes(request.operation))
      )
        return refusal("not_approved");
      return { kind: "admitted", grants: [] };
    }
    case "capability-route": {
      if (request.effect === "write" && facts.access?.level === "read")
        return refusal("level_too_low");
      if (
        !request.operation.startsWith("route:") ||
        !facts.declaration.capabilities.includes(request.capability) ||
        facts.declaredOperations.capabilities
          .find((row) => row.capability === request.capability)
          ?.operations.includes(request.operation) !== true
      )
        return refusal("not_declared");
      if (
        grantsFor(
          installation,
          facts.declaration,
          facts.declaredOperations,
          request.capability,
        )?.operations.includes(request.operation) !== true
      )
        return refusal("not_approved");
      return { kind: "admitted", grants: [] };
    }
    case "binding": {
      if (installation.instanceId === null) return refusal("unavailable");
      const operation = appBackendBindingOperation(
        request.binding,
        request.operation,
      );
      if (
        operation === undefined ||
        facts.declaration.backend?.bindings
          .find((binding) => binding.name === request.binding)
          ?.operations.includes(request.operation) !== true ||
        !operation.requires.every((capability) =>
          facts.declaration.capabilities.includes(capability),
        )
      )
        return refusal("not_declared");
      if (operation.effect === "write" && facts.access?.level === "read")
        return refusal("level_too_low");
      if (
        operation.requires.length < 1 ||
        !operation.requires.every(
          (capability) =>
            grantsFor(
              installation,
              facts.declaration,
              facts.declaredOperations,
              capability,
            )?.operations.includes(
              bindingOperationKey(request.binding, request.operation),
            ) === true,
        )
      )
        return refusal("not_approved");
      return {
        kind: "admitted",
        grants: [{ binding: request.binding, operations: [request.operation] }],
      };
    }
    case "list-tools":
      return facts.api === null || installation.instanceId === null
        ? refusal("unavailable")
        : { kind: "admitted", grants: admittedBindings(facts) };
  }
}

/** The full-access capability a role needs before an App may fill it. */
const roleCapabilities: ReadonlyMap<AppRole, OwnerApprovedCapability> = new Map(
  [
    ["shell", "team.shell"],
    ["settings", "team.settings"],
  ],
);

/** A full-access role is fillable only while its capability is approved. */
export function fillableRoles(
  declaration: Pick<AppDeclaration, "roles">,
  allows: (capability: OwnerApprovedCapability) => boolean,
): readonly AppRole[] {
  return declaration.roles.filter((role) => {
    const capability = roleCapabilities.get(role);
    return capability === undefined || allows(capability);
  });
}
