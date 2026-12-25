import {
  observeInstallation,
  InstallationObservationError,
  type InstallationCompletion,
} from "./installation-observer.js";
export {
  type InstallationCompletion,
  observeInstallation,
  InstallationObservationError,
} from "./installation-observer.js";
import type { Release } from "@fungi.computer/puffball";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import {
  isDeferredUiCheck,
  lackedCheckBrowser,
  uiBootCheckOutcomeSchema,
  uiCheckProblem,
  type UiBootCheckOutcome,
} from "./boot-gate.js";
import { instanceRefusalBody } from "./instance-refusal.js";
import {
  installationOperationSchema,
  installationCommandIds,
  maxSettlementWaitMs,
  type InstallationOperation,
} from "./installation-operations.js";

/** An `onCompleted` hook that hands a settled install's recorded UI check to `report`. */
export function reportUiCheck(
  report: ((outcome: UiBootCheckOutcome) => void) | undefined,
): (operation: InstallationCompletion) => Promise<void> {
  return (operation) => {
    if (operation.state === "succeeded" && operation.uiCheck !== null)
      report?.(operation.uiCheck);
    return Promise.resolve();
  };
}
/**
 * The UI checks an install left owed (`boot_deferred`), run once each in the
 * background. A caller hands every recorded outcome to `settle`: a deferred
 * one starts its check (never twice for one installation), anything else goes
 * to `report` at once. `report` hears each unproven screen once, in plain
 * words; `withoutBrowser` hears the ones only a missing browser left unproven.
 * `done` joins every started check; it never rejects, and an aborted
 * signal ends the checks silently.
 */
export class BackgroundUiChecks {
  readonly #started = new Set<string>();
  readonly #running = new Map<string, Promise<void>>();
  constructor(
    private readonly input: Readonly<{
      url: string;
      key: string;
      signal: AbortSignal;
      /** Called with the problem sentence, or the check's failure reason. */
      report: (installationId: string, problem: string) => void;
      withoutBrowser: (installationId: string) => void;
    }>,
  ) {}

  /** The outcome the installer recorded: report it, or run the check it still owes. */
  settle(installationId: string, outcome: UiBootCheckOutcome): void {
    if (this.#started.has(installationId)) return;
    this.#started.add(installationId);
    if (!isDeferredUiCheck(outcome)) {
      this.#tell(installationId, outcome);
      return;
    }
    const { signal, report } = this.input;
    const running = this.#run(installationId)
      .then(
        (outcome) => {
          if (outcome !== null) this.#tell(installationId, outcome);
        },
        (cause: unknown) => {
          if (!signal.aborted)
            report(
              installationId,
              `Oyster could not finish checking that its screen opens: ${
                cause instanceof Error ? cause.message : "the check failed"
              }`,
            );
        },
      )
      .finally(() => {
        this.#running.delete(installationId);
      });
    this.#running.set(installationId, running);
  }

  /** Probe the owner's owed-check door after keeping saved Apps on restart. */
  resume(installationId: string): void {
    this.settle(installationId, { kind: "not_checked", code: "boot_deferred" });
  }

  #tell(installationId: string, outcome: UiBootCheckOutcome): void {
    if (lackedCheckBrowser(outcome)) {
      this.input.withoutBrowser(installationId);
      return;
    }
    const problem = uiCheckProblem(outcome);
    if (problem !== null) this.input.report(installationId, problem);
  }

