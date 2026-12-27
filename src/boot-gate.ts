import { appDisplayName } from "@fungi.computer/puffball/app";
import { z } from "zod";
import stripAnsi from "strip-ansi";
import {
  parseArtifactRef,
  parseReleaseId,
  parseSha256Digest,
  type Release,
} from "@fungi.computer/puffball";
import { standaloneAppSet } from "./starter-apps.js";
import {
  defaultAssetPolicy,
  verifyRelease,
  type ArtifactStore,
} from "./release.js";

/** Only the host can produce these outcomes; they are not an App build input. */
export const bootFailureSchema = z.enum([
  "backend_load_failed",
  "backend_construction_failed",
  "ui_mount_failed",
  "boot_runner_unavailable",
  "boot_browser_binding_missing",
  "boot_clone_unavailable",
  "boot_timeout",
  "boot_cleanup_failed",
  "boot_browser_account_full",
  "boot_browser_capacity_full",
]);
export type BootFailure = z.output<typeof bootFailureSchema>;

export const BOOT_MOUNT_DIAGNOSTIC_LIMITS = Object.freeze({
  maxEntriesPerKind: 20,
  maxEntriesTotal: 48,
  maxTextChars: 300,
  maxPathChars: 2048,
  maxDroppedCount: 1024,
});

const bootMountDiagnosticTextSchema = z
  .string()
  .transform((value) => {
    const withoutTerminalControls = stripAnsi(value.slice(0, 4096)).replace(
      /[\p{Cc}\p{Cf}]/gu,
      "",
    );
    return withoutTerminalControls
      .replace(/\b(?:authorization|cookie)\s*:\s*[^\r\n]*/giu, "[redacted]")
      .replace(
        /\b(?:access[_-]?token|token|password|secret)\b\s*[:=]\s*["']?[^,\s;"']+/giu,
        "[redacted]",
      )
      .replace(/\bBearer\s+\S+/giu, "[redacted]")
      .replace(/\S*(?:[a-z][a-z\d+.-]*:\/\/|\?)[^\s]*/giu, "[redacted]")
      .trim()
      .slice(0, BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxTextChars);
  })
  .pipe(z.string().max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxTextChars));

const bootMountDiagnosticPathSchema = z
  .string()
  .min(1)
  .max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxPathChars)
  .refine(
    (path) =>
      path === "out-of-scope" ||
      (path.startsWith("/") && !path.includes("?") && !path.includes("#")),
  );

export const bootMountFailurePredicateSchema = z.enum([
  "unexpected_candidate_request",
  "response_status",
  "request_failed",
  "page_error",
  "candidate_not_mounted",
]);
export type BootMountFailurePredicate = z.output<
  typeof bootMountFailurePredicateSchema
>;

/** Closed, safe names for exceptions used in host-side mount diagnostics. */
export const bootMountDiagnosticErrorNameSchema = z.enum([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "AbortError",
  "TimeoutError",
  "Other",
]);
export type BootMountDiagnosticErrorName = z.output<
  typeof bootMountDiagnosticErrorNameSchema
>;

const bootMountRequestFailureKindSchema = z.enum([
  "unexpected_candidate_request",
  "response_status",
  "request_failed",
]);
export type BootMountRequestFailureKind = z.output<
  typeof bootMountRequestFailureKindSchema
>;

const bootMountFailedRequestSchema = z
  .strictObject({
    path: bootMountDiagnosticPathSchema,
    status: z.number().int().min(100).max(599).optional(),
    failureKind: bootMountRequestFailureKindSchema.optional(),
  })
  .refine(
    (request) =>
      request.status !== undefined || request.failureKind !== undefined,
  );

