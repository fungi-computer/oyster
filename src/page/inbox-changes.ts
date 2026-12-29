import { EventSource } from "eventsource";
import { createParser } from "eventsource-parser";
import type { SessionWork } from "@fungi.computer/agar/inbox";
import type { AppDeclaredRowGill, RowV1 } from "@fungi.computer/gills";

/** Where this host announces that the inbox changed. It re-reads every Agent. */
export const inboxEventsPath = "/member/inbox/events";

/** How long signals that arrive together wait to become one read. */
const settleMs = 100;

/** Whether an App's desktop rows show the inbox. */
export const watchesInbox = (gill: Pick<AppDeclaredRowGill, "watch">) =>
  gill.watch !== undefined &&
  "binding" in gill.watch &&
  gill.watch.binding === "INBOX";

/** One desktop inbox: an installed App's view, or (null) the shell's own. */
export type InboxView = Readonly<{
  installationId: string | null;
  viewId: string;
}>;
const keyOf = ({ installationId, viewId }: InboxView) =>
  JSON.stringify([installationId, viewId]);

/**
 * A row whose chat is at work now. An unread row keeps `attention` as its own
 * tone, so its status says it too.
 */
export const rowAtWork = (row: RowV1): boolean =>
  row.tone === "running" || row.status?.tone === "info";

/** The browser's part: the window's focus and whether its tab is seen. */
export type InboxPage = Readonly<{
  window: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  document: Pick<
    Document,
    "addEventListener" | "removeEventListener" | "visibilityState"
  >;
}>;

type InboxWatch = {
  readonly target: EventTarget;
  readonly installationId: string | null;
  working: boolean;
};
export type OpenInbox = (
  installationId: string | null,
  signal: AbortSignal,
) => Promise<Response>;

/**
 * When a desktop inbox reads again. It reads when the browser tab comes back,
 * and follows the host's inbox stream while the tab is visible and the inbox
 * shows a chat as working. Following costs the host a question to every Agent
 * each few seconds, so a desktop with nothing at work asks nothing.
 *
 * The page asks as the App whose inbox it shows: the host answers the stream
 * only to an App that may read the inbox, never to the desktop itself.
 *
 * An App that already follows the inbox lends its stream (`lend`), so the page
 * never holds a second one for the same news.
 */
export class InboxChanges {
  readonly #open: OpenInbox;
  readonly #page: () => InboxPage;
  readonly #watches = new Map<string, Set<InboxWatch>>();
  readonly #lent = new Set<symbol>();
  #own: { close(): void } | null = null;
  #pending: ReturnType<typeof setTimeout> | undefined;

  constructor(
    open: OpenInbox,
    page: () => InboxPage = () => ({
      window,
      document,
    }),
  ) {
    this.#open = open;
    this.#page = page;
  }

