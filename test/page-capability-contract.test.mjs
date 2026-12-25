import { createFilePreview } from "@fungi.computer/darkroom/file-preview";
import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcStub } from "@fungi.computer/capnweb";
import { createCapabilityRegistry } from "@fungi.computer/agar";
import { computerReadFile } from "@fungi.computer/agar/computer";
import { fileCapabilities } from "../dist/files.js";
import { capabilityFixture } from "../dist/testing/index.js";
import {
  assertReadFileContractHandle,
  readFileContractCases,
  readFileContractFetch,
} from "../src/testing/page-capability-contract.ts";
import { oysterAppCapabilities } from "../dist/page/mount.js";

const previewService = () =>
  createFilePreview(() => async () => ({
    bytes: new globalThis.TextEncoder().encode("preview"),
    format: "webp",
    width: 512,
    height: 512,
  }));

async function harness(context, law, drift = false) {
  const preview = previewService();
  const source = {
    read: async (path) =>
      path === "/large.png"
        ? new Uint8Array(12 * 1024 * 1024 + 1)
        : new Uint8Array([1, 2, 3]),
    readStream: async (path) => {
      const bytes = await source.read(path);
      return {
        body: new globalThis.Response(bytes).body,
        total: bytes.length,
        length: bytes.length,
      };
    },
    list: async () => null,
    write: () => Promise.reject(new Error("Read-only fixture")),
    delete: () => Promise.reject(new Error("Read-only fixture")),
    mkdir: () => Promise.reject(new Error("Read-only fixture")),
    replace: async () => ({ kind: "conflict" }),
  };
  const fixture = await capabilityFixture({
    computerId: "workspace",
    capabilities: [computerReadFile.id],
    adapters: fileCapabilities(source, law.preview ? preview : undefined),
  });
  const config = await (
    await fixture.app.request("https://oyster.test/apps/capability-fixture/", {
      headers: { Accept: "application/json" },
    })
  ).json();
  const requests = [];
  const fetch = readFileContractFetch(async (url, init) => {
    const target = new globalThis.URL(url, "https://oyster.test");
    if (target.pathname.startsWith("/apps/"))
      return globalThis.Response.json(config);
    if (drift)
      for (const key of ["width", "quality", "format"])
        target.searchParams.delete(key);
    if (law.denied) init.headers.set("X-Oyster-Installation", "unadmitted");
    return fixture.app.request(target.href, init);
  }, requests);
  context.mock.method(globalThis, "fetch", fetch);
  const controller = new globalThis.AbortController();
  context.after(() => controller.abort());
  const offered = await oysterAppCapabilities({
    config,
    signal: controller.signal,
  });
  const handle = offered.find(({ id }) => id === computerReadFile.id)?.handle;
  assertReadFileContractHandle(handle);
  const capabilities = createCapabilityRegistry();
  capabilities.provide(
    computerReadFile,
    computerReadFile.schema.parse(new RpcStub(handle)),
  );
  return { capabilities, requests };
}
for (const law of readFileContractCases) {
  test(law.name, async (context) => law.run(await harness(context, law)));
}
for (const name of [
  "resize uses a flat query and preview caching",
  "missing preview service returns 503 then original",
]) {
  test(`detects host drift: ${name}`, async (context) => {
    const law = readFileContractCases.find((law) => law.name === name);
    await assert.rejects(law.run(await harness(context, law, true)));
  });
}

import { computerSlots } from "../src/computer.ts";
import { operationLabel } from "@fungi.computer/nacre/app-permissions";
import { appBackendBindingKinds } from "@fungi.computer/puffball/app";
import { mediaSlot } from "../src/media.ts";
import {
  assertComputerContractHandles,
  computerContractCases,
  computerContractReply,
} from "../src/testing/page-capability-contract.ts";

async function computerHandles() {
  const descriptors = Object.values(computerSlots).filter(
    (d) => d.id !== "computer.terminal" && d.id !== "computer.readFile",
  );
  return oysterAppCapabilities({
    config: {
      installationId: "proof",
      computerId: "computer-one",
      capabilities: descriptors,
    },
  });
}

test("detects a second Computer registration after the shared handle", async () => {
  const handles = await computerHandles();
  const list = handles.find(({ id }) => id === computerSlots.list.id);
  assert.ok(list);
  assert.throws(
    () => assertComputerContractHandles([...handles, list]),
    /exactly one computer\.list/,
  );
});

