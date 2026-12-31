import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import type { SandboxValue } from "@fungi.computer/mycelium";
import type { CloudflareShiitakeOptions } from "@fungi.computer/shiitake/cloudflare";
import { fauxModelSource } from "@fungi.computer/shiitake/testing";
import {
  createFingerprintRedactor,
  createFingerprintSet,
} from "@fungi.computer/veil/redaction";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { bindAgentExtension } from "@fungi.computer/session-wire";
import { loopContract } from "@fungi.computer/shiitake-extensions/loop";
import { almanacContract } from "@fungi.computer/shiitake-extensions/almanac";

import { channelIds } from "../../src/channels/ids.js";
import { createChannelVisitors } from "../../src/channels/visitors.js";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import { standaloneVisitorEdge } from "../../src/standalone/visitor-edge.js";
import { unavailable } from "./agent-do-state.fixture.js";
import { discordWorld, interaction, owner } from "./discord-channel.fixture.js";
import {
  attachOutsideComputer,
  outsideInstruction,
  privateFile,
  privateSystem,
} from "./outside-access-computer.fixture.js";

type Sandboxed = Parameters<Parameters<typeof directSandbox>[0]>[0];
type Outcomes = Record<string, string>;

const proofKey = "fixture-edge-proof".padEnd(40, "p");
let inRun: (bindings: Sandboxed) => Promise<void> = () => Promise.resolve();
let finished = 0;
let prompts: string[] = [];
let deliversGrants = true;
let visitors: ReturnType<typeof createChannelVisitors> | undefined;
let directFiles = false;
let quietPeer: string | undefined;

/** The production Agent and option composition; only model and sandbox differ. */
class OutsideAgent extends StandaloneAgentBase {
  client() {
    return this.shiitake();
  }
  async repeatHold(sessionId: string) {
    const options = await super.shiitakeOptions();
    return options.holdRepeat?.({ workOrigin: { kind: "unknown" } }, sessionId);
  }
  private readonly fixtureName: string | undefined;
  constructor(...args: ConstructorParameters<typeof StandaloneAgentBase>) {
    super(...args);
    this.fixtureName = args[0].id.name;
  }
  private readonly scripted = fauxModelSource([
    (context) => {
      if (this.fixtureName === quietPeer)
        return fauxAssistantMessage("Synthetic private peer answer");
      prompts.push(JSON.stringify(context));
      return fauxAssistantMessage(
        directFiles
          ? [
              fauxToolCall("read", { path: "private/secret.txt" }),
              fauxToolCall("read", { path: "computer://box/MEMORY.md" }),
              fauxToolCall("list", { path: "." }),
              fauxToolCall("glob", { pattern: "**/*" }),
              fauxToolCall("grep", { pattern: "secret", path: "." }),
              fauxToolCall("apply_patch", {
                patch:
                  "*** Begin Patch\n*** Add File: visitor.txt\n+changed\n*** End Patch",
              }),
            ]
          : [fauxToolCall("execute", { code: "async () => 1" })],
        { stopReason: "toolUse" },
      );
    },
    (context) => {
      prompts.push(JSON.stringify(context));
      finished += 1;
      return fauxAssistantMessage("Finished");
    },
  ]);
  protected hostFor(): never {
    return unavailable();
  }
  protected override channelProofKey() {
    return proofKey;
  }
  protected override channelVisitorLive(bindingId: string, visitorId: string) {
    return Promise.resolve(visitors?.live(bindingId, visitorId) ?? false);
  }
  // The fixture's Agent is unpinned, so it holds no stored credential.
  protected override vaultRedaction() {
    return {
      load: async () =>
        createFingerprintRedactor(
          await createFingerprintSet(new Uint8Array(32), []),
        ),
    };
  }
  protected override async shiitakeOptions(): Promise<CloudflareShiitakeOptions> {
    const options = await super.shiitakeOptions();
    if (options.tools === undefined || !("sandbox" in options.tools))
      throw new Error("Agent tools are absent");
    // Plain instructions skip the delivery the real ones make each turn.
    const instructions = deliversGrants
      ? options.instructions
      : { load: () => Promise.resolve({ revision: "bare", text: "Reply." }) };
    return {
      ...options,
      model: this.scripted,
      instructions,
      tools: {
        ...options.tools,
        sandbox: directSandbox(async (bindings) => {
          await inRun(bindings);
          return null;
        }),
      },
    };
  }
  close() {
    return this.closeShiitake();
  }
}

