import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import * as Schema from "effect/Schema";
import { afterEach, expect, it, vi } from "vitest";
import { starterAgent, starterRequesterGone } from "../../src/starter-agent.js";
import { tenantIdSchema } from "../../src/tenant.js";
import {
  AgentDirectory,
  standaloneAgents,
} from "../../src/standalone/agents.js";
import { agentDurableObjectState, agentEnv } from "./agent-do-state.fixture.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";

/** The starter laws on the real standalone Agent directory over SQLite. */
const owner = {
  actor: { kind: "member", memberId: "owner" },
  role: "owner",
} as const;
const stranger = {
  actor: { kind: "member", memberId: "guest" },
  role: "member",
} as const;

const databases: DatabaseSync[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
});

/**
 * What the host offers as the starter's Home. `home` is its configured
 * Computer, which the fleet admits; `refused` is one the fleet will not
 * resolve; `none` is a host with no configured Computer at all; `throws` is
 * a fleet that fails the attach outright.
 */
type Runtime = "home" | "refused" | "none" | "throws";

/** The owner's Home AGENTS.md as the Agent reports it; `null` content is an absent file. */
function standalone(
  options: {
    runtime?: Runtime;
    content?: string | null;
    /** The first create reserves the Agent, then never answers. */
    cutFirstCreate?: boolean;
  } = {},
) {
  let cut = options.cutFirstCreate === true;
  /** Who owns the Oyster now, as its tenancy reads it. */
  const current = { ownerId: "owner" };
  const runtime = options.runtime ?? "home";
  const home = { content: options.content ?? null };
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  const env = agentEnv();
  Object.defineProperty(env, "OYSTER_ORIGIN", { value: "https://oyster.test" });
  Object.defineProperty(env, "OYSTER_OWNER_NAME", { value: "owner" });
  Object.defineProperty(env, "OYSTER_COMPUTER_ID", {
    value: runtime === "none" ? "" : "agent-fixture",
  });
  Object.defineProperty(env, "TENANCY", {
    value: {
      memberById: (_tenantId: string, memberId: string) =>
        Promise.resolve(
          memberId === current.ownerId
            ? { actor: { kind: "member", memberId }, role: "owner" }
            : null,
        ),
    },
  });
  Object.defineProperty(env, "REGISTRY", {
    value: {
      getByName: () => ({
        computerFleet: (
          _memberId: string,
          request: { operation: string; computerId: string },
        ) =>
          runtime === "throws"
            ? Promise.reject(new Error("fleet unavailable"))
            : Promise.resolve(
                request.operation === "resolve" && runtime !== "home"
                  ? null
                  : { computerId: request.computerId, name: "Home" },
              ),
      }),
    },
  });
  const state = agentDurableObjectState(() => 0);
  Object.defineProperties(state, {
    // The directory only answers to the name the Team's directory has.
    id: { value: { ...state.id, name: "agents" } },
    waitUntil: { value: () => undefined },
    storage: {
      value: {
        ...state.storage,
        ...cloudflareStorageFixture(fromNodeSqlite(database)),
      },
    },
  });
  let directory = new AgentDirectory(state, env);
  const policyDirectories: string[] = [];
  const replacements: (string | null)[] = [];
  const kept: string[] = [];
  Object.defineProperties(env, {
    AGENT_DIRECTORY: { value: { getByName: () => directory } },
    AGENTS: {
      value: {
        getByName: (agentId: string) => ({
          usePolicyDirectory: () => {
            policyDirectories.push(agentId);
            if (cut) {
              cut = false;
              return new Promise<void>(() => undefined);
            }
            return Promise.resolve();
          },
          invalidateComputerConnections: () => Promise.resolve(),
          // The setup prompt an Agent with no Home keeps on its own record.
          seedFirstConversation: (content: string, actor: string) => {
            expect(JSON.parse(actor)).toEqual(owner);
            if (kept.length === 0) kept.push(content);
            return Promise.resolve();
          },
          readInstructions: () =>
            Promise.resolve({
              home: null,
              content: null,
              bytes: 0,
              limit: 32_000,
            }),
          // The create-only write the Home instructions file performs.
          replaceInstructions: async (
            _actor: string,
            expected: string | null,
            content: string,
          ) => {
            replacements.push(content);
            const attached = await directory.readAgentComputers(agentId, owner);
            if (
              attached.kind !== "ok" ||
              attached.projection.attachments.length === 0
            )
              return { error: "no_home" as const };
            if (home.content !== expected)
              return { error: "conflict" as const };
            home.content = content;
            return { home: { name: "Home" }, content };
          },
        }),
      },
    },
  });
  return {
    agents: standaloneAgents(env),
    /** A new adapter, as each Worker request builds one. */
    request: () => standaloneAgents(env),
    directory,
    reopen: () => (directory = new AgentDirectory(state, env)),
    policyDirectories,
    replacements,
    kept,
    home,
    current,
    /** The directory's own storage, for a ledger an older store kept. */
    sql: fromNodeSqlite(database).sql,
    /** When the directory asked the platform to run its alarm, or null. */
    armed: () => state.storage.getAlarm(),
    /** One alarm pass, as the platform runs it: the starter's only runner. */
    alarm: () => directory.alarm(),
    status: () => directory.starterStatus(),
  };
}

