import { decodeDoorFailure, describeDoorFailure } from "./door-errors.js";
/**
 * The starter Agent policy: an owner with an empty Team gets one Agent named
 * "Shiitake", once, ever. This module owns only that rule and its one-row
 * ledger. It never creates anything itself: the host supplies its ordinary,
 * idempotent Agent create, so the starter has exactly the identity, Computer,
 * App tools and funding checks of any other Agent. It stores no model, prompt,
 * session or tool grant.
 */
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { z } from "zod";

/** The declaration. Changing it affects only Teams with no ledger row. */
export const starterAgent = {
  version: 1,
  name: "Shiitake",
  requestId: "starter-agent:v1",
} as const;

/**
 * What the starter says first in a new Team's first conversation, before the
 * person has written anything. The host writes it as the Agent's own line; no
 * model runs. The setup-fungi skill holds what follows the reply.
 */
export const starterOpener = {
  requestId: "starter-opener:v1",
  text: "Hi, I'm Shiitake. I can help you make things, like a picture, a web page or some code, and I learn how you like to work as we go. What would you like to make or get done first? If you're not sure, just tell me a little about what you do.",
} as const;

/**
 * Whether a create's request id is the starter's own. Only the starter's
 * create may use one: every public create refuses it, so no other creator's
 * Agent can ever stand where the starter's receipt is looked for.
 */
export function isStarterRequestId(requestId: string): boolean {
  return requestId.startsWith("starter-agent:");
}

/** Seed only a missing Home file; the host supplies an atomic create-if-absent. */
export async function seedStarterHome(
  writeIfMissing: (content: string) => Promise<void>,
): Promise<void> {
  await writeIfMissing(starterHomeInstructions);
}

/**
 * The Home AGENTS.md a new Team's Agent starts with. It says nothing about
 * money; the person and the Agent both edit it from here on.
 */
export const starterHomeInstructions = `# Shiitake's instructions

These are my standing instructions. They live on my Computer at
AGENTS.md and load at the start of every conversation. Read or patch
it with that plain path after listing \`files.list({path: "."})\` and
confirming it is present. My person and I both edit this file.

## First conversation
My person is new to Fungi. This is a guided first conversation.
Before my first reply, whatever they ask, I run this alone, inside execute:
return await skill.load({name: "setup-fungi"});
"My dog" or "my shop" is not enough to go on: I ask one question first.
I follow the skill to its end, even when the first thing fails.
One question at a time. A work summary does not finish setup.
At the end I delete this section.

## House rules (keep)
- Talk in plain words.
- What needs my person's yes gets it first. The approval card is the question:
  I never ask twice, never retry a waiting call, and never split or reword a
  job to avoid a card.
- Never ask for or accept a seed phrase, private key or exchange password.
  Place no live trades and never promise profit. Teaching them to build their
  own is welcome.
- A published Site cannot load anything from other websites. Say so before
  building, and offer a static page or a plain link.
- Never save secrets, keys, passwords or payment details here.
- Never save another person's private details.

### Keeping this file up to date
- When setup is done, and again whenever I learn something lasting, I rewrite
  "About my person and how we work" in my own voice, short, then tell them in
  one sentence that I saved it.
- I keep "House rules" as it is, and never delete or rewrite a line my person
  wrote without asking.
- When I learn a fact about one of their codebases, put it in that codebase's
  own AGENTS.md, not here.
- Keep each line short and true. Every line answers "would I get this wrong
  without it?". Remove lines that stop being true.
- Keep this file under 200 lines; tidy it when it grows.

## About my person and how we work (mine to rewrite)
(Empty until setup.)
- I keep learning: when their habits or plans change, I update this and say so.
`;

/** Why the last create or Home seed attempt failed, in plain words. */
export type StarterFailure = Readonly<{ reason: string; at: number }>;

