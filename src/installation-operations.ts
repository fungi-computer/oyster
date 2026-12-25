import {
  installationDeadlineMs,
  installationPhaseSchema,
  installationTimeoutCode,
  type InstallationPhase,
} from "@fungi.computer/nacre/app-permissions";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  Watchdog,
  type WatchdogSqliteOwner,
  type WatchdogExecutionDecision,
} from "@fungi.computer/watchdog";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { hostActorSchema } from "@fungi.computer/puffball/app-method-runtime";
import {
  installationIdSchema,
  installationSchema,
  isApprovalDetail,
  ownerCodec,
  type Installation,
} from "@fungi.computer/nacre/app-permissions";
import {
  updateDecisionSchema,
  type AnsweredUpdate,
} from "@fungi.computer/nacre/app-permissions";
import {
  createHeldUpdates,
  heldUpdatesSchemaStatements,
} from "./apps/held-updates.js";
import {
  instanceIds,
  instanceIdSchema,
} from "@fungi.computer/nacre/app-permissions";
import { migrateCommandRows } from "./installation-migration.js";
import { tenantIdSchema, tenantScope } from "./tenant.js";
import { failureDiagnostic } from "./cause-class.js";
import type { InstallationCommit } from "./host.js";
import {
  isDeferredUiCheck,
  uiBootCheckOutcomeSchema,
  type UiBootCheckOutcome,
} from "./boot-gate.js";

// Request identity has Watchdog's public job-key bound; it is not a retry cap.
export {
  installationCommandIds,
  installationRequestIdSchema,
  installationOperationSchema,
  type InstallationOperation,
  type InstallationOutcome,
} from "./installation-operation.js";
import {
  installationCommandIds,
  matchesReference,
  installationRequestIdSchema,
  installationOperationSchema,
  installationOutcomeSchema,
  pendingOperationSchema,
  terminalOperationSchema,
  creationSchema,
  type InstallationOperation,
  type InstallationOutcome,
} from "./installation-operation.js";
const scopeSchema = z.strictObject({
  tenantId: ownerCodec(tenantIdSchema),
  origin: z.url(),
});
// Compile the owner release decoder only when an installation is decoded.
const releaseCodec = z.lazy(() => ownerCodec(releaseSchema));
const directInstallationAdmissionSchema = z.strictObject({
  requestId: installationRequestIdSchema,
  installationId: installationIdSchema,
  release: releaseCodec,
  actor: hostActorSchema,
  intent: z.enum(["install-or-select", "install-or-remint", "create-only"]),
  /** Only the trial CLI requests deferral of its first installations. */
  firstRunUiCheck: z.boolean().optional(),
  /** Setup (`oyster try`, `install-apps`) installs one of its starter Apps. */
  defaultApp: z.boolean().optional(),
  /** The owner's own install; a set of starter Apps leaves removed ones off. */
  addBack: z.literal(true).optional(),
  // A Workflow may reuse the owner's approval, never grant new authority.
  origin: z.enum(["owner-direct", "workflow"]),
});
/** The owner selects the recovery Release; the caller only fences its observation. */
export const installationRecoverySelectionSchema = z.strictObject({
  authorityVersion: z.number().int().positive(),
  storeGeneration: z.string().min(1),
});
const rollbackAdmissionSchema = installationRecoverySelectionSchema.extend({
  requestId: installationRequestIdSchema,
  installationId: installationIdSchema,
  actor: hostActorSchema,
  intent: z.literal("rollback"),
  origin: z.literal("owner-direct"),
});
const updateAnswer = updateDecisionSchema.omit({ decision: true }).shape;
/** An owner accepts the held update they read; the owner holds its Release. */
const acceptUpdateAdmissionSchema = installationRecoverySelectionSchema.extend({
  requestId: installationRequestIdSchema,
  installationId: installationIdSchema,
  actor: hostActorSchema,
  intent: z.literal("accept-update"),
  origin: z.literal("owner-direct"),
  ...updateAnswer,
});
const installationAdmissionSchema = z.discriminatedUnion("intent", [
  directInstallationAdmissionSchema,
  rollbackAdmissionSchema,
  acceptUpdateAdmissionSchema,
]);
const resolvedAdmissionSchema = z.discriminatedUnion("intent", [
  directInstallationAdmissionSchema,
  rollbackAdmissionSchema.extend({ release: releaseCodec }),
  acceptUpdateAdmissionSchema.extend({ release: releaseCodec }),
]);
/** The Release waiting for the owner, and whether they already declined it. */
const heldReleaseSchema = z.strictObject({
  release: releaseCodec,
  state: z.enum(["waiting", "declined"]),
});
export type HeldRelease = z.output<typeof heldReleaseSchema>;
export type InstallationAdmission = z.output<
  typeof installationAdmissionSchema
>;
// Build stored-record codecs when an operation reads those records.
const activatedReleaseSchema = z.lazy(() =>
  z.strictObject({
    release: releaseCodec,
    uiCheck: uiBootCheckOutcomeSchema,
  }),
);
const recoveryRecordSchema = z.lazy(() =>
  z.strictObject({
    scope: scopeSchema,
    generation: z.string().min(1),
    instanceId: ownerCodec(instanceIdSchema).nullable(),
    current: activatedReleaseSchema,
    previous: activatedReleaseSchema.nullable(),
  }),
);
const installationRecoverySchema = installationRecoverySelectionSchema.extend({
  release: releaseCodec,
  uiCheck: uiBootCheckOutcomeSchema,
});
const planSchema = z
  .strictObject({
    installation: installationSchema,
    hasBackend: z.boolean(),
    prepared: z.boolean(),
    uiCheck: uiBootCheckOutcomeSchema.nullable().optional(),
  })
  .refine(
    (plan) =>
      !plan.prepared ||
      (plan.uiCheck !== undefined &&
        (plan.installation.status !== "enabled" || plan.uiCheck !== null)),
  );
/** Retained intent and exact baseline; recovery never re-reduces a newer row. */
export const retainedInstallationCommandSchema = z.strictObject({
  admission: resolvedAdmissionSchema,
  scope: scopeSchema,
  installationId: installationIdSchema,
  instanceId: ownerCodec(instanceIdSchema),
  generation: z.string().min(1),
  baseline: installationSchema.nullable(),
  acceptedAt: z.number().int().nonnegative(),
  creation: creationSchema,
  plan: planSchema.nullable(),
  operation: pendingOperationSchema,
});
export type RetainedInstallationCommand = z.output<
  typeof retainedInstallationCommandSchema