/** Bounded, URL-redacted observations from one failed candidate mount. */
export const bootMountDiagnosticsSchema = z
  .strictObject({
    failedPredicate: bootMountFailurePredicateSchema,
    errorName: bootMountDiagnosticErrorNameSchema.optional(),
    finalUrlPath: bootMountDiagnosticPathSchema,
    consoleErrors: z
      .array(bootMountDiagnosticTextSchema)
      .max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxEntriesPerKind),
    pageErrors: z
      .array(bootMountDiagnosticTextSchema)
      .max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxEntriesPerKind),
    failedRequests: z
      .array(bootMountFailedRequestSchema)
      .max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxEntriesPerKind),
    droppedCount: z
      .number()
      .int()
      .min(0)
      .max(BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxDroppedCount),
  })
  .superRefine((diagnostics, context) => {
    if (
      diagnostics.consoleErrors.length +
        diagnostics.pageErrors.length +
        diagnostics.failedRequests.length >
      BOOT_MOUNT_DIAGNOSTIC_LIMITS.maxEntriesTotal
    )
      context.addIssue({
        code: "custom",
        message: "Mount observations exceed the total bound",
      });
  });
export type BootMountDiagnostics = z.output<typeof bootMountDiagnosticsSchema>;

const reasons = {
  backend_load_failed: "Candidate backend module could not load",
  backend_construction_failed:
    "Candidate backend could not construct on App storage",
  ui_mount_failed: "Candidate UI entry did not mount",
  boot_runner_unavailable:
    "Host boot runner is unavailable; the old version remains selected",
  boot_browser_binding_missing:
    "No browser is configured to check this App's screen, so it can't be published yet.",
  boot_clone_unavailable:
    "Host facet clone is unavailable; copy-seeded construction refused",
  boot_timeout: "Candidate boot exceeded the host time limit",
  boot_browser_account_full:
    "App checks are busy right now. Try publishing again in a minute.",
  boot_browser_capacity_full:
    "App checks are busy right now. Try publishing again in a minute.",
  boot_cleanup_failed:
    "Host could not confirm candidate cleanup; activation refused",
} satisfies Record<BootFailure, string>;

/** Safe host-authored reason; never reflects guest logs, exceptions or credentials. */
export class BootGateError extends Error {
  override readonly name = "BootGateError";
  readonly diagnostics?: BootMountDiagnostics;
  constructor(
    readonly code: BootFailure,
    options?: ErrorOptions & { diagnostics?: BootMountDiagnostics },
  ) {
    super(reasons[code], options);
    if (options?.diagnostics !== undefined) {
      if (code !== "ui_mount_failed")
        throw new TypeError("Mount diagnostics require ui_mount_failed");
      this.diagnostics = bootMountDiagnosticsSchema.parse(options.diagnostics);
    }
  }
}

/** A finite host policy, not a candidate-configurable health check. */
export const BOOT_DEADLINE_MS = 10_000;
/**
 * How long a trial's background check waits for its browser. The first one on
 * a machine downloads it, which says nothing about the App. Shorter than the
 * check's claim, so a live check is never taken over.
 */
export const FIRST_BROWSER_OPEN_MS = 4 * 60_000;
/** The original outer-request allowance, reserved for transport and cleanup. */
export const BOOT_TRANSPORT_GRACE_MS = 2_000;

/** Immutable artifact references only; bytes use the private native data plane. */
export const bootUiSchema = z.strictObject({
  identity: z.strictObject({
    appId: z.string().min(1).max(256),
    releaseId: z.string().transform(parseReleaseId),
    surfaceId: z.literal("host-boot"),
  }),
  base: z.string().min(1).max(2048),
  assets: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(4096),
        contentType: z.string().min(1).max(256),
        artifactRef: z.string().transform(parseArtifactRef),
        digest: z.string().transform(parseSha256Digest),
      }),
    )
    .max(defaultAssetPolicy.maxObjects),
});
export type BootUi = z.output<typeof bootUiSchema>;
/** Captures the same no-grant UI representation as a private candidate preview. */
export async function readBootUi(
  store: ArtifactStore,
  release: Release,
): Promise<BootUi | null> {
  return (await readPreviewUi(store, release)).ui;
}

