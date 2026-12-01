import { createParser, type EventSourceParser } from "eventsource-parser";
import * as Schema from "effect/Schema";
import {
  maxMuxWatches,
  muxFrameSchema,
  type MuxFrame,
  type MuxWatch,
} from "../stream-mux-wire.js";

type Watcher = {
  readonly watch: MuxWatch;
  /** The last whole event's id seen, where a reopened connection resumes. */
  lastEventId: string | undefined;
  /**
   * The host serves this watch as a live subscription (it was opened with a
   * Last-Event-ID or asks for one), so a reopen may resume it by id. Any other
   * watch is a finite read: giving it a Last-Event-ID would turn it into a
   * subscription, so a reopen starts it again and it ends as it would have.
   */
  readonly resumes: boolean;
  /** Whole events only: a half-read event is dropped on a reopen, never forwarded. */
  readonly parser: EventSourceParser;
  controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** The host has answered this watch once. */
  answered: boolean;
  closed: boolean;
  readonly answer: (response: Response) => void;
  readonly refuse: (cause: unknown) => void;
  readonly stream: ReadableStream<Uint8Array>;
  readonly detach: () => void;
};

const frameOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(muxFrameSchema),
);

/**
 * Whether a page that reached its host over `protocol` shares one connection
 * for its event streams. Only HTTP/1.x hosts gain from it (a browser opens six
 * connections per host there); HTTP/2 and HTTP/3 already carry every stream on
 * one connection, and on a Worker one shared invocation would spend up to 24
 * streams' CPU and subrequests on a single budget. A value the browser does not
 * report cannot confirm HTTP/1.x, so it stays on dedicated streams.
 */
export function sharesEventStreams(protocol: string | undefined): boolean {
  return protocol?.startsWith("http/1") === true;
}

const navigationTimingSchema = Schema.Struct({
  nextHopProtocol: Schema.String,
});

/** The protocol this page's own navigation used, as the browser reports it. */
export function pageProtocol(): string | undefined {
  for (const entry of performance.getEntriesByType("navigation")) {
    const timing = Schema.decodeUnknownOption(navigationTimingSchema)(entry);
    if (timing._tag === "Some") return timing.value.nextHopProtocol;
  }
  return undefined;
}

/**
 * Event streams a page holds beyond its first few ride one shared connection.
 * A browser allows six connections per HTTP/1.1 host, so a desktop with many
 * Apps would otherwise starve every later request. Each watcher is handed a
 * Response that behaves like its own stream. The shared connection reopens when
 * the watched set changes, resuming each watcher after its last whole event.
 *
 * When the shared connection is refused, each watcher that has not been
 * answered gets the host's own status and words. When it drops, each ends the
 * way a dedicated stream would: an unanswered watcher fails like a network
 * error and an answered one errors, so its consumer reconnects. Nothing is
 * read back-pressured on this side: a stalled App would otherwise hold up
 * every other App on the connection, and its unread events cost only its own
 * memory. (The host does stop reading while the page has not read.)
 */
export class SharedStreamMux {
  readonly #watchers = new Map<number, Watcher>();
  readonly #connect: (url: string, signal: AbortSignal) => Promise<Response>;
  readonly #decoder = new TextDecoder();
  readonly #encoder = new TextEncoder();
  #connection: AbortController | null = null;
  #generation = 0;
  #next = 0;
  #pending = false;

  constructor(
    connect: (url: string, signal: AbortSignal) => Promise<Response> = (
      url,
      signal,
    ) => fetch(url, { credentials: "same-origin", cache: "no-store", signal }),
  ) {
    this.#connect = connect;
  }

