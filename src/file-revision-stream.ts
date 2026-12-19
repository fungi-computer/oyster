import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { FileRevisionAnswer } from "./files.js";

/** How long one wait for a change lasts before the stream re-admits and says it is alive. */
const fileRevisionWaitMs = 20_000;

/**
 * A Computer's file revisions as server-sent events: the `opening` revision
 * the route already read, then each new one. The frames carry only the
 * number, never a path or a name. Before every frame the caller is admitted
 * again, so the stream ends within one wait of a revoked grant, a removed key
 * or a disabled App. It also ends, cleanly, when the Computer's waiter slots
 * are full or a newer stream of the same caller displaced it; the client's
 * reconnect then meets the route's 429.
 */
export function fileRevisionStream(
  opening: number,
  next: (after: number, waitMs: number) => Promise<FileRevisionAnswer>,
  stillAdmitted: () => Promise<boolean>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const revision = (value: number) =>
    encoder.encode(
      `event: revision\ndata: ${JSON.stringify({ revision: value })}\n\n`,
    );
  // A comment frame: EventSource ignores it, and it keeps proxies from idling
  // the stream out while nothing changes.
  const alive = encoder.encode(": alive\n\n");
  return Stream.toReadableStream(
    // The state is the last revision sent; `null` before the opening frame.
    Stream.paginate<number | null, Uint8Array>(null, (after) =>
      Effect.gen(function* () {
        const answer: FileRevisionAnswer =
          after === null
            ? { kind: "revision", revision: opening }
            : yield* Effect.promise(() => next(after, fileRevisionWaitMs));
        // Full or displaced: end the stream rather than wait again, so a
        // caller's extra streams never spin against the Computer.
        if (answer.kind !== "revision") return [[], Option.none()] as const;
        if (!(yield* Effect.promise(stillAdmitted)))
          return [[], Option.none()] as const;
        const current = answer.revision;
        return [
          [current === after ? alive : revision(current)],
          Option.some(current),
        ] as const;
      }),
    ),
  );
}
