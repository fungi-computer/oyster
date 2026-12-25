import type { CapabilitySource } from "@fungi.computer/mycelium";
import { match } from "path-to-regexp";
import type {
  Browser,
  BrowserBinding,
  BrowserMeter,
  SaveBrowserFile,
} from "../browser/index.js";
import { causeClass } from "../cause-class.js";
import { loadLazily } from "../lazy-import.js";

/**
 * A standalone Oyster's `BrowserHost`: its own Workers BROWSER binding, no
 * Quick Reads (the binding has none), and the owner-funded meter below.
 */

/**
 * A standalone Oyster has no credit ledger: its owner's Cloudflare account
 * pays Browser Rendering directly. This is that host's explicit metering
 * decision, not a missing meter; the Hub supplies its Billing owner instead.
 */
const ownerFundedMeter: BrowserMeter = {
  covers: () => Promise.resolve(true),
  hold: () => Promise.resolve(),
  start: () => Promise.resolve(),
  settle: () => Promise.resolve(),
  release: () => Promise.resolve(),
};

/** The browser loads with its first tool catalog or live view, not at start. */
const loadBrowser = () =>
  loadLazily(() => import("../browser/index.js"), "Oyster's cloud browser");

/** What the lazily loaded browser module offers. */
export type BrowserModule = Awaited<ReturnType<typeof loadBrowser>>;

/** One Browser per binding per isolate, so a lease survives between calls. */
const browsers = new WeakMap<BrowserBinding, Browser>();

function standaloneBrowser(
  { bindingSessions, createBrowser }: BrowserModule,
  binding: BrowserBinding,
): Browser {
  let browser = browsers.get(binding);
  if (browser === undefined) {
    browser = createBrowser(
      {
        sessions: bindingSessions(binding),
        quickReads: null,
        meter: () => ownerFundedMeter,
        report: (event) => {
          // Code-only: never a URL, page text or provider body.
          console.warn("Oyster browser", {
            kind: event.kind,
            executionId: event.executionId,
            cause: causeClass(event.cause),
          });
        },
      },
      {
        maxLifetimeMs: 30 * 60_000,
        idleTimeoutMs: 20 * 60_000,
      },
    );
    browsers.set(binding, browser);
  }
  return browser;
}

/** The owner-admitted live-view base for one Agent's lease (see `agents.ts`'s cloud-browser route). */
function viewBase(agentId: string, leaseId: string): string {
  return `/agents/${encodeURIComponent(agentId)}/cloud-browser/${encodeURIComponent(leaseId)}`;
}

/**
 * The agent's `cloudBrowser` tool on a standalone Oyster, or an empty source
 * when the deployment declares no BROWSER binding. Driven sessions only: no
 * Quick Reads. `handoff` pauses the lease and returns the owner's live view;
 * `channel` stays null until the host supplies a conversations owner, which
 * is the seam a channel Session's conversation handoff plugs into. Screenshots
 * and PDFs save to an attached Computer through `saveFile`.
 */
export function standaloneBrowserSource(
  binding: BrowserBinding | undefined,
  identity: () => Readonly<{ teamId: string; agentId: string }>,
  saveFile: SaveBrowserFile,
  waitUntil: (task: Promise<void>) => void,
  load: () => Promise<BrowserModule> = loadBrowser,
): CapabilitySource {
  if (binding === undefined)
    return {
      id: "cloud-browser",
      acquire: () =>
        Promise.resolve({
          snapshot: { version: "0", modules: [] },
          release: () => Promise.resolve(),
        }),
    };
  return {
    id: "cloud-browser",
    acquire: async (context) => {
      const loaded = await load();
      const browser = standaloneBrowser(loaded, binding);
      return loaded
        .browserCapabilitySource({
          waitUntil,
          reportCaughtError: (cause) => {
            console.warn("Oyster browser", {
              kind: "run_cleanup_failed",
              cause: causeClass(cause),
            });
          },
          identity,
          browser: {
            call: (owner, op, signal, onCapacityWait) =>
              browser.call(owner, op, signal, onCapacityWait),
            handoff: (owner, leaseId) => {
              browser.handoff(owner, leaseId);
              return Promise.resolve();
            },
          },
          quickReads: false,
          saveFile,
          handoff: {
            channel: null,
            viewPath: (owner, leaseId) =>
              loaded.liveViewPaths(viewBase(owner.agentId, leaseId)).view,
          },
        })
        .acquire(context);
    },
  };
}

/** The live view's parts, each with the one method it answers. */
const viewMethods = new Map([
  ["view", "GET"],
  ["frame", "GET"],
  ["input", "POST"],
]);

/**
 * The Agent DO's side of the owner's live view. The browser singleton lives in
 * this isolate, so the Worker's owner-admitted `/agents/:agentId/cloud-browser`
 * route forwards here and this calls `Browser.member` on the Agent's own
 * lease. Admission is the Worker's; this only serves already-admitted requests.
 */
export function standaloneBrowserLiveView(
  binding: BrowserBinding | undefined,
  identity: () => Readonly<{ teamId: string; agentId: string }>,
  load: () => Promise<BrowserModule> = loadBrowser,
): (request: Request) => Promise<Response> {
  const route = match<{ leaseId: string; part: string }>(
    "/cloud-browser/:leaseId/:part",
  );
  const handlers = async (leaseId: string) => {
    if (binding === undefined) return null;
    const loaded = await load();
    const { teamId, agentId } = identity();
    const browser = standaloneBrowser(loaded, binding);
    return loaded.liveView(
      (action, signal) => browser.member(teamId, leaseId, action, signal),
      loaded.liveViewPaths(viewBase(agentId, leaseId)),
      (event, cause) => {
        console.warn("Oyster browser", {
          kind: event,
          cause: causeClass(cause),
        });
      },
    );
  };
  const none = () => Response.json({ error: "no_browser" }, { status: 404 });
  return async (request) => {
    const found = route(new URL(request.url).pathname);
    if (found === false) return none();
    const { leaseId, part } = found.params;
    // Answered before the browser loads: nothing here needs it.
    if (viewMethods.get(part) !== request.method) return none();
    const view = await handlers(leaseId);
    if (view === null) return none();
    if (part === "view") return view.page();
    if (part === "frame") return view.frame(request.signal);
    return view.input(request, request.signal);
  };
}
