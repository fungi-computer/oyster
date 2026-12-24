import { ComputerFileTooLargeError } from "@fungi.computer/computer-contract";
import * as Schema from "effect/Schema";

/** Trusted App image delivery policy, not a limit on the general Computer API.
 * A 32 MiB encoded image permits large photos while bounding Blob materialization.
 * Parent targets separately cap simultaneously opened writes.
 */
export const appComputerPolicy = Object.freeze({
  maximumFileBytes: 32 * 1024 * 1024,
  maximumOpenWrites: 2,
});

/** The most one HTTP upload can carry: Cloudflare refuses a larger request body. */
export const maximumUploadBytes = 100 * 1024 * 1024;

/** Count native chunks up to `maximumBytes`; stream failure propagates before Workspace clean-EOF commit. */
export function boundAppComputerBytes(
  source: ReadableStream<unknown>,
  signal?: AbortSignal,
  maximumBytes: number = appComputerPolicy.maximumFileBytes,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let bytes = 0;
  let settled = false;
  const release = () => {
    if (settled) return;
    settled = true;
    reader.releaseLock();
  };
  const cancel = async () => {
    if (settled) return;
    try {
      await reader.cancel("App transfer cancelled");
    } finally {
      release();
    }
  };
  signal?.addEventListener("abort", () => void cancel(), {
    once: true,
  });
  return new ReadableStream({
    type: "bytes",
    async pull(controller: ReadableByteStreamController) {
      try {
        signal?.throwIfAborted();
        const next = await reader.read();
        if (next.done) {
          release();
          controller.close();
          controller.byobRequest?.respond(0);
          return;
        }
        const chunk = Schema.decodeUnknownSync(Schema.instanceOf(Uint8Array))(
          next.value,
        );
        bytes += chunk.byteLength;
        if (bytes > maximumBytes) {
          await cancel();
          throw new ComputerFileTooLargeError(
            `File exceeds the ${String(maximumBytes / (1024 * 1024))} MiB transfer limit`,
          );
        }
        // A byte stream's enqueue transfers the chunk's whole ArrayBuffer.
        // celld hands a request body out as 64 KiB views of one shared
        // buffer, so enqueuing the view would detach the bytes still to come
        // and end the file after its first 64 KiB. Enqueue an owned copy.
        controller.enqueue(chunk.slice());
      } catch (error) {
        await cancel();
        controller.error(error);
      }
    },
    cancel,
  });
}
