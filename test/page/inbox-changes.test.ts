import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  InboxChanges,
  rowAtWork,
  watchesInbox,
  watchShellWork,
} from "../../src/page/inbox-changes.js";

const encoder = new TextEncoder();
const key = { installationId: "grove", viewId: "inbox" };

/** An inbox stream the test feeds and ends by hand. */
function feed(signal?: AbortSignal) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { open: true };
  const body = new ReadableStream<Uint8Array>({
    start: (started) => {
      controller = started;
    },
    cancel: () => {
      state.open = false;
    },
  });
  signal?.addEventListener("abort", () => {
    if (!state.open) return;
    state.open = false;
    controller?.error(new DOMException("Aborted", "AbortError"));
  });
  return {
    state,
    response: new Response(body, {
      headers: { "Content-Type": "text/event-stream" },
    }),
    send: (text: string) => controller?.enqueue(encoder.encode(text)),
    end: () => {
      state.open = false;
      controller?.close();
    },
  };
}

const reset = "event: reset\ndata: {}\n\n";

class Tab extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
}

function desktop(answer?: () => Response) {
  const document = new Tab();
  const window = new EventTarget();
  const opened: ReturnType<typeof feed>[] = [];
  const open = vi.fn((_installationId: string | null, signal: AbortSignal) => {
    if (answer !== undefined) return Promise.resolve(answer());
    const stream = feed(signal);
    opened.push(stream);
    return Promise.resolve(stream.response);
  });
  const changes = new InboxChanges(open, () => ({ window, document }));
  let reads = 0;
  const watch = changes.watch(key);
  watch.addEventListener("changed", () => {
    reads += 1;
  });
  return {
    changes,
    watch,
    open,
    opened,
    reads: () => reads,
    held: () => opened.filter(({ state }) => state.open).length,
    show: (visibilityState: DocumentVisibilityState) => {
      document.visibilityState = visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    focus: () => window.dispatchEvent(new Event("focus")),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(200);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("asks nothing for as long as no chat is at work", async () => {
  const page = desktop();
  page.changes.shown(key, false);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(page.open).not.toHaveBeenCalled();
  expect(page.reads()).toBe(0);
});

it("hears a chat stop while the desktop is visible, then lets the stream go", async () => {
  const page = desktop();
  page.changes.shown(key, true);
  await settle();
  expect(page.held()).toBe(1);
  // As the App whose inbox it is: the host refuses the desktop itself.
  expect(page.open.mock.calls[0]?.[0]).toBe("grove");
  page.opened[0]?.send(": keep-alive\n\n");
  await settle();
  expect(page.reads()).toBe(0);
  page.opened[0]?.send(reset);
  await settle();
  expect(page.reads()).toBe(1);
  page.changes.shown(key, false);
  await settle();
  expect(page.held()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(page.open).toHaveBeenCalledTimes(1);
});

it("holds one stream however often the same work is shown", async () => {
  const page = desktop();
  for (let read = 0; read < 5; read += 1) page.changes.shown(key, true);
  await settle();
  expect(page.open).toHaveBeenCalledTimes(1);
});

it("lets the stream go in a hidden tab and reads once when it returns", async () => {
  const page = desktop();
  page.changes.shown(key, true);
  await settle();
  page.show("hidden");
  await settle();
  expect(page.held()).toBe(0);
  expect(page.reads()).toBe(0);
  page.show("visible");
  page.focus();
  await settle();
  expect(page.reads()).toBe(1);
  expect(page.held()).toBe(1);
});

it("reads once on focus with nothing at work, and opens no stream", async () => {
  const page = desktop();
  page.focus();
  await settle();
  expect(page.reads()).toBe(1);
  expect(page.open).not.toHaveBeenCalled();
});

it("uses an App's own inbox stream, unchanged, and takes over when it ends", async () => {
  const page = desktop();
  page.changes.shown(key, true);
  await settle();
  const app = feed();
  const lent = page.changes.lend(app.response);
  await settle();
  expect(page.held()).toBe(0);
  // What the desktop shows may be older than where the App's stream starts.
  expect(page.reads()).toBe(1);
  const reader = lent.body?.getReader();
  app.send(reset);
  const chunk = await reader?.read();
  expect(new TextDecoder().decode(chunk?.value)).toBe(reset);
  await settle();
  expect(page.reads()).toBe(2);
  expect(page.held()).toBe(0);
  app.end();
  await reader?.read();
  await settle();
  expect(page.held()).toBe(1);
});

it("cancels an App's stream when the App does", async () => {
  const page = desktop();
  const app = feed();
  await page.changes.lend(app.response).body?.cancel();
  expect(app.state.open).toBe(false);
});

it("asks a host that refused the stream again only at the next read", async () => {
  const page = desktop(() => new Response(null, { status: 401 }));
  page.changes.shown(key, true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(page.open).toHaveBeenCalledTimes(1);
  page.changes.shown(key, true);
  await settle();
  expect(page.open).toHaveBeenCalledTimes(2);
});

it("leaves nothing open or listening once the inbox is closed", async () => {
  const page = desktop();
  page.changes.shown(key, true);
  await settle();
  page.watch.close();
  page.watch.close();
  page.focus();
  page.show("visible");
  await settle();
  expect(page.held()).toBe(0);
  expect(page.reads()).toBe(0);
});

it("knows the inbox and a chat at work from what an App declares and shows", () => {
  expect(watchesInbox({ watch: { binding: "INBOX" } })).toBe(true);
  expect(watchesInbox({ watch: { storage: "board" } })).toBe(false);
  expect(watchesInbox({})).toBe(false);
  const row = { id: "a", title: "A" };
  expect(
    rowAtWork({
      ...row,
      tone: "attention",
      status: { label: "Working", tone: "info" },
    }),
  ).toBe(true);
  expect(rowAtWork(row)).toBe(false);
  expect(
    rowAtWork({ ...row, status: { label: "Needs you", tone: "warning" } }),
  ).toBe(false);
});

const chat = (state: "running" | "done") => [
  { agentId: "agent", sessionId: "chat", state },
];

/** The top bar's follower on its own, with what the host would answer. */
function shellDesktop() {
  const page = desktop();
  page.watch.close();
  const answer = { sessions: chat("done"), fails: false };
  const read = vi.fn(() =>
    answer.fails
      ? Promise.reject(new Error("unavailable"))
      : Promise.resolve(answer.sessions),
  );
  const told = vi.fn();
  const stop = watchShellWork(page.changes, read, told);
  return { ...page, answer, read, told, stop };
}

it("reads for the top bar once and holds no stream while no chat runs", async () => {
  const page = shellDesktop();
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(page.read).toHaveBeenCalledOnce();
  expect(page.told).toHaveBeenCalledOnce();
  expect(page.open).not.toHaveBeenCalled();
  page.stop();
});

it("holds one stream for a running chat, and none while the tab is hidden", async () => {
  const page = shellDesktop();
  page.answer.sessions = chat("running");
  page.focus();
  await settle();
  expect(page.held()).toBe(1);
  // The person's own stream: no App is named.
  expect(page.open.mock.calls[0]?.[0]).toBeNull();
  page.show("hidden");
  await settle();
  expect(page.held()).toBe(0);
  page.show("visible");
  await settle();
  expect(page.held()).toBe(1);
  page.answer.sessions = chat("done");
  page.opened.at(-1)?.send(reset);
  await settle();
  expect(page.held()).toBe(0);
  page.stop();
});

it("hears an open Grove's stream for the top bar instead of holding a second", async () => {
  const page = shellDesktop();
  page.answer.sessions = chat("running");
  const grove = feed();
  const lent = page.changes.lend(grove.response);
  const reader = lent.body?.getReader();
  page.focus();
  await settle();
  expect(page.held()).toBe(0);
  page.answer.sessions = chat("done");
  grove.send(reset);
  await reader?.read();
  await settle();
  expect(page.told).toHaveBeenLastCalledWith(chat("done"));
  expect(page.open).not.toHaveBeenCalled();
  page.stop();
});

it("reads a failed first answer again for the top bar", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const page = desktop();
  page.watch.close();
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue(chat("done"));
  const told = vi.fn();
  const stop = watchShellWork(page.changes, read, told);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(told).toHaveBeenCalledWith(chat("done"));
  stop();
});
