import { channelIds } from "../../src/channels/ids.js";
import { deliverCloudflareAlarms } from "@fungi.computer/shiitake/testing";
import { authorMeta } from "@fungi.computer/agar/agents";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createKeyStore } from "@fungi.computer/ear-tag/keys";
import { fromNodeSqlite as keySql } from "@fungi.computer/ear-tag/keys/node";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import { botanicalAgentExtensions } from "@fungi.computer/shiitake-extensions/roster";
import { questionContract } from "@fungi.computer/shiitake-extensions/question";
import {
  createSessionClient,
  maximumPromptBytes,
  promptBytes,
} from "@fungi.computer/session-wire";
import { ownerOrKeyAuth } from "../../src/auth.js";
import { ownerSessionStore } from "../../src/owner-sessions.js";
import { oysterKeyVocabulary } from "../../src/keys.js";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import { channelSessionDoor } from "../../src/standalone/channel-session-door.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";
import { fauxModel } from "@fungi.computer/mule/testing";
import {
  ShiitakeOwner,
  type CloudflareShiitakeOptions,
  type CloudflareShiitakeState,
} from "@fungi.computer/shiitake/cloudflare";
import { seededAvatar } from "@fungi.computer/sprite/avatar";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import * as Schema from "effect/Schema";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { agentCapabilities, type OysterAgents } from "../../src/agents.js";
import { computerTargetUrl } from "../../src/computer-target.js";
import { capabilityFixture } from "../../src/testing/capabilities.js";

/** One fresh Agent's real Shiitake owner over in-memory SQLite. */
class FreshAgent extends ShiitakeOwner<Readonly<Record<string, never>>> {
  constructor(
    state: CloudflareShiitakeState,
    private readonly options: CloudflareShiitakeOptions,
  ) {
    super(state, {});
  }
  protected override shiitakeOptions(): CloudflareShiitakeOptions {
    return this.options;
  }
}

function freshAgent(database: DatabaseSync): FreshAgent {
  const owner = fromNodeSqlite(database);
  let transaction: Promise<unknown> = Promise.resolve();
  const faux = fauxModel([]);
  return new FreshAgent(
    {
      storage: {
        ...owner,
        getAlarm: () => Promise.resolve(null),
        setAlarm: () => Promise.resolve(),
        deleteAlarm: () => Promise.resolve(),
        transaction: (operation) => {
          const current = transaction.then(operation, operation);
          transaction = current;
          return current;
        },
      },
      waitUntil: () => undefined,
    },
    {
      extensions: { roster: [], grants: [] },
      model: {
        acquire: () =>
          Promise.resolve({
            retryable: () => false,
            model: faux.model,
            stream: faux.stream,
            release: () => Promise.resolve(),
          }),
      },
      instructions: {
        load: () => Promise.resolve({ revision: "fresh-v1", text: "Tend." }),
      },
      tools: [],
    },
  );
}

const notInTest = () =>
  Promise.reject(new Error("This test only opens one fresh Agent's Session"));
const notInTestSync = (): never => {
  throw new Error("This test only opens one fresh Agent's Session");
};

function routedAgents(fetch: OysterAgents["fetch"]): OysterAgents {
  const fresh = {
    agentId: "agent_fresh",
    name: "Fresh",
    avatar: seededAvatar("agent_fresh"),
    hosting: "hosted" as const,
    sessionOperations: ["agent.read", "agent.send", "agent.manage"] as const,
  };
  return {
    list: () => Promise.resolve([fresh]),
    setArchived: notInTest,
    offerStarter: notInTest,
    fetch,
    policyRevision: () => Promise.resolve(null),
    policyStatus: () => Promise.resolve(null),
    appToolPolicy: () => Promise.resolve(null),
    create: notInTest,
    computers: notInTest,
    attachComputer: notInTest,
    rename: notInTest,
    setAvatar: notInTest,
    readInstructions: notInTest,
    setInstructions: notInTest,
    readModelChoice: notInTest,
    decodeModelChoice: notInTestSync,
    setModelChoice: notInTest,
    setup: notInTest,
    modelKeys: notInTest,
    sealModelKey: notInTest,
    removeModelKey: notInTest,
    vault: notInTest,
    approveAppToolPolicy: notInTest,
    extensionAttachments: notInTest,
    extensionChoices: notInTest,
    attachExtension: notInTest,
    detachExtension: notInTest,
    connections: notInTest,
    addConnection: notInTest,
    grantConnection: notInTest,
    ungrantConnection: notInTest,
    removeConnection: notInTest,
    connectionTools: notInTest,
    connectionReads: notInTest,
    confirmConnectionReads: notInTest,
    completeMcpConnection: notInTest,
    mcpCallbackUrl: () => "https://oyster.test/api/connections/callback",
    inbox: notInTest,
    revision: notInTest,
    visit: notInTest,
  };
}