  /**
   * Stand in for one event stream until `signal` aborts or the consumer
   * cancels. Past the connection's watch limit it answers 429, as a host
   * refusing a dedicated stream would.
   */
  open(watch: MuxWatch, signal: AbortSignal): Promise<Response> {
    if (this.#watchers.size >= maxMuxWatches)
      return Promise.resolve(new Response(null, { status: 429 }));
    const id = this.#next++;
    return new Promise<Response>((resolve, reject) => {
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start: (started) => {
          controller = started;
        },
        cancel: () => {
          // The consumer already closed this stream: only the host's share of
          // the connection is left to release.
          const watcher = this.#watchers.get(id);
          if (watcher !== undefined) watcher.closed = true;
          this.#close(id);
        },
      });
      const onAbort = () => {
        this.#close(id);
      };
      const watcher: Watcher = {
        watch,
        lastEventId: watch.lastEventId,
        resumes:
          watch.lastEventId !== undefined ||
          new URL(watch.url, "http://oyster.invalid").searchParams.get(
            "mode",
          ) === "subscribe",
        parser: createParser({
          onEvent: (event) => {
            if (event.id !== undefined)
              watcher.lastEventId = event.id === "" ? undefined : event.id;
            this.#forward(watcher, encodeEvent(event));
          },
          onComment: (comment) => {
            this.#forward(watcher, `:${comment}\n\n`);
          },
          onRetry: (milliseconds) => {
            this.#forward(watcher, `retry: ${String(milliseconds)}\n\n`);
          },
        }),
        controller,
        answered: false,
        closed: false,
        answer: resolve,
        refuse: reject,
        stream,
        detach: () => {
          signal.removeEventListener("abort", onAbort);
        },
      };
      this.#watchers.set(id, watcher);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) this.#close(id);
      else this.#reopen();
    });
  }

  #forward(watcher: Watcher, text: string) {
    if (!watcher.closed)
      watcher.controller?.enqueue(this.#encoder.encode(text));
  }

  /** Stop carrying one stream: the consumer left or the host ended it. */
  #close(id: number, error?: TypeError) {
    const watcher = this.#watchers.get(id);
    if (watcher === undefined) return;
    this.#watchers.delete(id);
    watcher.detach();
    if (!watcher.closed) {
      watcher.closed = true;
      if (error === undefined) watcher.controller?.close();
      else watcher.controller?.error(error);
    }
    if (!watcher.answered)
      watcher.refuse(error ?? new DOMException("Aborted", "AbortError"));
    this.#reopen();
  }

  #reopen() {
    if (this.#pending) return;
    this.#pending = true;
    queueMicrotask(() => {
      this.#pending = false;
      this.#connection?.abort();
      this.#connection = null;
      const live = [...this.#watchers];
      if (live.length === 0) return;
      const generation = ++this.#generation;
      const connection = new AbortController();
      this.#connection = connection;
      const query = new URLSearchParams();
      for (const [, watcher] of live) {
        // The new connection resumes after the last whole event, so a
        // half-read event of the old one is dropped, not repeated.
        watcher.parser.reset();
        query.append(
          "watch",
          JSON.stringify({
            url: watcher.watch.url,
            installation: watcher.watch.installation,
            lastEventId: watcher.resumes ? watcher.lastEventId : undefined,
          }),
        );
      }
      void this.#run(
        `/api/workbench/stream-mux?${query}`,
        connection,
        generation,
        live.map(([id]) => id),
      );
    });
  }

  async #run(
    url: string,
    connection: AbortController,
    generation: number,
    ids: readonly number[],
  ) {
    const current = () => this.#generation === generation;
    let failed = false;
    try {
      const response = await this.#connect(url, connection.signal);
      if (!response.ok || response.body === null) {
        // The host refused the shared connection (signed out, say): every
        // stream waiting on it hears the host's own status and words.
        const body = response.body === null ? "" : await response.text();
        if (current() && !connection.signal.aborted)
          this.#refuseAll(ids, response, body);
        return;
      }
      const frames = createParser({
        onEvent: (event) => {
          const frame = frameOf(event.data);
          if (frame._tag === "Some" && current())
            this.#deliver(ids, frame.value);
        },
      });
      const reader = response.body.getReader();
      for (;;) {
        const chunk: ReadableStreamReadResult<Uint8Array> = await reader.read();
        if (chunk.done || !current()) break;
        frames.feed(this.#decoder.decode(chunk.value, { stream: true }));
      }
    } catch (cause) {
      failed = true;
      // A dropped connection is a network error to each stream on it, so each
      // consumer reconnects as it would for a dedicated stream.
      if (!connection.signal.aborted && current())
        this.#fail(
          ids,
          cause instanceof TypeError
            ? cause
            : new TypeError("The shared event connection failed", { cause }),
        );
    }
    if (!failed && current() && !connection.signal.aborted)
      this.#fail(ids, undefined);
  }

  #refuseAll(ids: readonly number[], response: Response, body: string) {
    for (const id of ids) {
      const watcher = this.#watchers.get(id);
      if (watcher === undefined) continue;
      if (!watcher.answered) {
        watcher.answered = true;
        watcher.answer(
          new Response(body === "" ? null : body, {
            status: response.status,
            headers: {
              "Content-Type": response.headers.get("content-type") ?? "",
            },
          }),
        );
      }
      this.#close(id);
    }
  }

  /** The shared connection ended: each stream on it ends as a dedicated one would. */
  #fail(ids: readonly number[], error: TypeError | undefined) {
    for (const id of ids) {
      const watcher = this.#watchers.get(id);
      // A stream the host never answered fails as a network error would; one
      // it was feeding simply ends.
      this.#close(
        id,
        error ??
          (watcher?.answered === false
            ? new TypeError(
                "The shared event connection ended before an answer",
              )
            : undefined),
      );
    }
  }

  #deliver(ids: readonly number[], frame: MuxFrame) {
    const id = ids[frame.watch];
    const watcher = id === undefined ? undefined : this.#watchers.get(id);
    if (id === undefined || watcher === undefined) return;
    if (frame.kind === "open") {
      if (watcher.answered) {
        // A resumed stream the host no longer answers ends for its consumer.
        if (frame.status !== 200) this.#close(id);
        return;
      }
      watcher.answered = true;
      if (frame.status === 200) {
        watcher.answer(
          new Response(watcher.stream, {
            status: 200,
            headers: { "Content-Type": frame.contentType },
          }),
        );
        return;
      }
      // The host refused this watch: its own status and words, nothing made up.
      watcher.answer(
        new Response(
          frame.body === undefined || frame.body === "" ? null : frame.body,
          {
            status: frame.status,
            headers: { "Content-Type": frame.contentType },
          },
        ),
      );
      this.#close(id);
      return;
    }
    if (frame.kind === "end") {
      this.#close(id);
      return;
    }
    watcher.parser.feed(frame.text);
  }
}

function encodeEvent(event: {
  readonly id?: string | undefined;
  readonly event?: string | undefined;
  readonly data: string;
}): string {
  const lines: string[] = [];
  if (event.id !== undefined) lines.push(`id: ${event.id}`);
  if (event.event !== undefined) lines.push(`event: ${event.event}`);
  for (const line of event.data.split("\n")) lines.push(`data: ${line}`);
  return `${lines.join("\n")}\n\n`;
}

/** The page's one shared event connection. */
export const streamMux = new SharedStreamMux();
