import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcStub } from "@fungi.computer/capnweb";
import { createCapabilityRegistry } from "@fungi.computer/agar";
import { appsOpen } from "@fungi.computer/agar/apps";
import {
  appOpenHostConformance,
  capabilityFixture,
  runHostConformance,
} from "../dist/testing/index.js";
import { oysterAppCapabilities } from "../dist/page/mount.js";

async function harness() {
  const fixture = await capabilityFixture({
    capabilities: ["apps.open"],
    adapters: [],
  });
  const config = await (
    await fixture.app.request("https://oyster.test/apps/capability-fixture/", {
      headers: { Accept: "application/json" },
    })
  ).json();
  assert.equal(config.appsOpen, true);
  const mount = new globalThis.AbortController();
  const opened = [];
  const roles = [];
  const offered = await oysterAppCapabilities({
    config,
    signal: mount.signal,
    appOpen: {
      open(input) {
        opened.push(input);
        return Promise.resolve();
      },
      role(role) {
        roles.push(role);
        return Promise.resolve(
          role === "files" ? { displayName: "Inkcap" } : null,
        );
      },
    },
  });
  const handle = offered.find(({ id }) => id === appsOpen.id)?.handle;
  assert.ok(handle);
  const capabilities = createCapabilityRegistry();
  capabilities.provide(appsOpen, appsOpen.schema.parse(new RpcStub(handle)));
  return {
    capabilities,
    mount,
    opened,
    roles,
    [Symbol.dispose]() {
      mount.abort();
    },
  };
}
for (const law of appOpenHostConformance)
  test(`Oyster ${law.name}`, () => runHostConformance(law, harness));