  /** What the check found, or null when there is nothing to tell from it. */
  async #run(installationId: string): Promise<UiBootCheckOutcome | null> {
    const response = await fetch(
      new URL(
        `/api/installations/${encodeURIComponent(installationId)}/ui-check`,
        this.input.url,
      ),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${this.input.key}` },
        signal: this.input.signal,
      },
    );
    if (response.status === 409) {
      this.input.report(
        installationId,
        "the screen check is still running from your last try; it will report next time",
      );
      return null;
    }
    // The owner says no check is owed, including when a newer Release replaced it.
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(`the check answered HTTP ${String(response.status)}`);
    return uiBootCheckOutcomeSchema.parse(await response.json());
  }

  /** The installations whose check has not finished yet. */
  running(): readonly string[] {
    return [...this.#running.keys()];
  }

  /** Resolves once every started check has finished or been aborted. */
  async done(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running.values());
  }
}

/**
 * Installer-owned observer budget, matching the standalone installer's existing
 * twenty-minute default. Not an App grant lifetime or a server execution limit.
 */
const DEFAULT_INSTALLATION_WAIT_MS = 20 * 60_000;
export type InstallationObservationBudget = Readonly<{
  /** Upload/observation time; expiry never cancels admitted durable work. */
  waitMs?: number;
  /** Caller-owned budget; used unchanged unless waitMs is also explicit. */
  signal?: AbortSignal;
}>;
/** Share one budget across pack uploads and the subsequent receipt observation. */
export function installationObservationSignal(
  input: InstallationObservationBudget,
): AbortSignal {
  if (input.signal !== undefined && input.waitMs === undefined)
    return input.signal;
  const timer = AbortSignal.timeout(
    input.waitMs ?? DEFAULT_INSTALLATION_WAIT_MS,
  );
  return input.signal === undefined
    ? timer
    : AbortSignal.any([input.signal, timer]);
}
/** Completed HTTP meaning shared by pack and the retained PUT selection door. */
export function completedInstallationResponse(
  operation: InstallationCompletion,
): Response {
  if (operation.state === "unconfirmed")
    throw new InstallationObservationError(operation.requestId);
  if (operation.state === "refused")
    return Response.json(
      instanceRefusalBody(operation.code, operation.requestId),
      {
        status: operation.status,
      },
    );
  if (operation.installation === null)
    return Response.json(
      {
        error: "installation_result_unavailable",
        requestId: operation.requestId,
        reference: operation.reference,
      },
      { status: 409 },
    );
  return Response.json(operation.installation, {
    status: operation.creation === "replacement" ? 200 : 201,
  });
}

/**
 * Submit once and observe the correlated owner receipt. Both CLI paths use
 * exactly this contract; no directory reads or old completed-POST branch.
 */
export async function installOnOyster(
  input: Readonly<{
    url: string;
    key: string;
    /** The trial CLI requests this only for its first-run Hello and Tourtois. */
    firstRunUiCheck?: boolean;
    /** Setup installs one of its starter Apps; the Oyster checks which. */
    defaultApp?: boolean;
    /** Switch the App on again when the owner had removed it. */
    addBack?: boolean;
    installationId: string;
    release: Release;
    /** Once, after the owner supplies a correlated record, even after a lost ack. */
    onAdmitted?: (operation: InstallationOperation) => void;
  }> &
    InstallationObservationBudget,
): Promise<InstallationCompletion> {
  const requestId = installationCommandIds.request.generate();
  const signal = installationObservationSignal(input);
  const headers = {
    Authorization: `Bearer ${input.key}`,
    Accept: "application/json",
  };
  let admitted = false;
  const decode = async (response: Response) => {
    const operation = installationOperationSchema.parse(await response.json());
    if (
      operation.requestId !== requestId ||
      operation.requestedInstallationId !== input.installationId ||
      operation.release.appId !== input.release.appId ||
      operation.release.releaseId !== input.release.releaseId ||
      operation.release.artifact.artifactDigest !==
        input.release.artifact.artifactDigest ||
      (operation.state === "succeeded" &&
        operation.installation !== null &&
        (operation.installation.installationId !== operation.installationId ||
          operation.installation.appId !== input.release.appId ||
          operation.installation.release.releaseId !==
            input.release.releaseId ||
          operation.installation.release.artifact.artifactDigest !==
            input.release.artifact.artifactDigest))
    )
      throw new InstallationObservationError(requestId);
    if (!admitted) {
      admitted = true;
      input.onAdmitted?.(operation);
    }
    return operation;
  };
  try {
    signal.throwIfAborted();
    let operation: InstallationOperation | null = null;
    // Catch only the transport, not a malformed authoritative acknowledgement.
    let submitted: Response | null;
    try {
      submitted = await fetch(new URL("/api/installations", input.url), {
        method: "POST",
        signal,
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify({
          installationId: input.installationId,
          ...(input.firstRunUiCheck === true && { firstRunUiCheck: true }),
          ...(input.defaultApp === true && { defaultApp: true }),
          ...(input.addBack === true && { addBack: true }),
          release: Schema.encodeUnknownSync(releaseSchema)(input.release),
        }),
      });
    } catch {
      signal.throwIfAborted();
      submitted = null;
      // Missing acknowledgement is not permission to resubmit.
    }
    if (submitted?.status === 202) operation = await decode(submitted);
    else if (submitted !== null && submitted.status < 500)
      throw new InstallationObservationError(requestId);
    const statusUrl = new URL(
      `/api/installations/${encodeURIComponent(input.installationId)}/status`,
      input.url,
    );
    statusUrl.searchParams.set("requestId", requestId);
    const settlementUrl = new URL(statusUrl);
    settlementUrl.searchParams.set("waitMs", String(maxSettlementWaitMs));
    // Without an acknowledgement, read once at once so the caller learns of
    // its admission promptly; every later read is the owner's settlement wait.
    let readOnce = false;
    return await observeInstallation({
      requestId,
      initial: operation,
      signal,
      read: async () => {
        const url = admitted || readOnce ? settlementUrl : statusUrl;
        readOnce = true;
        // Like decoded RPC reads, transport errors reach the observer with
        // their original cause; they are not an authoritative pending read.
        // A 404 is the owner's answer: not admitted (yet).
        const observed = await fetch(url, { headers, signal });
        if (observed.status === 200) return decode(observed);
        if (observed.status === 404) return null;
        throw new InstallationObservationError(requestId);
      },
    });
  } catch (cause) {
    if (cause instanceof InstallationObservationError) throw cause;
    throw new InstallationObservationError(requestId, { cause });
  }
}
