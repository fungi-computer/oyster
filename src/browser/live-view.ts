import { parse as parseContentType } from "content-type";
import { z } from "zod";
import type { Browser, BrowserMemberAction } from "./browser.js";
import {
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  CloudBrowserUnavailable,
} from "./errors.js";
import { HandoffDenied } from "./lease-registry.js";

/**
 * The person's live view of a paused cloud-browser lease, shared by both
 * hosts. It is request/response handlers, not a router: each host registers
 * three routes under its own admission (the Hub's Team chain, a standalone
 * Oyster's owner requirement in `authorization.ts`) and passes the door
 * that admission produced. The page never carries a bearer or a CDP URL;
 * every fetch is same-origin and rides the viewer's own session. It forwards
 * only the closed {@link BrowserMemberAction} set, and never reaches the model.
 */

/** One admitted viewer's door into one lease: `Browser.member` already bound to it. */
export type LiveViewDoor = (
  action: BrowserMemberAction,
  signal: AbortSignal,
) => ReturnType<Browser["member"]>;

/** The three paths a host serves for one lease, relative to its own origin. */
export type LiveViewPaths = Readonly<{
  /** The page a member opens to watch and steer the lease. */
  view: string;
  /** The current screenshot of the lease's page. */
  frame: string;
  /** Where the page posts the member's clicks and typing. */
  input: string;
}>;

/** The host-relative paths for a lease whose live view is served under `base`. */
export function liveViewPaths(base: string): LiveViewPaths {
  return {
    view: `${base}/view`,
    frame: `${base}/frame`,
    input: `${base}/input`,
  };
}

const keys = ["Enter", "Tab", "Shift+Tab", "Backspace", "Escape"] as const;
const actionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("press"), key: z.enum(keys) }),
  z.strictObject({
    kind: z.literal("click"),
    x: z.number().int().min(0).max(20_000),
    y: z.number().int().min(0).max(20_000),
  }),
  z.strictObject({ kind: z.literal("type"), text: z.string().max(10_000) }),
  z.strictObject({
    kind: z.literal("scroll"),
    deltaX: z.number().int().min(-100_000).max(100_000).default(0),
    deltaY: z.number().int().min(-100_000).max(100_000).default(0),
  }),
  z.strictObject({ kind: z.literal("resume") }),
]);

function refusal(error: HandoffDenied) {
  return new Response(error.message, {
    status: 403,
    headers: { "cache-control": "no-store" },
  });
}

function failureStatus(cause: unknown): 402 | 404 | 502 | 503 {
  if (cause instanceof CloudBrowserCreditDenied) return 402;
  if (cause instanceof CloudBrowserLeaseNotFound) return 404;
  if (cause instanceof CloudBrowserUnavailable) return 503;
  return 502;
}

type Reply = Readonly<{ error: string }> | Readonly<{ ok: true }>;

function json(body: Reply, status: number): Response {
  return Response.json(body, { status });
}

/** The handlers for one lease's view, frame and input routes. */
export type LiveView = Readonly<{
  /** The HTML page a member opens to watch and steer the lease. */
  page: (signal: AbortSignal) => Promise<Response>;
  /** The current screenshot of the lease's page. */
  frame: (signal: AbortSignal) => Promise<Response>;
  /** Applies the member's click or typing and answers whether it was accepted. */
  input: (request: Request, signal: AbortSignal) => Promise<Response>;
}>;

/**
 * Build the handlers for one admitted viewer and lease. `report` receives a
 * closed event code only. Parser errors can contain fragments of typed text.
 */
