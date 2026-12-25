import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { AppError } from "@fungi.computer/agar";
import {
  AppStorageError,
  type AppStorage,
  type AppStorageResult,
} from "@fungi.computer/agar/storage";
import { createAppStorage } from "../app-storage.js";
import type { HostConformanceCase } from "./approval-host-conformance.js";

/** Real SQLite and the production storage owner; both HTTP hosts bind this same member view. */
export function createStorageHostState() {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const store = createAppStorage({
    sql: owner.sql,
    commit: (body) =>
      Effect.try({
        try: () => owner.transactionSync(body),
        catch: (cause) =>
          cause instanceof Error
            ? cause
            : new Error("Storage transaction failed", { cause }),
      }),
  });
  const keys = [
    { key: "state", scopes: ["member"] as const, maxBytes: 1024 },
    { key: "large", scopes: ["member", "team"] as const, maxBytes: 65_536 },
  ];
  const native = store.open(() =>
    Effect.succeed({
      address: "capability-fixture",
      appId: "app_capability",
      memberId: "member",
      membershipVersion: 1,
      isOwner: true,
      keys,
      assertCurrent: () => undefined,
    }),
  );
  let watches = 0;
  const view = {
    ...native,
    events: (key: string) =>
      Stream.unwrap(
        Effect.sync(() => {
          watches += 1;
          return native.events(key).pipe(
            Stream.ensuring(
              Effect.sync(() => {
                watches -= 1;
              }),
            ),
          );
        }),
      ),
  };
  return {
    keys,
    view,
    activeWatches: () => watches,
    [Symbol.dispose]: () => {
      database.close();
    },
  };
}
/** The native owner state used by the shared contract laws. */
export type StorageHostState = ReturnType<typeof createStorageHostState>;

/** Run the production storage program without changing its domain refusal code. */
export function storageHostResult<A>(
  program: Effect.Effect<A, AppStorageError>,
): Promise<AppStorageResult<A>> {
  return Effect.runPromise(
    program.pipe(
      Effect.match({
        onSuccess: (value) => ({ kind: "accepted" as const, value }),
        onFailure: (cause) => cause.rejection,
      }),
    ),
  );
}

/** A native HTTP route with controlled transport faults, never a fake storage implementation. */
export function createStorageHostTransport(
  send: (request: Request) => Promise<Response>,
) {
  const requests: { request: Request; init: RequestInit }[] = [];
  let next:
    | {
        response?: Response;
        failure?: Error;
        gate?: Promise<void>;
        started?: () => void;
      }
    | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(
      input instanceof Request ? input : new URL(input, "https://oyster.test"),
      init,
    );
    requests.push({ request, init: init ?? {} });
    const fault = next;
    next = undefined;
    if (fault?.failure !== undefined) throw fault.failure;
    const response = await send(request);
    // Hono's in-process request does not implement Fetch cancellation. Bind
    // its body to the native Request signal, as a real network fetch does.
    const native =
      response.body === null
        ? response
        : new Response(
            response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>(),
              { signal: request.signal },
            ),
            response,
          );
    fault?.started?.();
    await fault?.gate;
    if (fault?.response !== undefined) {
      await native.body?.cancel();
      return fault.response;
    }
    return native;
  };
  return {
    fetcher,
    requests,
    replyNext: (response: Response) => {
      next = { response };
    },
    failNext: (failure: Error) => {
      next = { failure };
    },
    pauseNext() {
      const gate = Promise.withResolvers<undefined>();
      const started = Promise.withResolvers<undefined>();
      next = {
        gate: gate.promise,
        started: () => {
          started.resolve(undefined);
        },
      };
      return {
        started: started.promise,
        release: () => {
          gate.resolve(undefined);
        },
      };
    },
  };
}
/** The two page factories and their real native routes satisfy this same contract. */
export type StorageHostHarness = Disposable & {
  page: AppStorage;
  state: StorageHostState;
  mount: AbortController;
  transport: ReturnType<typeof createStorageHostTransport>;
};