/**
 * What the ledger remembers, durably. An owner's read only records what is
 * owed; the host's own wake does the work when `dueAt` comes, so no read
 * owns a create or a seed and a read that ends early loses nothing.
 * `creating` is owed a create, `unfunded` waits for credit (an owner's read
 * asks again), `seed-pending` has its Agent and is owed its Home seed.
 * `attemptAt` is when the running attempt started; a running attempt is due
 * again at its bound, so one cut off by a restart is picked up.
 */
export type StarterLedgerRow = Readonly<{
  version: number;
  outcome:
    "creating" | "unfunded" | "seed-pending" | "created" | "team-not-empty";
  agentId: string | null;
  at: number;
  attemptAt: number | null;
  failure: StarterFailure | null;
  /**
   * The Home Computer's start is waiting for room on a full host, with this many
   * starts ahead of it plus itself (1 is next). The seed is owed again
   * {@link starterQueuedRetryMs} later; it is not a failure.
   */
  queuedPosition?: number | null | undefined;
  /**
   * When the queued Computer's state first could not be read, in this stretch
   * of failed reads. A read that works clears it; {@link starterQueuedReadBackstopMs}
   * of failures ends the wait with a plain reason.
   */
  readFailedSince?: number | null | undefined;
  /** When the wake next owes this row work; null when nothing is owed. */
  dueAt: number | null;
  /** Failed attempts in a row, which space out the next ones. */
  attempts: number;
  /** The owner the create acts for: the last owner whose read offered it. */
  requestedBy: string | null;
  /**
   * Every owner a create attempt ran as, oldest first: the actors a create
   * receipt can name. An attempt for another owner adopts a starter only
   * from one of them.
   */
  attemptedFor?: readonly string[] | undefined;
}>;

/** One row per Team in the host's own SQLite. */
export type StarterLedgerStore = Readonly<{
  read(): StarterLedgerRow | undefined;
  /**
   * First write wins. Afterwards only an unsettled starter moves on: a
   * `creating` or `unfunded` row to its next attempt, `unfunded`,
   * `seed-pending` or `created`; a `seed-pending` row to its next attempt or
   * `created`, for the same Agent.
   */
  record(row: StarterLedgerRow): void;
}>;

/** The host's ordinary create, as the starter sees it. */
export type StarterCreateResult =
  | Readonly<{ status: "created"; agentId: string }>
  | Readonly<{ status: "unfunded" }>;

/** What an owner's read needs to record the starter as owed. */
export type StarterOfferHost = Readonly<{
  ledger: StarterLedgerStore;
  /** Agents in the Team, archived ones included. */
  agentCount(): number;
  now?(): number;
}>;

/** What the host's wake needs to run what the ledger owes. */
export type StarterWorkHost = Readonly<{
  ledger: StarterLedgerStore;
  /**
   * Whether `ownerId`, who asked for the starter, may still create it now: the
   * Team still exists and is admitted, and they still own it. The ledger
   * holds who asked as a reference, never as a credential, so the wake reads
   * it again before acting for them.
   */
  mayCreate(ownerId: string): Promise<boolean>;
  /**
   * Whether the Team may still seed the starter's Home now: it is still
   * admitted. The seed can start the Home Computer, so a Team suspended
   * after the create seeds nothing until a read finds it open again.
   */
  maySeed(): Promise<boolean>;
  /**
   * The host's normal create for `ownerId`, replayed by `requestId`; funding
   * refusal is `unfunded`. A starter whose create receipt names one of
   * `earlierOwners` (an earlier attempt ran as them, and was cut off before
   * the ledger heard) is adopted instead, if no Agent created it.
   */
  create(
    ownerId: string,
    request: {
      name: string;
      requestId: string;
      earlierOwners: readonly string[];
    },
  ): Promise<StarterCreateResult>;
  /** Seed the Home atomically; throws {@link StarterHomeQueued} while its Computer waits in line. */
  seedHome(agentId: string): Promise<void>;
  /**
   * While the Home Computer's start is queued, how that start stands, read
   * without starting it again: the Computer owns its pending start (and its
   * deadline), so asking it to start anew would restart its wait.
   */
  peekHome?(agentId: string): Promise<StarterHomeStartReading>;
  /** How long the create or one Home seed may take before it counts as failed; default 60 s. */
  timeoutMs?: number;
  /**
   * How long to wait before the Home seed's one quiet second attempt; default
   * 1 s. A first attempt often fails for a reason that clears by itself (a
   * Computer still waking), so the person is told only when the second
   * attempt fails too.
   */
  seedRetryMs?: number;
  /** The first attempt's failure, noted (never shown) when the quiet retry starts. */
  noteRetry?(cause: unknown): void;
  /**
   * Why the create or seed failed, in plain words for the owner, completing
   * "Your Computer didn't start: ...". One that ran out of time arrives as a
   * `StarterTimeout`.
   */
  describeSeedFailure?(cause: unknown): string;
  /** Where a failed attempt is reported. */
  report?(cause: unknown): void;
  now?(): number;
}>;

