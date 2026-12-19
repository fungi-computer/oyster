import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import {
  FileRevisions,
  maxFileRevisionWaiters,
  maxFileRevisionWaitersPerCaller,
} from "../src/standalone/file-revision.js";
import { fileRevisionStream } from "../src/file-revision-stream.js";

function storage() {
  return fromNodeSqlite(new DatabaseSync(":memory:"));
}

/** Storage whose revision write fails, as a full or broken disk would. */
function failingWrites() {
  const owner = storage();
  return {
    sql: {
      exec: (
        statement: string,
        ...bindings: Parameters<typeof owner.sql.exec>[1][]
      ) => {
        if (statement.startsWith("INSERT")) throw new Error("disk I/O error");
        return owner.sql.exec(statement, ...bindings);
      },
    },
  };
}

const at = (revision: number) => ({ kind: "revision", revision }) as const;

describe("Computer file revisions", () => {
  it("never answers an older revision after the Computer restarts", async () => {
    const stored = storage();
    const before = new FileRevisions(stored);
    before.changed();
    before.changed();
    expect(await before.next("a", null, 0)).toEqual(at(2));
    // A restarted Durable Object starts a fresh owner over the same storage.
    const after = new FileRevisions(stored);
    expect(await after.next("a", null, 0)).toEqual(at(2));
    after.changed();
    expect(await after.next("a", null, 0)).toEqual(at(3));
  });

  it("raises the revision only for an operation the Computer accepted", async () => {
    const revisions = new FileRevisions(storage());
    await expect(
      revisions.around(
        () => {
          throw new Error("refused");
        },
        (accept) => {
          accept();
          return Promise.resolve("unreached");
        },
      ),
    ).rejects.toThrow("refused");
    expect(await revisions.next("a", null, 0)).toEqual(at(0));
    // An accepted operation that fails part way may still have changed files.
    await expect(
      revisions.around(
        () => undefined,
        (accept) => {
          accept();
          return Promise.reject(new Error("failed after writing"));
        },
      ),
    ).rejects.toThrow("failed after writing");
    expect(await revisions.next("a", null, 0)).toEqual(at(1));
  });

  it("keeps an operation's own outcome when raising the revision fails", async () => {
    const reported: unknown[] = [];
    const revisions = new FileRevisions(failingWrites(), (cause) =>
      reported.push(cause),
    );
    await expect(
      revisions.around(
        () => undefined,
        (accept) => {
          accept();
          return Promise.resolve("ran once");
        },
      ),
    ).resolves.toBe("ran once");
    await expect(
      revisions.around(
        () => undefined,
        (accept) => {
          accept();
          return Promise.reject(new Error("the command's own failure"));
        },
      ),
    ).rejects.toThrow("the command's own failure");
    expect(reported).toHaveLength(2);
  });

  it("keeps the revision in a strict table", () => {
    const owner = storage();
    new FileRevisions(owner).changed();
    const [table] = z
      .array(z.object({ sql: z.string() }))
      .parse(
        owner.sql
          .exec(
            "SELECT sql FROM sqlite_schema WHERE name = 'computer_file_revision'",
          )
          .toArray(),
      );
    expect(table?.sql).toMatch(/\)\s*STRICT$/u);
  });

  it("wakes a waiting watcher on the next change", async () => {
    const revisions = new FileRevisions(storage());
    const waiting = revisions.next("a", 0, 10_000);
    revisions.changed();
    expect(await waiting).toEqual(at(1));
    expect(await revisions.next("a", 1, 0)).toEqual(at(1));
  });

  it("lets one caller displace only its own waiters, never another caller's", async () => {
    const revisions = new FileRevisions(storage());
    // One App opening, abandoning and reopening streams as fast as it can.
    const churn = Array.from({ length: maxFileRevisionWaiters * 2 }, () =>
      revisions.next("churning", 0, 10_000),
    );
    // Its oldest waits end as displaced: their streams close, never re-wait.
    const displaced = churn.slice(0, -maxFileRevisionWaitersPerCaller);
    expect(await Promise.all(displaced)).toEqual(
      displaced.map(() => ({ kind: "displaced" })),
    );
    // A caller already holding its share is refused at open (429).
    expect(await revisions.next("churning", null, 0)).toEqual({
      kind: "full",
    });
    // The owner's Explorer still waits for the next change.
    const owner = revisions.next("owner", 0, 10_000);
    revisions.changed();
    expect(await owner).toEqual(at(1));
    expect(
      await Promise.all(churn.slice(-maxFileRevisionWaitersPerCaller)),
    ).toEqual(
      Array.from({ length: maxFileRevisionWaitersPerCaller }, () => at(1)),
    );
  });

  it("answers full to a new caller once every waiter slot is held", async () => {
    const revisions = new FileRevisions(storage());
    const callers = maxFileRevisionWaiters / maxFileRevisionWaitersPerCaller;
    const held = Array.from({ length: maxFileRevisionWaiters }, (_, index) =>
      revisions.next(`caller-${String(index % callers)}`, 0, 10_000),
    );
    // Checked before the first frame, so the route can answer 429.
    expect(await revisions.next("late", null, 0)).toEqual({ kind: "full" });
    expect(await revisions.next("late", 0, 10_000)).toEqual({ kind: "full" });
    revisions.changed();
    expect(await Promise.all(held)).toEqual(held.map(() => at(1)));
    expect(await revisions.next("late", null, 0)).toEqual(at(1));
  });
});