type Standalone = ReturnType<typeof standalone>;

/** The owner's read, then alarms until the starter's seed has settled. */
async function firstRun(oyster: Standalone) {
  expect(await oyster.agents.offerStarter(owner)).toBe("owed");
  await vi.waitFor(async () => {
    await oyster.alarm();
    expect(oyster.status().state).toBe("ready");
  });
}

it("offers the owner one Shiitake on an empty Team, through the ordinary create, once", async () => {
  const oyster = standalone();
  const { agents, policyDirectories } = oyster;
  expect(await agents.offerStarter(owner)).toBe("owed");
  // The read only recorded it: the alarm creates it.
  expect(await agents.list()).toEqual([]);
  expect(oyster.status()).toEqual({ state: "starting" });
  await oyster.alarm();
  expect(oyster.status().state).toBe("ready");
  expect(await agents.offerStarter(owner)).toBe("already-offered");
  const listed = await agents.list();
  expect(listed.map(({ name }) => name)).toEqual(["Shiitake"]);
  // The same follow-up the ordinary create performs.
  expect(policyDirectories).toEqual([listed[0]?.agentId]);
});

it("never triggers for a non-owner, and records nothing they could name", async () => {
  const { agents, directory, alarm } = standalone();
  expect(await agents.offerStarter(stranger)).toBe("not-owner");
  await alarm();
  expect(await agents.list()).toEqual([]);
  expect(directory.starterStatus()).toEqual({ state: "none" });
});

it("records nothing for another tenant's directory", async () => {
  const { directory } = standalone();
  const other = Schema.decodeUnknownSync(tenantIdSchema)("other");
  expect(await directory.offerStarter(owner, other)).toBe("not-owner");
  expect(directory.starterStatus()).toEqual({ state: "none" });
});

it("leaves a Team with an Agent alone and never re-creates a renamed starter", async () => {
  const { agents } = standalone();
  await agents.create("Mine", "mine", owner, "owner-direct");
  expect(await agents.offerStarter(owner)).toBe("team-not-empty");
  expect((await agents.list()).map(({ name }) => name)).toEqual(["Mine"]);

  const second = standalone();
  await firstRun(second);
  const [starter] = await second.agents.list();
  await second.agents.rename(starter?.agentId ?? "", "Moss", owner);
  expect(await second.agents.offerStarter(owner)).toBe("already-offered");
  await second.alarm();
  expect((await second.agents.list()).map(({ name }) => name)).toEqual([
    "Moss",
  ]);
});

const firstRunSection = "## First conversation";