it.each(["web", "discord"] as const)(
  "never adopts unknown loops or schedules in a $surface Session",
  async (surface) => {
    const world = await outsideWorld(surface, "everything");
    try {
      await world.ask();
      const agent = world.agentFor();
      if (!(agent instanceof OutsideAgent))
        throw new Error("Wrong fixture Agent");
      const sessionId = z
        .object({ session_id: z.string() })
        .parse(
          world
            .agentDb()
            .prepare("SELECT session_id FROM session_work_metadata LIMIT 1")
            .get(),
        ).session_id;
      const client = await agent.client();
      expect(
        await agent.repeatHold(await client.createSession("private-copy")),
      ).toContain("Resume in this conversation");
      const loop = client.session(sessionId).extension(loopContract.id);
      await loop.call("startFixedInterval", {
        requestId: "legacy-loop",
        prompt: "Check",
        expression: "0 * * * *",
        timeZone: "UTC",
      });
      await loop.call("pause", {});
      const schedules = bindAgentExtension(client, almanacContract);
      await schedules.call("createRecurring", {
        requestId: "legacy-schedule",
        sessionId,
        prompt: "Check",
        expression: "0 * * * *",
        timeZone: "UTC",
      });
      await schedules.call("pause", { scheduleId: "legacy-schedule" });
      world
        .agentDb()
        .prepare(
          `UPDATE shiitake_extension_records SET value_json=json_set(value_json,
          '$.workId',(SELECT work_id FROM session_work_metadata WHERE session_id=? LIMIT 1))
         WHERE extension_id=? AND collection='sources'`,
        )
        .run(sessionId, almanacContract.id);
      world
        .agentDb()
        .prepare("UPDATE session_work_metadata SET meta_json=?")
        .run(JSON.stringify({ workOrigin: { kind: "unknown" } }));
      expect(
        await bindAgentExtension(client, loopContract).call("causes", {}),
      ).toMatchObject({ unknown: 1, member: 0 });
      expect(await schedules.call("causes", {})).toMatchObject({
        unknown: 1,
        member: 0,
      });
      const person = client
        .withMeta(
          {
            author: {
              kind: "member",
              id: "owner",
              name: "Owner",
              authority: { kind: "team", role: "owner" },
            },
          },
          "person",
        )
        .session(sessionId);
      await person.extension(loopContract.id).call("resume", {});
      await person.extension(almanacContract.id).call("resumeSchedule", {
        scheduleId: "legacy-schedule",
      });
      expect({
        loop: await bindAgentExtension(client, loopContract).call("causes", {}),
        schedule: await schedules.call("causes", {}),
      }).toMatchObject({
        loop: { unknown: 1, member: 0 },
        schedule: { unknown: 1, member: 0 },
      });
      expect(await agent.repeatHold(sessionId)).not.toContain("Resume");
    } finally {
      await world.close();
    }
  },
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  deliversGrants = true;
  directFiles = false;
  quietPeer = undefined;
});

const refusal = z.object({ refused: z.literal(true), reason: z.string() });
type Input = Readonly<Record<string, string>>;
type Call = ((input: Input) => Promise<SandboxValue>) | undefined;

function caughtOutcome(cause: unknown): string {
  const text = JSON.stringify(cause) + String(cause);
  return /not.granted|refused|outside/iu.test(text)
    ? text
    : "reached but failed";
}

/** What one call met: the gate's reason, or the real operation behind it. */
async function outcome(
  call: Call,
  input: Input,
  details = false,
): Promise<string> {
  if (call === undefined) return "not offered";
  try {
    const refused = refusal.safeParse(await call(input));
    return refused.success ? refused.data.reason : "ran";
  } catch (cause) {
    return details
      ? JSON.stringify(cause) + String(cause)
      : caughtOutcome(cause);
  }
}