export function liveView(
  door: LiveViewDoor,
  paths: LiveViewPaths,
  report: (event: "input_body_unavailable") => void,
): LiveView {
  return {
    page: async (signal) => {
      try {
        await door({ kind: "view" }, signal);
      } catch (error) {
        if (error instanceof HandoffDenied) return refusal(error);
        if (error instanceof CloudBrowserCreditDenied)
          return new Response(
            "This browser was closed because the Team ran out of credit.",
            { status: 402 },
          );
        return json({ error: "view_unavailable" }, failureStatus(error));
      }
      return new Response(viewPage(paths), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          // Clicks and typing here reach a signed-in page: never in a frame.
          "content-security-policy": "frame-ancestors 'none'",
          "x-frame-options": "DENY",
        },
      });
    },
    frame: async (signal) => {
      try {
        const frame = await door({ kind: "screenshot" }, signal);
        if (frame === null) return json({ error: "no_frame" }, 502);
        return new Response(new Blob([frame.bytes.slice().buffer]), {
          status: 200,
          headers: {
            "content-type": frame.contentType,
            "x-hide-input": frame.hideInput ? "yes" : "no",
            "cache-control": "no-store",
          },
        });
      } catch (error) {
        if (error instanceof HandoffDenied) return refusal(error);
        return json({ error: "frame_unavailable" }, failureStatus(error));
      }
    },
    input: async (request, signal) => {
      // A cross-site form can post text/plain shaped like an action, so only
      // a JSON request from this page's own origin reaches the lease. A key
      // caller sends neither an origin nor a cookie; a browser sends both.
      const origin = request.headers.get("Origin");
      if (
        (origin === null
          ? request.headers.has("Cookie")
          : origin !== new URL(request.url).origin) ||
        !["same-origin", null].includes(request.headers.get("Sec-Fetch-Site"))
      )
        return json({ error: "cross_site_request" }, 403);
      if (
        parseContentType(request.headers.get("Content-Type") ?? "").type !==
        "application/json"
      )
        return json({ error: "json_required" }, 415);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        report("input_body_unavailable");
        return json({ error: "invalid_action" }, 400);
      }
      const parsed = actionSchema.safeParse(body);
      if (!parsed.success) return json({ error: "invalid_action" }, 400);
      try {
        await door(parsed.data, signal);
        return json({ ok: true }, 200);
      } catch (error) {
        if (error instanceof HandoffDenied) return refusal(error);
        return json({ error: "input_failed" }, failureStatus(error));
      }
    },
  };
}