it("seeds the first-run section into a Home with no AGENTS.md, once, and says nothing about money", async () => {
  const oyster = standalone();
  await firstRun(oyster);
  expect(await oyster.agents.offerStarter(owner)).toBe("already-offered");
  await oyster.alarm();
  expect(oyster.replacements).toHaveLength(1);
  expect(oyster.home.content).toContain(firstRunSection);
  expect(oyster.home.content).toContain('skill.load({name: "setup-fungi"})');
  expect(oyster.home.content).not.toMatch(/Pro|credit|price|\$|setup\.finish/u);
});

it("leaves an AGENTS.md the owner already has exactly as it is", async () => {
  const oyster = standalone({ content: "mine\n" });
  await firstRun(oyster);
  expect(oyster.home.content).toBe("mine\n");
  expect(await oyster.agents.offerStarter(owner)).toBe("already-offered");
  expect(oyster.home.content).toBe("mine\n");
});

/**
 * The starter an older store created: an Agent whose create receipt holds the
 * starter's request id, which no public create may name any more.
 */
async function storedStarter(
  agents: ReturnType<typeof standalone>["agents"],
  sql: ReturnType<typeof standalone>["sql"],
) {
  const created = await agents.create(
    "Shiitake",
    "stored-starter",
    owner,
    "owner-direct",
  );
  sql.exec(
    "UPDATE hub_team_agent_create_receipts SET request_id = ? WHERE request_id = 'stored-starter'",
    starterAgent.requestId,
  );
  return created;
}

it("refuses a create that names the starter's request id", async () => {
  const { agents } = standalone();
  expect(await agents.offerStarter(owner)).toBe("owed");
  await expect(
    agents.create("Shiitake", starterAgent.requestId, owner, "owner-direct"),
  ).rejects.toThrow("This request id belongs to the starter Agent");
  expect(await agents.list()).toEqual([]);
});

it("never adopts an Agent another Agent created under the starter's request id", async () => {
  const { agents, sql, alarm, status } = standalone();
  expect(await agents.offerStarter(owner)).toBe("owed");
  const planted = await storedStarter(agents, sql);
  // Planted as an Agent's creation, which no starter ever is.
  sql.exec(
    "UPDATE hub_team_agents SET created_by = 'agent_planter' WHERE agent_id = ?",
    planted.agentId,
  );
  await alarm();
  expect(status()).not.toMatchObject({ agentId: planted.agentId });
  expect(status()).toMatchObject({ state: "failed" });
});

it("repairs a settled old starter without replacing existing Home instructions", async () => {
  const { agents, sql, home, replacements, alarm } = standalone({
    content: "written long ago\n",
  });
  const old = await storedStarter(agents, sql);
  // The ledger shape a store kept before: no due time, attempts or owner.
  sql.exec(
    "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL) STRICT",
  );
  sql.exec(
    "INSERT INTO starter_agent(id, version, outcome, agent_id, at) VALUES(1, 1, 'created', ?, 0)",
    old.agentId,
  );
  expect(await agents.offerStarter(owner)).toBe("owed");
  await alarm();
  expect(replacements).toHaveLength(1);
  expect(home.content).toBe("written long ago\n");
});

it("finishes a starter a store left unseeded, from the alarm, with no read", async () => {
  const { agents, sql, kept, alarm, status } = standalone();
  const old = await storedStarter(agents, sql);
  sql.exec(
    "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, attempt_at INTEGER, failure_reason TEXT, failure_at INTEGER) STRICT",
  );
  sql.exec(
    "INSERT INTO starter_agent(id, version, outcome, agent_id, at, attempt_at, failure_reason, failure_at) VALUES(1, 1, 'seed-pending', ?, 0, 0, 'Home unavailable', 0)",
    old.agentId,
  );
  expect(status()).toMatchObject({ state: "failed" });
  await alarm();
  expect(status()).toEqual({ state: "ready", agentId: old.agentId });
  expect(kept).toEqual([]);
});

