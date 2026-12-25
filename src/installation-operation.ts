import { defineIdFamily } from "@fungi.computer/cairn/id";
import { z } from "zod";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import {
  installationIdSchema,
  installationSchema,
  ownerCodec,
  type Installation,
} from "@fungi.computer/nacre/app-permissions";
import { isCommittedInstallation } from "./apps/committed-installation.js";
import { instanceIdSchema } from "@fungi.computer/nacre/app-permissions";
import { uiBootCheckOutcomeSchema } from "./boot-gate.js";
import { installationPhaseSchema } from "@fungi.computer/nacre/app-permissions";
/** Request identity shares Watchdog's public job-key bound. */
export const installationRequestIdSchema = z.string().min(1).max(256);
const releaseCodec = z.lazy(() => ownerCodec(releaseSchema));
const identity = {
  requestId: installationRequestIdSchema,
  requestedInstallationId: installationIdSchema,
  installationId: installationIdSchema,
  release: releaseCodec,
};
export const creationSchema = z.enum(["fresh", "replacement", "reminted"]);
const refusalSchema = z.strictObject({
  state: z.literal("refused"),
  status: z.number().int().min(400).max(599),
  code: z.string().min(1).max(200),
});
const successSchema = z.strictObject({
  state: z.literal("succeeded"),
  installation: installationSchema,
  creation: creationSchema,
  uiCheck: uiBootCheckOutcomeSchema.nullable(),
});
const unconfirmedSchema = z.strictObject({
  state: z.literal("unconfirmed"),
  outcome: z.enum(["outcome_unknown", "interrupted", "cancelled"]),
});
/** Application evidence, never a classification of an edge's HTTP response. */
export const installationOutcomeSchema = z.discriminatedUnion("state", [
  successSchema,
  refusalSchema,
  unconfirmedSchema,
]);
export type InstallationOutcome = z.output<typeof installationOutcomeSchema>;
export const pendingOperationSchema = z.strictObject({
  ...identity,
  state: z.literal("pending"),
  phase: installationPhaseSchema.optional(),
});
const successReferenceSchema = z.strictObject({
  ...identity,
  state: z.literal("succeeded"),
  reference: z.strictObject({
    generation: z.string().min(1),
    instanceId: ownerCodec(instanceIdSchema),
    authorityVersion: z.number().int().positive(),
    status: z.enum(["enabled", "disabled", "deleted"]),
  }),
  creation: creationSchema,
  uiCheck: uiBootCheckOutcomeSchema.nullable(),
});
export type SuccessReference = z.output<typeof successReferenceSchema>;
export function matchesReference(
  operation: SuccessReference,
  installation: Installation | null,
) {
  return isCommittedInstallation(
    installation,
    {
      owner: { kind: "installation", id: operation.installationId },
      instanceId: operation.reference.instanceId,
      appId: operation.release.appId,
      releaseId: operation.release.releaseId,
      authorityVersion: operation.reference.authorityVersion,
      status: operation.reference.status,
    },
    operation.release,
  );
}
export const terminalOperationSchema = z.discriminatedUnion("state", [
  successReferenceSchema,
  refusalSchema.extend(identity),
  unconfirmedSchema.extend(identity),
]);
/** One wire contract for admission and subsequent authoritative observation. */
/** Parses the owner's answer about one installation request: pending, installed, refused or unconfirmed. */
export const installationOperationSchema = z.discriminatedUnion("state", [
  pendingOperationSchema,
  successReferenceSchema
    .extend({ installation: installationSchema.nullable() })
    .refine(
      (operation) =>
        operation.installation === null ||
        matchesReference(operation, operation.installation),
      "Installation does not match its committed reference",
    ),
  refusalSchema.extend(identity),
  unconfirmedSchema.extend(identity),
]);
/** The owner's answer about one installation request. */
export type InstallationOperation = z.output<
  typeof installationOperationSchema
>;

export const installationCommandIds = defineIdFamily({
  family: "app-installation",
  version: 1,
  kinds: {
    installation: { prefix: "installation" },
    request: { prefix: "installreq" },
    claim: { prefix: "uiclaim" },
  },
});