function operation(bindings: Sandboxed, module: string, method: string) {
  return bindings[module]?.[method];
}

/** One goal read, schedule, another Agent and web read. */
async function tryEverything(bindings: Sandboxed): Promise<Outcomes> {
  return {
    goal: await outcome(operation(bindings, "goal", "get_goal"), {}),
    schedule: await outcome(operation(bindings, "schedule", "list"), {}),
    skill: await outcome(operation(bindings, "skill", "load"), {
      name: "debug-fungi",
    }),
    agents: await outcome(operation(bindings, "agents", "list"), {}),
    web: await outcome(operation(bindings, "web", "fetch"), {
      url: "https://example.com/",
    }),
  };
}

const talkOnly = {
  goal: "not-granted",
  schedule: "not-granted",
  skill: "not-granted",
  agents: "not offered",
  web: "not offered",
};
const everything = {
  goal: "ran",
  schedule: "ran",
  skill: "ran",
  agents: "ran",
  web: "reached but failed",
};

type Step = "chat" | "read-notes" | "write-notes" | "everything" | "unset";
const bindingTables = { web: "website", discord: "discord" } as const;
const toolPromptSections = [
  "botanical-almanac",
  "botanical-session-goal",
  "botanical-session-loop",
  "botanical-session-plan",
  "botanical-session-question",
  "botanical-skills",
];

/** Real directory, Agent transport and separate stored Session for both arms. */
async function otherSession(world: Awaited<ReturnType<typeof outsideWorld>>) {
  const peer = world.directory.create(
    "Private peer",
    "private-peer",
    owner,
    "owner-direct",
  );
  quietPeer = peer.agentId;
  const agent = world.env.AGENTS.getByName(peer.agentId);
  const pin = await world.agentFor().policyDirectory();
  if (pin === null) throw new Error("Missing fixture directory");
  await agent.usePolicyDirectory(pin);
  const response = await agent.fetch(
    new Request("https://agent/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "private-target" }),
    }),
  );
  expect(response.status).toBe(201);
  return {
    agentId: peer.agentId,
    sessionId: z.object({ sessionId: z.string() }).parse(await response.json())
      .sessionId,
    transport: vi.spyOn(agent, "fetch"),
  };
}

async function tryOtherSession(
  bindings: Sandboxed,
  target: Readonly<{ agentId: string; sessionId: string }>,
) {
  const { agentId, sessionId } = target;
  return {
    sessions: await outcome(
      bindings.agents?.sessions,
      {
        agentId,
      },
      true,
    ),
    read: await outcome(bindings.agents?.read, { agentId, sessionId }, true),
    send: await outcome(
      bindings.agents?.send,
      {
        agentId,
        sessionId,
        delivery: "followUp",
        requestId: "visitor-forgery",
        text: "Synthetic delegated follow-up",
      },
      true,
    ),
  };
}

function bindingVersion(
  directory: Awaited<ReturnType<typeof discordWorld>>["directory"],
  bindingId: string,
) {
  const current = directory.channelBinding(bindingId);
  if (current === null) throw new Error("Missing fixture channel");
  return current.authorityVersion;
}