it("gives the starter the host's configured Computer as its Home when it is created", async () => {
  const oyster = standalone();
  await firstRun(oyster);
  const [starter] = await oyster.agents.list();
  const attached = await oyster.directory.readAgentComputers(
    starter?.agentId ?? "",
    owner,
  );
  expect(attached).toMatchObject({
    kind: "ok",
    projection: {
      attachments: [
        { computerId: "agent-fixture", attachmentId: "starter-home:v1" },
      ],
    },
  });
  expect(oyster.home.content).toContain(firstRunSection);
  expect(oyster.kept).toEqual([]);
  // A second read neither attaches again nor makes a second Agent.
  expect(await oyster.agents.offerStarter(owner)).toBe("already-offered");
  await oyster.alarm();
  expect(await oyster.agents.list()).toHaveLength(1);
});

it.each(["none"] as const)(
  "keeps the setup prompt on the Agent when the host has no Computer to attach (%s)",
  async (runtime) => {
    const oyster = standalone({ runtime });
    await firstRun(oyster);
    const [starter] = await oyster.agents.list();
    expect(
      await oyster.directory.readAgentComputers(starter?.agentId ?? "", owner),
    ).toMatchObject({ kind: "ok", projection: { attachments: [] } });
    expect(oyster.home.content).toBeNull();
    expect(oyster.kept).toHaveLength(1);
    expect(oyster.kept[0]).toContain(firstRunSection);
    expect(oyster.kept[0]).toContain('skill.load({name: "setup-fungi"})');
    expect(oyster.kept[0]).not.toMatch(/Pro|credit|price|\$|setup\.finish/u);
    expect(await oyster.agents.offerStarter(owner)).toBe("already-offered");
    await oyster.alarm();
    expect(oyster.kept).toHaveLength(1);
    expect(await oyster.agents.list()).toHaveLength(1);
  },
);

it("records a visible failed Home seed when attachment fails outright", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const oyster = standalone({ runtime: "throws" });
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  const status = oyster.status();
  expect(status.state).toBe("failed");
  if (status.state !== "failed") throw new Error("Expected a failed Home seed");
  expect(status.reason).toMatch(
    /^The service is unavailable\. Try again\. Reference: [0-9a-f-]{36}$/u,
  );
  const [starter] = await oyster.agents.list();
  expect(
    await oyster.directory.readAgentComputers(starter?.agentId ?? "", owner),
  ).toMatchObject({ kind: "ok", projection: { attachments: [] } });
  expect(oyster.kept).toHaveLength(1);
  expect(oyster.kept[0]).toContain(firstRunSection);
  expect(logged).toHaveBeenCalledTimes(2);
  const entry: unknown = JSON.parse(String(logged.mock.calls[0]?.[0]));
  expect(entry).toMatchObject({
    event: "host_door_failed",
    code: "unavailable",
    stage: "agents.directory.attachComputer",
    cause: { kind: "error", name: "Error" },
  });
  expect(JSON.stringify(entry)).not.toContain("fleet unavailable");
  // The same seed stays owed; its setup prompt and Agent are not duplicated.
  expect(await oyster.agents.offerStarter(owner)).toBe("owed");
  await oyster.alarm();
  expect(oyster.kept).toHaveLength(1);
  expect(oyster.kept[0]).toContain(firstRunSection);
  expect(await oyster.agents.list()).toHaveLength(1);
});

it("arms the directory's alarm from the read, and finishes with no request alive", async () => {
  const oyster = standalone();
  expect(await oyster.request().offerStarter(owner)).toBe("owed");
  // The response is sent; the directory's own alarm is what carries on.
  expect(await oyster.armed()).not.toBeNull();
  await oyster.alarm();
  expect(oyster.home.content).toContain(firstRunSection);
  expect(await oyster.request().offerStarter(owner)).toBe("already-offered");
  expect(await oyster.request().list()).toHaveLength(1);
});

