import { describe, expect, it } from "vitest";
import {
  pageProtocol,
  sharesEventStreams,
  SharedStreamMux,
} from "../../src/page/stream-mux.js";
import { muxStream } from "../../src/stream-mux.js";
import {
  maxMuxWatches,
  muxFrameSchema,
  muxWatchSchema,
  muxUrlAllowed,
} from "../../src/stream-mux-wire.js";
import * as Schema from "effect/Schema";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A response whose body the test feeds and ends by hand. */
function feed(status = 200) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (started) => {
      controller = started;
    },
    cancel: () => {
      cancelled = true;
    },
  });
  return {
    response: new Response(body, {
      status,
      headers: { "Content-Type": "text/event-stream" },
    }),
    send: (text: string) => {
      if (!cancelled) controller?.enqueue(encoder.encode(text));
    },
    end: () => {
      if (!cancelled) controller?.close();
    },
  };
}

function frames(...items: readonly object[]): string {
  return items
    .map((frame) => `event: mux\ndata: ${JSON.stringify(frame)}\n\n`)
    .join("");
}

async function readAll(body: ReadableStream<Uint8Array>, until: number) {
  const reader = body.getReader();
  let text = "";
  while (text.length < until) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text;
}

async function readToEnd(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
}

function bodyOf(response: Response): ReadableStream<Uint8Array> {
  if (response.body === null) throw new Error("The response has no body");
  return response.body;
}

const tick = () => new Promise((wake) => setTimeout(wake, 5));

describe("which streams the host carries", () => {
  it("carries only event streams on this host", () => {
    expect(muxUrlAllowed("/member/inbox/events?after=3")).toBe(true);
    expect(muxUrlAllowed("/agents/a/sessions/s/events")).toBe(true);
    expect(muxUrlAllowed("/agents/a/sessions/s/command")).toBe(false);
    expect(muxUrlAllowed("//elsewhere.test/events")).toBe(false);
    expect(muxUrlAllowed("https://elsewhere.test/events")).toBe(false);
    expect(muxUrlAllowed("/a/../events")).toBe(false);
    expect(muxUrlAllowed("/a\\\\events")).toBe(false);
  });
});

