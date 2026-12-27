import {
  DoorError,
  doorFailureAt,
  decodeDoorFailure,
} from "../../src/door-errors.js";
import {
  createAgentDirectory,
  type AgentGrant,
} from "@fungi.computer/shiitake/fleet";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStarterLedger,
  offerStarterAgent,
  runStarterAgent,
  StarterHomeStartFailed,
  StarterHomeStateUnreadable,
  starterQueuedReadBackstopMs,
  type StarterHomeStartReading,
  seedStarterHome,
  starterAgent,
  StarterHomeQueued,
  starterQueuedRetryMs,
  starterRetryBaseMs,
  starterRetryCapMs,
  starterRetryDelayMs,
  starterRequesterGone,
  starterTeamClosed,
  starterSeedStatus,
  starterTimeoutMs,
  starterWake,
  StarterTimeout,
  type StarterWorkHost,
} from "../../src/starter-agent.js";

/** The laws, over the real Agent directory and ledger on in-memory SQLite. */
const grant: AgentGrant = {
  agents: "all",
  actions: ["create", "read", "manage"],
  expiresAt: Date.now() + 3_600_000,
  provenance: { actor: "owner" },
};

let database: DatabaseSync;
let funded: boolean;
let failure: Error | null;
let reports: unknown[];
let now: number;
let creators: string[];
let owners: Set<string>;
let readable: boolean;
let open: boolean;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  funded = true;
  failure = null;
  reports = [];
  now = 1_000_000;
  creators = [];
  owners = new Set(["owner"]);
  readable = true;
  open = true;
});
afterEach(() => {
  database.close();
  vi.useRealTimers();
});

function team() {
  const sqlite = fromNodeSqlite(database);
  const directory = createAgentDirectory(sqlite.sql);
  const ledger = () => createStarterLedger(sqlite.sql);
  /** The host's alarm: the only place a create or a seed runs. */
  const work = (): StarterWorkHost => ({
    ledger: ledger(),
    mayCreate: (ownerId) =>
      readable
        ? Promise.resolve(owners.has(ownerId))
        : Promise.reject(new Error("membership unavailable")),
    maySeed: () => Promise.resolve(open),
    create: (ownerId, request) => {
      creators.push(ownerId);
      if (failure !== null) return Promise.reject(failure);
      if (!funded) return Promise.resolve({ status: "unfunded" });
      const { agent } = sqlite.transactionSync(() =>
        directory.create(grant, {
          name: request.name,
          requestId: request.requestId,
          configuration: "none",
        }),
      );
      return Promise.resolve({ status: "created", agentId: agent.agentId });
    },
    seedHome: () => Promise.resolve(),
    report: (cause) => reports.push(cause),
    seedRetryMs: 5,
    now: () => now,
  });
  /** An owner's directory read: records what is owed, nothing more. */
  const offer = (options?: { retry?: boolean }) =>
    offerStarterAgent(
      {
        ledger: ledger(),
        agentCount: () => directory.list(grant).length,
        now: () => now,
      },
      "owner",
      options,
    );
  const status = () => starterSeedStatus(ledger());
  return { directory, work, offer, status, ledger, sqlite };
}

/** The starter's own create, committed for `actor`. */
const sqliteCreate = (
  directory: ReturnType<typeof team>["directory"],
  actor: string,
) =>
  directory.create(
    { ...grant, provenance: { actor } },
    {
      requestId: starterAgent.requestId,
      name: starterAgent.name,
      configuration: "none",
    },
  ).agent.agentId;

const create = (
  directory: ReturnType<typeof team>["directory"],
  name: string,
) =>
  directory.create(grant, {
    requestId: `own-${name}`,
    name,
    configuration: "none",
  }).agent;