/** The same verified UI plus its declared name, without widening the boot lease. */
export async function readPreviewUi(
  store: ArtifactStore,
  release: Release,
): Promise<Readonly<{ ui: BootUi | null; appName: string }>> {
  const verified = await verifyRelease(
    store,
    release,
    defaultAssetPolicy,
    false,
  );
  return {
    ui: verifiedBootUi(verified, release),
    appName: appDisplayName(verified.declaration) ?? "App",
  };
}

function verifiedBootUi(
  verified: Awaited<ReturnType<typeof verifyRelease>>,
  release: Release,
): BootUi | null {
  const identity: BootUi["identity"] = {
    appId: release.appId,
    releaseId: release.releaseId,
    surfaceId: "host-boot",
  };
  if (verified.ui === null) return null;
  if (verified.ui.kind === "html") {
    return {
      identity,
      base: "./",
      assets: [
        {
          path: "/index.html",
          contentType: "text/html; charset=utf-8",
          artifactRef: verified.ui.artifactRef,
          digest: verified.ui.digest,
        },
      ],
    };
  }
  const assets: BootUi["assets"] = [];
  for (const asset of verified.ui.build.assets)
    assets.push({
      path: asset.path,
      contentType: asset.contentType,
      artifactRef: asset.artifactRef,
      digest: asset.digest,
    });
  return {
    identity,
    // Preserve the build producer's relative base. A relative Vite base keeps
    // every asset beneath the host-selected boot URL without rewriting HTML.
    base: verified.ui.build.base,
    assets,
  };
}

export const bootCheckResultSchema = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("passed") }),
    z.strictObject({
      kind: z.literal("not_checked"),
      code: z.enum([
        "boot_runner_unavailable",
        "boot_browser_binding_missing",
        "boot_timeout",
        "boot_clone_unavailable",
        "boot_cleanup_failed",
        "boot_browser_account_full",
        "boot_browser_capacity_full",
      ]),
    }),
    z
      .strictObject({
        kind: z.literal("refused"),
        code: bootFailureSchema,
        diagnostics: bootMountDiagnosticsSchema.optional(),
      })
      .refine(
        (result) =>
          result.diagnostics === undefined || result.code === "ui_mount_failed",
      ),
  ]),
);
export type BootCheckResult = z.output<typeof bootCheckResultSchema>;

/** A UI check recorded on an installation operation, never installation authority. */
export const uiBootCheckOutcomeSchema = z.union([
  z.strictObject({ kind: z.literal("passed") }),
  z.strictObject({
    kind: z.literal("failed"),
    code: z.literal("ui_mount_failed"),
    diagnostics: bootMountDiagnosticsSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("failed"),
    code: z.literal("ui_check_failed"),
    cause: bootMountDiagnosticTextSchema.pipe(z.string().min(1)),
  }),
  z.strictObject({
    kind: z.literal("not_checked"),
    code: z.enum([
      // Team hosts deliberately skip this check in their own isolate.
      "ui_check_not_run_on_host",
      "boot_runner_unavailable",
      "boot_browser_binding_missing",
      "boot_timeout",
      "boot_clone_unavailable",
      "boot_cleanup_failed",
      "boot_browser_account_full",
      "boot_browser_capacity_full",
      // `oyster try`'s first run enabled the App before the check: see
      // `defersFirstRunUiCheck`. The check then runs through the owner's
      // ui-check route and reports its own verdict.
      "boot_deferred",
    ]),
  }),
]);
/**
 * A UI check result recorded on an installation operation, never installation authority.
 *
 * @inline
 */
export type UiBootCheckOutcome = z.output<typeof uiBootCheckOutcomeSchema>;

