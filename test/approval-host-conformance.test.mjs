import assert from "node:assert/strict";
import { URL } from "node:url";
import { capabilityHandle } from "../dist/page/capabilities.js";
import { test } from "node:test";
import { RpcStub } from "@fungi.computer/capnweb";
import { approvals } from "@fungi.computer/agar/approvals";
import { approvalCapability } from "../dist/approval-capability.js";
import {
  capabilityFixture,
  assertApprovalContractHandle,
  approvalHostConformance,
  createApprovalHostState,
  runHostConformance,
} from "../dist/testing/index.js";
import { oysterAppCapabilities } from "../dist/page/mount.js";

async function harness(context, legacy = false) {
  const state = await createApprovalHostState("oyster");
  const mount = new globalThis.AbortController();
  try {
    const fixture = await capabilityFixture({
      capabilities: ["approvals"],
      adapters: [approvalCapability(() => state.owner)],
    });
    const config = await (
      await fixture.app.request(
        "https://oyster.test/apps/capability-fixture/",
        { headers: { Accept: "application/json" } },
      )
    ).json();
    const requests = [];
    context.mock.method(globalThis, "fetch", (url, init) => {
      requests.push({ url: new URL(url, "https://oyster.test"), init });
      return fixture.app.request(
        new URL(url, "https://oyster.test").href,
        init,
      );
    });
    const offered = await oysterAppCapabilities({
      config,
      signal: mount.signal,
    });
    let handle = offered.find(({ id }) => id === approvals.id)?.handle;
    if (legacy) {
      const descriptor = config.capabilities.find(
        ({ id }) => id === approvals.id,
      );
      assert.ok(descriptor);
      handle = capabilityHandle(descriptor, config.installationId);
    } else assertApprovalContractHandle(handle);
    return {
      page: approvals.schema.parse(new RpcStub(handle)),
      state,
      mount,
      requests,
      revoke: () => fixture.removeDeclaration(),
      [Symbol.dispose]: () => {
        mount.abort();
        state[Symbol.dispose]();
      },
    };
  } catch (cause) {
    state[Symbol.dispose]();
    throw cause;
  }
}
for (const law of approvalHostConformance)
  test(`Oyster ${law.name}`, (context) =>
    runHostConformance(law, () => harness(context)));

for (const name of [
  "approvals reject actor-bearing input before egress with a typed cause",
  "approvals stop a retained page handle after mount cancellation",
])
  test(`conformance detects legacy drift: ${name}`, async (context) => {
    const law = approvalHostConformance.find((law) => law.name === name);
    assert.ok(law);
    await assert.rejects(
      runHostConformance(law, () => harness(context, true)),
      { name: "AssertionError" },
    );
  });