  /** An EventSource-shaped watch for one desktop inbox; it says `changed`. */
  watch(
    view: InboxView,
  ): Pick<EventTarget, "addEventListener"> & { close(): void } {
    const key = keyOf(view);
    const watch: InboxWatch = {
      target: new EventTarget(),
      installationId: view.installationId,
      working: false,
    };
    const own = this.#watches.get(key) ?? new Set<InboxWatch>();
    if (this.#watches.size === 0) this.#listen("addEventListener");
    this.#watches.set(key, own.add(watch));
    return {
      addEventListener: (type, listener, options) => {
        watch.target.addEventListener(type, listener, options);
      },
      close: () => {
        if (!own.delete(watch)) return;
        if (own.size === 0) this.#watches.delete(key);
        if (this.#watches.size === 0) {
          this.#listen("removeEventListener");
          clearTimeout(this.#pending);
          this.#pending = undefined;
        }
        this.#settle();
      },
    };
  }

  /** Say whether the inbox a person now sees has a chat at work. */
  shown(view: InboxView, working: boolean): void {
    for (const watch of this.#watches.get(keyOf(view)) ?? [])
      watch.working = working;
    this.#settle();
  }

  /** Pass an App's own inbox stream through, and hear its news on the way. */
  lend(response: Response): Response {
    if (!response.ok || response.body === null) return response;
    const loan = Symbol("lent inbox stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const news = createParser({
      onEvent: () => {
        this.#changed();
      },
    });
    const end = () => {
      if (this.#lent.delete(loan)) this.#settle();
    };
    this.#lent.add(loan);
    // The App may have read the inbox after this desktop did, so its stream
    // starts later than what the desktop shows: read once at the hand-over.
    if (this.#working() !== undefined) this.#changed();
    this.#settle();
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { value, done } = await reader.read();
            if (done) {
              end();
              controller.close();
              return;
            }
            news.feed(decoder.decode(value, { stream: true }));
            controller.enqueue(value);
          } catch (cause) {
            end();
            controller.error(cause);
          }
        },
        cancel(reason) {
          end();
          return reader.cancel(reason);
        },
      }),
      response,
    );
  }

  #listen(change: "addEventListener" | "removeEventListener") {
    const { window, document } = this.#page();
    window[change]("focus", this.#returned);
    document[change]("visibilitychange", this.#returned);
  }

  readonly #returned = () => {
    if (this.#page().document.visibilityState === "visible") this.#changed();
    this.#settle();
  };

  #working(): InboxWatch | undefined {
    return [...this.#watches.values()]
      .flatMap((own) => [...own])
      .find(({ working }) => working);
  }

  /** Focus, the tab's return and a stream's first word come together: read once. */
  #changed() {
    if (this.#watches.size === 0) return;
    this.#pending ??= setTimeout(() => {
      this.#pending = undefined;
      for (const own of this.#watches.values())
        for (const { target } of own)
          target.dispatchEvent(new Event("changed"));
    }, settleMs);
  }

  /** Hold a stream of the page's own exactly while it is needed. */
  #settle() {
    const working = this.#working();
    if (
      working === undefined ||
      this.#lent.size > 0 ||
      this.#page().document.visibilityState !== "visible"
    ) {
      this.#own?.close();
      this.#own = null;
      return;
    }
    if (this.#own !== null) return;
    const ended = new AbortController();
    const source = new EventSource(
      new URL(inboxEventsPath, "http://oyster.invalid"),
      { fetch: () => this.#open(working.installationId, ended.signal) },
    );
    const own = {
      close: () => {
        source.close();
        ended.abort();
      },
    };
    this.#own = own;
    source.addEventListener("reset", () => {
      this.#changed();
    });
    source.addEventListener("error", () => {
      // A dropped stream reconnects by itself. A refused one stays closed, and
      // the next read or return to the tab asks again.
      if (source.readyState === source.CLOSED && this.#own === own)
        this.#own = null;
    });
  }
}

/**
 * The run state of the person's conversations for the top bar, on the signal
 * the desktop inbox already has: it reads at once, when the tab returns and
 * when an inbox stream says so, and it holds a stream only while a chat runs
 * on a visible page.
 */
export function watchShellWork(
  changes: InboxChanges,
  read: () => Promise<readonly SessionWork[]>,
  onChange: (sessions: readonly SessionWork[]) => void,
): () => void {
  const view = { installationId: null, viewId: "shell:agent-work" };
  const watch = changes.watch(view);
  let stopped = false;
  let asked = 0;
  let told: string | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryMs = 1_000;
  const again = () => {
    clearTimeout(retry);
    const mine = ++asked;
    void read().then(
      (sessions) => {
        if (stopped || mine !== asked) return;
        retryMs = 1_000;
        changes.shown(
          view,
          sessions.some(({ state }) => state === "running"),
        );
        const next = JSON.stringify(sessions);
        if (next === told) return;
        told = next;
        onChange(sessions);
      },
      (cause: unknown) => {
        if (stopped || mine !== asked) return;
        console.warn("Agent work could not be read", cause);
        retry = setTimeout(again, retryMs);
        retryMs = Math.min(retryMs * 2, 60_000);
      },
    );
  };
  watch.addEventListener("changed", again);
  again();
  return () => {
    stopped = true;
    clearTimeout(retry);
    watch.close();
  };
}