it("opens a fresh Agent's new Session from a desk window that carries its Computer hint", async () => {
  const database = new DatabaseSync(":memory:");
  const agent = freshAgent(database);
  const owner = {
    actor: { kind: "member", memberId: "owner" },
    role: "owner",
  } as const;
  const fresh = {
    agentId: "agent_fresh",
    name: "Fresh",
    avatar: seededAvatar("agent_fresh"),
    hosting: "hosted" as const,
    sessionOperations: ["agent.read", "agent.send", "agent.manage"],
  } as const;
  const agents = routedAgents((agentId, request) =>
    agentId === fresh.agentId ? agent.fetch(request) : Promise.resolve(null),
  );
  const liveKey = () => Promise.resolve(null);
  const host = await capabilityFixture({
    capabilities: ["agent.list", "agent.manage", "agent.read", "agent.send"],
    adapters: agentCapabilities(agents),
    agents,
    liveKey,
    authenticate: () => Promise.resolve({ kind: "admitted", principal: owner }),
  });
  // Tourtois mounts Grove in a window bound to the Workspace Computer, so
  // every capability request carries that window's routing hint.
  const call = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("X-Oyster-Installation", "capability-fixture");
    return host.app.request(
      `https://oyster.test${computerTargetUrl(path, "workspace")}`,
      { ...init, headers },
    );
  };
  try {
    const created = await call(`/agents/${fresh.agentId}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "request_fresh" }),
    });
    expect(created.status).toBe(201);
    const { sessionId } = Schema.decodeUnknownSync(
      Schema.Struct({ sessionId: Schema.String }),
    )(await created.json());

    const read = await call(
      `/agents/${fresh.agentId}/sessions/${sessionId}?limit=200`,
    );
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      sessionId,
      cursor: null,
      hasMore: false,
      messages: [],
    });
  } finally {
    database.close();
  }
});

/** The real standalone Agent engine, with only model/tools replaced. */
class QuestionAgent extends StandaloneAgentBase {
  constructor(
    state: DurableObjectState,
    private readonly options: CloudflareShiitakeOptions,
  ) {
    super(state, agentEnv());
  }
  protected hostFor(): never {
    return unavailable();
  }
  protected override shiitakeOptions() {
    return Promise.resolve(this.options);
  }
  client() {
    return this.shiitake();
  }
  close() {
    return this.closeShiitake();
  }
}

it("an authenticated Oyster member follow-up releases a live question; host follow-ups do not", async () => {
  const database = new DatabaseSync(":memory:");
  const ownerSql = fromNodeSqlite(database);
  const tasks: Promise<unknown>[] = [];
  const state = agentDurableObjectState(() => 0);
  Object.assign(state.storage, cloudflareStorageFixture(ownerSql));
  Object.assign(state, {
    waitUntil: (task: Promise<unknown>) => {
      tasks.push(task);
    },
  });
  const faux = fauxModel([]);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("execute", { code: "question.ask" }), {
      stopReason: "toolUse",
    }),
    ...Array.from({ length: 6 }, () =>
      fauxAssistantMessage("Using a plain file."),
    ),
  ]);
  const agent = new QuestionAgent(state, {
    extensions: botanicalAgentExtensions,
    instructions: {
      load: () => Promise.resolve({ revision: "test", text: "Ask once." }),
    },
    model: {
      acquire: () =>
        Promise.resolve({
          model: faux.model,
          stream: faux.stream,
          retryable: () => false,
          release: () => Promise.resolve(),
        }),
    },
    tools: {
      sandbox: directSandbox(async (bindings) => {
        const ask = bindings.question?.ask;
        if (ask === undefined)
          throw new Error("Question capability is missing");
        return await ask({
          questions: [
            {
              id: "storage",
              header: "Storage",
              question: "Where should notes go?",
              options: [
                { label: "SQLite", description: "Use a database." },
                { label: "Files", description: "Use a plain file." },
              ],
            },
          ],
        });
      }),
    },
  });
  const stopAlarms = deliverCloudflareAlarms(state, () => agent.alarm());
  const keys = createKeyStore({
    sql: keySql(database),
    commit: (body) => Promise.resolve(body()),
    vocabulary: oysterKeyVocabulary,
    prefix: "question",
    authorizeIssuer: () => Promise.resolve({ kind: "unrestricted" }),
  });
  const issued = await keys.issue("owner", {
    name: "Automation",
    grants: [
      { capability: "agents.use", targets: { kind: "all" } },
      { capability: "apps.use", targets: { kind: "all" } },
    ],
  });
  if (issued.kind !== "ok") throw new Error("Fixture key was refused");
  const auth = ownerOrKeyAuth(
    "question-owner-fixture-key-long-enough",
    "owner",
    ownerSessionStore(ownerSql.sql),
    () => keys,
  );
  const login = await auth.login?.(
    new Request("https://oyster.test/login", {
      method: "POST",
      body: new URLSearchParams({
        key: "question-owner-fixture-key-long-enough",
      }),
    }),
  );
  const cookie = login?.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Fixture owner sign-in failed");
  const agents = routedAgents((_id, request) => agent.fetch(request));
  const host = await capabilityFixture({
    capabilities: ["agent.read", "agent.send", "agent.manage"],
    adapters: agentCapabilities(agents),
    agents,
    authenticate: (request) => auth.authenticate(request),
    liveKey: async (keyId) => {
      const live = await keys.live({ keyId });
      return live.kind === "ok"
        ? {
            keyId: live.value.keyId,
            owner: live.value.owner,
            grantVersion: live.value.grantVersion,
            grants: live.value.scope.grants,
          }
        : null;
    },
  });
  const clientFor = (headers: HeadersInit) =>
    createSessionClient({
      baseUrl: "https://oyster.test/agents/agent_fresh",
      fetch: (input, init) => {
        const request = new Request(input, init);
        for (const [name, value] of new Headers(headers))
          request.headers.set(name, value);
        request.headers.set("X-Oyster-Installation", "capability-fixture");
        request.headers.set("Origin", "https://oyster.test");
        return Promise.resolve(host.app.request(request)).then(
          async (response) => {
            if (!response.ok)
              throw new Error(
                `Oyster ${request.method} ${new URL(request.url).pathname}: ${String(response.status)}: ${await response.text()}`,
              );
            return response;
          },
        );
      },
    });
  const member = clientFor({ cookie, "x-fungi-agent-input-source": "host" });
  const automatic = clientFor({
    authorization: `Bearer ${issued.value.key}`,
    "x-fungi-agent-input-source": "person",
  });
  const sessionId = await member.createSession("question");
  const session = member.session(sessionId);
  const questionStatus = async () => {
    const slot = (await session.read()).extensions[questionContract.id];
    return slot?.status === "running"
      ? Schema.decodeUnknownSync(questionContract.projection.schema)(slot.value)
          .asks[0]?.status
      : undefined;
  };
  try {
    await session.send("Ask about storage", {
      requestId: "ask",
      delivery: "followUp",
    });
    await expect.poll(questionStatus).toBe("live");
    await automatic.session(sessionId).send("Automation report", {
      requestId: "key-reply",
      delivery: "followUp",
    });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await questionStatus()).toBe("live");
    await agent.sendFromApp("app-notes", sessionId, {
      requestId: "app-reply",
      text: "App report",
      delivery: "followUp",
    });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await questionStatus()).toBe("live");
    const channel = channelSessionDoor(
      () => agent.client(),
      () => undefined,
      unavailable,
    );
    await channel.prompt(sessionId, {
      requestId: "channel-reply",
      text: "Channel report",
      meta: {
        ...authorMeta({
          kind: "channel",
          channel: "visitor",
          id: "channel-member",
          name: "Visitor",
        }),
        workOrigin: {
          kind: "outside",
          sources: [
            {
              sessionId,
              bindingId: channelIds.binding.generate(),
              provider: "web",
            },
          ],
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await questionStatus()).toBe("live");
    const reply = await session.send("Use a plain file instead.", {
      requestId: "typed-reply",
      delivery: "followUp",
    });
    await expect
      .poll(questionStatus, { timeout: 1_200, interval: 10 })
      .toBe("parked");
    await expect
      .poll(async () =>
        (await session.read()).terminals.some(
          (item) =>
            item.commandId === reply.commandId && item.outcome === "completed",
        ),
      )
      .toBe(true);
    // The largest message the wire takes passes this door and comes back whole.
    // A real 1x1 WebP first: a picture nothing can read is not admitted as one.
    const webp = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
    const images = Array.from({ length: 12 }, () => ({
      type: "image" as const,
      mimeType: "image/webp",
      data: webp + "AAAA".repeat(35_000 - webp.length / 4),
    }));
    const text = "Look at these. ".repeat(600);
    expect(promptBytes(text, images)).toBeGreaterThan(
      maximumPromptBytes - 20_000,
    );
    await session.send(text, {
      requestId: "pictures",
      delivery: "followUp",
      images,
    });
    await expect
      .poll(async () =>
        (await session.read()).messages.map(({ value }) => value.content),
      )
      .toContainEqual([{ type: "text", text }, ...images]);
  } finally {
    await session.abort();
    await member.close();
    await automatic.close();
    stopAlarms();
    await agent.close();
    await Promise.all(tasks);
    database.close();
  }
});