describe("starter Agent laws", () => {
  it("an owner's read only records the starter as owed; the wake creates and seeds it, once", async () => {
    const { directory, work, offer, status, ledger } = team();
    expect(offer()).toBe("owed");
    // The read made nothing: a read that ends here loses nothing either.
    expect(directory.list(grant)).toHaveLength(0);
    expect(creators).toEqual([]);
    expect(ledger().read()).toMatchObject({
      outcome: "creating",
      dueAt: now,
      requestedBy: "owner",
    });
    expect(starterWake(ledger())).toBe(now);
    expect(status()).toEqual({ state: "starting" });
    await runStarterAgent(work());
    expect(creators).toEqual(["owner"]);
    expect(directory.list(grant).map(({ name }) => name)).toEqual([
      starterAgent.name,
    ]);
    expect(status()).toEqual({
      state: "ready",
      agentId: directory.list(grant)[0]?.agentId,
    });
    expect(starterWake(ledger())).toBeNull();
    expect(offer()).toBe("already-offered");
    await runStarterAgent(work());
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("runs one wake at a time: a wake that finds a run going leaves it to finish", async () => {
    const { directory, work, offer } = team();
    offer();
    const host = work();
    await Promise.all([
      runStarterAgent(host),
      runStarterAgent(host),
      runStarterAgent(host),
    ]);
    expect(creators).toHaveLength(1);
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("replays one Agent when two host instances race", async () => {
    const { directory, work, offer } = team();
    offer();
    await Promise.all([runStarterAgent(work()), runStarterAgent(work())]);
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("never resurrects a deleted starter and keeps a renamed one", async () => {
    const { directory, work, offer } = team();
    offer();
    await runStarterAgent(work());
    const starter = directory.list(grant)[0];
    if (starter === undefined) throw new Error("No starter");
    directory.rename(grant, starter.agentId, { name: "Moss" });
    expect(offer()).toBe("already-offered");
    expect(directory.list(grant).map(({ name }) => name)).toEqual(["Moss"]);
    directory.remove(grant, starter.agentId);
    expect(offer()).toBe("already-offered");
    await runStarterAgent(work());
    expect(directory.list(grant)).toHaveLength(0);
  });

  it("leaves a non-empty Team alone, even one that already owns the name", async () => {
    const { directory, work, offer, ledger } = team();
    create(directory, "Shiitake");
    expect(offer()).toBe("team-not-empty");
    expect(starterWake(ledger())).toBeNull();
    await runStarterAgent(work());
    expect(creators).toEqual([]);
    expect(offer()).toBe("already-offered");
  });

  it("waits for credit as unfunded, asks again on each owner's read, and creates once funded", async () => {
    const { directory, work, offer, status, ledger } = team();
    funded = false;
    offer();
    await runStarterAgent(work());
    expect(status()).toEqual({ state: "unfunded" });
    expect(directory.list(grant)).toHaveLength(0);
    // Nothing is owed until an owner reads again.
    expect(starterWake(ledger())).toBeNull();
    funded = true;
    expect(offer()).toBe("unfunded");
    expect(starterWake(ledger())).toBe(now);
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("tries a failed create again on its own, waiting longer each time, without the owner's Retry", async () => {
    const { directory, work, offer, status, ledger } = team();
    failure = new Error("Computer provisioning failed");
    offer();
    await runStarterAgent(work());
    expect(reports).toEqual([failure]);
    expect(status()).toEqual({
      state: "failed",
      agentId: null,
      reason: "Computer provisioning failed",
      at: now,
    });
    expect(starterWake(ledger())).toBe(now + starterRetryBaseMs);
    // Before its wait the wake does nothing; reads change nothing either.
    await runStarterAgent(work());
    offer();
    expect(creators).toHaveLength(1);
    // A second failure doubles the wait.
    now += starterRetryBaseMs;
    await runStarterAgent(work());
    expect(creators).toHaveLength(2);
    expect(starterWake(ledger())).toBe(now + 2 * starterRetryBaseMs);
    // The cause clears: the next due attempt creates it, with no Retry.
    failure = null;
    now += 2 * starterRetryBaseMs;
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("creates nothing for an owner removed between the read and the wake, until a current owner reads", async () => {
    const { directory, work, offer, status, ledger } = team();
    offer();
    owners.delete("owner");
    await runStarterAgent(work());
    expect(creators).toEqual([]);
    expect(directory.list(grant)).toHaveLength(0);
    expect(status()).toEqual({
      state: "failed",
      agentId: null,
      reason: starterRequesterGone,
      at: now,
    });
    expect(ledger().read()).toMatchObject({ requestedBy: null, dueAt: null });
    expect(starterWake(ledger())).toBeNull();
    // The Team's current owner reads: the starter is owed to them now.
    owners.add("owner");
    expect(offer()).toBe("owed");
    await runStarterAgent(work());
    expect(creators).toEqual(["owner"]);
    expect(status().state).toBe("ready");
  });

  it("counts an owner it cannot read as a failed attempt, owed again after its wait", async () => {
    const { directory, work, offer, ledger } = team();
    offer();
    readable = false;
    await runStarterAgent(work());
    expect(creators).toEqual([]);
    expect(directory.list(grant)).toHaveLength(0);
    expect(ledger().read()).toMatchObject({
      attempts: 1,
      requestedBy: "owner",
      dueAt: now + starterRetryBaseMs,
    });
    expect(reports).toHaveLength(1);
    readable = true;
    now += starterRetryBaseMs;
    await runStarterAgent(work());
    expect(creators).toEqual(["owner"]);
  });

  it("seeds nothing while the Team is not open, until a read finds it open", async () => {
    const { work, offer, status, ledger } = team();
    let seeds = 0;
    offer();
    open = false;
    await runStarterAgent({
      ...work(),
      seedHome: () => {
        seeds += 1;
        return Promise.resolve();
      },
    });
    expect(seeds).toBe(0);
    expect(ledger().read()).toMatchObject({
      outcome: "seed-pending",
      dueAt: null,
      failure: { reason: starterTeamClosed },
    });
    expect(status()).toMatchObject({
      state: "failed",
      reason: starterTeamClosed,
    });
    open = true;
    expect(offer()).toBe("owed");
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
  });

  it("tells a later owner's create which owners earlier attempts ran as, and no one else", async () => {
    const { directory, work, offer, ledger } = team();
    offer();
    // The first attempt runs as the owner; it is cut off after its create.
    failure = new Error("the wake ended here");
    await runStarterAgent(work());
    failure = null;
    expect(ledger().read()?.attemptedFor).toEqual(["owner"]);
    // A planted Agent stands under the starter's request id.
    const planted = sqliteCreate(directory, "planted");
    const owed = ledger().read();
    if (owed === undefined) throw new Error("the starter is not owed");
    ledger().record({ ...owed, requestedBy: "successor", dueAt: now });
    owners.add("successor");
    const asked: (readonly string[])[] = [];
    await runStarterAgent({
      ...work(),
      // The host adopts only a receipt naming an owner it was told about.
      create: (_ownerId, request) => {
        asked.push(request.earlierOwners);
        const receipt = directory.readCreationReceipt(grant, request.requestId);
        return receipt !== null &&
          request.earlierOwners.includes(receipt.actorUserId)
          ? Promise.resolve({
              status: "created",
              agentId: receipt.agent.agentId,
            })
          : Promise.reject(new Error("not the starter"));
      },
    });
    expect(asked).toEqual([["owner"]]);
    expect(ledger().read()).toMatchObject({ outcome: "creating" });
    expect(ledger().read()?.agentId).not.toBe(planted);
    expect(ledger().read()?.attemptedFor).toEqual(["owner", "successor"]);
  });

  it("keeps who earlier attempts ran as across a restart of its store", async () => {
    const { offer, work, sqlite } = team();
    offer();
    failure = new Error("the wake ended here");
    await runStarterAgent(work());
    expect(createStarterLedger(sqlite.sql).read()?.attemptedFor).toEqual([
      "owner",
    ]);
  });

  it("spaces attempts out to at most fifteen minutes", () => {
    expect(starterRetryDelayMs(1)).toBe(starterRetryBaseMs);
    expect(starterRetryDelayMs(2)).toBe(2 * starterRetryBaseMs);
    expect(starterRetryDelayMs(3)).toBe(4 * starterRetryBaseMs);
    expect(starterRetryDelayMs(40)).toBe(starterRetryCapMs);
    expect(starterRetryCapMs).toBe(15 * 60_000);
  });

  it("makes a failed attempt owed now, and shows it starting, when the owner retries", async () => {
    const { work, offer, status, ledger } = team();
    failure = new Error("Computer provisioning failed");
    offer();
    await runStarterAgent(work());
    expect(status().state).toBe("failed");
    failure = null;
    expect(offer({ retry: true })).toBe("owed");
    expect(status()).toEqual({ state: "starting" });
    expect(starterWake(ledger())).toBe(now);
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
  });

  it("seeds Home once for the created starter, and only then records it ready", async () => {
    const { work, offer, status, ledger } = team();
    const seeded: string[] = [];
    offer();
    await runStarterAgent({
      ...work(),
      seedHome: (agentId) => {
        seeded.push(agentId);
        expect(ledger().read()).toMatchObject({
          outcome: "seed-pending",
          agentId,
        });
        return Promise.resolve();
      },
    });
    expect(seeded).toHaveLength(1);
    expect(status()).toEqual({ state: "ready", agentId: seeded[0] });
  });

  it("retries a failed Home seed quietly once, then on its own after a wait, never making a second Agent", async () => {
    const { directory, work, offer, status } = team();
    let broken = 2;
    const noted: unknown[] = [];
    const seeding = (): StarterWorkHost => ({
      ...work(),
      noteRetry: (cause) => noted.push(cause),
      seedHome: () => {
        if (broken > 0) {
          broken -= 1;
          return Promise.reject(new Error("Home unavailable"));
        }
        return Promise.resolve();
      },
    });
    offer();
    await runStarterAgent(seeding());
    expect(noted).toHaveLength(1);
    expect(status()).toMatchObject({
      state: "failed",
      reason: "Home unavailable",
    });
    now += starterRetryBaseMs;
    await runStarterAgent(seeding());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
    expect(creators).toHaveLength(1);
  });

  it("names a create that runs past its bound, then moves the starter on when it lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { directory, work, offer, status, ledger } = team();
    let land: () => void = () => undefined;
    offer();
    const host = work();
    const run = runStarterAgent({
      ...host,
      create: (ownerId, request) =>
        new Promise((resolve) => {
          land = () => {
            resolve(host.create(ownerId, request));
          };
        }),
    });
    await vi.advanceTimersByTimeAsync(starterTimeoutMs);
    await run;
    expect(status()).toMatchObject({
      state: "failed",
      reason: "it did not answer within 60 seconds",
    });
    expect(reports[0]).toBeInstanceOf(StarterTimeout);
    land();
    await vi.waitFor(() => {
      expect(ledger().read()?.outcome).toBe("seed-pending");
    });
    vi.useRealTimers();
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("resumes an attempt cut off by a restart once its bound has passed", async () => {
    const { directory, work, offer, status, ledger } = team();
    offer();
    // A run that started the create, then lost its process.
    const row = ledger().read();
    if (row === undefined) throw new Error("No row");
    ledger().record({ ...row, attemptAt: now, dueAt: now + starterTimeoutMs });
    expect(status()).toEqual({ state: "starting" });
    await runStarterAgent(work());
    expect(creators).toEqual([]);
    now += starterTimeoutMs;
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("treats a queued Home Computer as a place in line, never a failure, and carries on when it runs", async () => {
    const { directory, work, offer, status, ledger } = team();
    let ahead: number | null = 3;
    const seeded: string[] = [];
    const noted: unknown[] = [];
    const queued = (): StarterWorkHost => ({
      ...work(),
      noteRetry: (cause) => noted.push(cause),
      seedHome: (agentId) => {
        if (ahead !== null) return Promise.reject(new StarterHomeQueued(ahead));
        seeded.push(agentId);
        return Promise.resolve();
      },
    });
    offer();
    await runStarterAgent(queued());
    const agentId = directory.list(grant)[0]?.agentId;
    expect(status()).toEqual({ state: "queued", agentId, position: 3 });
    // Nothing failed: no report, no quiet retry noted, no failure on the row.
    expect(reports).toEqual([]);
    expect(noted).toEqual([]);
    // It is asked again soon, not after the attempt's whole bound.
    expect(starterWake(ledger())).toBe(now + starterQueuedRetryMs);
    now += starterQueuedRetryMs;
    ahead = 2;
    await runStarterAgent(queued());
    expect(status()).toMatchObject({ state: "queued", position: 2 });
    now += starterQueuedRetryMs;
    ahead = null;
    await runStarterAgent(queued());
    expect(status()).toEqual({ state: "ready", agentId });
    expect(seeded).toEqual([agentId]);
    expect(ledger().read()).toMatchObject({
      outcome: "created",
      queuedPosition: null,
    });
  });

  it("asks a queued Home Computer how it stands without starting it again, and fails with its own reason when its wait ends", async () => {
    const { directory, work, offer, status } = team();
    let seeds = 0;
    let reading: StarterHomeStartReading = { state: "queued", position: 3 };
    const peeks: string[] = [];
    const queued = (): StarterWorkHost => ({
      ...work(),
      peekHome: (agentId) => {
        peeks.push(agentId);
        return Promise.resolve(reading);
      },
      seedHome: () => {
        seeds += 1;
        return Promise.reject(new StarterHomeQueued(3));
      },
    });
    offer();
    await runStarterAgent(queued());
    expect(seeds).toBe(1);
    now += starterQueuedRetryMs;
    reading = { state: "queued", position: 2 };
    await runStarterAgent(queued());
    expect(status()).toMatchObject({ state: "queued", position: 2 });
    now += starterQueuedRetryMs;
    reading = { state: "waiting" };
    await runStarterAgent(queued());
    expect(status()).toMatchObject({ state: "queued", position: 2 });
    expect(seeds).toBe(1);
    expect(peeks).toHaveLength(2);
    now += starterQueuedRetryMs;
    reading = {
      state: "failed",
      reason: "no Computer host had room for it within 30 minutes",
    };
    await runStarterAgent(queued());
    expect(status()).toMatchObject({
      state: "failed",
      agentId: directory.list(grant)[0]?.agentId,
      reason: "no Computer host had room for it within 30 minutes",
    });
    expect(seeds).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeInstanceOf(StarterHomeStartFailed);
  });

  it("ends a queued wait with a plain reason once its state has been unreadable for 35 minutes, reporting the failed reads once", async () => {
    const { work, offer, status, ledger } = team();
    let unreadable = true;
    let reads = 0;
    const queued = (): StarterWorkHost => ({
      ...work(),
      seedHome: () => Promise.reject(new StarterHomeQueued(2)),
      peekHome: () => {
        reads += 1;
        return unreadable
          ? Promise.reject(new Error("Computer unreachable"))
          : Promise.resolve({ state: "queued", position: 2 });
      },
    });
    offer();
    await runStarterAgent(queued());
    for (let minute = 0; minute < 34; minute += 1) {
      now += 60_000;
      await runStarterAgent(queued());
    }
    expect(reads).toBeGreaterThan(30);
    expect(reports).toHaveLength(1);
    expect(status().state).toBe("queued");
    // A read that works ends the stretch and the clock starts over.
    unreadable = false;
    now += starterQueuedRetryMs;
    await runStarterAgent(queued());
    expect(ledger().read()).toMatchObject({ readFailedSince: null });
    unreadable = true;
    now += starterQueuedRetryMs;
    await runStarterAgent(queued());
    expect(reports).toHaveLength(2);
    now += starterQueuedReadBackstopMs;
    await runStarterAgent(queued());
    expect(status()).toMatchObject({
      state: "failed",
      reason:
        "could not read your Computer's state for 35 minutes: Computer unreachable",
    });
    expect(reports.at(-1)).toBeInstanceOf(StarterHomeStateUnreadable);
  });

  it("starts a queued Home Computer as usual once its wait is over", async () => {
    const { work, offer, status } = team();
    let seeds = 0;
    let reading: StarterHomeStartReading = { state: "queued", position: 1 };
    const queued = (): StarterWorkHost => ({
      ...work(),
      peekHome: () => Promise.resolve(reading),
      seedHome: () => {
        seeds += 1;
        return seeds === 1
          ? Promise.reject(new StarterHomeQueued(1))
          : Promise.resolve();
      },
    });
    offer();
    await runStarterAgent(queued());
    now += starterQueuedRetryMs;
    reading = { state: "ready" };
    await runStarterAgent(queued());
    expect(seeds).toBe(2);
    expect(status().state).toBe("ready");
  });

  it("migrates a ledger stored before the wake owned the work: a failed create is owed now and waits for its owner", async () => {
    const { directory, work, offer, status, ledger, sqlite } = team();
    // The shape a Team stored before: no due time, no attempt count, no owner.
    sqlite.sql.exec(
      "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, attempt_at INTEGER, failure_reason TEXT, failure_at INTEGER, queued_position INTEGER, read_failed_since INTEGER) STRICT",
    );
    sqlite.sql.exec(
      "INSERT INTO starter_agent(id, version, outcome, agent_id, at, attempt_at, failure_reason, failure_at) VALUES(1, 1, 'creating', NULL, 5, 7, 'the event that started this I/O has ended', 9)",
    );
    expect(ledger().read()).toMatchObject({
      outcome: "creating",
      dueAt: 5,
      attempts: 0,
      requestedBy: null,
    });
    expect(status()).toMatchObject({ state: "failed", agentId: null });
    // The create acts for an owner: it waits for the owner's next read.
    expect(starterWake(ledger())).toBeNull();
    await runStarterAgent(work());
    expect(creators).toEqual([]);
    expect(offer()).toBe("owed");
    expect(starterWake(ledger())).toBe(5);
    await runStarterAgent(work());
    expect(status().state).toBe("ready");
    expect(directory.list(grant)).toHaveLength(1);
  });

  it("migrates an unseeded starter so it heals without a read, and keeps a queued one in line", async () => {
    const { directory, work, status, ledger, sqlite } = team();
    const agent = create(directory, "Shiitake");
    sqlite.sql.exec(
      "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL) STRICT",
    );
    sqlite.sql.exec(
      "INSERT INTO starter_agent(id, version, outcome, agent_id, at) VALUES(1, 1, 'seed-pending', ?, 5)",
      agent.agentId,
    );
    expect(status()).toEqual({ state: "seeding", agentId: agent.agentId });
    expect(starterWake(ledger())).toBe(5);
    await runStarterAgent(work());
    expect(status()).toEqual({ state: "ready", agentId: agent.agentId });
    expect(ledger().read()).toMatchObject({ outcome: "created", at: 5 });

    const queued = new DatabaseSync(":memory:");
    try {
      const sql = fromNodeSqlite(queued).sql;
      sql.exec(
        "CREATE TABLE starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, attempt_at INTEGER, failure_reason TEXT, failure_at INTEGER, queued_position INTEGER, read_failed_since INTEGER) STRICT",
      );
      sql.exec(
        "INSERT INTO starter_agent(id, version, outcome, agent_id, at, attempt_at, queued_position) VALUES(1, 1, 'seed-pending', 'agent_old', 1, 100, 4)",
      );
      const migrated = createStarterLedger(sql);
      expect(migrated.read()).toMatchObject({
        queuedPosition: 4,
        dueAt: 100 + starterQueuedRetryMs,
      });
      expect(starterSeedStatus(migrated)).toEqual({
        state: "queued",
        agentId: "agent_old",
        position: 4,
      });
    } finally {
      queued.close();
    }
  });

  it("writes the first-run section only to a missing AGENTS.md", async () => {
    const homes = new Map<string, string>();
    const writeIfMissing = (content: string) => {
      if (!homes.has("AGENTS.md")) homes.set("AGENTS.md", content);
      return Promise.resolve();
    };
    await seedStarterHome(writeIfMissing);
    const seeded = homes.get("AGENTS.md") ?? "";
    expect(seeded).toContain("## First conversation");
    expect(seeded).toContain('skill.load({name: "setup-fungi"})');
    expect(seeded).toContain("Before my first reply, whatever they ask");
    expect(seeded).toMatch(/is not enough to go on: I ask one question first/u);
    expect(seeded).toContain("even when the first thing fails");
    expect(seeded).toContain("guided first conversation");
    expect(seeded).toContain("delete this section");
    // Setup removes these lines by copying them, so they stay few and short.
    const firstRun = seeded
      .slice(seeded.indexOf("## First conversation"))
      .split("\n\n")[0];
    expect(firstRun?.split("\n").length).toBeLessThanOrEqual(10);
    expect(seeded).toContain("AGENTS.md and load");
    expect(seeded).not.toContain("computer://");
    // The Agent keeps its own instructions current, and never saves secrets.
    // What stays and what the Agent rewrites are two sections.
    const [rules = "", about = ""] = seeded
      .slice(seeded.indexOf("## House rules (keep)"))
      .split("## About my person and how we work (mine to rewrite)");
    expect(rules).toContain("## House rules (keep)");
    expect(rules).toContain("## Keeping this file up to date");
    expect(rules).toContain("approval card");
    expect(rules).toContain("seed phrase, private key or exchange password");
    expect(rules).toContain("Place no live trades");
    expect(rules).toContain("cannot load anything from other websites");
    expect(rules).toContain("plain words");
    expect(rules).toContain("Never save secrets");
    expect(rules).toMatch(/When setup is done, and again whenever/u);
    expect(about).toContain("Empty until setup");
    expect(about).toContain("I keep learning:");
    homes.set("AGENTS.md", "mine");
    await seedStarterHome(writeIfMissing);
    expect(homes.get("AGENTS.md")).toBe("mine");
  });
});

it("stores a plain starter reason instead of a Door transport envelope", async () => {
  const { work, offer, status } = team();
  const reported = doorFailureAt(
    new DoorError("unavailable"),
    "agents.agent.seedFirstConversation",
    () => undefined,
  );
  const diagnostic = decodeDoorFailure(reported);
  if (diagnostic === null) throw new Error("Missing producer diagnostic");
  offer();
  await runStarterAgent({
    ...work(),
    seedHome: () => Promise.reject(new Error(reported.message)),
  });
  const seeded = status();
  if (seeded.state !== "failed") throw new Error("Seed did not fail");
  expect(seeded.reason).toContain("service is unavailable");
  expect(seeded.reason).toContain(diagnostic.ref);
  expect(seeded.reason).not.toContain('"door:');
});
