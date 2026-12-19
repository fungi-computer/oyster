import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { z } from "zod";
import type { FileRevisionAnswer } from "../files.js";

/** Most watchers one Computer holds at once; each is one open Explorer stream. */
export const maxFileRevisionWaiters = 32;
/**
 * Most watchers one caller (an App installation and its principal) holds on
 * one Computer. Its next wait displaces its own oldest, never anyone else's.
 */
export const maxFileRevisionWaitersPerCaller = 4;
/** Longest one wait holds the Computer before it answers the same revision. */
const maxFileRevisionWaitMs = 25_000;

/** Where a failed revision raise is reported; the operation's own outcome stands. */
export type FileRevisionFailure = (cause: unknown) => void;

const reportRevisionFailure: FileRevisionFailure = (cause) => {
  console.error("computer_file_revision_failed", cause);
};

/** How one wait ended: a change or its timeout, or a newer wait of the same caller. */
type WaitEnd = "woken" | "displaced";
type Waiter = (end: WaitEnd) => void;

const revisionRows = z.array(
  z.object({ revision: z.number().int().nonnegative() }),
);

/**
 * One Computer's file revision: a number that only grows, raised after every
 * accepted operation that may change the Workspace. It is stored, so a
 * Computer that restarts never answers an older revision than it gave out. It
 * says only that something may have changed, never what.
 */
export class FileRevisions {
  /** The Computer's own SQLite, where its last file revision outlives a restart. */
  readonly #owner: Pick<WatchdogSqliteOwner, "sql">;
  readonly #fail: FileRevisionFailure;
  /** Each caller's waiters, oldest first. */
  readonly #waiters = new Map<string, Waiter[]>();
  #held = 0;
  #revision: number | undefined;

  constructor(
    owner: Pick<WatchdogSqliteOwner, "sql">,
    report: FileRevisionFailure = reportRevisionFailure,
  ) {
    this.#owner = owner;
    this.#fail = report;
  }

  #current(): number {
    if (this.#revision === undefined) {
      this.#owner.sql.exec(
        "CREATE TABLE IF NOT EXISTS computer_file_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL) STRICT",
      );
      const [stored] = revisionRows.parse(
        this.#owner.sql
          .exec("SELECT revision FROM computer_file_revision WHERE id = 1")
          .toArray(),
      );
      this.#revision = stored?.revision ?? 0;
    }
    return this.#revision;
  }

  /** Raise the revision and wake every waiter. */
  changed(): void {
    const next = this.#current() + 1;
    this.#owner.sql.exec(
      "INSERT INTO computer_file_revision (id, revision) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET revision = excluded.revision",
      next,
    );
    this.#revision = next;
    // Each wake removes itself from the map, so wake a snapshot.
    const waking = Array.from(this.#waiters.values()).flat();
    for (const wake of waking) wake("woken");
  }

  /**
   * Run one Workspace operation. Once `accept` admitted it, the revision rises
   * when it ends, even if it failed part way: a refused call changes nothing.
   * A failed raise is reported and never replaces the operation's outcome, so
   * nobody retries a command that already ran.
   */
  async around<A>(
    accept: () => void,
    run: (accept: () => void) => Promise<A>,
  ): Promise<A> {
    // Set inside the callback, so the flag lives in an object the checker
    // does not narrow.
    const admission = { accepted: false };
    try {
      return await run(() => {
        accept();
        admission.accepted = true;
      });
    } finally {
      if (admission.accepted) this.#raiseAfter();
    }
  }

  #raiseAfter(): void {
    try {
      this.changed();
    } catch (cause) {
      this.#fail(cause);
    }
  }

  /**
   * The current revision once it differs from `after`, or after `waitMs`
   * (at most 25 s) with the same one. `null` opens a
   * stream: it answers the current revision at once, or `full` (429) while
   * this caller already holds its share or every slot is held. A wait from a
   * caller at its share displaces that caller's oldest wait, which answers
   * `displaced` so its stream ends rather than waiting again.
   */
  async next(
    caller: string,
    after: number | null,
    waitMs: number,
  ): Promise<FileRevisionAnswer> {
    const current = this.#current();
    const mine = this.#waiters.get(caller) ?? [];
    const everySlotHeld = this.#held >= maxFileRevisionWaiters;
    if (after === null)
      return mine.length >= maxFileRevisionWaitersPerCaller ||
        (mine.length === 0 && everySlotHeld)
        ? { kind: "full" }
        : { kind: "revision", revision: current };
    if (mine.length === 0 && everySlotHeld) return { kind: "full" };
    if (after !== current) return { kind: "revision", revision: current };
    if (mine.length >= maxFileRevisionWaitersPerCaller || everySlotHeld)
      mine[0]?.("displaced");
    const ended = await new Promise<WaitEnd>((resolve) => {
      const wake: Waiter = (end) => {
        clearTimeout(timer);
        const waiters = this.#waiters.get(caller) ?? [];
        const index = waiters.indexOf(wake);
        if (index === -1) return;
        waiters.splice(index, 1);
        if (waiters.length === 0) this.#waiters.delete(caller);
        this.#held -= 1;
        resolve(end);
      };
      const timer = setTimeout(
        () => {
          wake("woken");
        },
        Math.max(0, Math.min(waitMs, maxFileRevisionWaitMs)),
      );
      const waiters = this.#waiters.get(caller) ?? [];
      waiters.push(wake);
      this.#waiters.set(caller, waiters);
      this.#held += 1;
    });
    return ended === "displaced"
      ? { kind: "displaced" }
      : { kind: "revision", revision: this.#revision ?? current };
  }
}