async function eventually(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline)
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.ok(
    predicate(),
    "the native subscription must be released when its mount ends",
  );
}
function unavailable(cause: unknown): asserts cause is AppStorageError {
  assert.ok(
    cause instanceof AppStorageError,
    "the App receives its typed storage failure",
  );
  assert.equal(cause.code, "unavailable");
}

/** Runner-neutral laws through Agar's public SDK, real SQLite and each host's native HTTP grammar. */
export const storageHostConformance: readonly HostConformanceCase<StorageHostHarness>[] =
  [
    {
      name: "storage preserves revisions, CAS conflicts and reset history through native routes",
      async run(h) {
        const first = await h.page.write({
          key: "state",
          scope: "member",
          basedOn: null,
          value: { text: "draft" },
        });
        assert.deepEqual((await h.page.read("state")).value, { text: "draft" });
        await assert.rejects(
          h.page.write({
            key: "state",
            scope: "member",
            basedOn: null,
            value: "stale",
          }),
          { code: "conflict" },
        );
        const reset = await h.page.reset({
          key: "state",
          scope: "member",
          basedOn: first.revision,
        });
        assert.ok(reset.revision > first.revision);
        assert.equal((await h.page.read("state")).source, "none");
        await assert.rejects(
          h.page.write({
            key: "state",
            scope: "member",
            basedOn: first.revision,
            value: "stale",
          }),
          { code: "conflict" },
        );
        // The ADR allows 64 KiB per layer. A real maximum-size read carries
        // both layers and the resolved value, all below the response ceiling.
        const maximum = "x".repeat(65_534);
        await h.page.write({
          key: "large",
          scope: "team",
          basedOn: null,
          value: maximum,
        });
        const layer = await h.page.write({
          key: "large",
          scope: "member",
          basedOn: null,
          value: maximum,
        });
        const resolved = await h.page.read("large");
        assert.equal(
          resolved.value === maximum &&
            resolved.member?.value === maximum &&
            resolved.team?.value === maximum,
          true,
          "the maximum declared layers survive the shared response bound",
        );
        await assert.rejects(
          h.page.write({
            key: "large",
            scope: "member",
            basedOn: layer.revision,
            value: maximum + "x",
          }),
          { code: "too_large" },
        );
        assert.ok(
          h.transport.requests.every(
            ({ init }) =>
              Schema.decodeUnknownSync(
                Schema.Struct({ credentials: Schema.String }),
              )(init).credentials === "same-origin" &&
              init.cache === "no-store",
          ),
        );
      },
    },
    {
      name: "storage accepts a write that follows the write now stored, through native routes",
      async run(h) {
        // Each write is sent as an unanswered writer would: without the
        // revision the earlier one produced.
        const write = (
          value: string,
          names: Readonly<{ writeId?: string; follows?: string }>,
        ) =>
          h.page.write({
            key: "state",
            scope: "member",
            basedOn: null,
            value,
            ...names,
          });
        const first = await write("open", { writeId: "one" });
        const second = await write("closed", {
          writeId: "two",
          follows: "one",
        });
        assert.ok(second.revision > first.revision);
        assert.equal((await h.page.read("state")).value, "closed");
        await assert.rejects(write("late", { follows: "one" }), {
          code: "conflict",
        });
        // An unnamed write leaves nothing to follow.
        await h.page.write({
          key: "state",
          scope: "member",
          basedOn: second.revision,
          value: "unnamed",
        });
        await assert.rejects(write("late", { follows: "two" }), {
          code: "conflict",
        });
        assert.equal((await h.page.read("state")).value, "unnamed");
      },
    },
    {
      name: "storage concurrent claims settle on one SQLite value and retain native refusal codes",
      async run(h) {
        const claims = await Promise.all(
          ["one", "two"].map((value) =>
            h.page.claim({ key: "state", scope: "member", value }),
          ),
        );
        assert.equal(claims.filter((claim) => claim.claimed).length, 1);
        assert.equal(claims[0]?.value, claims[1]?.value);
        assert.equal(claims[0]?.revision, claims[1]?.revision);
        await assert.rejects(
          h.page.claim({ key: "state", scope: "team", value: "forbidden" }),
          { code: "scope_not_declared" },
        );
        await assert.rejects(h.page.read("missing"), {
          code: "undeclared_key",
        });
        const before = h.transport.requests.length;
        await assert.rejects(h.page.read(".."), (cause: unknown) => {
          assert.ok(cause instanceof AppStorageError);
          assert.equal(cause.code, "invalid");
          assert.ok(cause.cause instanceof Error);
          return true;
        });
        assert.equal(h.transport.requests.length, before);
      },
    },
    {
      name: "storage retains transport and malformed-response causes in typed SDK failures",
      async run(h) {
        const reason = new Error("Storage transport disconnected");
        h.transport.failNext(reason);
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "HOST_FAILURE");
          assert.equal(cause.cause.cause, reason);
          return true;
        });
        h.transport.replyNext(
          Response.json({
            kind: "accepted",
            value: "not a resolved storage value",
          }),
        );
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "PROTOCOL");
          assert.ok(cause.cause.cause instanceof Error);
          return true;
        });
        h.transport.replyNext(
          Response.json(
            { error: "Storage admission was refused" },
            { status: 403 },
          ),
        );
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "CAPABILITY_DENIED");
          assert.ok(cause.cause.cause instanceof Error);
          return true;
        });
        let cancelled = false;
        h.transport.replyNext(
          new Response(
            new ReadableStream<Uint8Array>({
              cancel: () => {
                cancelled = true;
              },
            }),
            { status: 503, headers: { "content-type": "text/html" } },
          ),
        );
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "HOST_FAILURE");
          assert.equal(cause.cause.retryable, true);
          assert.ok(cause.cause.cause instanceof TypeError);
          return true;
        });
        assert.equal(cancelled, true);
      },
    },
    {
      name: "storage rejects an oversized host response before JSON decoding",
      async run(h) {
        h.transport.replyNext(Response.json({ excess: "x".repeat(300_000) }));
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "PROTOCOL");
          assert.ok(cause.cause.cause instanceof RangeError);
          return true;
        });
      },
    },
    {
      name: "storage stops retained handles after mount cancellation without egress",
      async run(h) {
        const reason = new Error("App window closed");
        h.mount.abort(reason);
        await assert.rejects(h.page.read("state"), (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "CANCELLED");
          assert.equal(cause.cause.cause, reason);
          return true;
        });
        assert.equal(h.transport.requests.length, 0);
      },
    },
    {
      name: "storage rejects a late read response after its mount closed",
      async run(h) {
        const gate = h.transport.pauseNext();
        const pending = h.page.read("state");
        const checked = assert.rejects(pending, (cause: unknown) => {
          unavailable(cause);
          assert.ok(cause.cause instanceof AppError);
          assert.equal(cause.cause.code, "CANCELLED");
          return true;
        });
        try {
          await gate.started;
          h.mount.abort(new Error("App window closed during the read"));
        } finally {
          gate.release();
        }
        await checked;
      },
    },
    {
      name: "storage watches read real snapshots and release their native subscription on mount cancellation",
      async run(h) {
        const watch = await h.page.watch("state");
        try {
          assert.equal(watch.get().source, "none");
          const changed = Promise.withResolvers<undefined>();
          const stop = watch.subscribe((value) => {
            if (value.value === "saved") changed.resolve(undefined);
          });
          try {
            await h.page.write({
              key: "state",
              scope: "member",
              basedOn: null,
              value: "saved",
            });
            await changed.promise;
            assert.equal(watch.get().value, "saved");
          } finally {
            stop();
          }
          assert.equal(h.state.activeWatches(), 1);
          h.mount.abort(new Error("App window closed while watching"));
          await eventually(() => h.state.activeWatches() === 0);
        } finally {
          watch.close();
        }
      },
    },
  ];