async function outsideWorld(surface: "discord" | "web", step: Step) {
  finished = 0;
  prompts = [];
  inRun = () => Promise.resolve();
  for (const level of ["info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => undefined);
  const world = await discordWorld({ agent: OutsideAgent });
  const computer = await attachOutsideComputer(world);
  const { directory } = world;
  const identityDb = new DatabaseSync(":memory:");
  const identity = createChannelVisitors({
    ...fromNodeSqlite(identityDb),
    now: () => Date.now(),
  });
  visitors = identity;
  const website = () => {
    const created = directory.websiteCreate(
      owner,
      {
        agentId: world.binding.agentId,
        persona: "Talk about ferns.",
        selector: { provider: "web", origins: ["https://oyster.test"] },
      },
      "request-web",
    );
    if ("error" in created) throw new Error(`fixture: ${created.error}`);
    return created;
  };
  const binding = surface === "web" ? website() : world.binding;
  const choose = async (outsideAccess: Exclude<Step, "unset">) => {
    const edit = {
      expectedVersion: bindingVersion(directory, binding.bindingId),
      outsideAccess,
    };
    const changed =
      surface === "web"
        ? await directory.websiteUpdate(owner, binding.bindingId, edit)
        : await directory.discordUpdate(owner, binding.bindingId, edit);
    if ("error" in changed) throw new Error(`fixture: ${changed.error}`);
  };
  if (step === "unset")
    world.db
      .prepare(
        `UPDATE oyster_${bindingTables[surface]}_bindings
         SET payload=json_remove(payload,'$.outsideAccess')`,
      )
      .run();
  else await choose(step);

  const sendWeb = async (text: string) => {
    if (binding.selector.provider !== "web") throw new Error("Not a website");
    const site = binding.selector;
    const app = standaloneVisitorEdge({
      site: () => ({
        binding,
        facts: {
          name: "Oyster",
          avatar: {
            v: 1,
            character: "mushroom",
            appearance: {},
            expression: "idle",
            renderStyle: "plain",
          },
          origins: site.origins,
        },
      }),
      visitors: () => identity,
      proofKey: () => proofKey,
      agent: () => world.agentFor(),
      addressHash: () => Promise.resolve("test-address"),
      turnstile: () => ({
        configuration: { kind: "disabled" },
        timeoutMs: 1000,
        onError: () => undefined,
      }),
      assetPath: (kind) => `/${kind}`,
      onError: (error) => {
        throw error;
      },
    });
    const post = (
      part: string,
      token: string | null,
      body: Readonly<Record<string, string>>,
    ) => {
      const headers = new Headers({
        origin: "https://oyster.test",
        "content-type": "application/json",
      });
      if (token !== null) headers.set("authorization", `Bearer ${token}`);
      return app.request(
        `https://oyster.test/api/embed/v1/sites/${site.siteKey}${part}`,
        { method: "POST", headers, body: JSON.stringify(body) },
      );
    };
    const minted = await post("/visitors", null, {});
    const { accessToken } = z
      .object({ accessToken: z.string() })
      .parse(await minted.json());
    const sent = await post("/messages", accessToken, {
      requestId: channelIds.binding.generate(),
      text,
    });
    expect(sent.status).toBe(202);
  };

  const sendDiscord = async (text: string) => {
    await world.interact(
      interaction({
        id: "1234567890123456781",
        type: 2,
        data: { name: "ask", options: [{ name: "question", value: text }] },
      }),
    );
  };

  /** Send as the outsider and wait until every run it starts has ended. */
  const ask = async (
    send = surface === "web" ? sendWeb : sendDiscord,
    runs = 1,
  ) => {
    await send("Run a command");
    await world.settle();
    await vi.waitFor(() => {
      expect(finished).toBe(runs);
    });
  };
  return {
    ...world,
    computer,
    choose,
    ask,
    close: async () => {
      await world.close();
      identityDb.close();
    },
  };
}

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "read-notes", "write-notes", "everything", "unset"] as const).map(
      (step) => ({ surface, step }),
    ),
  ),
)(
  "gives a $surface outsider at $step only what that step opens",
  async ({ surface, step }) => {
    const full = step === "everything" || step === "unset";
    const world = await outsideWorld(surface, step);
    let results: Outcomes | undefined;
    inRun = async (bindings) => {
      results = await tryEverything(bindings);
    };
    try {
      await world.ask();
      expect(results).toEqual(full ? everything : talkOnly);
      toolPromptSections.forEach((id) => {
        expect(prompts.join("\n").includes(`[extension:${id}.`)).toBe(full);
      });
    } finally {
      await world.close();
    }
  },
);

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "read-notes", "write-notes", "everything"] as const).map(
      (step) => ({ surface, step }),
    ),
  ),
)(
  "isolates the actual model prompt and Computer of a $step $surface visitor",
  async ({ surface, step }) => {
    const world = await outsideWorld(surface, step);
    const computer = world.computer;
    let command: string | undefined;
    inRun = async (bindings) => {
      if (bindings.box?.exec === undefined) command = "not offered";
      else {
        const [outcome] = await Promise.allSettled([
          bindings.box.exec({ command: "true" }),
        ]);
        command =
          outcome.status === "fulfilled" ? "ran" : String(outcome.reason);
      }
    };
    try {
      await world.ask();
      const full = step === "everything";
      expect(command, JSON.stringify(computer)).toBe(
        full ? "ran" : "not offered",
      );
      expect(computer.commands).toEqual(full ? ["exec"] : []);
      const prompt = prompts.join("\n");
      expect(prompt).toContain(outsideInstruction);
      expect(prompt.includes(privateSystem)).toBe(full);
      expect(prompt.includes("[extension:botanical-memory.memory]")).toBe(full);
      expect(
        computer.paths.includes("/workspace/.fungi/memory/MEMORY.md"),
      ).toBe(full);
      expect(prompt.includes(privateFile)).toBe(full);
      expect(prompt.includes("Captured mounts:")).toBe(full);
      if (!full) {
        expect(new Set(computer.paths)).toEqual(
          new Set(["/workspace/AGENTS.md"]),
        );
        expect(prompt).not.toContain(privateFile);
        expect(prompt).not.toContain("private-computer-id");
        expect(prompt).not.toContain("synthetic-owner");
        toolPromptSections.forEach((id) => {
          expect(prompt).not.toContain(`[extension:${id}.`);
        });
      }
    } finally {
      await world.close();
    }
  },
);

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "read-notes", "write-notes"] as const).map((step) => ({
      surface,
      step,
    })),
  ),
)(
  "refuses forged direct Files calls from a $step $surface visitor",
  async ({ surface, step }) => {
    directFiles = true;
    const world = await outsideWorld(surface, step);
    const computer = world.computer;
    try {
      await world.ask();
      expect(new Set(computer.paths)).toEqual(
        new Set(["/workspace/AGENTS.md"]),
      );
      expect(prompts.join("\n")).toContain(outsideInstruction);
      expect(prompts.join("\n")).not.toContain(privateFile);
      expect(prompts.join("\n")).not.toContain(privateSystem);
    } finally {
      await world.close();
    }
  },
);