for (const law of computerContractCases) {
  test(law.name, async (context) => {
    const requests = [];
    context.mock.method(globalThis, "fetch", async (input, init = {}) => {
      const url = new globalThis.URL(input, "https://oyster.test");
      requests.push({ url, init });
      return computerContractReply(url, init);
    });
    const handles = await computerHandles();
    assertComputerContractHandles(handles);
    await law.run({ handles, requests, logs: true });
  });
}

import { agentCapabilities } from "../dist/agents.js";
import {
  agentPageFixture,
  assertAgentPageContract,
} from "../src/testing/page-capability-contract.ts";

async function agentPage(context, descriptors) {
  const fixture = agentPageFixture(false);
  context.mock.method(globalThis, "fetch", fixture.fetch);
  const handles = await oysterAppCapabilities({
    config: { installationId: "grove", capabilities: descriptors },
    signal: new globalThis.AbortController().signal,
  });
  return { handles, fixture };
}

test("Oyster serves the shared Agent page contract", async (context) => {
  const { handles, fixture } = await agentPage(context, agentCapabilities({}));
  await assertAgentPageContract(handles, fixture, false);
});
test("Oyster registers all and only the advertised Agent capabilities", async (context) => {
  const descriptors = agentCapabilities({});
  const { handles } = await agentPage(context, descriptors);
  assert.deepEqual(
    handles
      .map((h) => h.id)
      .filter((id) => id.startsWith("agent."))
      .sort(),
    descriptors.map((d) => d.id).sort(),
  );
});

test("a single Agent descriptor grants no sibling handles", async () => {
  for (const descriptor of agentCapabilities({})) {
    const handles = await oysterAppCapabilities({
      config: { installationId: "grove", capabilities: [descriptor] },
      signal: new globalThis.AbortController().signal,
    });
    assert.deepEqual(
      handles.map((entry) => entry.id).filter((id) => id.startsWith("agent.")),
      [descriptor.id],
    );
  }
});

import {
  appPageFixture,
  assertAppPageContract,
} from "../src/testing/page-capability-contract.ts";
test("Oyster honors the shared backend, methods and storage contract", async (context) => {
  const fixture = appPageFixture();
  context.mock.method(globalThis, "fetch", fixture.fetch);
  const handles = await oysterAppCapabilities({
    config: {
      installationId: "grove",
      storage: true,
      backendUrl: "/invoke",
      methodsUrl: "/methods/",
      capabilities: [],
    },
    signal: fixture.mount.signal,
  });
  await assertAppPageContract(handles, fixture);
});

test("marks a file the Computer could not be asked about, original and preview alike", async () => {
  let savedCopy = true;
  const bytes = new Uint8Array([1, 2, 3]);
  const unused = () => Promise.reject(new Error("Read-only fixture"));
  const fixture = await capabilityFixture({
    computerId: "workspace",
    capabilities: [computerReadFile.id],
    adapters: fileCapabilities(
      {
        read: async () => bytes,
        readStream: async () => ({
          body: new globalThis.Response(bytes).body,
          total: bytes.length,
          length: bytes.length,
          savedCopy,
        }),
        list: async () => null,
        write: unused,
        delete: unused,
        mkdir: unused,
        replace: unused,
      },
      previewService(),
    ),
  });
  const page = await fixture.app.request(
    "https://oyster.test/apps/capability-fixture/",
    { headers: { Accept: "application/json" } },
  );
  const { installationId } = await page.json();
  const mark = async (query) => {
    const response = await fixture.app.request(
      `https://oyster.test/files/content?path=/photo.png${query}`,
      { headers: { "X-Oyster-Installation": installationId } },
    );
    assert.equal(response.status, 200);
    return response.headers.get("X-Fungi-Saved-Copy");
  };
  assert.equal(await mark(""), "1");
  assert.equal(await mark("&width=512&format=webp"), "1");
  savedCopy = false;
  assert.equal(await mark(""), null);
  assert.equal(await mark("&width=512&format=webp"), null);
});

test("has a plain name for every Agent, Computer and media call a host offers", () => {
  const unnamed = [
    ...agentCapabilities({}),
    ...Object.values(computerSlots),
    mediaSlot,
  ].flatMap((capability) =>
    Object.keys(capability.methods)
      .map((method) => `route:${capability.id}:${method}`)
      .filter((operation) => operationLabel(operation) === null),
  );
  assert.deepEqual(unnamed, []);
});

test("has a plain name for every backend call that needs a permission", () => {
  const unnamed = Object.values(appBackendBindingKinds).flatMap((binding) =>
    Object.entries(binding.operations)
      .filter(([, operation]) => operation.requires.length > 0)
      .map(([name]) => `binding:${binding.name}:${name}`)
      .filter((operation) => operationLabel(operation) === null),
  );
  assert.deepEqual(unnamed, []);
});