function viewPage(paths: LiveViewPaths): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>Cloud browser</title>
<style>
  :root { --bg: #f6f5f2; --panel: #ffffff; --ink: #1c1b19; --muted: #6a6761; --line: #d9d6cf; --accent: #2f6f4e; --accent-ink: #ffffff; --live: #2f9e63; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #161513; --panel: #201f1c; --ink: #ece9e2; --muted: #9a968d; --line: #36342f; --accent: #5cb987; --accent-ink: #10231a; --live: #5cd08f; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; font: 15px/1.4 system-ui, sans-serif; background: var(--bg); color: var(--ink); }
  main { max-width: 1200px; margin: 0 auto; padding: 16px; display: grid; gap: 12px; }
  header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  header h1 { font-size: 16px; margin: 0; font-weight: 600; flex: 1; min-width: 12ch; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--live); flex: none; }
  .dot[data-state="idle"] { background: var(--muted); }
  .hint { color: var(--muted); margin: 0; }
  .controls { display: flex; gap: 8px; flex-wrap: wrap; }
  #text { flex: 1; min-width: 12ch; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: inherit; font: inherit; }
  button { padding: 8px 14px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: inherit; font: inherit; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  #stage { border: 1px solid var(--line); border-radius: 8px; background: var(--panel); overflow: hidden; }
  #frame { display: block; width: 100%; height: auto; cursor: crosshair; }
  #done { padding: 16px; margin: 0; }
</style>
</head>
<body>
<main>
  <header>
    <span class="dot" id="dot" data-state="live"></span>
    <h1>The Agent needs you in this browser</h1>
    <div class="controls"><button class="primary" id="done-button" type="button">Done</button></div>
  </header>
  <p class="hint" id="hint">Click the page to interact, type below, then press Done so the Agent can continue. After Done the Agent is signed in as you are here, and its screenshots show what is on the page.</p>
  <div class="controls">
    <label><input id="hidden" type="checkbox" checked /> Hidden</label>
    <input id="text" type="password" autocomplete="off" spellcheck="false" placeholder="Text to type into the focused field" />
    <button id="send" type="button">Send text</button>
  </div>
  <div class="controls">${keys.map((key) => `<button type="button" data-key="${key}">${key}</button>`).join("")}</div>
  <div id="stage"><img id="frame" alt="Live cloud browser" /></div>
</main>
<script>
  const paths = ${JSON.stringify(paths)};
  const img = document.getElementById("frame");
  const dot = document.getElementById("dot");
  const field = document.getElementById("text");
  const hidden = document.getElementById("hidden");
  let sensitive = true;
  let revision = 0;
  let refreshing = false;
  function mask() {
    field.type = sensitive || hidden.checked ? "password" : "text";
  }
  hidden.addEventListener("change", mask);
  let finished = false;
  let inputQueue = Promise.resolve();
  let pendingInputs = 0;
  let inputStopped = false;
  // Capture text and coordinates at the event, but apply each complete gesture
  // only after the previous response. Clicks and Done share the keyboard queue.
  function enqueue(actions, done = false) {
    if (finished || inputStopped) return;
    if (pendingInputs >= 32) {
      inputStopped = true;
      finish("Input queue is full. Reload the live view and check the page before continuing.");
      return;
    }
    pendingInputs++;
    revision++;
    sensitive = true;
    mask();
    inputQueue = inputQueue.then(async () => {
      try {
        for (const action of actions) {
          if (finished || inputStopped) return;
          if (!(await act(action))) throw new Error("Unconfirmed input");
        }
        if (finished || inputStopped) return;
        if (done) finish("Done. The Agent can drive the browser again.");
        else await refresh();
      } catch {
        inputStopped = true;
        if (!finished) finish("Input was not confirmed. Reload the live view and check the page before continuing.");
      } finally {
        pendingInputs--;
      }
    });
  }
  async function act(action) {
    revision++;
    sensitive = true;
    mask();
    const response = await fetch(paths.input, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(action),
    });
    if (response.status === 402) closedWithoutCredit();
    return response.ok;
  }
  function finish(message) {
    finished = true;
    dot.dataset.state = "idle";
    document.querySelector("main").innerHTML = '<p id="done">' + message + "</p>";
  }
  function closedWithoutCredit() {
    finish("This browser was closed because the Team ran out of credit. Add credit, then ask the Agent to open it again.");
  }
  async function refresh() {
    if (finished) return;
    refreshing = true;
    try {
      await frame();
    } finally {
      refreshing = false;
    }
  }
  async function frame() {
    const current = ++revision;
    const response = await fetch(paths.frame, { cache: "no-store" });
    if (current !== revision || finished) return;
    sensitive = !response.ok || response.headers.get("x-hide-input") !== "no";
    if (!field.value || sensitive) mask();
    dot.dataset.state = response.ok ? "live" : "idle";
    if (response.status === 402) closedWithoutCredit();
    if (!response.ok) return;
    const previous = img.src;
    img.src = URL.createObjectURL(await response.blob());
    if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
  }
  img.addEventListener("click", (event) => {
    const rect = img.getBoundingClientRect();
    enqueue([{
      kind: "click",
      x: Math.round((event.clientX - rect.left) * (img.naturalWidth / rect.width)),
      y: Math.round((event.clientY - rect.top) * (img.naturalHeight / rect.height)),
    }]);
  });
  document.getElementById("send").addEventListener("click", () => {
    send();
  });
  function send(key) {
    const text = field.value;
    field.value = "";
    const actions = [];
    if (text) actions.push({ kind:"type", text });
    if (key) actions.push({ kind:"press", key });
    if (actions.length) enqueue(actions);
  }
  for (const button of document.querySelectorAll("[data-key]")) {
    button.addEventListener("click", () => send(button.dataset.key));
  }
  field.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "Enter" && event.key !== "Tab") return;
    event.preventDefault();
    send(event.shiftKey && event.key === "Tab" ? "Shift+Tab" : event.key);
  });
  document.getElementById("done-button").addEventListener("click", () => {
    enqueue([{ kind: "resume" }], true);
  });
  refresh();
  setInterval(() => { if (!refreshing) refresh(); }, 1000);
</script>
</body>
</html>`;
}