const notCheckedBecause = {
  ui_check_not_run_on_host: "this host does not run screen checks",
  boot_runner_unavailable:
    "the browser that runs the check was not ready, or stopped before it finished",
  boot_browser_binding_missing: "no browser is set up to run the check",
  boot_timeout: `the check did not finish within ${String(BOOT_DEADLINE_MS / 1000)} seconds`,
  boot_clone_unavailable: "the host could not copy the App's storage for it",
  boot_cleanup_failed: "the host could not confirm its browser closed",
  boot_browser_account_full:
    "the browsers used to check Apps were busy; try publishing again in a minute",
  boot_browser_capacity_full:
    "the browsers used to check Apps were busy; try publishing again in a minute",
  boot_deferred: "the browser it needs was still being set up",
} satisfies Record<
  Extract<UiBootCheckOutcome, { kind: "not_checked" }>["code"],
  string
>;

/**
 * The only Apps whose UI check may finish after they are enabled, and only on
 * a host that is an `oyster try` trial: its first-run Hello and Tourtois, so a
 * first run need not wait for the browser download. Every other install keeps
 * blocking on its check. This predicate is the one boundary.
 */
export function defersFirstRunUiCheck(
  input: Readonly<{
    firstRun: boolean;
    isNewInstallation: boolean;
    installationId: string;
    appId: string;
    trialLaunchId: string | undefined;
  }>,
): boolean {
  return (
    input.firstRun &&
    input.isNewInstallation &&
    input.trialLaunchId !== undefined &&
    ((input.installationId === "hello" && input.appId === "app_hello") ||
      standaloneAppSet.some(
        (app) =>
          app.dashboard === true &&
          app.installationId === input.installationId &&
          app.appId === input.appId,
      ))
  );
}

/** Whether a recorded UI check is the deferred one, still owed to its owner. */
export function isDeferredUiCheck(outcome: UiBootCheckOutcome): boolean {
  return outcome.kind === "not_checked" && outcome.code === "boot_deferred";
}

/** Whether nothing is wrong with the App: the host only had no browser to check it. */
export function lackedCheckBrowser(outcome: UiBootCheckOutcome): boolean {
  return (
    outcome.kind === "not_checked" && outcome.code === "boot_runner_unavailable"
  );
}

/** Said once for all Apps, never as a warning: see `lackedCheckBrowser`. */
export const noCheckBrowserNotice =
  "Oyster could not use a browser here to check that your Apps open, so open each one from the Apps menu to see it working.";

const notMountedBecause = {
  unexpected_candidate_request: "it asked for something outside the App",
  response_status: "one of its files answered with an error",
  request_failed: "one of its files did not load",
  page_error: "its script threw an error",
  candidate_not_mounted: "nothing appeared on its screen",
} satisfies Record<BootMountFailurePredicate, string>;

/**
 * What an installed App's recorded UI check left unproven, in plain words for
 * its owner, or null when the screen check passed. A check that never ran or
 * never finished is said so; it is never shown as a pass.
 */
export function uiCheckProblem(outcome: UiBootCheckOutcome): string | null {
  if (outcome.kind === "passed") return null;
  if (outcome.kind === "not_checked")
    return `Oyster has not checked that its screen opens: ${notCheckedBecause[outcome.code]}`;
  if (outcome.code === "ui_check_failed")
    return `Oyster could not finish checking that its screen opens: ${outcome.cause}`;
  return outcome.diagnostics === undefined
    ? "its screen did not open when Oyster checked it"
    : `its screen did not open when Oyster checked it: ${notMountedBecause[outcome.diagnostics.failedPredicate]}`;
}

/** Owner-facing 422 body; diagnostics are never copied into other failures. */
export const bootRefusalSchema = z
  .strictObject({
    error: bootFailureSchema,
    message: z.string().min(1).max(256),
    diagnostics: bootMountDiagnosticsSchema.optional(),
  })
  .refine(
    (refusal) =>
      refusal.diagnostics === undefined || refusal.error === "ui_mount_failed",
  );