describe("Computer file revision stream", () => {
  async function frames(stream: ReadableStream<Uint8Array>) {
    return await new Response(stream).text();
  }

  it("carries only revision numbers and ends once the caller is refused", async () => {
    const answers = [4, 5];
    let admitted = 3;
    const text = await frames(
      fileRevisionStream(
        4,
        () => Promise.resolve(at(answers.shift() ?? 5)),
        () => Promise.resolve(admitted-- > 0),
      ),
    );
    expect(text).toBe(
      'event: revision\ndata: {"revision":4}\n\n' +
        ": alive\n\n" +
        'event: revision\ndata: {"revision":5}\n\n',
    );
  });

  it("sends nothing to a caller refused before the first frame", async () => {
    const text = await frames(
      fileRevisionStream(
        1,
        () => Promise.resolve(at(1)),
        () => Promise.resolve(false),
      ),
    );
    expect(text).toBe("");
  });

  it("ends a displaced stream instead of spinning, and refuses a sixth at open", async () => {
    const revisions = new FileRevisions(storage());
    let waits = 0;
    let admissions = 0;
    const next = (after: number | null, waitMs: number) => {
      waits += 1;
      return revisions.next("tabs", after, waitMs);
    };
    const stillAdmitted = () => {
      admissions += 1;
      return Promise.resolve(true);
    };
    // Five honest tabs open while none of them waits yet.
    const readers = [];
    for (let tab = 0; tab < 5; tab += 1) {
      const opening = await next(null, 0);
      if (opening.kind !== "revision") throw new Error("opening refused");
      readers.push(
        fileRevisionStream(opening.revision, next, stillAdmitted).getReader(),
      );
    }
    for (const reader of readers) await reader.read();
    // Each tab now waits for a change; the fifth wait displaces the first.
    const pending = readers.map((reader) => reader.read());
    expect(await pending[0]).toEqual({ done: true, value: undefined });
    expect(await next(null, 0)).toEqual({ kind: "full" });
    const settled = { waits, admissions };
    // No file changes: nothing else is asked of the Computer or the gate.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect({ waits, admissions }).toEqual(settled);
    expect(settled).toEqual({ waits: 11, admissions: 5 });
    revisions.changed();
    for (const read of pending.slice(1)) expect((await read).done).toBe(false);
    await Promise.all(readers.map((reader) => reader.cancel()));
  });

  it("ends cleanly when the Computer's waiter slots fill mid-stream", async () => {
    const text = await frames(
      fileRevisionStream(
        2,
        () => Promise.resolve({ kind: "full" } as const),
        () => Promise.resolve(true),
      ),
    );
    expect(text).toBe('event: revision\ndata: {"revision":2}\n\n');
  });
});
