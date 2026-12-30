import * as Schema from "effect/Schema";
import { Hono } from "hono";
import type { SessionHttpEnv } from "@fungi.computer/session-wire/http";
import { FungiMessageMetaSchema } from "@fungi.computer/agar/agents";
import { InputSourceSchema, type InputSource } from "@fungi.computer/shiitake";
import type {
  ColdSessionPage,
  ColdSessionPageRequest,
} from "@fungi.computer/shiitake";
import {
  deliverSessionGrantsToStorage,
  ShiitakeOwner,
  type CloudflareShiitake,
  type CloudflareShiitakeOptions,
  type CloudflareShiitakeState,
  type SessionInboxChanges,
} from "@fungi.computer/shiitake/cloudflare";
import type { StandaloneAgentEnv } from "./agents.js";
import { agentMemory } from "./agent-memory.js";

/**
 * The engine an Oyster Agent's Durable Object composes. The Durable Object
 * keeps Oyster's own Agent state (policy pin, MCP servers, channels); the
 * engine owns Sessions, their wire and their wakes. Shiitake is the only
 * engine today.
 */
export type AgentEngine = Readonly<{
  kind: "shiitake";
  /** Serve one request on the Session wire. */
  fetch: (request: Request) => Promise<Response>;
  /** Reconcile due runtime and host work after a native alarm. */
  alarm: () => Promise<void>;
  /** Persist a wake and run one reconciliation pass now. */
  wake: () => Promise<void>;
  /** The open Session agent, for App sends, channels and fleet operations. */
  agent: () => Promise<CloudflareShiitake>;
  /** Bounded strict-after read of the Agent's changed inbox rows. */
  inboxChanges: (after: number, limit: number) => Promise<SessionInboxChanges>;
  /** Store one Session's tool grants; its next call reads them. */
  deliverGrants: (
    sessionId: string,
    delivery: Parameters<typeof deliverSessionGrantsToStorage>[2],
  ) => void;
  /** Latest inbox clock, without reading Session rows. */
  inboxRevision: () => Promise<number>;
  /** Whether a readable Session is stored under this id. */
  hasStoredSession: (sessionId: string) => Promise<boolean>;
  /** One bounded page of cold Sessions for the store keeper. */
  coldSessions: (request: ColdSessionPageRequest) => Promise<ColdSessionPage>;
  /** Close owned resources before storage erasure; a cold engine has none. */
  close: () => Promise<void>;
}>;

/** Shiitake as an Agent engine, accepting input provenance from Oyster’s admitted HTTP door. */
export function shiitakeEngine(
  ctx: CloudflareShiitakeState,
  env: StandaloneAgentEnv,
  options: () => CloudflareShiitakeOptions | Promise<CloudflareShiitakeOptions>,
): AgentEngine {
  const owner = new (class extends ShiitakeOwner<StandaloneAgentEnv> {
    private memberApp: Hono<SessionHttpEnv> | undefined;
    protected override shiitakeApp(): Hono<SessionHttpEnv> {
      return (this.memberApp ??= new Hono<SessionHttpEnv>()
        .use(async (context, next) => {
          const value = context.req.header("x-fungi-agent-member-meta");
          if (value !== undefined) {
            let raw: unknown;
            try {
              raw = JSON.parse(value);
            } catch {
              return context.json({ error: "invalid_member" }, 400);
            }
            const meta = FungiMessageMetaSchema.safeParse(raw);
            if (!meta.success || meta.data.author?.kind !== "member")
              return context.json({ error: "invalid_member" }, 400);
            context.set("shiitakeMeta", meta.data);
          }
          await next();
          return undefined;
        })
        .route("/", super.shiitakeApp()));
    }
    protected override inputSourceForRequest(request: Request): InputSource {
      const source = Schema.decodeUnknownResult(InputSourceSchema)(
        request.headers.get("x-fungi-agent-input-source"),
      );
      return source._tag === "Success" ? source.success : "host";
    }
    protected override async shiitakeOptions() {
      return { ...(await options()), memory: agentMemory(env) };
    }
  })(ctx, env);
  return {
    kind: "shiitake",
    fetch: (request) => owner.fetch(request),
    alarm: () => owner.alarm(),
    wake: () => owner.wakeRuntime(),
    agent: () => owner.shiitake(),
    inboxChanges: (after, limit) => owner.readInboxChanges(after, limit),
    deliverGrants: (sessionId, delivery) => {
      deliverSessionGrantsToStorage(ctx.storage, sessionId, delivery);
    },
    inboxRevision: async () => {
      await owner.shiitake();
      return owner.readInboxRevision();
    },
    hasStoredSession: (sessionId) => owner.hasStoredSession(sessionId),
    coldSessions: (request) => owner.readColdSessions(request),
    close: () => owner.closeShiitake(),
  };
}