>;
const settledInstallationCommandSchema = z.lazy(() =>
  z.strictObject({
    kind: z.literal("settled"),
    inputDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    scope: scopeSchema,
    generation: z.string().min(1),
    acceptedAt: z.number().int().nonnegative(),
    settledAt: z.number().int().nonnegative(),
    operation: terminalOperationSchema,
  }),
);
const storedCommandSchema = z.lazy(() =>
  z.union([
    retainedInstallationCommandSchema,
    settledInstallationCommandSchema,
  ]),
);
type StoredCommand = z.output<typeof storedCommandSchema>;
const inputDigest = (
  input: InstallationAdmission | RetainedInstallationCommand["admission"],
) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        // A resolved rollback or accepted update adds the owner's Release, not
        // caller input.
        (input.intent === "rollback"
          ? rollbackAdmissionSchema.strip()
          : input.intent === "accept-update"
            ? acceptUpdateAdmissionSchema.strip()
            : directInstallationAdmissionSchema
        ).parse(input),
      ),
    )
    .digest("hex");

// These codecs run on UI-check RPCs, never during Worker startup.
const uiCheckClaimTokenSchema = z.lazy(() =>
  z
    .string()
    .max(256)
    .refine((value): boolean => installationCommandIds.claim.is(value)),
);
const uiCheckClaimSchema = z.lazy(() =>
  z.union([
    z.enum(["running", "not_owed"]),
    z.strictObject({
      kind: z.literal("granted"),
      token: uiCheckClaimTokenSchema,
    }),
    z.strictObject({
      kind: z.literal("recorded"),
      outcome: uiBootCheckOutcomeSchema,
    }),
  ]),
);
/** The token fences settlement to the check that acquired the claim. */
export type UiCheckClaim = z.output<typeof uiCheckClaimSchema>;

/** Host-side port; RPC transport and tenant context belong to the adapter. */
export type InstallationOperations = Readonly<{
  /** The prior confirmed activation, fenced to the current store and authority. */
  recovery(installationId: string): Promise<InstallationRecovery | null>;
  /** Accept one command, or replay the retained operation for its request id. */
  admit(input: InstallationAdmission): Promise<InstallationOperation>;
  /** The operation's current state, when it names this installation. */
  read(
    requestId: string,
    installationId: string,
  ): Promise<InstallationOperation | null>;
  /**
   * The operation once it leaves pending, or its current state when it is
   * still pending (or not yet admitted) after at most `waitMs`. The owner
   * answers the moment it settles the command; there is no caller poll.
   */
  awaitSettled(
    requestId: string,
    installationId: string,
    waitMs: number,
  ): Promise<InstallationOperation | null>;
  /** Only pending recovery is executable; terminal history returns null. */
  load(requestId: string): Promise<RetainedInstallationCommand | null>;
  /** The update waiting for the owner on this installation, if any. */
  heldUpdate(installationId: string): Promise<HeldRelease | null>;
  /**
   * Whether a declined update to this App is still on record. A decline names
   * a Release, not what it asked, so setup then adds nothing by itself.
   */
  hasDeclined(installationId: string): Promise<boolean>;
  /** Publish the real executor step, fenced to a live command and its deadline. */
  progress(requestId: string, phase: InstallationPhase): Promise<void>;
  /** Keep the running Release; the same update does not ask again. */
  declineUpdate(
    installationId: string,
    answered: AnsweredUpdate,
    fence: z.output<typeof installationRecoverySelectionSchema>,
  ): Promise<void>;
  /** Hold this unplanned command's Release for the owner, changing nothing else. */
  hold(requestId: string): Promise<HeldRelease>;
  /** Record the executor's one reduced installation for this command. */
  plan(
    requestId: string,
    installation: Installation,
    hasBackend: boolean,
  ): Promise<RetainedInstallationCommand>;
  /** Commit the planned installation against its exact baseline. */
  commit(
    requestId: string,
    uiCheck: UiBootCheckOutcome | null,
  ): Promise<InstallationCommit>;
  /**
   * Claim the one background UI check this installation's current Release
   * still owes (`boot_deferred`), or read its recorded verdict. `running`
   * while an earlier claim is live; `not_owed` for another Release or scope.
   */
  claimUiCheck(
    installationId: string,
    releaseId: string,
  ): Promise<UiCheckClaim>;
  /**
   * Settle that claim with the check's verdict, replacing the deferred
   * record every reader sees; `null` or `not_checked` abandons the claim
   * for a later retry.
   */
  settleUiCheck(
    installationId: string,
    releaseId: string,
    token: string,
    outcome: UiBootCheckOutcome | null,
  ): Promise<void>;
}>;

export type InstallationRecovery = z.output<typeof installationRecoverySchema>;

/**
 * One owner wait's bound, under ordinary HTTP idle timeouts; an observer that
 * needs longer simply waits again.
 */
export const maxSettlementWaitMs = 25_000;
/** The status door's optional `waitMs` query: whole milliseconds, bounded. */
export const installationWaitQuerySchema = z
  .string()
  .regex(/^\d{1,5}$/u)
  .transform(Number)
  .pipe(z.number().int().max(maxSettlementWaitMs))
  .optional();