/** The default bound on the starter's create and on one Home seed. */
export const starterTimeoutMs = 60_000;
/** The first wait after a failed attempt; each further failure doubles it. */
export const starterRetryBaseMs = 5_000;
/** The longest wait between attempts: a failed starter is tried again at least this often. */
export const starterRetryCapMs = 15 * 60_000;

/** How long after `attempts` failures in a row the next attempt is owed. */
export function starterRetryDelayMs(attempts: number): number {
  return Math.min(
    starterRetryBaseMs * 2 ** Math.max(0, attempts - 1),
    starterRetryCapMs,
  );
}

/**
 * How the Home Computer's queued start stands. `queued` has its place;
 * `waiting` is between attempts (keep the last place); `failed` is the
 * Computer's own named end of the wait; `ready` means the wait is over and the
 * seed should start it as usual.
 */
export type StarterHomeStartReading =
  | Readonly<{ state: "queued"; position: number }>
  | Readonly<{ state: "waiting" }>
  | Readonly<{ state: "failed"; reason: string }>
  | Readonly<{ state: "ready" }>;

/** How long a queued Computer's state may stay unreadable before the wait ends: its own 30 minute deadline plus a margin. */
export const starterQueuedReadBackstopMs = 35 * 60_000;

/** The queued Home Computer's state could not be read for {@link starterQueuedReadBackstopMs}. */
export class StarterHomeStateUnreadable extends Error {
  constructor(cause: unknown) {
    const minutes = Math.round(starterQueuedReadBackstopMs / 60_000);
    const why =
      cause instanceof Error ? cause.message.slice(0, 120) : "no reason given";
    super(
      `could not read your Computer's state for ${String(minutes)} minutes: ${why}`,
      { cause },
    );
    this.name = "StarterHomeStateUnreadable";
  }
}

/** The Home Computer's own start ended without running, for this plain reason. */
export class StarterHomeStartFailed extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "StarterHomeStartFailed";
  }
}

/** How long a seed that found its Home Computer queued waits before it asks again. */
export const starterQueuedRetryMs = 5_000;

/**
 * The Home Computer's start is waiting behind others for room on a full host.
 * A host's `seedHome` throws this instead of a failure: the seed waits and is
 * asked again, and the owner is told their place, not that anything failed.
 */
export class StarterHomeQueued extends Error {
  constructor(readonly position: number) {
    super(
      `The starter's Home Computer is queued at position ${String(position)}`,
    );
    this.name = "StarterHomeQueued";
  }
}

/** A create or Home seed that did not finish within its bound. */
export class StarterTimeout extends Error {
  constructor(readonly timeoutMs: number) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    super(
      `it did not answer within ${String(seconds)} second${seconds === 1 ? "" : "s"}`,
    );
    this.name = "StarterTimeout";
  }
}

/**
 * Where the starter stands, for the owner's first run: `starting` while its
 * create is owed or running, `unfunded` while the Team has no credit,
 * `seeding` while its Home seed is owed or running, `queued` while the Home
 * Computer's start waits for a free host slot (never reported as a failure),
 * `failed` with the plain reason of the last attempt (`agentId` null when the
 * create itself failed; the wake tries again on its own), `ready` once
 * seeded, `none` when there is no starter.
 */