describe("the host's multiplexed stream", () => {
  it("answers each watch through the dispatcher and tags its frames by position", async () => {
    const first = feed();
    const second = feed(404);
    const stream = muxStream(
      [{ url: "/a/events" }, { url: "/b/events", installation: "grove" }],
      (watch) =>
        Promise.resolve(
          watch.url === "/a/events" ? first.response : second.response,
        ),
    );
    first.send("data: one\n\n");
    first.end();
    second.end();
    const text = await readToEnd(stream);
    const decoded = [...text.matchAll(/data: (.*)\n\n/gu)].map((match) =>
      Schema.decodeUnknownSync(Schema.fromJsonString(muxFrameSchema))(match[1]),
    );
    expect(decoded).toContainEqual({
      watch: 0,
      kind: "open",
      status: 200,
      contentType: "text/event-stream",
    });
    expect(decoded).toContainEqual({
      watch: 0,
      kind: "chunk",
      text: "data: one\n\n",
    });
    expect(decoded).toContainEqual({
      watch: 1,
      kind: "open",
      status: 404,
      contentType: "text/event-stream",
      body: "",
    });
    expect(decoded.filter(({ kind }) => kind === "end")).toHaveLength(2);
  });

  it("aborts every dispatched stream when the page goes away", async () => {
    const signals: AbortSignal[] = [];
    const stream = muxStream(
      [{ url: "/a/events" }, { url: "/b/events" }],
      (_watch, signal) => {
        signals.push(signal);
        return Promise.resolve(feed().response);
      },
    );
    const reader = stream.getReader();
    await tick();
    await reader.cancel();
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("refuses one watch that is not an event stream on its own and carries the others", async () => {
    const good = feed();
    const dispatched: string[] = [];
    const stream = muxStream(
      [{ url: "/a/events" }, { url: "/a/command" }, { url: "" }],
      (watch) => {
        dispatched.push(watch.url);
        return Promise.resolve(good.response);
      },
    );
    good.send("data: one\n\n");
    good.end();
    const decoded = [
      ...(await readToEnd(stream)).matchAll(/data: (.*)\n\n/gu),
    ].map((match) =>
      Schema.decodeUnknownSync(Schema.fromJsonString(muxFrameSchema))(match[1]),
    );
    expect(dispatched).toEqual(["/a/events"]);
    expect(decoded).toContainEqual({
      watch: 1,
      kind: "open",
      status: 400,
      contentType: "text/plain;charset=UTF-8",
      body: "Not an event stream",
    });
    expect(decoded).toContainEqual({
      watch: 0,
      kind: "chunk",
      text: "data: one\n\n",
    });
  });

  it("carries a refused watch's own words, not just its status", async () => {
    const stream = muxStream([{ url: "/a/events" }], () =>
      Promise.resolve(new Response("Sign in again", { status: 401 })),
    );
    const text = await readToEnd(stream);
    expect(text).toContain('"status":401');
    expect(text).toContain('"body":"Sign in again"');
  });

  it("does not throw or reject when the page cancels as its streams end", async () => {
    const rejections: number[] = [];
    const record = () => rejections.push(rejections.length);
    process.on("unhandledRejection", record);
    try {
      const watched = [feed(), feed()];
      const stream = muxStream(
        [{ url: "/a/events" }, { url: "/b/events" }],
        (watch) =>
          Promise.resolve(
            (watch.url === "/a/events" ? watched[0] : watched[1])?.response ??
              new Response(null, { status: 500 }),
          ),
      );
      const reader = stream.getReader();
      await reader.read();
      await reader.cancel();
      for (const one of watched) one.end();
      await tick();
      await tick();
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  });

  it("stops reading its watches while the page has not read what is queued", async () => {
    const source = feed();
    let reads = 0;
    const stream = muxStream([{ url: "/a/events" }], () => {
      const reader = source.response.body?.getReader();
      if (reader === undefined) throw new Error("no body");
      const counted = new ReadableStream<Uint8Array>({
        async pull(controller) {
          reads += 1;
          const { value, done } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        },
      });
      return Promise.resolve(
        new Response(counted, {
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    });
    for (let index = 0; index < 200; index++)
      source.send(`data: ${String(index)}\n\n`);
    await tick();
    await tick();
    const unread = reads;
    expect(unread).toBeLessThan(40);
    const reader = stream.getReader();
    for (let index = 0; index < 20; index++) await reader.read();
    await tick();
    expect(reads).toBeGreaterThan(unread);
    await reader.cancel();
  });
});

describe("the page's shared connection", () => {
  it("hands each watcher a stream of its own, forwarding only whole events", async () => {
    const connection = feed();
    const requested: string[] = [];
    const mux = new SharedStreamMux((url) => {
      requested.push(url);
      return Promise.resolve(connection.response);
    });
    const opened = mux.open(
      { url: "/a/events", installation: "grove" },
      new AbortController().signal,
    );
    await tick();
    connection.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        { watch: 0, kind: "chunk", text: "id: 1\ndata: half" },
      ),
    );
    const response = await opened;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    // The rest of the event arrives in a later piece: the watcher sees it whole.
    connection.send(
      frames({ watch: 0, kind: "chunk", text: "ed\n\ndata: two\n\n" }),
    );
    const text = await readAll(bodyOf(response), 30);
    expect(text).toBe("id: 1\ndata: halfed\n\ndata: two\n\n");
    expect(requested).toHaveLength(1);
    expect(requested[0]).toContain("%22installation%22%3A%22grove%22");
  });

  it("reopens with every stream resumed after its last whole event when the set changes", async () => {
    const connections = [feed(), feed()];
    const requested: string[] = [];
    const mux = new SharedStreamMux((url) => {
      requested.push(url);
      const next = connections[requested.length - 1];
      if (next === undefined) throw new Error("unexpected connection");
      return Promise.resolve(next.response);
    });
    const first = mux.open(
      { url: "/a/events", lastEventId: "3" },
      new AbortController().signal,
    );
    await tick();
    connections[0]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        {
          watch: 0,
          kind: "chunk",
          text: "id: 7\ndata: seen\n\nid: 8\ndata: cut",
        },
      ),
    );
    const firstResponse = await first;
    await readAll(bodyOf(firstResponse), 10);
    // A second stream joins: the shared connection reopens, resuming the first
    // after its last whole event (7 was whole, the cut event is not).
    void mux.open({ url: "/b/events" }, new AbortController().signal);
    await tick();
    expect(requested).toHaveLength(2);
    const reopened = new URL(requested[1] ?? "", "http://host").searchParams
      .getAll("watch")
      .map((raw) =>
        Schema.decodeUnknownSync(Schema.fromJsonString(muxWatchSchema))(raw),
      );
    expect(reopened).toEqual([
      { url: "/a/events", lastEventId: "7" },
      { url: "/b/events" },
    ]);
  });

  it("drops a stream the consumer cancels and ends the host's connection once none is left", async () => {
    const connection = feed();
    const requested: string[] = [];
    let released = false;
    const mux = new SharedStreamMux((url, signal) => {
      requested.push(url);
      signal.addEventListener("abort", () => {
        released = true;
        connection.end();
      });
      return Promise.resolve(connection.response);
    });
    const abort = new AbortController();
    const opened = mux.open({ url: "/a/events" }, abort.signal);
    await tick();
    connection.send(
      frames({
        watch: 0,
        kind: "open",
        status: 200,
        contentType: "text/event-stream",
      }),
    );
    await opened;
    expect(released).toBe(false);
    abort.abort();
    await tick();
    expect(released).toBe(true);
  });

  it("ends a stream the host says ended, so its consumer reconnects as for any stream", async () => {
    const connection = feed();
    const mux = new SharedStreamMux(() => Promise.resolve(connection.response));
    const opened = mux.open({ url: "/a/events" }, new AbortController().signal);
    await tick();
    connection.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        { watch: 0, kind: "chunk", text: "data: last\n\n" },
        { watch: 0, kind: "end" },
      ),
    );
    const response = await opened;
    expect(await readAll(bodyOf(response), 1)).toBe("data: last\n\n");
    await tick();
  });

  it("answers a watch the host refuses with its own status, not a stream", async () => {
    const connection = feed();
    const mux = new SharedStreamMux(() => Promise.resolve(connection.response));
    const opened = mux.open({ url: "/a/events" }, new AbortController().signal);
    await tick();
    connection.send(
      frames({
        watch: 0,
        kind: "open",
        status: 403,
        contentType: "application/json",
      }),
    );
    const response = await opened;
    expect(response.status).toBe(403);
    expect(response.body).toBeNull();
  });

  it("refuses a watch past the connection's limit with 429", async () => {
    const connection = feed();
    const mux = new SharedStreamMux(() => Promise.resolve(connection.response));
    for (let index = 0; index < maxMuxWatches; index++)
      void mux.open(
        { url: `/s${String(index)}/events` },
        new AbortController().signal,
      );
    const refused = await mux.open(
      { url: "/over/events" },
      new AbortController().signal,
    );
    expect(refused.status).toBe(429);
  });

  it("releases a stream the consumer cancels without throwing, and reopens for the rest", async () => {
    const aborted: boolean[] = [];
    const connections = [feed(), feed()];
    const requested: string[] = [];
    const mux = new SharedStreamMux((url, signal) => {
      requested.push(url);
      const index = requested.length - 1;
      signal.addEventListener("abort", () => {
        aborted[index] = true;
      });
      const next = connections[index];
      if (next === undefined) throw new Error("unexpected connection");
      return Promise.resolve(next.response);
    });
    const opens = [
      mux.open({ url: "/a/events" }, new AbortController().signal),
      mux.open({ url: "/b/events" }, new AbortController().signal),
    ];
    await tick();
    connections[0]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        {
          watch: 1,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
      ),
    );
    const [first] = await Promise.all(opens);
    // What the consumer's EventSource does when it closes: cancel the body.
    await bodyOf(first ?? new Response()).cancel();
    await tick();
    expect(aborted[0]).toBe(true);
    expect(requested).toHaveLength(2);
    const carried = new URL(requested[1] ?? "", "http://host").searchParams
      .getAll("watch")
      .map((raw) =>
        Schema.decodeUnknownSync(Schema.fromJsonString(muxWatchSchema))(raw),
      );
    expect(carried).toEqual([{ url: "/b/events" }]);
  });

  it("ends the host's connection when the last stream is cancelled", async () => {
    const connection = feed();
    let aborted = false;
    const requested: string[] = [];
    const mux = new SharedStreamMux((url, signal) => {
      requested.push(url);
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return Promise.resolve(connection.response);
    });
    const opened = mux.open({ url: "/a/events" }, new AbortController().signal);
    await tick();
    connection.send(
      frames({
        watch: 0,
        kind: "open",
        status: 200,
        contentType: "text/event-stream",
      }),
    );
    await bodyOf(await opened).cancel();
    await tick();
    expect(aborted).toBe(true);
    expect(requested).toHaveLength(1);
  });

  it("fails an unanswered stream like a network error when the connection drops, and lets it reconnect", async () => {
    let calls = 0;
    const connection = feed();
    const mux = new SharedStreamMux(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(connection.response);
    });
    await expect(
      mux.open({ url: "/a/events" }, new AbortController().signal),
    ).rejects.toBeInstanceOf(TypeError);
    // The consumer reconnects, and the shared connection comes back.
    const again = mux.open({ url: "/a/events" }, new AbortController().signal);
    await tick();
    connection.send(
      frames({
        watch: 0,
        kind: "open",
        status: 200,
        contentType: "text/event-stream",
      }),
    );
    expect((await again).status).toBe(200);
    expect(calls).toBe(2);
  });

  it("ends an answered stream when the connection ends, so its consumer reconnects", async () => {
    const connection = feed();
    const mux = new SharedStreamMux(() => Promise.resolve(connection.response));
    const opened = mux.open({ url: "/a/events" }, new AbortController().signal);
    await tick();
    connection.send(
      frames({
        watch: 0,
        kind: "open",
        status: 200,
        contentType: "text/event-stream",
      }),
    );
    const response = await opened;
    connection.end();
    await expect(readToEnd(bodyOf(response))).resolves.toBe("");
  });

  it("passes the host's real status and words when the shared connection is refused", async () => {
    const mux = new SharedStreamMux(() =>
      Promise.resolve(
        new Response("Sign in again", {
          status: 401,
          headers: { "Content-Type": "text/plain" },
        }),
      ),
    );
    const response = await mux.open(
      { url: "/a/events" },
      new AbortController().signal,
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Sign in again");
  });

  it("passes a refused watch's words and leaves the other watches streaming", async () => {
    const connections = [feed(), feed()];
    let calls = 0;
    const mux = new SharedStreamMux(() => {
      const next = connections[calls++];
      if (next === undefined) throw new Error("unexpected connection");
      return Promise.resolve(next.response);
    });
    const refused = mux.open(
      { url: "/a/command" },
      new AbortController().signal,
    );
    const fine = mux.open({ url: "/b/events" }, new AbortController().signal);
    await tick();
    connections[0]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 400,
          contentType: "text/plain",
          body: "Not an event stream",
        },
        {
          watch: 1,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
      ),
    );
    const bad = await refused;
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("Not an event stream");
    const stream = await fine;
    expect(stream.status).toBe(200);
    // The refused watch leaves the connection, which reopens for the rest.
    await tick();
    connections[1]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        { watch: 0, kind: "chunk", text: "data: still here\n\n" },
      ),
    );
    expect(await readAll(bodyOf(stream), 10)).toBe("data: still here\n\n");
  });

  it("resumes from the last id per the event-stream rules, not a hand split", async () => {
    const connections = [feed(), feed()];
    const requested: string[] = [];
    const mux = new SharedStreamMux((url) => {
      requested.push(url);
      const next = connections[requested.length - 1];
      if (next === undefined) throw new Error("unexpected connection");
      return Promise.resolve(next.response);
    });
    const first = mux.open(
      { url: "/a/events", lastEventId: "0" },
      new AbortController().signal,
    );
    await tick();
    connections[0]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        // The last id line wins, one leading space is dropped, CR line ends work.
        { watch: 0, kind: "chunk", text: "id:1\rid: 2\rdata:x\r\r" },
        // An empty id resets it.
        { watch: 0, kind: "chunk", text: "id:\ndata: y\n\n" },
      ),
    );
    await readAll(bodyOf(await first), 10);
    void mux.open({ url: "/b/events" }, new AbortController().signal);
    await tick();
    const carried = new URL(requested[1] ?? "", "http://host").searchParams
      .getAll("watch")
      .map((raw) =>
        Schema.decodeUnknownSync(Schema.fromJsonString(muxWatchSchema))(raw),
      );
    expect(carried[0]).toEqual({ url: "/a/events" });
  });

  it("starts a finite watch again on a reopen instead of turning it into a subscription", async () => {
    const connections = [feed(), feed()];
    const requested: string[] = [];
    const mux = new SharedStreamMux((url) => {
      requested.push(url);
      const next = connections[requested.length - 1];
      if (next === undefined) throw new Error("unexpected connection");
      return Promise.resolve(next.response);
    });
    // Opened without a Last-Event-ID, so the host serves it as a finite read.
    const finite = mux.open(
      { url: "/agents/a/sessions/s/events" },
      new AbortController().signal,
    );
    // Opened asking for a subscription: it resumes by id.
    const live = mux.open(
      { url: "/agents/a/sessions/t/events?mode=subscribe" },
      new AbortController().signal,
    );
    await tick();
    connections[0]?.send(
      frames(
        {
          watch: 0,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        {
          watch: 1,
          kind: "open",
          status: 200,
          contentType: "text/event-stream",
        },
        { watch: 0, kind: "chunk", text: "id: 5\ndata: a\n\n" },
        { watch: 1, kind: "chunk", text: "id: 9\ndata: b\n\n" },
      ),
    );
    await readAll(bodyOf(await finite), 10);
    await readAll(bodyOf(await live), 10);
    void mux.open({ url: "/c/events" }, new AbortController().signal);
    await tick();
    const carried = new URL(requested[1] ?? "", "http://host").searchParams
      .getAll("watch")
      .map((raw) =>
        Schema.decodeUnknownSync(Schema.fromJsonString(muxWatchSchema))(raw),
      );
    expect(carried).toEqual([
      { url: "/agents/a/sessions/s/events" },
      { url: "/agents/a/sessions/t/events?mode=subscribe", lastEventId: "9" },
      { url: "/c/events" },
    ]);
  });
});

describe("which pages share their event streams", () => {
  it.each([
    ["http/1.1", true],
    ["http/1.0", true],
    ["h2", false],
    ["h3", false],
    ["", false],
    [undefined, false],
  ])("a page reached over %j shares: %j", (protocol, shares) => {
    expect(sharesEventStreams(protocol)).toBe(shares);
  });

  it("reads no protocol where the browser reports none", () => {
    expect(pageProtocol()).toBeUndefined();
  });
});