// Build the large RPC envelopes only when installation work crosses this door.
const installationOperationRequestSchema = z.lazy(() =>
  z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("recovery"),
      scope: scopeSchema,
      installationId: installationIdSchema,
    }),
    z.strictObject({
      action: z.literal("admit"),
      scope: scopeSchema,
      input: installationAdmissionSchema,
    }),
    z.strictObject({
      action: z.literal("read"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
      installationId: installationIdSchema,
    }),
    z.strictObject({
      action: z.literal("await"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
      installationId: installationIdSchema,
      waitMs: z.number().int().min(0).max(maxSettlementWaitMs),
    }),
    z.strictObject({
      action: z.literal("progress"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
      phase: installationPhaseSchema,
    }),
    z.strictObject({
      action: z.literal("load"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
    }),
    z.strictObject({
      action: z.literal("held-update"),
      scope: scopeSchema,
      installationId: installationIdSchema,
    }),
    z.strictObject({
      action: z.literal("has-declined"),
      scope: scopeSchema,
      installationId: installationIdSchema,
    }),
    installationRecoverySelectionSchema.extend({
      action: z.literal("decline-update"),
      scope: scopeSchema,
      installationId: installationIdSchema,
      answered: z.strictObject({
        releaseId: updateAnswer.releaseId,
        state: updateAnswer.state,
      }),
    }),
    z.strictObject({
      action: z.literal("hold"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
    }),
    z.strictObject({
      action: z.literal("plan"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
      installation: installationSchema,
      hasBackend: z.boolean(),
    }),
    z.strictObject({
      action: z.literal("commit"),
      scope: scopeSchema,
      requestId: installationRequestIdSchema,
      uiCheck: uiBootCheckOutcomeSchema.nullable(),
    }),
    z.strictObject({
      action: z.literal("claim-ui-check"),
      scope: scopeSchema,
      installationId: installationIdSchema,
      releaseId: z.string().min(1).max(256),
    }),
    z.strictObject({
      action: z.literal("settle-ui-check"),
      token: uiCheckClaimTokenSchema,
      scope: scopeSchema,
      installationId: installationIdSchema,
      releaseId: z.string().min(1).max(256),
      outcome: uiBootCheckOutcomeSchema.nullable(),
    }),
  ]),
);
export type InstallationOperationRequest = z.output<
  typeof installationOperationRequestSchema
>;
const installationOperationReplySchema = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("recovery"),
      recovery: installationRecoverySchema.nullable(),
    }),
    z.strictObject({
      kind: z.literal("held"),
      held: heldReleaseSchema.nullable(),
    }),
    z.strictObject({ kind: z.literal("declined"), declined: z.boolean() }),
    z.strictObject({
      kind: z.literal("refused"),
      code: z.enum([
        "request_conflict",
        "stale_authority",
        "needs_consent",
        "unavailable",
        "stored_operation_invalid",
      ]),
    }),
    z.strictObject({
      kind: z.literal("operation"),
      operation: installationOperationSchema.nullable(),
    }),
    z.strictObject({
      kind: z.literal("command"),
      command: retainedInstallationCommandSchema.nullable(),
    }),
    z.strictObject({
      kind: z.literal("ui-check"),
      claim: z.union([uiCheckClaimSchema, z.literal("settled")]),
    }),
    z.strictObject({
      kind: z.literal("commit"),
      commit: z.discriminatedUnion("ok", [
        z.strictObject({ ok: z.literal(true) }),
        z.strictObject({
          ok: z.literal(false),
          code: z.literal("stale_authority"),
        }),
      ]),
    }),
  ]),
);
export type InstallationOperationReply = z.output<
  typeof installationOperationReplySchema
>;
export class InstallationOperationError extends Error {
  constructor(
    readonly code: Extract<
      InstallationOperationReply,
      { kind: "refused" }
    >["code"],
  ) {
    super(
      code === "stored_operation_invalid"
        ? "Stored installation operation is incompatible or invalid; republish this standalone preview."
        : code,
    );
  }
}
/** Decode ordinary RPC replies and rehydrate only the owner's closed refusal. */
export function installationOperationsPort(
  send: (
    request: InstallationOperationRequest,
  ) => Promise<InstallationOperationReply>,
  scope: RetainedInstallationCommand["scope"],
): InstallationOperations {
  const call = async (request: InstallationOperationRequest) => {
    const reply = installationOperationReplySchema.parse(await send(request));
    if (reply.kind === "refused")
      throw new InstallationOperationError(reply.code);
    return reply;
  };
  return {
    async recovery(installationId) {
      const reply = await call({ action: "recovery", scope, installationId });
      if (reply.kind !== "recovery")
        throw new InstallationOperationError("unavailable");
      return reply.recovery;
    },
    async admit(input) {
      const reply = await call({ action: "admit", scope, input });
      if (reply.kind !== "operation" || reply.operation === null)
        throw new InstallationOperationError("unavailable");
      return reply.operation;
    },
    async read(requestId, installationId) {
      const reply = await call({
        action: "read",
        scope,
        requestId,
        installationId,
      });
      if (reply.kind !== "operation")
        throw new InstallationOperationError("unavailable");
      return reply.operation;
    },
    async awaitSettled(requestId, installationId, waitMs) {
      const reply = await call({
        action: "await",
        scope,
        requestId,
        installationId,
        waitMs,
      });
      if (reply.kind !== "operation")
        throw new InstallationOperationError("unavailable");
      return reply.operation;
    },
    async load(requestId) {
      const reply = await call({ action: "load", scope, requestId });
      if (reply.kind !== "command")
        throw new InstallationOperationError("unavailable");
      return reply.command;
    },
    async heldUpdate(installationId) {
      const reply = await call({
        action: "held-update",
        scope,
        installationId,
      });
      if (reply.kind !== "held")
        throw new InstallationOperationError("unavailable");
      return reply.held;
    },
    async hasDeclined(installationId) {
      const reply = await call({
        action: "has-declined",
        scope,
        installationId,
      });
      if (reply.kind !== "declined")
        throw new InstallationOperationError("unavailable");
      return reply.declined;
    },
    async declineUpdate(installationId, answered, fence) {
      const reply = await call({
        action: "decline-update",
        scope,
        installationId,
        answered,
        ...fence,
      });
      if (reply.kind !== "held")
        throw new InstallationOperationError("unavailable");
    },
    async hold(requestId) {
      const reply = await call({ action: "hold", scope, requestId });
      if (reply.kind !== "held" || reply.held === null)
        throw new InstallationOperationError("unavailable");
      return reply.held;
    },
    async plan(requestId, installation, hasBackend) {
      const reply = await call({
        action: "plan",
        scope,
        requestId,
        installation,
        hasBackend,
      });
      if (reply.kind !== "command" || reply.command === null)
        throw new InstallationOperationError("unavailable");
      return reply.command;
    },
    async commit(requestId, uiCheck) {
      const reply = await call({ action: "commit", scope, requestId, uiCheck });
      if (reply.kind !== "commit")
        throw new InstallationOperationError("unavailable");
      return reply.commit;
    },
    async progress(requestId, phase) {
      await call({ action: "progress", scope, requestId, phase });
    },
    async claimUiCheck(installationId, releaseId) {
      const reply = await call({
        action: "claim-ui-check",
        scope,
        installationId,
        releaseId,
      });
      if (reply.kind !== "ui-check" || reply.claim === "settled")
        throw new InstallationOperationError("unavailable");
      return reply.claim;
    },
    async settleUiCheck(installationId, releaseId, token, outcome) {
      const reply = await call({
        action: "settle-ui-check",
        token,
        scope,
        installationId,
        releaseId,
        outcome,
      });
      if (reply.kind !== "ui-check")
        throw new InstallationOperationError("unavailable");
    },
  };
}

