import {
  maxMuxRefusalBody,
  muxUrlAllowed,
  type MuxFrame,
  type MuxWatch,
} from "./stream-mux-wire.js";

/** How many frames wait for the page to read before the host stops reading its watches. */
const framesInFlight = 16;

/**
 * Carry many event streams on one response. Each watch is answered by
 * `dispatch`, which is the host's own table answering the very request the page
 * would have made, so every stream is admitted exactly as a dedicated one. A
 * watch that is refused says so in its own open frame, with the host's status
 * and words, and the others carry on. The host stops reading the watches while
 * the page has not read the frames already queued, and cancelling the result
 * aborts every dispatched request.
 */
export function muxStream(
  watches: readonly MuxWatch[],
  dispatch: (watch: MuxWatch, signal: AbortSignal) => Promise<Response>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const waiting: (() => void)[] = [];
  const wake = () => {
    for (const resume of waiting.splice(0)) resume();
  };
  const encode = (frame: MuxFrame) =>
    encoder.encode(`event: mux\ndata: ${JSON.stringify(frame)}\n\n`);
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let open = watches.length;
        const send = (frame: MuxFrame) => {
          if (!abort.signal.aborted) controller.enqueue(encode(frame));
        };
        // Wait until the page has read enough that another frame fits.
        const room = async () => {
          while (!abort.signal.aborted && (controller.desiredSize ?? 1) <= 0)
            await new Promise<void>((resume) => waiting.push(resume));
        };
        const finish = () => {
          open -= 1;
          if (open === 0 && !abort.signal.aborted) controller.close();
        };
        const one = async (watch: MuxWatch, index: number) => {
          try {
            const response = muxUrlAllowed(watch.url)
              ? await dispatch(watch, abort.signal)
              : new Response("Not an event stream", { status: 400 });
            const contentType = response.headers.get("content-type") ?? "";
            if (!response.ok || response.body === null) {
              const body =
                response.body === null
                  ? ""
                  : (await response.text()).slice(0, maxMuxRefusalBody);
              send({
                watch: index,
                kind: "open",
                status: response.status,
                contentType,
                body,
              });
              return;
            }
            send({
              watch: index,
              kind: "open",
              status: response.status,
              contentType,
            });
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            for (;;) {
              await room();
              if (abort.signal.aborted) {
                await reader.cancel();
                return;
              }
              const chunk: ReadableStreamReadResult<Uint8Array> =
                await reader.read();
              if (chunk.done) break;
              const text = decoder.decode(chunk.value, { stream: true });
              if (text.length > 0) send({ watch: index, kind: "chunk", text });
            }
          } catch (cause) {
            // An aborted or failed stream ends; the page reconnects as it would
            // for a dedicated stream, never on this watch's account alone.
            if (!abort.signal.aborted)
              console.warn("A multiplexed stream ended with an error", cause);
          } finally {
            send({ watch: index, kind: "end" });
            finish();
          }
        };
        for (const [index, watch] of watches.entries()) void one(watch, index);
      },
      pull() {
        wake();
      },
      cancel() {
        abort.abort();
        wake();
      },
    },
    { highWaterMark: framesInFlight },
  );
}
