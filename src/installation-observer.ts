import type { InstallationOperation } from "./installation-operation.js";
import type { InstallationPhase } from "@fungi.computer/nacre/app-permissions";
/** An operation that has left pending. */
export type InstallationCompletion = Exclude<
  InstallationOperation,
  { state: "pending" }
>;
/** Observer failure supplies no installation outcome and never cancels its owner. */
export class InstallationObservationError extends Error {
  constructor(
    readonly requestId: string,
    options?: ErrorOptions,
  ) {
    super(
      `Installation outcome unconfirmed (${requestId}): ${options?.cause instanceof Error ? options.cause.message : "the executor did not provide a confirmed result"}`,
      options,
    );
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
    onProgress?: (phase: InstallationPhase) => void;
  }>,
): Promise<InstallationCompletion> {
  try {
    input.signal.throwIfAborted();
    let operation = input.initial;
    while (operation === null || operation.state === "pending") {
      input.signal.throwIfAborted();
      if (operation?.state === "pending")
        input.onProgress?.(operation.phase ?? "queued");
      input.signal.throwIfAborted();
      // The decoded RPC port has no cancellation argument. Stop THIS wait
      // without cancelling the retained command or abandoning its late reply.
      let listener: (() => void) | undefined;
      try {
        operation = await new Promise<InstallationOperation | null>(
          (resolve, reject) => {
            listener = () => {
              reject(
                new InstallationObservationError(input.requestId, {
                  cause: input.signal.reason,
                }),
              );
            };
            input.signal.addEventListener("abort", listener, { once: true });
            // Both late outcomes remain handled after the observer has left.
            Promise.resolve()
              .then(() => input.read())
              .then(resolve, reject);
          },
        );
      } finally {
        if (listener !== undefined)
          input.signal.removeEventListener("abort", listener);
      }
      input.signal.throwIfAborted();
    }
    return operation;
  } catch (cause) {
    if (cause instanceof InstallationObservationError) throw cause;
    throw new InstallationObservationError(input.requestId, { cause });
  }
}