const storedRow = z.strictObject({
  command: z.string(),
  provisional_outcome: z.string().nullable(),
});
const settledRetentionMs = 90 * 24 * 60 * 60 * 1_000;
// A maintenance quantum, never an admission quota or lifetime history limit.
const retentionBatchSize = 16;
const retentionCandidateRow = z.strictObject({
  request_id: installationRequestIdSchema,
  installation_id: installationIdSchema,
  settled_at: z.number().int().nonnegative(),
  retention_due_at: z.number().int().nonnegative(),
  provisional_outcome: z.string().nullable(),
});
const retentionWakeRow = z.strictObject({
  due: z.number().int().nonnegative().nullable(),
});
/** Current contract only: obsolete preview data is refused, never translated. */
function readStored<A>(schema: z.ZodType<A>, encoded: string): A {
  try {
    return schema.parse(JSON.parse(encoded));
  } catch (cause) {
    if (cause instanceof SyntaxError || cause instanceof z.ZodError)
      throw new InstallationOperationError("stored_operation_invalid");
    throw cause;
  }
}
const jobKey = (requestId: string) =>
  `installation:${createHash("sha256").update(requestId).digest("hex")}`;
type RetainedFact =
  | RetainedInstallationCommand["scope" | "admission" | "baseline"]
  | Installation["release"]
  | Installation["authority"]["approvedGrants"][number]["resources"]
  | Installation["authority"]["approval"];
const same = (left: RetainedFact, right: RetainedFact) =>
  JSON.stringify(left) === JSON.stringify(right);
const version = (record: Installation | null) =>
  record?.authority.authorityVersion ?? 0;

/** Whether a plan only reuses, or narrows, the approval its baseline holds. */
function reusesApproval(baseline: Installation | null, next: Installation) {
  const grants = baseline?.authority.approvedGrants ?? [];
  return (
    next.authority.approvedGrants.every((grant) =>
      grants.some(
        (held) =>
          held.capability === grant.capability &&
          same(held.resources, grant.resources) &&
          grant.operations.every(
            (operation) =>
              isApprovalDetail(operation) ||
              held.operations.includes(operation),
          ),
      ),
    ) &&
    (next.authority.approval === null ||
      same(next.authority.approval, baseline?.authority.approval ?? null))
  );
}

/**
 * One registry-owned command journal joined to maintained Watchdog transactions.
 * The executor runs outside this owner. No release bytes or guest work enter it.
 */