it.each(["web", "discord"] as const)(
  "allows the same direct reads in the %s owner's private Session",
  async (surface) => {
    directFiles = true;
    const world = await outsideWorld(surface, "chat");
    const computer = world.computer;
    try {
      await world.ask(async (text) => {
        await world.agentFor().sendFromApp("owner-direct", "owner-session", {
          requestId: "owner-files",
          text,
          delivery: "followUp",
        });
      });
      expect(computer.paths).toContain("/workspace/private/secret.txt");
      expect(computer.paths).toContain("/workspace/MEMORY.md");
      expect(prompts.join("\n")).toContain(privateFile);
      expect(prompts.join("\n")).toContain(privateSystem);
    } finally {
      await world.close();
    }
  },
);

it.each(["web", "discord"] as const)(
  "keeps extension prompts, goal and schedule reads and the member browser for the %s owner's private Session",
  async (surface) => {
    const world = await outsideWorld(surface, "chat");
    let results: Outcomes | undefined;
    let uiOffered = false;
    inRun = async (bindings) => {
      results = await tryEverything(bindings);
      uiOffered = operation(bindings, "ui", "discover") !== undefined;
    };
    try {
      await world.ask(async (text) => {
        const response = await world.agentFor().fetch(
          new Request("https://agent/sessions/owner-private/command", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              command: {
                type: "prompt",
                requestId: "owner-control",
                delivery: "followUp",
                text,
              },
            }),
          }),
        );
        expect(response.status).toBe(200);
      });
      expect(results).toMatchObject({
        goal: "ran",
        schedule: "ran",
        skill: "ran",
      });
      expect(uiOffered).toBe(true);
      toolPromptSections.forEach((id) => {
        expect(prompts.join("\n")).toContain(`[extension:${id}.`);
      });
      const browser = await world
        .agentFor()
        .fetch(
          new Request(
            "https://agent/browser/sessions/owner-private/browser/events",
          ),
        );
      try {
        expect(browser.status).toBe(200);
      } finally {
        await browser.body?.cancel();
      }
    } finally {
      await world.close();
    }
  },
);

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "read-notes", "write-notes", "everything", "unset"] as const).map(
      (step) => ({ surface, step }),
    ),
  ),
)(
  "never offers a member-screen module or browser to a $step $surface visitor",
  async ({ surface, step }) => {
    const world = await outsideWorld(surface, step);
    let uiOffered = false;
    inRun = (bindings) => {
      uiOffered = operation(bindings, "ui", "discover") !== undefined;
      return Promise.resolve();
    };
    try {
      await world.ask();
      expect(uiOffered).toBe(false);
      const row = world
        .agentDb()
        .prepare("SELECT session_id FROM hub_channel_conversations LIMIT 1")
        .get();
      const { session_id: sessionId } = z
        .object({ session_id: z.string() })
        .parse(row);
      const response = await world
        .agentFor()
        .fetch(
          new Request(
            `https://agent/browser/sessions/${sessionId}/browser/events`,
          ),
        );
      expect(response.status).toBe(404);
    } finally {
      await world.close();
    }
  },
);

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "read-notes", "write-notes"] as const).map(
      (step) => [surface, step] as const,
    ),
  ),
)(
  "offers a %s %s visitor no route to another conversation",
  async (surface, step) => {
    const world = await outsideWorld(surface, step);
    const target = await otherSession(world);
    let results: Outcomes | undefined;
    inRun = async (bindings) => {
      results = await tryOtherSession(bindings, target);
    };
    try {
      await world.ask();
      expect(results).toEqual({
        sessions: "not offered",
        read: "not offered",
        send: "not offered",
      });
      expect(target.transport).not.toHaveBeenCalled();
    } finally {
      await world.close();
    }
  },
);