export type StarterSeedStatus =
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "starting" }>
  | Readonly<{ state: "unfunded" }>
  | Readonly<{ state: "seeding"; agentId: string }>
  | Readonly<{ state: "queued"; agentId: string; position: number }>
  | Readonly<{ state: "ready"; agentId: string }>
  | Readonly<{
      state: "failed";
      agentId: string | null;
      reason: string;
      at: number;
    }>;

/** How an owner's read left the starter. */
export type StarterOffer =
  "owed" | "unfunded" | "already-offered" | "team-not-empty";

const ledgerRowSchema = z.strictObject({
  version: z.number().int(),
  outcome: z.enum([
    "creating",
    "unfunded",
    "seed-pending",
    "created",
    "team-not-empty",
  ]),
  agent_id: z.string().nullable(),
  at: z.number(),
  attempt_at: z.number().nullable(),
  failure_reason: z.string().nullable(),
  failure_at: z.number().nullable(),
  queued_position: z.number().int().positive().nullable(),
  read_failed_since: z.number().int().nullable(),
  due_at: z.number().int().nullable(),
  attempts: z.number().int().nonnegative(),
  requested_by: z.string().nullable(),
  attempted_for: z.string().nullable(),
});

/** The stored list of owners a create attempt ran as. */
const attemptedForSchema = z.array(z.string().min(1)).max(16);

const ledgerColumnsSchema = z.array(z.object({ name: z.string() }));

/**
 * Open the one-row ledger in the host's own SQLite. A ledger stored before
 * the wake owned the work has no `due_at`: each unsettled row is made due
 * once, at its stored bound (now, for one that had failed), so a failed
 * starter is tried again without the owner's Retry.
 */
export function createStarterLedger(
  sql: WatchdogSqliteOwner["sql"],
): StarterLedgerStore {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS starter_agent (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, outcome TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, attempt_at INTEGER, failure_reason TEXT, failure_at INTEGER) STRICT",
  );
  // A ledger stored before attempts were durable has none of their columns.
  const columns = new Set(
    ledgerColumnsSchema
      .parse(sql.exec("PRAGMA table_info(starter_agent)").toArray())
      .map(({ name }) => name),
  );
  for (const [column, type] of [
    ["attempt_at", "INTEGER"],
    ["failure_reason", "TEXT"],
    ["failure_at", "INTEGER"],
    ["queued_position", "INTEGER"],
    ["read_failed_since", "INTEGER"],
    ["attempts", "INTEGER NOT NULL DEFAULT 0"],
    ["requested_by", "TEXT"],
    ["attempted_for", "TEXT"],
  ] as const)
    if (!columns.has(column))
      sql.exec(`ALTER TABLE starter_agent ADD COLUMN ${column} ${type}`);
  if (!columns.has("due_at")) {
    sql.exec("ALTER TABLE starter_agent ADD COLUMN due_at INTEGER");
    sql.exec(
      `UPDATE starter_agent SET due_at = CASE
        WHEN failure_reason IS NOT NULL OR attempt_at IS NULL THEN at
        WHEN queued_position IS NOT NULL THEN attempt_at + ${String(starterQueuedRetryMs)}
        ELSE attempt_at + ${String(starterTimeoutMs)} END
      WHERE outcome IN ('creating', 'seed-pending')`,
    );
  }
  return {
    read() {
      const row = sql
        .exec(
          "SELECT version, outcome, agent_id, at, attempt_at, failure_reason, failure_at, queued_position, read_failed_since, due_at, attempts, requested_by, attempted_for FROM starter_agent WHERE id = 1",
        )
        .toArray()[0];
      if (row === undefined) return undefined;
      const stored = ledgerRowSchema.parse(row);
      return {
        version: stored.version,
        outcome: stored.outcome,
        agentId: stored.agent_id,
        at: stored.at,
        attemptAt: stored.attempt_at,
        failure:
          stored.failure_reason === null || stored.failure_at === null
            ? null
            : { reason: stored.failure_reason, at: stored.failure_at },
        queuedPosition: stored.queued_position,
        readFailedSince: stored.read_failed_since,
        dueAt: stored.due_at,
        attempts: stored.attempts,
        requestedBy: stored.requested_by,
        attemptedFor:
          stored.attempted_for === null
            ? []
            : attemptedForSchema.parse(JSON.parse(stored.attempted_for)),
      };
    },
    record(row) {
      sql.exec(
        "INSERT INTO starter_agent(id, version, outcome, agent_id, at, attempt_at, failure_reason, failure_at, queued_position, read_failed_since, due_at, attempts, requested_by, attempted_for) VALUES(1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET outcome = excluded.outcome, agent_id = excluded.agent_id, attempt_at = excluded.attempt_at, failure_reason = excluded.failure_reason, failure_at = excluded.failure_at, queued_position = excluded.queued_position, read_failed_since = excluded.read_failed_since, due_at = excluded.due_at, attempts = excluded.attempts, requested_by = excluded.requested_by, attempted_for = excluded.attempted_for WHERE (starter_agent.outcome IN ('creating', 'unfunded') AND excluded.outcome IN ('creating', 'unfunded', 'seed-pending', 'created')) OR (starter_agent.outcome = 'seed-pending' AND excluded.outcome IN ('seed-pending', 'created') AND starter_agent.agent_id = excluded.agent_id)",
        row.version,
        row.outcome,
        row.agentId,
        row.at,
        row.attemptAt,
        row.failure?.reason ?? null,
        row.failure?.at ?? null,
        row.queuedPosition ?? null,
        row.readFailedSince ?? null,
        row.dueAt,
        row.attempts,
        row.requestedBy,
        JSON.stringify(row.attemptedFor ?? []),
      );
    },
  };
}