export async function createInstallationOperations(
  ports: Readonly<{
    owner: WatchdogSqliteOwner;
    registryName: string;
    generation(): string;
    get(installationId: string): Installation | null;
    compareAndPut(
      installation: Installation,
      expectedVersion: number,
      generation: string,
      scope: RetainedInstallationCommand["scope"],
      /** The held update this commit accepts; it must still be the one kept. */
      answered: AnsweredUpdate | null,
      deadlineAt: number,
    ): Promise<InstallationCommit>;
    execute(command: RetainedInstallationCommand): Promise<InstallationOutcome>;
    scheduleWake(at: number): Promise<void>;
  }>,
) {
  const { owner } = ports;
  owner.sql.exec(
    `CREATE TABLE IF NOT EXISTS installation_commands (
      request_id TEXT PRIMARY KEY, installation_id TEXT NOT NULL,
      command TEXT NOT NULL, provisional_outcome TEXT,
      settled_at INTEGER, retention_due_at INTEGER
    ) STRICT`,
  );
  owner.sql.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS installation_commands_latest
      ON installation_commands(installation_id)
      WHERE settled_at IS NOT NULL AND retention_due_at IS NULL`,
  );
  owner.sql.exec(
    `CREATE INDEX IF NOT EXISTS installation_commands_retention
      ON installation_commands(retention_due_at)
      WHERE retention_due_at IS NOT NULL`,
  );
  migrateCommandRows(owner);
  // Two activations per Installation, independent of expiring command history.
  owner.sql.exec(
    `CREATE TABLE IF NOT EXISTS installation_recovery (
      installation_id TEXT PRIMARY KEY, record TEXT NOT NULL
    ) STRICT`,
  );
  // One live background UI check per installation Release. A claim whose
  // check never settled (a dead Worker) expires, so a retry is not locked out.
  const uiCheckClaims = new Map<string, { token: string; claimedAt: number }>();
  const uiCheckClaimMs = 5 * 60_000;
  const readRecovery = (installationId: string) => {
    const row = owner.sql
      .exec(
        "SELECT record FROM installation_recovery WHERE installation_id=?",
        installationId,
      )
      .toArray()[0];
    return row === undefined
      ? null
      : readStored(
          recoveryRecordSchema,
          z.strictObject({ record: z.string() }).parse(row).record,
        );
  };
  const recoveryOf = (
    installationId: string,
    scope: RetainedInstallationCommand["scope"],
  ) => {
    const current = ports.get(installationId);
    if (current === null || current.status === "deleted") return null;
    const recorded = readRecovery(installationId);
    if (
      recorded?.generation !== ports.generation() ||
      recorded.instanceId !== current.instanceId ||
      !same(recorded.scope, scope)
    )
      return null;
    // An unconfirmed/failed newer selection recovers to the latest activation,
    // not the release preceding that good activation.
    const target = same(current.release, recorded.current.release)
      ? recorded.previous
      : recorded.current;
    return target?.release.appId !== current.appId
      ? null
      : {
          ...target,
          authorityVersion: current.authority.authorityVersion,
          storeGeneration: recorded.generation,
        };
  };
  for (const statement of heldUpdatesSchemaStatements)
    owner.sql.exec(statement);
  // What the owner answered, beside its command and never in it: an older
  // Oyster reads the command as the owner's ordinary install of that Release.
  owner.sql.exec(
    `CREATE TABLE IF NOT EXISTS installation_update_answers (
      request_id TEXT PRIMARY KEY, answer TEXT NOT NULL
    ) STRICT`,
  );
  const heldUpdates = createHeldUpdates(owner.sql);
  const heldRelease = (installationId: string): HeldRelease | null => {
    const current = ports.get(installationId);
    const held =
      current === null || current.status === "deleted"
        ? null
        : heldUpdates.read(installationId, current.release.releaseId, true);
    return held === null
      ? null
      : { release: readStored(releaseCodec, held.target), state: held.state };
  };
  /** A decision is fenced to the store and authority version the owner read. */
  const requireFence = (
    installation: Installation | null,
    fence: z.output<typeof installationRecoverySelectionSchema>,
  ): Installation => {
    if (
      installation === null ||
      installation.status === "deleted" ||
      version(installation) !== fence.authorityVersion ||
      ports.generation() !== fence.storeGeneration
    )
      throw new InstallationOperationError("stale_authority");
    return installation;
  };
  const load = (requestId: string): StoredCommand | null => {
    const row = owner.sql
      .exec(
        "SELECT command,provisional_outcome FROM installation_commands WHERE request_id=?",
        requestId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    const stored = storedRow.parse(row);
    // A stale provisional result must refuse owner reads too, not remain
    // invisibly pending until an alarm tries to settle it.
    if (stored.provisional_outcome !== null)
      readStored(installationOutcomeSchema, stored.provisional_outcome);
    const command = readStored(storedCommandSchema, stored.command);
    return "admission" in command
      ? {
          ...command,
          admission: withSetupMark(
            requestId,
            withAnswer(requestId, command.admission),
          ),
        }
      : command;
  };
  const withSetupMark = (
    requestId: string,
    admission: RetainedInstallationCommand["admission"],
  ): RetainedInstallationCommand["admission"] =>
    admission.intent === "rollback" ||
    admission.intent === "accept-update" ||
    owner.sql
      .exec(
        "SELECT 1 FROM installation_setup_commands WHERE request_id=?",
        requestId,
      )
      .toArray().length === 0
      ? admission
      : { ...admission, defaultApp: true };
  /** The admission as the owner sent it; only an accepted update kept more. */
  const withAnswer = (
    requestId: string,
    admission: RetainedInstallationCommand["admission"],
  ): RetainedInstallationCommand["admission"] => {
    const row = owner.sql
      .exec(
        "SELECT answer FROM installation_update_answers WHERE request_id=?",
        requestId,
      )
      .toArray()[0];
    return row === undefined
      ? admission
      : {
          ...readStored(
            acceptUpdateAdmissionSchema,
            z.strictObject({ answer: z.string() }).parse(row).answer,
          ),
          release: admission.release,
        };
  };
  // Setup's mark is kept beside the command: a released Oyster decodes the
  // admission strictly and must still finish an install left in progress.
  owner.sql.exec(
    "CREATE TABLE IF NOT EXISTS installation_setup_commands (request_id TEXT PRIMARY KEY) STRICT",
  );
  const save = (command: StoredCommand) => {
    const current = storedCommandSchema.parse(command);
    const { requestId } = current.operation;
    let stored = current;
    if ("kind" in current) {
      owner.sql.exec(
        "DELETE FROM installation_update_answers WHERE request_id=?",
        requestId,
      );
      owner.sql.exec(
        "DELETE FROM installation_setup_commands WHERE request_id=?",
        requestId,
      );
    } else if (
      "defaultApp" in current.admission &&
      current.admission.defaultApp === true
    ) {
      owner.sql.exec(
        "INSERT OR IGNORE INTO installation_setup_commands(request_id) VALUES(?)",
        requestId,
      );
      // JSON drops it, leaving exactly the released command's keys.
      stored = {
        ...current,
        admission: { ...current.admission, defaultApp: undefined },
      };
    } else if (current.admission.intent === "accept-update") {
      const { installationId, release, actor } = current.admission;
      owner.sql.exec(
        "INSERT OR IGNORE INTO installation_update_answers(request_id,answer) VALUES(?,?)",
        requestId,
        JSON.stringify(
          acceptUpdateAdmissionSchema.strip().parse(current.admission),
        ),
      );
      stored = {
        ...current,
        admission: {
          requestId,
          installationId,
          release,
          actor,
          intent: "install-or-select",
          origin: "owner-direct",
        },
      };
    }
    if ("kind" in stored)
      owner.sql.exec(
        `UPDATE installation_commands
          SET retention_due_at=settled_at+?
          WHERE installation_id=? AND settled_at IS NOT NULL
            AND retention_due_at IS NULL AND request_id<>?`,
        settledRetentionMs,
        stored.operation.installationId,
        stored.operation.requestId,
      );
    owner.sql.exec(
      `INSERT INTO installation_commands
        (request_id,installation_id,command,settled_at,retention_due_at)
        VALUES (?,?,?,?,NULL)
        ON CONFLICT(request_id) DO UPDATE SET
          command=excluded.command,settled_at=excluded.settled_at,
          retention_due_at=excluded.retention_due_at`,
      stored.operation.requestId,
      stored.operation.installationId,
      JSON.stringify(stored),
      "kind" in stored ? stored.settledAt : null,
    );
  };
  const pruneSettled = () => {
    owner.transactionSync(() => {
      const candidates = owner.sql
        .exec(
          `SELECT request_id,installation_id,settled_at,retention_due_at,provisional_outcome
            FROM installation_commands WHERE retention_due_at<=?
            ORDER BY retention_due_at,rowid LIMIT ?`,
          Date.now(),
          retentionBatchSize,
        )
        .toArray();
      for (const candidate of candidates) {
        const parsed = retentionCandidateRow.safeParse(candidate);
        if (!parsed.success)
          throw new InstallationOperationError("stored_operation_invalid");
        const row = parsed.data;
        const command = load(row.request_id);
        if (
          command === null ||
          !("kind" in command) ||
          command.operation.requestId !== row.request_id ||
          command.operation.installationId !== row.installation_id ||
          command.settledAt !== row.settled_at ||
          row.retention_due_at !== command.settledAt + settledRetentionMs ||
          row.provisional_outcome !== null
        )
          throw new InstallationOperationError("stored_operation_invalid");
        owner.sql.exec(
          "DELETE FROM installation_commands WHERE request_id=? AND retention_due_at=?",
          row.request_id,
          row.retention_due_at,
        );
        // An older Oyster settles a command without knowing about its answer.
        owner.sql.exec(
          "DELETE FROM installation_update_answers WHERE request_id=?",
          row.request_id,
        );
      }
    });
  };
  const nextRetentionWake = () =>
    retentionWakeRow.parse(
      owner.sql
        .exec(
          `SELECT MIN(retention_due_at) AS due FROM installation_commands
            WHERE retention_due_at IS NOT NULL`,
        )
        .toArray()[0],
    ).due;
  // Transient display state only: the retained acceptedAt owns the deadline.
  // Reopening an older store needs no data rewrite; an interrupted step reads queued.
  const phases = new Map<string, InstallationPhase>();
  const timeoutOf = (
    command: RetainedInstallationCommand,
  ): InstallationOutcome => ({
    state: "refused",
    status: 504,
    code: installationTimeoutCode(
      phases.get(command.admission.requestId) ??
        (command.plan?.prepared === true ? "activating" : "queued"),
    ),
  });
  const operationOf = (command: StoredCommand): InstallationOperation => {
    const operation = command.operation;
    if (operation.state === "pending")
      return {
        ...operation,
        phase: phases.get(operation.requestId) ?? "queued",
      };
    if (operation.state !== "succeeded") return operation;
    const current =
      ports.generation() === command.generation &&
      command.generation === operation.reference.generation
        ? ports.get(operation.installationId)
        : null;
    return {
      ...operation,
      installation: matchesReference(operation, current) ? current : null,
    };
  };
  // Only the running executor proposes evidence. Watchdog's private claim
  // decides whether it may become terminal, in the settlement transaction.
  const provisional = (requestId: string): InstallationOutcome | null => {
    const row = owner.sql
      .exec(
        "SELECT provisional_outcome FROM installation_commands WHERE request_id=?",
        requestId,
      )
      .toArray()[0];
    const encoded =
      row === undefined
        ? null
        : z
            .strictObject({ provisional_outcome: z.string().nullable() })
            .parse(row).provisional_outcome;
    return encoded === null
      ? null
      : readStored(installationOutcomeSchema, encoded);
  };
  // Callers waiting for one command to leave pending (or to be admitted). The
  // settlement is projected inside Watchdog's transaction, so waiters are woken
  // only after the tick that ran it has returned, and re-read committed state.
  const waiters = new Map<string, Set<() => void>>();
  const settledInTick = new Set<string>();
  const wake = (requestId: string) => {
    const waiting = waiters.get(requestId);
    if (waiting === undefined) return;
    waiters.delete(requestId);
    for (const resume of waiting) resume();
  };
  const executeBeforeDeadline = async (
    command: RetainedInstallationCommand,
  ): Promise<InstallationOutcome> => {
    let executed: InstallationOutcome;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remaining = command.acceptedAt + installationDeadlineMs - Date.now();
    try {
      executed =
        remaining <= 0
          ? timeoutOf(command)
          : await Promise.race([
              new Promise<InstallationOutcome>((resolve) => {
                timer = setTimeout(
                  () => {
                    resolve(timeoutOf(command));
                  },
                  Math.max(
                    0,
                    command.acceptedAt + installationDeadlineMs - Date.now(),
                  ),
                );
              }),
              Promise.resolve().then(() => ports.execute(command)),
            ]);
    } catch (cause) {
      if (Date.now() >= command.acceptedAt + installationDeadlineMs)
        executed = timeoutOf(command);
      else {
        console.error("Installation execution failed", {
          requestId: command.admission.requestId,
          ...failureDiagnostic(cause),
        });
        executed = {
          state: "refused",
          status: 500,
          code: "installation_execution_failed",
        };
      }
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() >= command.acceptedAt + installationDeadlineMs)
      executed = timeoutOf(command);
    return installationOutcomeSchema.parse(executed);
  };
  const watchdog = await Watchdog.make({
    owner,
    isAlive: () => Promise.resolve(false),
    wake: { recompute: () => ports.scheduleWake(Date.now()) },
    project: ({ settled }) => {
      if (settled === undefined) return;
      const payload = installationRequestIdSchema.parse(settled.payload);
      const command = load(payload);
      if (command === null || !("admission" in command)) return;
      const proposed = provisional(payload);
      const definitive =
        (proposed?.state === "succeeded" &&
          settled.outcome === "completed" &&
          ports.generation() === command.generation &&
          same(ports.get(command.installationId), proposed.installation)) ||
        (proposed?.state === "refused" && settled.outcome === "failed");
      const stopped =
        settled.outcome === "interrupted" || settled.outcome === "cancelled";
      // The commit marks the plan prepared in this owner before its
      // compare-and-put, and a settled command can never commit later. An
      // unprepared plan whose target is not the current row therefore proves
      // this request changed nothing: the previous release is still selected.
      const neverCommitted =
        !stopped &&
        command.plan?.prepared !== true &&
        (command.plan === null ||
          !same(ports.get(command.installationId), command.plan.installation));
      let result: InstallationOutcome = definitive
        ? proposed
        : neverCommitted
          ? {
              state: "refused",
              status: 503,
              code: "installation_not_applied",
            }
          : {
              state: "unconfirmed",
              outcome: stopped ? settled.outcome : "outcome_unknown",
            };
      if (
        !definitive &&
        Date.now() >= command.acceptedAt + installationDeadlineMs
      )
        result = timeoutOf(command);
      if (
        result.state === "succeeded" &&
        result.installation.status === "enabled" &&
        result.uiCheck !== null &&
        result.uiCheck.kind !== "failed"
      ) {
        const prior = readRecovery(command.installationId);
        const sameOwner =
          prior !== null &&
          prior.generation === command.generation &&
          prior.instanceId === result.installation.instanceId &&
          same(prior.scope, command.scope);
        const activated = {
          release: result.installation.release,
          // Preserve not_checked explicitly; activation is not a green UI check.
          uiCheck: result.uiCheck,
        };
        const recorded = recoveryRecordSchema.parse({
          scope: command.scope,
          generation: command.generation,
          instanceId: result.installation.instanceId,
          current: activated,
          previous: sameOwner
            ? same(prior.current.release, activated.release)
              ? prior.previous
              : prior.current
            : null,
        });
        owner.sql.exec(
          `INSERT INTO installation_recovery(installation_id,record) VALUES(?,?)
            ON CONFLICT(installation_id) DO UPDATE SET record=excluded.record`,
          command.installationId,
          JSON.stringify(recorded),
        );
      }
      if (
        result.state === "succeeded" &&
        command.admission.intent === "accept-update"
      )
        heldUpdates.complete(
          command.installationId,
          command.admission.releaseId,
        );
      if (
        result.state === "succeeded" &&
        result.installation.status === "deleted"
      )
        owner.sql.exec(
          "DELETE FROM installation_recovery WHERE installation_id=?",
          command.installationId,
        );
      const operation = terminalOperationSchema.parse(
        result.state === "succeeded"
          ? {
              ...command.operation,
              state: result.state,
              reference: {
                generation: command.generation,
                instanceId: result.installation.instanceId,
                authorityVersion:
                  result.installation.authority.authorityVersion,
                status: result.installation.status,
              },
              creation: result.creation,
              uiCheck: result.uiCheck,
            }
          : { ...command.operation, ...result },
      );
      save({
        kind: "settled",
        inputDigest: inputDigest(command.admission),
        scope: command.scope,
        generation: command.generation,
        acceptedAt: command.acceptedAt,
        settledAt: Date.now(),
        operation,
      });
      owner.sql.exec(
        "UPDATE installation_commands SET provisional_outcome=NULL WHERE request_id=?",
        payload,
      );
      phases.delete(payload);
      settledInTick.add(payload);
    },
    execute: async (job): Promise<WatchdogExecutionDecision> => {
      const command = load(installationRequestIdSchema.parse(job.payload));
      if (command === null || !("admission" in command))
        return { kind: "outcome_unknown" };
      // Persist the wake handoff before awaiting work in another execution context.
      await ports.scheduleWake(Date.now());
      const result = await executeBeforeDeadline(command);
      const latest = load(command.admission.requestId);
      if (latest === null || !("admission" in latest))
        throw new InstallationOperationError("stale_authority");
      if (
        result.state === "succeeded" &&
        (latest.plan === null ||
          !same(result.installation, latest.plan.installation) ||
          result.creation !== latest.creation)
      )
        throw new InstallationOperationError("stale_authority");
      owner.transactionSync(() => {
        owner.sql.exec(
          "UPDATE installation_commands SET provisional_outcome=? WHERE request_id=?",
          JSON.stringify(result),
          command.admission.requestId,
        );
      });
      return result.state === "succeeded"
        ? { kind: "completed" }
        : result.state === "refused"
          ? { kind: "failed", reason: result.code }
          : result.outcome === "cancelled"
            ? { kind: "cancelled" }
            : { kind: "outcome_unknown" };
    },
  });
  const requireCommand = (
    requestId: string,
    scope: RetainedInstallationCommand["scope"],
  ) => {
    const command = load(requestId);
    if (command === null || !same(command.scope, scope))
      throw new InstallationOperationError("unavailable");
    if (
      !("admission" in command) ||
      Date.now() >= command.acceptedAt + installationDeadlineMs
    )
      throw new InstallationOperationError("stale_authority");
    return command;
  };
  /** The caller's operation, when it names this installation in its scope. */
  const observed = (
    request: Readonly<{
      scope: RetainedInstallationCommand["scope"];
      requestId: string;
      installationId: string;
    }>,
  ): InstallationOperation | null => {
    const command = load(request.requestId);
    return command !== null &&
      same(command.scope, request.scope) &&
      (command.operation.installationId === request.installationId ||
        command.operation.requestedInstallationId === request.installationId)
      ? operationOf(command)
      : null;
  };
  const dispatch = async (
    raw: InstallationOperationRequest,
  ): Promise<InstallationOperationReply> => {
    const request = installationOperationRequestSchema.parse(raw);
    const scope = tenantScope(request.scope.tenantId, request.scope.origin);
    if (scope.durableName("registry") !== ports.registryName)
      throw new InstallationOperationError("unavailable");
    if (request.action === "recovery")
      return {
        kind: "recovery",
        recovery: recoveryOf(request.installationId, request.scope),
      };
    if (request.action === "claim-ui-check") {
      const recorded = readRecovery(request.installationId);
      if (
        recorded?.generation !== ports.generation() ||
        !same(recorded.scope, request.scope) ||
        recorded.current.release.releaseId !== request.releaseId
      )
        return { kind: "ui-check", claim: "not_owed" };
      if (!isDeferredUiCheck(recorded.current.uiCheck))
        return {
          kind: "ui-check",
          claim: { kind: "recorded", outcome: recorded.current.uiCheck },
        };
      const key = `${request.installationId}:${request.releaseId}`;
      const existing = uiCheckClaims.get(key);
      if (
        existing !== undefined &&
        Date.now() - existing.claimedAt < uiCheckClaimMs
      )
        return { kind: "ui-check", claim: "running" };
      const token = installationCommandIds.claim.generate();
      uiCheckClaims.set(key, { token, claimedAt: Date.now() });
      return { kind: "ui-check", claim: { kind: "granted", token } };
    }
    if (request.action === "settle-ui-check") {
      const key = `${request.installationId}:${request.releaseId}`;
      if (uiCheckClaims.get(key)?.token !== request.token)
        return { kind: "ui-check", claim: "settled" };
      uiCheckClaims.delete(key);
      const recorded = readRecovery(request.installationId);
      if (
        request.outcome !== null &&
        request.outcome.kind !== "not_checked" &&
        recorded !== null
      ) {
        const verdict = request.outcome;
        const settle = (
          entry: z.output<typeof activatedReleaseSchema> | null,
        ) =>
          entry !== null &&
          entry.release.releaseId === request.releaseId &&
          isDeferredUiCheck(entry.uiCheck)
            ? { ...entry, uiCheck: verdict }
            : entry;
        owner.sql.exec(
          "UPDATE installation_recovery SET record=? WHERE installation_id=?",
          JSON.stringify(
            recoveryRecordSchema.parse({
              ...recorded,
              current: settle(recorded.current),
              previous: settle(recorded.previous),
            }),
          ),
          request.installationId,
        );
      }
      return { kind: "ui-check", claim: "settled" };
    }
    if (request.action === "admit") {
      if (request.input.actor.kind !== "member")
        throw new InstallationOperationError("unavailable");
      const scheduled = await watchdog.read(jobKey(request.input.requestId));
      // An orphan wake is harmless; an accepted row with no wake is not.
      // No external await separates this persisted wake from atomic admission.
      await ports.scheduleWake(Date.now());
      const admitted = owner.transactionSync(() => {
        const prior = load(request.input.requestId);
        if (prior !== null) {
          if (
            ("admission" in prior
              ? inputDigest(prior.admission)
              : prior.inputDigest) !== inputDigest(request.input) ||
            !same(prior.scope, request.scope)
          )
            throw new InstallationOperationError("request_conflict");
          return { kind: "operation", operation: operationOf(prior) } as const;
        }
        // Expiring App history does not erase Watchdog's job identity.
        // A concurrent admission still replays through the journal above.
        if (scheduled.status === "found")
          throw new InstallationOperationError("unavailable");
        const requested = ports.get(request.input.installationId);
        const admission = (() => {
          if (
            request.input.intent !== "rollback" &&
            request.input.intent !== "accept-update"
          )
            return request.input;
          requireFence(requested, request.input);
          if (request.input.intent === "accept-update") {
            const held = heldRelease(request.input.installationId);
            if (
              held?.release.releaseId !== request.input.releaseId ||
              held.state !== request.input.state
            )
              throw new InstallationOperationError("stale_authority");
            return { ...request.input, release: held.release };
          }
          const recovery = recoveryOf(
            request.input.installationId,
            request.scope,
          );
          if (recovery === null)
            throw new InstallationOperationError("unavailable");
          return { ...request.input, release: recovery.release };
        })();
        let installationId = request.input.installationId;
        let creation: RetainedInstallationCommand["creation"] =
          requested === null ? "fresh" : "replacement";
        if (
          requested?.status === "deleted" &&
          request.input.intent === "install-or-remint"
        ) {
          const suffix = installationCommandIds.installation
            .generate()
            .slice("installation_".length);
          installationId = `${installationId.slice(0, 41).replace(/-+$/u, "")}-${suffix}`;
          creation = "reminted";
        }
        const baseline = ports.get(installationId);
        if (
          (creation !== "replacement" ||
            request.input.intent === "create-only") &&
          baseline !== null
        )
          throw new InstallationOperationError("stale_authority");
        const operation = pendingOperationSchema.parse({
          requestId: request.input.requestId,
          requestedInstallationId: request.input.installationId,
          installationId,
          release: admission.release,
          state: "pending",
        });
        save({
          admission,
          scope: request.scope,
          installationId,
          instanceId: baseline?.instanceId ?? instanceIds.instance.generate(),
          baseline,
          generation: ports.generation(),
          acceptedAt: Date.now(),
          creation,
          plan: null,
          operation,
        });
        watchdog.transactional.enqueueAcceptedJob({
          jobId: jobKey(request.input.requestId),
          queue: installationId,
          lane: "installation",
          priority: 0,
          payload: request.input.requestId,
          state: "queued",
        });
        return {
          kind: "operation",
          operation: { ...operation, phase: "queued" as const },
        } as const;
      });
      // A waiter whose admission acknowledgement was lost learns of it now.
      wake(request.input.requestId);
      return admitted;
    }
    if (request.action === "held-update")
      return { kind: "held", held: heldRelease(request.installationId) };
    if (request.action === "has-declined")
      return {
        kind: "declined",
        declined: heldUpdates.hasDeclined(request.installationId),
      };
    if (request.action === "decline-update") {
      owner.transactionSync(() => {
        const current = requireFence(
          ports.get(request.installationId),
          request,
        );
        if (
          !heldUpdates.decline(
            request.installationId,
            current.release.releaseId,
            request.answered,
          )
        )
          throw new InstallationOperationError("stale_authority");
      });
      return { kind: "held", held: heldRelease(request.installationId) };
    }
    if (request.action === "load") {
      const command = load(request.requestId);
      return {
        kind: "command",
        command:
          command !== null &&
          same(command.scope, request.scope) &&
          "admission" in command
            ? command
            : null,
      };
    }
    if (request.action === "read")
      return { kind: "operation", operation: observed(request) };
    if (request.action === "await") {
      const current = observed(request);
      if (current !== null && current.state !== "pending")
        return { kind: "operation", operation: current };
      await new Promise<void>((resolve) => {
        const waiting = waiters.get(request.requestId) ?? new Set();
        const resume = () => {
          clearTimeout(timer);
          waiting.delete(resume);
          if (waiting.size === 0 && waiters.get(request.requestId) === waiting)
            waiters.delete(request.requestId);
          resolve();
        };
        const timer = setTimeout(resume, request.waitMs);
        waiting.add(resume);
        waiters.set(request.requestId, waiting);
      });
      return { kind: "operation", operation: observed(request) };
    }
    const command = requireCommand(request.requestId, request.scope);
    if (request.action === "hold") {
      return owner.transactionSync(() => {
        const current = ports.get(command.installationId);
        if (
          current === null ||
          command.plan !== null ||
          ports.generation() !== command.generation ||
          version(current) !== version(command.baseline)
        )
          throw new InstallationOperationError("stale_authority");
        heldUpdates.offer(
          command.installationId,
          current.release.releaseId,
          {
            releaseId: command.admission.release.releaseId,
            target: JSON.stringify(command.admission.release),
          },
          command.acceptedAt,
        );
        return { kind: "held", held: heldRelease(command.installationId) };
      });
    }
    if (request.action === "progress") {
      phases.set(request.requestId, request.phase);
      return { kind: "operation", operation: operationOf(command) };
    }
    if (request.action === "plan") {
      const next = request.installation;
      if (
        next.installationId !== command.installationId ||
        next.instanceId !== command.instanceId ||
        next.authority.authorityVersion !== version(command.baseline) + 1 ||
        !same(next.release, command.admission.release)
      )
        throw new InstallationOperationError("stale_authority");
      if (
        command.admission.origin === "workflow" &&
        !reusesApproval(command.baseline, next)
      )
        throw new InstallationOperationError("needs_consent");
      if (
        command.plan !== null &&
        (!same(command.plan.installation, next) ||
          command.plan.hasBackend !== request.hasBackend)
      )
        throw new InstallationOperationError("stale_authority");
      const planned = {
        ...command,
        plan: command.plan ?? {
          installation: next,
          hasBackend: request.hasBackend,
          prepared: false,
        },
      };
      owner.transactionSync(() => {
        save(planned);
      });
      return { kind: "command", command: planned };
    }
    if (command.plan === null)
      throw new InstallationOperationError("unavailable");
    if (
      command.plan.prepared &&
      JSON.stringify(command.plan.uiCheck) !== JSON.stringify(request.uiCheck)
    )
      throw new InstallationOperationError("stale_authority");
    const prepared = {
      ...command,
      plan: { ...command.plan, prepared: true, uiCheck: request.uiCheck },
    };
    owner.transactionSync(() => {
      save(prepared);
    });
    if (ports.generation() !== command.generation)
      return { kind: "commit", commit: { ok: false, code: "stale_authority" } };
    const current = ports.get(command.installationId);
    // Exact replay, not another reducer invocation/version increment.
    const commit = same(current, command.plan.installation)
      ? ({ ok: true } as const)
      : await ports.compareAndPut(
          command.plan.installation,
          version(command.baseline),
          command.generation,
          command.scope,
          command.admission.intent === "accept-update"
            ? command.admission
            : null,
          command.acceptedAt + installationDeadlineMs,
        );
    return { kind: "commit", commit };
  };
  return {
    async dispatch(
      raw: InstallationOperationRequest,
    ): Promise<InstallationOperationReply> {
      try {
        return await dispatch(raw);
      } catch (cause) {
        if (cause instanceof InstallationOperationError)
          return { kind: "refused", code: cause.code };
        throw cause;
      }
    },
    async tick() {
      // A failed batch rolls back and uses the host's alarm failure handling,
      // rather than repeatedly arming its already-expired deadline.
      pruneSettled();
      try {
        return await watchdog.tick();
      } finally {
        // After the tick, never inside its transaction. A rolled-back
        // settlement wakes a waiter that re-reads pending and waits again.
        for (const requestId of settledInTick) wake(requestId);
        settledInTick.clear();
        if ((await watchdog.wakeState(Date.now())).pending)
          await ports.scheduleWake(Date.now());
        else {
          const due = nextRetentionWake();
          if (due !== null) await ports.scheduleWake(due);
        }
      }
    },
  };
}