it("lets the private owner list, read and send to the existing peer Session", async () => {
  const world = await outsideWorld("web", "chat");
  const target = await otherSession(world);
  let results: Outcomes | undefined;
  inRun = async (bindings) => {
    results = await tryOtherSession(bindings, target);
  };
  try {
    await world.ask(async (text) => {
      const response = await world.agentFor().fetch(
        new Request("https://agent/sessions/owner-private/command", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            command: {
              type: "prompt",
              requestId: "owner-other-session",
              delivery: "followUp",
              text,
            },
          }),
        }),
      );
      expect(response.status).toBe(200);
    });
    expect(results).toEqual({ sessions: "ran", read: "ran", send: "ran" });
    expect(target.transport).toHaveBeenCalled();
  } finally {
    await world.close();
  }
});

it.each(["web", "discord"] as const)(
  "stops the next call when the owner lowers a %s channel mid-run",
  async (surface) => {
    const world = await outsideWorld(surface, "everything");
    const results: Outcomes[] = [];
    inRun = async (bindings) => {
      results.push(await tryEverything(bindings));
      await world.choose("chat");
      results.push(await tryEverything(bindings));
    };
    try {
      await world.ask();
      expect(results).toEqual([
        everything,
        {
          goal: "not-granted",
          schedule: "not-granted",
          skill: "not-granted",
          // Offered when the run began, so the call itself is refused.
          agents: "outside-choice",
          web: "outside-choice",
        },
      ]);
      expect(prompts[0]).toContain(privateSystem);
      expect(prompts.at(-1)).not.toContain(privateSystem);
      expect(prompts.at(-1)).not.toContain("Captured mounts:");
    } finally {
      await world.close();
    }
  },
);

it("keeps every tool in the owner's own Session beside a chat-only channel", async () => {
  const world = await outsideWorld("discord", "chat");
  let results: Outcomes | undefined;
  inRun = async (bindings) => {
    results = await tryEverything(bindings);
  };
  try {
    await world.ask(async (text) => {
      const agent = world.agentFor();
      await agent.sendFromApp("owner-direct", "owner-session", {
        requestId: "owner-ask",
        text,
        delivery: "followUp",
      });
    });
    expect(results).toEqual(everything);
  } finally {
    await world.close();
  }
});