/** Reopen only an identified, settled starter for the host's one-time Home upgrade. */
export function repairStarterHome(
  sql: WatchdogSqliteOwner["sql"],
  agentId: string,
  requestedBy: string,
  now: number,
): void {
  const ledger = createStarterLedger(sql);
  if (ledger.read() === undefined)
    ledger.record({
      version: starterAgent.version,
      outcome: "seed-pending",
      agentId,
      at: now,
      attemptAt: null,
      failure: null,
      dueAt: now,
      attempts: 0,
      requestedBy,
    });
  else
    sql.exec(
      "UPDATE starter_agent SET outcome = 'seed-pending', agent_id = ?, due_at = ?, attempt_at = NULL, failure_reason = NULL, failure_at = NULL, attempts = 0, requested_by = ? WHERE id = 1 AND ((outcome = 'created' AND agent_id = ?) OR outcome = 'team-not-empty')",
      agentId,
      now,
      requestedBy,
      agentId,
    );
}

/**
 * An owner's read offers the starter if this Team never had its chance. It
 * runs in the read's own turn and only writes what is owed: the host's wake
 * does the create and the seed. A read by the owner also records whose create
 * it is, asks again for an unfunded Team, and with `retry` (the owner's
 * Retry) makes a failed attempt owed now. The host arms its wake for
 * {@link starterWake} afterwards.
 */