it("tries again on its own when a create reserved the Agent and never answered", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    vi.setSystemTime(1_000_000);
    const oyster = standalone({ cutFirstCreate: true });
    expect(await oyster.request().offerStarter(owner)).toBe("owed");
    // The alarm's create reserves the Agent, then never answers.
    const alarm = oyster.alarm();
    await vi.advanceTimersByTimeAsync(60_000);
    await alarm;
    expect(await oyster.request().list()).toHaveLength(1);
    expect(oyster.status()).toMatchObject({
      state: "failed",
      reason: "it did not answer within 60 seconds",
    });
    // After its backoff the alarm replays the same create, never reading the
    // reserved Agent as a full Team, with no read and no Retry.
    vi.setSystemTime(Date.now() + 5_000);
    await oyster.alarm();
    expect(oyster.status().state).toBe("ready");
    expect(oyster.home.content).toContain(firstRunSection);
    expect(await oyster.request().list()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("creates nothing for an owner who no longer owns the Oyster when the alarm runs", async () => {
  const oyster = standalone();
  expect(await oyster.agents.offerStarter(owner)).toBe("owed");
  oyster.current.ownerId = "successor";
  await oyster.alarm();
  expect(await oyster.agents.list()).toEqual([]);
  expect(oyster.status()).toMatchObject({
    state: "failed",
    agentId: null,
    reason: starterRequesterGone,
  });
  expect(await oyster.armed()).toBeNull();
});

it("upgrades an existing starter with no Computer once without replacing its files", async () => {
  const oyster = standalone({ content: "the owner's existing instructions\n" });
  const old = await storedStarter(oyster.agents, oyster.sql);
  oyster.sql.exec(
    "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL) STRICT",
  );
  oyster.sql.exec(
    "INSERT INTO starter_agent(id, version, outcome, agent_id, at) VALUES(1, 1, 'created', ?, 0)",
    old.agentId,
  );
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  const attached = await oyster.directory.readAgentComputers(
    old.agentId,
    owner,
  );
  expect(attached).toMatchObject({
    kind: "ok",
    projection: {
      attachments: [
        { computerId: "agent-fixture", attachmentId: "starter-home:v1" },
      ],
    },
  });
  expect(oyster.home.content).toBe("the owner's existing instructions\n");
  const reopened = oyster.reopen();
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  expect(await reopened.readAgentComputers(old.agentId, owner)).toEqual(
    attached,
  );
  expect(await oyster.agents.list()).toHaveLength(1);
});

it("keeps a failed configured Home attach visible on the starter instead of declaring it ready", async () => {
  const oyster = standalone({ runtime: "refused" });
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  const status = oyster.status();
  expect(status.state).toBe("failed");
  if (status.state !== "failed")
    throw new Error("Expected a failed Home attach");
  expect(status.reason).toContain("Computer");
  expect(await oyster.agents.list()).toHaveLength(1);
  expect(oyster.kept).toHaveLength(1);
  expect(oyster.kept[0]).toContain(firstRunSection);
  expect(oyster.kept[0]).toContain('skill.load({name: "setup-fungi"})');
});

it("does not undo a person's detached Computer when the old starter is upgraded", async () => {
  const oyster = standalone();
  await firstRun(oyster);
  const [starter] = await oyster.agents.list();
  if (starter === undefined) throw new Error("Expected the starter Agent");
  const agentId = starter.agentId;
  expect(
    await oyster.directory.detachComputer(
      {
        agentId,
        computerId: "agent-fixture",
        attachmentId: "starter-home:v1",
        requestId: "owner-detached",
      },
      owner,
    ),
  ).toMatchObject({ kind: "ok" });
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  expect(
    await oyster.reopen().readAgentComputers(agentId, owner),
  ).toMatchObject({ kind: "ok", projection: { attachments: [] } });
});

it("repairs concurrent owner reads once and preserves the attachment revision after restart", async () => {
  const oyster = standalone();
  const old = await storedStarter(oyster.agents, oyster.sql);
  oyster.sql.exec(
    "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL) STRICT",
  );
  oyster.sql.exec(
    "INSERT INTO starter_agent(id, version, outcome, agent_id, at) VALUES(1, 1, 'created', ?, 0)",
    old.agentId,
  );
  await Promise.all([
    oyster.request().offerStarter(owner),
    oyster.request().offerStarter(owner),
  ]);
  await Promise.all([oyster.alarm(), oyster.alarm()]);
  expect(oyster.replacements).toHaveLength(1);
  expect(
    await oyster.reopen().readAgentComputers(old.agentId, owner),
  ).toMatchObject({
    kind: "ok",
    projection: {
      revision: 1,
      attachments: [{ computerId: "agent-fixture", version: 1 }],
    },
  });
  expect(await oyster.agents.list()).toHaveLength(1);
});

it("names a revoked owner's attach refusal without writing a Home", async () => {
  const oyster = standalone();
  const old = await storedStarter(oyster.agents, oyster.sql);
  oyster.sql.exec(
    "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL) STRICT",
  );
  oyster.sql.exec(
    "INSERT INTO starter_agent(id, version, outcome, agent_id, at) VALUES(1, 1, 'created', ?, 0)",
    old.agentId,
  );
  await oyster.agents.offerStarter(owner);
  oyster.current.ownerId = "successor";
  await oyster.alarm();
  expect(oyster.status()).toMatchObject({
    state: "failed",
    reason: "The owner no longer has permission to attach this Computer",
  });
  expect(oyster.replacements).toEqual([]);
  expect(oyster.home.content).toBeNull();
  expect(
    oyster.sql
      .exec("SELECT COUNT(*) AS count FROM hub_agent_computers")
      .toArray(),
  ).toEqual([{ count: 0 }]);
});

it("exposes a failed repair with its Computer and cause through the ordinary Home read", async () => {
  const oyster = standalone({ runtime: "refused" });
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  const [starter] = await oyster.agents.list();
  if (starter === undefined) throw new Error("Expected the starter Agent");
  const agentId = starter.agentId;
  expect(await oyster.agents.readInstructions(agentId, owner)).toMatchObject({
    agentId,
    home: null,
    homeRepair: {
      state: "failed",
      computerId: "agent-fixture",
      reason: "The configured Computer is not available on this Oyster",
    },
  });
  const file = await oyster.agents.readInstructions(agentId, owner);
  if ("error" in file) throw new Error(file.error);
  if (file.homeRepair?.state !== "failed")
    throw new Error("Expected a failed repair");
  expect(file.homeRepair.at).toBeGreaterThan(0);
});

it("does not report missing Home as a failed attachment when no attempt failed", async () => {
  const oyster = standalone({ runtime: "none" });
  await firstRun(oyster);
  const [starter] = await oyster.agents.list();
  if (starter === undefined) throw new Error("Expected the starter Agent");
  const agentId = starter.agentId;
  expect(
    await oyster.agents.readInstructions(agentId, owner),
  ).not.toHaveProperty("homeRepair");
});

it("reports a pending existing-starter repair before its wake runs", async () => {
  const oyster = standalone();
  const old = await storedStarter(oyster.agents, oyster.sql);
  await oyster.agents.offerStarter(owner);
  expect(
    await oyster.agents.readInstructions(old.agentId, owner),
  ).toMatchObject({
    homeRepair: { state: "pending", computerId: "agent-fixture" },
  });
});

it("keeps setup on an existing starter when its Home repair fails across restart", async () => {
  const oyster = standalone({ runtime: "refused" });
  const old = await storedStarter(oyster.agents, oyster.sql);
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  expect(oyster.status()).toMatchObject({
    state: "failed",
    agentId: old.agentId,
    reason: "The configured Computer is not available on this Oyster",
  });
  expect(oyster.kept).toHaveLength(1);
  expect(oyster.kept[0]).toContain(firstRunSection);
  expect(
    await oyster.agents.readInstructions(old.agentId, owner),
  ).toMatchObject({
    home: null,
    homeRepair: {
      state: "failed",
      reason: "The configured Computer is not available on this Oyster",
    },
  });
  oyster.reopen();
  await oyster.agents.offerStarter(owner);
  await oyster.alarm();
  expect(oyster.kept).toHaveLength(1);
  expect(await oyster.agents.list()).toHaveLength(1);
  expect(oyster.home.content).toBeNull();
});