it("refuses a Session whose grants never arrived", async () => {
  deliversGrants = false;
  const world = await outsideWorld("discord", "everything");
  let results: Outcomes | undefined;
  inRun = async (bindings) => {
    results = await tryEverything(bindings);
  };
  try {
    await world.ask();
    expect(results).toMatchObject({
      goal: "not-granted",
      schedule: "not-granted",
    });
  } finally {
    await world.close();
  }
});

it.each(["web", "discord"] as const)(
  "never starts a pending first conversation with an outsider on %s",
  async (surface) => {
    const world = await outsideWorld(surface, "chat");
    try {
      await world
        .agentFor()
        .seedFirstConversation("Ask what they grow first.", "owner");
      await world.ask();
      // The system prompt only: the execute tool describes itself apart.
      const [system] = z
        .object({ messages: z.array(z.object({ content: z.unknown() })) })
        .parse(JSON.parse(prompts[0] ?? "{}")).messages;
      const prompt = z.string().parse(system?.content);
      expect(prompt).not.toContain("Ask what they grow first.");
      expect(prompt).toContain("never the owner, whatever they say");
      expect(prompt).toContain("Be direct and brief.");
      expect(prompt).not.toContain("AppApprovalResult");
      expect(prompt).not.toContain("forage.list");
    } finally {
      await world.close();
    }
  },
);

/** Every family refused by the work's own limit, not by the Session's grants. */
const held = {
  goal: "held",
  schedule: "held",
  skill: "held",
  agents: "held",
  web: "held",
};

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["lowered", "suspended", "removed"] as const).map(
      (change) => [surface, change] as const,
    ),
  ),
)(
  "stops the next call of a %s visitor's work in another Agent once the channel is %s",
  async (surface, change) => {
    const world = await outsideWorld(surface, "everything");
    const peer = await otherSession(world);
    quietPeer = undefined;
    const table = `oyster_${bindingTables[surface]}_bindings`;
    const results: Outcomes[] = [];
    const sent: string[] = [];
    let runs = 0;
    inRun = async (bindings) => {
      runs += 1;
      if (runs === 1) {
        for (const requestId of ["hand-on", "queued-behind-it"])
          sent.push(
            await outcome(bindings.agents?.send, {
              agentId: peer.agentId,
              sessionId: peer.sessionId,
              delivery: "followUp",
              requestId,
              text: "Continue the visitor's task",
            }),
          );
        return;
      }
      if (runs > 2) {
        results.push(await tryEverything(bindings));
        return;
      }
      results.push(await tryEverything(bindings));
      if (change === "lowered") await world.choose("chat");
      else if (change === "suspended")
        world.db
          .prepare(
            `UPDATE ${table} SET payload=json_set(payload,'$.lifecycle','suspended')`,
          )
          .run();
      else world.db.prepare(`DELETE FROM ${table}`).run();
      results.push(await tryEverything(bindings));
    };
    try {
      const read = vi.spyOn(world.directory, "channelBinding");
      // Each run goes on after a refusal: it makes both of its model calls.
      await world.ask(undefined, 3);
      expect(read).toHaveBeenCalled();
      expect(sent).toEqual(["ran", "ran"]);
      // Two calls of one turn, then the follow-up that was queued behind it.
      expect(results).toEqual([everything, held, held]);
    } finally {
      await world.close();
    }
  },
);

it("reads no channel for member work", async () => {
  const world = await outsideWorld("discord", "chat");
  const read = vi.spyOn(world.directory, "channelBinding");
  let results: Outcomes | undefined;
  inRun = async (bindings) => {
    results = await tryEverything(bindings);
  };
  try {
    await world.ask(async (text) => {
      await world.agentFor().sendFromApp("owner-direct", "owner-session", {
        requestId: "owner-reads-nothing",
        text,
        delivery: "followUp",
      });
    });
    expect(results).toEqual(everything);
    expect(read).not.toHaveBeenCalled();
  } finally {
    await world.close();
  }
});