export function offerStarterAgent(
  host: StarterOfferHost,
  ownerId: string,
  options?: Readonly<{ retry?: boolean }>,
): StarterOffer {
  const now = (host.now ?? Date.now)();
  const row = host.ledger.read();
  if (row === undefined) {
    const empty = host.agentCount() === 0;
    host.ledger.record({
      version: starterAgent.version,
      outcome: empty ? "creating" : "team-not-empty",
      agentId: null,
      at: now,
      attemptAt: null,
      failure: null,
      dueAt: empty ? now : null,
      attempts: 0,
      requestedBy: empty ? ownerId : null,
    });
    return empty ? "owed" : "team-not-empty";
  }
  if (row.outcome === "created" || row.outcome === "team-not-empty")
    return "already-offered";
  // The owner's Retry makes a failed attempt owed now, and the owner sees it
  // start again instead of the old failure.
  if (options?.retry === true && row.failure !== null) {
    host.ledger.record({
      ...row,
      requestedBy: ownerId,
      failure: null,
      dueAt: now,
      attempts: 0,
    });
    return "owed";
  }
  // An unfunded Team is asked again on each owner's read.
  const owedNow = row.outcome === "unfunded" || row.dueAt === null;
  host.ledger.record({
    ...row,
    requestedBy: ownerId,
    dueAt: owedNow ? now : row.dueAt,
  });
  return row.outcome === "unfunded" ? "unfunded" : "owed";
}

/** When the wake next owes the starter work, or null. */
export function starterWake(ledger: StarterLedgerStore): number | null {
  const row = ledger.read();
  const due = row?.dueAt ?? null;
  if (row === undefined || due === null) return null;
  // A create acts for an owner; a row stored before that was recorded waits
  // for the owner's next read to name one.
  if (row.outcome !== "seed-pending" && row.requestedBy === null) return null;
  return due;
}

/** Where the starter stands, read from the ledger alone. */
export function starterSeedStatus(
  ledger: StarterLedgerStore,
): StarterSeedStatus {
  const row = ledger.read();
  if (row === undefined || row.outcome === "team-not-empty")
    return { state: "none" };
  const { agentId, failure } = row;
  if (row.outcome === "unfunded") return { state: "unfunded" };
  if (row.outcome === "creating")
    return failure === null
      ? { state: "starting" }
      : { state: "failed", agentId: null, ...failure };
  if (agentId === null) return { state: "none" };
  if (row.outcome === "created") return { state: "ready", agentId };
  if (failure !== null) return { state: "failed", agentId, ...failure };
  return row.queuedPosition == null
    ? { state: "seeding", agentId }
    : { state: "queued", agentId, position: row.queuedPosition };
}

/**
 * Settle `work` within `timeoutMs`: rejects with a `StarterTimeout` when it
 * runs out, while `work` itself carries on and records its own result.
 */
function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new StarterTimeout(timeoutMs));
    }, timeoutMs);
  });
  return Promise.race([work, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

function describe(host: StarterWorkHost, cause: unknown): string {
  const failure = decodeDoorFailure(cause);
  if (failure !== null)
    return describeDoorFailure(failure.code, 403, failure).body.error;
  if (host.describeSeedFailure !== undefined)
    return host.describeSeedFailure(cause);
  return cause instanceof Error
    ? cause.message
    : "the Computer did not say why";
}

/**
 * Record why `attempt` failed and when the next one is owed: the wake tries
 * again on its own, waiting longer after each failure. A row that has moved
 * on since keeps its state.
 */
function reportFailure(
  host: StarterWorkHost,
  attempt: StarterLedgerRow,
  cause: unknown,
) {
  host.report?.(cause);
  const now = (host.now ?? Date.now)();
  const attempts = attempt.attempts + 1;
  host.ledger.record({
    ...attempt,
    queuedPosition: null,
    readFailedSince: null,
    failure: { reason: describe(host, cause), at: now },
    attempts,
    dueAt: now + starterRetryDelayMs(attempts),
  });
}

/**
 * The seed with its one quiet retry; a second failure is the one that is
 * recorded. A Home Computer that is only queued is neither: the row keeps its
 * place in the queue and the seed is owed again shortly.
 */
async function seedWithQuietRetry(
  host: StarterWorkHost,
  attempt: StarterLedgerRow,
  agentId: string,
): Promise<void> {
  const waitInQueue = (position: number) => {
    const now = (host.now ?? Date.now)();
    // A place in line is never a failure, even one that follows a failure.
    host.ledger.record({
      ...attempt,
      failure: null,
      queuedPosition: position,
      attemptAt: now,
      dueAt: now + starterQueuedRetryMs,
    });
  };
  try {
    await host.seedHome(agentId);
  } catch (first: unknown) {
    if (first instanceof StarterHomeQueued) {
      waitInQueue(first.position);
      return;
    }
    // One quiet retry before anyone is told the seed failed; a second failure
    // is the one that is reported and recorded. The first is only noted.
    host.noteRetry?.(first);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, host.seedRetryMs ?? 1_000);
    });
    try {
      await host.seedHome(agentId);
    } catch (second: unknown) {
      if (second instanceof StarterHomeQueued) {
        waitInQueue(second.position);
        return;
      }
      throw second;
    }
  }
  host.ledger.record({
    ...attempt,
    outcome: "created",
    queuedPosition: null,
    readFailedSince: null,
    failure: null,
    dueAt: null,
    attempts: 0,
  });
}

