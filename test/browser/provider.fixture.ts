import { z } from "zod";
import {
  CloudBrowserUpstreamError,
  type BrowserSessions,
} from "../../src/browser/index.js";
import {
  createCdpClient,
  type CdpSocket,
  type Json,
} from "../../src/browser/cdp-client.js";
const commandSchema = z.object({ id: z.number(), method: z.string() });

/** A provider whose DELETE outcomes and closure confirmations are scripted. */
export function browserProvider(
  script: Readonly<{
    releases?: readonly ("closed" | "closing" | "refused")[];
    confirms?: readonly ("confirmed" | "unconfirmed")[];
    acquireGate?: Promise<void>;
    connectFails?: boolean;
  }> = {},
) {
  const releases = [...(script.releases ?? [])];
  const confirms = [...(script.confirms ?? [])];
  const acquired: string[] = [];
  const releaseCalls: string[] = [];
  const confirmCalls: string[] = [];
  const connections: EventTarget[] = [];
  const sessions: BrowserSessions = {
    create: async () => {
      await script.acquireGate;
      const sessionId = `provider-${String(acquired.length + 1)}`;
      acquired.push(sessionId);
      return sessionId;
    },
    connect: () => {
      if (script.connectFails === true)
        return Promise.reject(
          new CloudBrowserUpstreamError({
            op: "cdp.connect",
            status: 502,
            message: "The browser did not upgrade the CDP connection",
          }),
        );
      const events = new EventTarget();
      connections.push(events);
      const responses = new Map<string, Json>([
        [
          "Target.getTargets",
          { targetInfos: [{ targetId: "page-1", type: "page" }] },
        ],
        ["Target.attachToTarget", { sessionId: "cdp-1" }],
        ["Page.enable", {}],
        ["Accessibility.getFullAXTree", { nodes: [] }],
      ]);
      const socket: CdpSocket = {
        send: (data) => {
          const { id, method } = commandSchema.parse(JSON.parse(data));
          const result = responses.get(method) ?? {};
          queueMicrotask(() => {
            events.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ id, result }),
              }),
            );
          });
        },
        close: () => {
          events.dispatchEvent(new Event("close"));
        },
        addEventListener: (type, listener) => {
          events.addEventListener(type, listener);
        },
      };
      return Promise.resolve(createCdpClient(socket));
    },
    release: (sessionId) => {
      releaseCalls.push(sessionId);
      const outcome = releases.shift() ?? "closed";
      return outcome === "refused"
        ? Promise.reject(
            new CloudBrowserUpstreamError({
              op: "close",
              status: 503,
              message: "The browser provider refused to close the session",
            }),
          )
        : Promise.resolve(outcome);
    },
    confirmClosed: (sessionId) => {
      confirmCalls.push(sessionId);
      return (confirms.shift() ?? "confirmed") === "confirmed"
        ? Promise.resolve()
        : Promise.reject(
            new CloudBrowserUpstreamError({
              op: "close.confirm",
              status: null,
              message:
                "The browser provider did not confirm the session closed",
            }),
          );
    },
  };
  return {
    sessions,
    acquired,
    releaseCalls,
    confirmCalls,
    /** The provider ends every connected browser from its side. */
    dropConnections: () => {
      for (const events of connections)
        events.dispatchEvent(new Event("close"));
    },
  };
}