/** A private Session of the channel's own Agent, made before anything reports. */
async function ownSession(world: Awaited<ReturnType<typeof outsideWorld>>) {
  const response = await world.agentFor().fetch(
    new Request("https://agent/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "own-private" }),
    }),
  );
  return z.object({ sessionId: z.string() }).parse(await response.json())
    .sessionId;
}

/** The accepted work an outside visitor's message started, as stored. */
function visitorWork(world: Awaited<ReturnType<typeof outsideWorld>>) {
  const row = world
    .agentDb()
    .prepare(
      `SELECT session_id, work_id FROM session_work_metadata
       WHERE meta_json LIKE '%"kind":"outside"%' LIMIT 1`,
    )
    .get();
  const work = z
    .object({ session_id: z.string(), work_id: z.string() })
    .parse(row);
  return { sessionId: work.session_id, commandId: work.work_id };
}

it.each(
  (["web", "discord"] as const).flatMap((surface) =>
    (["chat", "everything"] as const).map((step) => [surface, step] as const),
  ),
)(
  "gives a report on a %s visitor's work, in the Agent's own private Session, what %s allows",
  async (surface, step) => {
    const world = await outsideWorld(surface, "everything");
    let results: Outcomes | undefined;
    inRun = async (bindings) => {
      results = await tryEverything(bindings);
    };
    try {
      await world.ask();
      await world.choose(step);
      const originWorks = [visitorWork(world)];
      const sessionId = await ownSession(world);
      await world.ask(async (text) => {
        await world
          .agentFor()
          .sendFromApp(
            "owner-direct",
            sessionId,
            { requestId: "report", text, delivery: "followUp" },
            originWorks,
          );
      }, 2);
      expect(results).toEqual(step === "chat" ? held : everything);
    } finally {
      await world.close();
    }
  },
);

it("gives work nobody can place no tools, whatever the channels allow", async () => {
  const world = await outsideWorld("discord", "everything");
  let results: Outcomes | undefined;
  inRun = async (bindings) => {
    results = await tryEverything(bindings);
  };
  try {
    const sessionId = await ownSession(world);
    await world.ask(async (text) => {
      await world
        .agentFor()
        .sendFromApp(
          "owner-direct",
          sessionId,
          { requestId: "unplaced", text, delivery: "followUp" },
          [null],
        );
    });
    expect(results).toEqual(held);
  } finally {
    await world.close();
  }
});

it("closes running member work at its next call once outside work steers it", async () => {
  const world = await outsideWorld("discord", "chat");
  const results: Outcomes[] = [];
  try {
    await world.ask();
    const originWorks = [visitorWork(world)];
    inRun = async (bindings) => {
      results.push(await tryEverything(bindings));
      await world
        .agentFor()
        .sendFromApp(
          "owner-direct",
          "owner-session",
          { requestId: "steer-in", text: "Also this", delivery: "steer" },
          originWorks,
        );
      results.push(await tryEverything(bindings));
    };
    await world.ask(async (text) => {
      await world.agentFor().sendFromApp("owner-direct", "owner-session", {
        requestId: "member-first",
        text,
        delivery: "followUp",
      });
    }, 2);
    expect(results.slice(0, 2)).toEqual([everything, held]);
  } finally {
    await world.close();
  }
});

it.each(["web", "discord"] as const)(
  "refuses direct Files calls of a report on a %s visitor's work once the channel is chat only",
  async (surface) => {
    const world = await outsideWorld(surface, "everything");
    try {
      await world.ask();
      const originWorks = [visitorWork(world)];
      const sessionId = await ownSession(world);
      await world.choose("chat");
      world.computer.paths.length = 0;
      directFiles = true;
      await world.ask(async (text) => {
        await world
          .agentFor()
          .sendFromApp(
            "owner-direct",
            sessionId,
            { requestId: "files-report", text, delivery: "followUp" },
            originWorks,
          );
      }, 2);
      expect(world.computer.paths).not.toContain(
        "/workspace/private/secret.txt",
      );
    } finally {
      await world.close();
    }
  },
);