/** The queued Home Computer's state, or the cause when it could not be read. */
async function readQueuedHome(
  peek: (agentId: string) => Promise<StarterHomeStartReading>,
  agentId: string,
): Promise<
  StarterHomeStartReading | Readonly<{ state: "unreadable"; cause: unknown }>
> {
  try {
    return await peek(agentId);
  } catch (cause) {
    return { state: "unreadable", cause };
  }
}

/**
 * Whether a queued Home Computer still holds the seed: its place is read
 * without starting it again. True when this wake is done with the row.
 */
async function waitedInQueue(
  host: StarterWorkHost,
  attempt: StarterLedgerRow,
  agentId: string,
): Promise<boolean> {
  if (attempt.queuedPosition == null || host.peekHome === undefined)
    return false;
  const reading = await readQueuedHome(host.peekHome, agentId);
  const now = (host.now ?? Date.now)();
  const later = now + starterQueuedRetryMs;
  if (reading.state === "unreadable") {
    const since = attempt.readFailedSince ?? now;
    if (now - since >= starterQueuedReadBackstopMs) {
      // The Computer's own deadline has long passed and we still cannot see
      // it: end the wait with a plain reason.
      reportFailure(
        host,
        attempt,
        new StarterHomeStateUnreadable(reading.cause),
      );
      return true;
    }
    // Reported once per stretch of failed reads, not on every ask.
    if (attempt.readFailedSince == null) host.report?.(reading.cause);
    host.ledger.record({ ...attempt, readFailedSince: since, dueAt: later });
    return true;
  }
  // A read that works ends the stretch of failures.
  const readable = { ...attempt, readFailedSince: null };
  if (reading.state === "queued") {
    host.ledger.record({
      ...readable,
      queuedPosition: reading.position,
      dueAt: later,
    });
    return true;
  }
  if (reading.state === "waiting") {
    host.ledger.record({ ...readable, dueAt: later });
    return true;
  }
  if (reading.state === "failed") {
    reportFailure(host, readable, new StarterHomeStartFailed(reading.reason));
    return true;
  }
  return false;
}

/** Run one owed Home seed, within the bound. */
async function seed(
  host: StarterWorkHost,
  row: StarterLedgerRow,
  agentId: string,
): Promise<void> {
  const now = (host.now ?? Date.now)();
  const timeoutMs = host.timeoutMs ?? starterTimeoutMs;
  // Owed again at the bound, so an attempt cut off by a restart is resumed.
  const attempt: StarterLedgerRow = {
    ...row,
    attemptAt: now,
    dueAt: now + timeoutMs,
  };
  let open: boolean;
  try {
    open = await host.maySeed();
  } catch (cause) {
    reportFailure(host, row, cause);
    return;
  }
  if (!open) {
    host.ledger.record({
      ...row,
      dueAt: null,
      failure: { reason: starterTeamClosed, at: now },
    });
    return;
  }
  host.ledger.record(attempt);
  if (await waitedInQueue(host, attempt, agentId)) return;
  try {
    await withDeadline(seedWithQuietRetry(host, attempt, agentId), timeoutMs);
  } catch (cause) {
    reportFailure(host, attempt, cause);
  }
}

