import { addAbortListener } from "node:events";
import type { Release } from "@fungi.computer/puffball";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import {
  isDeferredUiCheck,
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

/** An installation operation that has finished: it is no longer pending. */
export type InstallationCompletion = Exclude<
  InstallationOperation,
  { state: "pending" }
>;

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
 * words. `done` joins every started check; it never rejects, and an aborted
 * signal ends the checks silently.
 */
export class BackgroundUiChecks {
  readonly #started = new Set<string>();
  readonly #running = new Set<Promise<void>>();
  constructor(
    private readonly input: Readonly<{
      url: string;
      key: string;
      signal: AbortSignal;
      /** Called with the problem sentence, or the check's failure reason. */
      report: (installationId: string, problem: string) => void;
    }>,
  ) {}

  /** The outcome the installer recorded: report it, or run the check it still owes. */
  settle(installationId: string, outcome: UiBootCheckOutcome): void {
    if (this.#started.has(installationId)) return;
    this.#started.add(installationId);
    if (!isDeferredUiCheck(outcome)) {
      const problem = uiCheckProblem(outcome);
      if (problem !== null) this.input.report(installationId, problem);
      return;
    }
    const { signal, report } = this.input;
    const running = this.#run(installationId)
      .then(
        (problem) => {
          if (problem !== null) report(installationId, problem);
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
        this.#running.delete(running);
      });
    this.#running.add(running);
  }

  /** Probe the owner's owed-check door after keeping saved Apps on restart. */
  resume(installationId: string): void {
    this.settle(installationId, { kind: "not_checked", code: "boot_deferred" });
  }

  /** The unproven-screen problem the check found, or null when it passed. */
  async #run(installationId: string): Promise<string | null> {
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
    if (response.status === 409)
      return "the screen check is still running from your last try; it will report next time";
    // The owner says no check is owed, including when a newer Release replaced it.
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(`the check answered HTTP ${String(response.status)}`);
    return uiCheckProblem(
      uiBootCheckOutcomeSchema.parse(await response.json()),
    );
  }

  /** Resolves once every started check has finished or been aborted. */
  async done(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running);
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
/** Observer failure supplies no installation outcome and never cancels its owner. */
export class InstallationObservationError extends Error {
  constructor(
    readonly requestId: string,
    options?: ErrorOptions,
  ) {
    super(`Installation outcome unconfirmed (${requestId})`, options);
  }
}

/**
 * Observe one retained command, over either HTTP or the host's decoded port.
 * Each `read` is the owner's settlement wait: it answers as soon as the owner
 * settles (or admits) the command, or with the still-pending state after the
 * owner's bounded wait, so this loop never sleeps between reads.
 */
export async function observeInstallation(
  input: Readonly<{
    requestId: string;
    initial: InstallationOperation | null;
    read(): Promise<InstallationOperation | null>;
    signal: AbortSignal;
  }>,
): Promise<InstallationCompletion> {
  try {
    input.signal.throwIfAborted();
    let operation = input.initial;
    while (operation === null || operation.state === "pending") {
      input.signal.throwIfAborted();
      // The decoded RPC port has no cancellation argument. Stop THIS wait
      // without cancelling the retained command or abandoning its late reply.
      let listener: ReturnType<typeof addAbortListener> | undefined;
      try {
        operation = await new Promise<InstallationOperation | null>(
          (resolve, reject) => {
            listener = addAbortListener(input.signal, () => {
              reject(
                new InstallationObservationError(input.requestId, {
                  cause: input.signal.reason,
                }),
              );
            });
            // Both late outcomes remain handled after the observer has left.
            Promise.resolve()
              .then(() => input.read())
              .then(resolve, reject);
          },
        );
      } finally {
        listener?.[Symbol.dispose]();
      }
      input.signal.throwIfAborted();
    }
    return operation;
  } catch (cause) {
    if (cause instanceof InstallationObservationError) throw cause;
    throw new InstallationObservationError(input.requestId, { cause });
  }
}

/** Completed HTTP meaning shared by pack and the retained PUT selection door. */
export function completedInstallationResponse(
  operation: InstallationCompletion,
): Response {
  if (operation.state === "unconfirmed")
    throw new InstallationObservationError(operation.requestId);
  if (operation.state === "refused")
    return Response.json(instanceRefusalBody(operation.code), {
      status: operation.status,
    });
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
