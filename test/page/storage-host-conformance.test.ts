import { afterEach, expect, it, vi } from "vitest";
import { EventSource } from "eventsource";
import { RpcStub } from "@fungi.computer/capnweb";
import { appStorage } from "@fungi.computer/agar/storage";
import {
  capabilityFixture,
  createStorageHostState,
  createStorageHostTransport,
  storageHostConformance,
  storageHostResult,
  runHostConformance,
  type StorageHostHarness,
} from "@fungi.computer/oyster/testing";
import { oysterAppConfigSchema } from "../../src/page-config.js";
import { oysterAppCapabilities } from "../../src/page/mount.js";
import { storageWatchStream } from "../../src/storage-watch-stream.js";
import * as Schema from "effect/Schema";

afterEach(() => vi.unstubAllGlobals());

async function harness(): Promise<StorageHostHarness> {
  const state = createStorageHostState();
  const mount = new AbortController();
  const sources = new Set<EventSource>();
  try {
    const fixture = await capabilityFixture({
      capabilities: [],
      adapters: [],
      authenticate: () =>
        Promise.resolve({
          kind: "admitted",
          principal: {
            actor: { kind: "member", memberId: "member" },
            role: "owner",
          },
        }),
      storage: {
        keys: state.keys,
        workbench: {
          directory: () => Promise.resolve({ apps: [], roles: {} }),
          storage: () => ({
            read: (key) => storageHostResult(state.view.read(key)),
            write: (input) => storageHostResult(state.view.write(input)),
            reset: (input) => storageHostResult(state.view.reset(input)),
            claim: (input) => storageHostResult(state.view.claim(input)),
          }),
          watchStorage: (_member, watches) =>
            Promise.resolve(
              storageWatchStream(watches, async ([, key]) => {
                const read = await storageHostResult(state.view.read(key));
                return read.kind === "rejected"
                  ? read
                  : { kind: "accepted", value: state.view.events(key) };
              }),
            ),
        },
      },
    });
    const config = Schema.decodeUnknownSync(oysterAppConfigSchema)(
      await (
        await fixture.app.request(
          "https://oyster.test/apps/capability-fixture/",
          { headers: { Accept: "application/json" } },
        )
      ).json(),
    );
    expect(config.storage).toBe(true);
    const transport = createStorageHostTransport((request) =>
      Promise.resolve(fixture.app.request(request)),
    );
    vi.stubGlobal("fetch", transport.fetcher);
    // The browser's shared-stream port uses the real maintained SSE parser,
    // with its Fetch calls routed to the real in-process Hono host.
    vi.stubGlobal(
      "EventSource",
      class extends EventSource {
        constructor(
          url: string | URL,
          options?: { withCredentials?: boolean },
        ) {
          super(new URL(url, "https://oyster.test"), {
            ...options,
            fetch: transport.fetcher,
          });
          sources.add(this);
        }
      },
    );
    const offered = await oysterAppCapabilities({
      config,
      signal: mount.signal,
    });
    const handle = offered.find(({ id }) => id === appStorage.id)?.handle;
    if (handle === undefined)
      throw new Error("The page did not register App storage");
    return {
      page: appStorage.schema.parse(new RpcStub(handle)),
      state,
      mount,
      transport,
      [Symbol.dispose]: () => {
        mount.abort();
        for (const source of sources) source.close();
        state[Symbol.dispose]();
      },
    };
  } catch (cause) {
    for (const source of sources) source.close();
    state[Symbol.dispose]();
    throw cause;
  }
}
for (const law of storageHostConformance)
  it(`Oyster ${law.name}`, () => runHostConformance(law, harness));