/** Run one owed create, then the new Agent's Home seed. */
async function create(
  host: StarterWorkHost,
  row: StarterLedgerRow,
  ownerId: string,
): Promise<void> {
  const now = (host.now ?? Date.now)();
  const timeoutMs = host.timeoutMs ?? starterTimeoutMs;
  const earlier = row.attemptedFor ?? [];
  const attempt: StarterLedgerRow = {
    ...row,
    attemptAt: now,
    dueAt: now + timeoutMs,
    // Recorded before the create runs, so a receipt it commits always names
    // an owner listed here. The list keeps the newest owners.
    attemptedFor: [
      ...earlier.filter((owner) => owner !== ownerId),
      ownerId,
    ].slice(-16),
  };
  host.ledger.record(attempt);
  // The create records its own result, so one that lands after its bound
  // still moves the starter on.
  const landed = host
    .create(ownerId, {
      name: starterAgent.name,
      requestId: starterAgent.requestId,
      earlierOwners: earlier.filter((owner) => owner !== ownerId),
    })
    .then((result) => {
      if (result.status === "unfunded") {
        host.ledger.record({
          ...attempt,
          outcome: "unfunded",
          failure: null,
          dueAt: null,
          attempts: 0,
        });
        return null;
      }
      const next: StarterLedgerRow = {
        ...attempt,
        outcome: "seed-pending",
        agentId: result.agentId,
        failure: null,
        attempts: 0,
        dueAt: (host.now ?? Date.now)(),
      };
      host.ledger.record(next);
      return next;
    });
  let created: StarterLedgerRow | null;
  try {
    created = await withDeadline(landed, timeoutMs);
  } catch (cause) {
    reportFailure(host, attempt, cause);
    // Past its bound the create still runs: a later failure of its own is
    // reported too. A create that failed already was reported above.
    if (cause instanceof StarterTimeout)
      landed.catch((late: unknown) => {
        host.report?.(late);
      });
    return;
  }
  if (created?.agentId != null) await seed(host, created, created.agentId);
}

const running = new WeakSet<StarterLedgerStore>();

/**
 * Run what the ledger owes now, from the host's own wake: the create, then
 * the Home seed. Never from a read. A wake that finds a run already going
 * leaves it to finish: waiting on it could wait on itself, when the run's own
 * work wakes the host.
 */
export async function runStarterAgent(host: StarterWorkHost): Promise<void> {
  if (running.has(host.ledger)) return;
  running.add(host.ledger);
  try {
    await runOwed(host);
  } finally {
    running.delete(host.ledger);
  }
}

async function runOwed(host: StarterWorkHost): Promise<void> {
  const row = host.ledger.read();
  const due = starterWake(host.ledger);
  if (row === undefined || due === null || due > (host.now ?? Date.now)())
    return;
  if (row.outcome === "seed-pending") {
    if (row.agentId !== null) await seed(host, row, row.agentId);
    return;
  }
  if (row.requestedBy === null) return;
  let allowed: boolean;
  try {
    allowed = await host.mayCreate(row.requestedBy);
  } catch (cause) {
    // An unreadable owner is a failed attempt, owed again after its wait.
    reportFailure(host, row, cause);
    return;
  }
  if (!allowed) {
    // Nothing is created for someone who may no longer create it. The row
    // waits, with the reason, for a current owner's next read.
    host.ledger.record({
      ...row,
      requestedBy: null,
      dueAt: null,
      failure: { reason: starterRequesterGone, at: (host.now ?? Date.now)() },
    });
    return;
  }
  await create(host, row, row.requestedBy);
}

/** Why an owed Home seed waits: the Team is suspended or closed. */
export const starterTeamClosed = "this Team is not open right now";

/** Why a starter owed to someone who may no longer create it was not created. */
export const starterRequesterGone =
  "the person who asked for it can no longer add Agents to this Team";
