import { Mycelium } from "@fungi.computer/mycelium";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import { Knapsack } from "@fungi.computer/knapsack";
import { expect, it } from "vitest";
import { createMemberUiConnection } from "../../src/member-ui.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const sessionId = "member-ui-session";
const claims = () =>
  new Request(`https://owner/browser/sessions/${sessionId}/browser/claims`, {
    method: "POST",
    body: "{}",
  });

it.each([false, true])(
  "member UI grants depend on channel ownership (%s)",
  async (channel) => {
    const connection = createMemberUiConnection({
      id: "member-ui",
      create: Knapsack.ui,
      hasSession: () => Promise.resolve(true),
      isChannelSession: () => channel,
    });
    const runtime = await Mycelium.make({
      sources: [connection.source],
      sandbox: directSandbox(() => Promise.resolve(null)),
      session: { sessionId },
    });
    const lease = await runtime.acquire();
    try {
      const paths = lease.catalog.list({}).results.map(({ path }) => path);
      expect(paths.includes("ui.discover")).toBe(!channel);
      expect(paths.includes("ui.execute")).toBe(!channel);
      expect((await connection.fetch(claims())).status).toBe(
        channel ? 404 : 400,
      );
    } finally {
      await lease.release();
      await runtime.close();
      await connection.close();
    }
  },
);

it("does not retain a host when its channel lookup fails", async () => {
  let failed = true;
  const cause = new Error("Channel metadata unavailable");
  const connection = createMemberUiConnection({
    id: "member-ui",
    create: Knapsack.ui,
    hasSession: () => Promise.resolve(true),
    isChannelSession: () => {
      if (failed) throw cause;
      return false;
    },
  });
  try {
    await expect(
      connection.source.acquire({
        session: { sessionId },
        invalidate: () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(cause);
    failed = false;
    expect((await connection.fetch(claims())).status).toBe(404);
  } finally {
    await connection.close();
  }
});

it("does not acquire UI after closing during channel classification", async () => {
  const entered = deferred<undefined>();
  const classified = deferred<boolean>();
  const connection = createMemberUiConnection({
    id: "member-ui",
    create: Knapsack.ui,
    hasSession: () => Promise.resolve(true),
    isChannelSession: () => {
      entered.resolve(undefined);
      return classified.promise;
    },
  });
  const acquiring = connection.source.acquire({
    session: { sessionId },
    invalidate: () => undefined,
    signal: new AbortController().signal,
  });
  await entered.promise;
  await connection.close();
  classified.resolve(false);
  await expect(
    acquiring.then(async (lease) => {
      await lease.release();
    }),
  ).rejects.toThrow("closed");
});

it("does not acquire UI after cancellation during channel classification", async () => {
  const entered = deferred<undefined>();
  const classified = deferred<boolean>();
  const controller = new AbortController();
  const connection = createMemberUiConnection({
    id: "member-ui",
    create: Knapsack.ui,
    hasSession: () => Promise.resolve(true),
    isChannelSession: () => {
      entered.resolve(undefined);
      return classified.promise;
    },
  });
  try {
    const acquiring = connection.source.acquire({
      session: { sessionId },
      invalidate: () => undefined,
      signal: controller.signal,
    });
    await entered.promise;
    const cause = new Error("Member left the Session");
    controller.abort(cause);
    classified.resolve(false);
    await expect(acquiring).rejects.toBe(cause);
  } finally {
    await connection.close();
  }
});

it("releases a borrowed UI lease when cancellation arrives during acquisition", async () => {
  const controller = new AbortController();
  const reason = new Error("The caller cancelled during UI acquisition");
  let releases = 0;
  const connection = createMemberUiConnection({
    id: "member-ui",
    hasSession: () => Promise.resolve(true),
    isChannelSession: () => false,
    create: (options) => {
      const live = Knapsack.ui(options);
      return {
        ...live,
        source: {
          ...live.source,
          acquire: async (context) => {
            const lease = await live.source.acquire(context);
            controller.abort(reason);
            return {
              ...lease,
              release: async () => {
                releases += 1;
                await lease.release();
              },
            };
          },
        },
      };
    },
  });
  let unexpected:
    Awaited<ReturnType<typeof connection.source.acquire>> | undefined;
  try {
    await expect(
      connection.source
        .acquire({
          session: { sessionId },
          invalidate: () => undefined,
          signal: controller.signal,
        })
        .then((lease) => {
          unexpected = lease;
          return lease;
        }),
    ).rejects.toBe(reason);
    expect(releases).toBe(1);
  } finally {
    await unexpected?.release();
    await connection.close();
  }
});
