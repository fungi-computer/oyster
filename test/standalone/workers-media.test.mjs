import { z } from "zod";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { test } from "node:test";
import { URL } from "node:url";
import { TextEncoder } from "node:util";
import { capabilityFixture } from "../../src/testing/index.ts";
import { mediaStorage } from "./workers-media.fixture.mjs";
import { fileCapabilities } from "../../src/files.ts";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: import.meta
          .resolve("@fungi.computer/oyster/testing/workers-runtime"),
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { r2FileSource } = await import("@fungi.computer/oyster/workers");
const { workersMedia, dispatchMediaBinding, standaloneImagePreview } =
  await import("../../src/standalone/media.ts");
const { createWorkersAiMediaProvider } =
  await import("@fungi.computer/darkroom/cloudflare");
const { appBackend: printsBackend } =
  await import("../../../../apps/prints/backend/methods.ts");
const { Prints } = await import("../../../../apps/prints/backend/index.ts");
const { createNativeSqliteOwnerFixture } =
  await import("../../../shiitake/test/fixtures/native-sqlite-owner.fixture.js");
const { appInstanceErrorCodeSchema } = await import("@fungi.computer/oyster");
const { instanceIds } = await import("@fungi.computer/nacre/app-permissions");
const { invocationFacts, createInvocationGate } =
  await import("@fungi.computer/oyster/invocation");
const { OysterBinding } = await import("../../src/standalone/instance.ts");
const { captureFrameBindingReply } =
  await import("@fungi.computer/oyster/cloudflare");
const { createFrameBindingWire } =
  await import("@fungi.computer/oyster/testing");
hooks.deregister();

test("retains one preview admission pipeline per Images binding", () => {
  const env = { IMAGES: {} };
  assert.equal(standaloneImagePreview(env), standaloneImagePreview(env));
  assert.equal(standaloneImagePreview({}), undefined);
});

// A deployed Oyster; a loopback origin has no Cloudflare account behind its AI binding.
const OYSTER_ORIGIN = "https://oyster.example";

const generation = {
  requestId: "media_request_000000000000000000001",
  destination: { path: "/image.png" },
  settings: {
    // A model the binding sends; Flux 2's REST route has its own proof below.
    model: "@cf/black-forest-labs/flux-1-schnell",
    prompt: "A mushroom",
    width: 1024,
    height: 1024,
  },
};

async function mediaFixture(env = {}) {
  const adapters = workersMedia(
    {
      ...env,
      OYSTER_ORIGIN,
      AI_GATEWAY_ID: "default",
      AI: {
        run: () => assert.fail("describing media must not call a provider"),
      },
      MEDIA_OPERATION: {
        getByName: () =>
          assert.fail("describing media must not create an operation"),
      },
    },
    { computerId: "computer-media", files: r2FileSource({}, "unused/") },
    "media-proof-tenant",
  );
  return capabilityFixture({
    capabilities: ["media.generation"],
    adapters,
  });
}

test("only an admitted App's owner can describe workspace media; anonymous callers and revoked declarations cannot", async () => {
  const fixture = await mediaFixture();
  const describe = (who) =>
    fixture.app.request("https://oyster.test/media/describe", {
      headers: { "X-Oyster-Installation": "capability-fixture", "x-who": who },
    });
  assert.equal((await describe("anonymous")).status, 401);
  const response = await describe("owner");
  assert.equal(response.status, 200);
  const description = await response.json();
  assert.equal(description.computerId, "computer-media");
  assert.equal(description.canGenerate, true);
  assert.ok(description.models.length > 0);
  assert.ok(
    description.models.every((model) => model.input.maxReferences === 0),
  );
  await fixture.removeDeclaration();
  assert.equal((await describe("owner")).status, 403);
});

for (const [name, env, offered] of [
  ["neither", {}, false],
  ["only the account", { AI_GATEWAY_ACCOUNT_ID: "account" }, false],
  ["only the token", { AI_GATEWAY_AUTH_TOKEN: "token" }, false],
  [
    "both",
    { AI_GATEWAY_ACCOUNT_ID: "account", AI_GATEWAY_AUTH_TOKEN: "token" },
    true,
  ],
]) {
  test(`offers Flux 2 only with its gateway settings: ${name}`, async () => {
    const fixture = await mediaFixture(env);
    const response = await fixture.app.request(
      "https://oyster.test/media/describe",
      {
        headers: {
          "X-Oyster-Installation": "capability-fixture",
          "x-who": "owner",
        },
      },
    );
    const ids = (await response.json()).models.map((model) => model.id);
    assert.equal(
      ids.includes("@cf/black-forest-labs/flux-2-klein-4b"),
      offered,
    );
    assert.ok(ids.includes("@cf/black-forest-labs/flux-1-schnell"));
  });
}

test("an admitted owner is quoted the provider cost of an exact request without dispatching anything", async () => {
  const fixture = await mediaFixture();
  const quote = (body, who = "owner") =>
    fixture.app.request("https://oyster.test/media/quote", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "x-who": who,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const settings = (model, extra = {}) => ({
    settings: {
      model,
      prompt: "A mushroom",
      width: 1024,
      height: 1024,
      ...extra,
    },
  });
  assert.equal(
    (await quote(settings("@cf/black-forest-labs/flux-1-schnell"), "anonymous"))
      .status,
    401,
  );
  const image = await quote(settings("@cf/black-forest-labs/flux-1-schnell"));
  assert.equal(image.status, 200);
  const { costMilliunits } = await image.json();
  assert.ok(Number.isInteger(costMilliunits) && costMilliunits > 0);
  // Video prices by its requested length: ten seconds cost more than five.
  const video = (durationSeconds) =>
    quote(
      settings("bytedance/seedance-2.0", {
        width: 1280,
        height: 720,
        durationSeconds,
      }),
    );
  const five = (await (await video(5)).json()).costMilliunits;
  const ten = (await (await video(10)).json()).costMilliunits;
  assert.ok(five > 0 && ten > five);
  assert.equal((await quote(settings("not-a-model"))).status, 400);
  assert.equal((await quote({ settings: {} })).status, 400);
});

test("the standalone Wrangler example defaults Prints to the account's AI Gateway", () => {
  const config = parse(
    readFileSync(
      new URL("../../examples/standalone/wrangler.jsonc", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(config.vars.AI_GATEWAY_ID, "default");
});

for (const filename of ["wrangler.jsonc", "wrangler.celld.jsonc"]) {
  test(`${filename}: generated bytes appear through the root-selected Computer file source and replay never dispatches twice`, async (t) => {
    const config = parse(
      readFileSync(
        new URL(`../../deploy/${filename}`, import.meta.url),
        "utf8",
      ),
    );
    const { bucket, operations } = mediaStorage(
      t,
      config.r2_buckets.map(({ binding }) => binding),
    );
    const files = r2FileSource(bucket, "selected-computer/");
    const workspace = { computerId: "computer-media", files };
    // Valid PNG: Darkroom embeds provenance before writing the workspace file.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGElEQVQokWPQiOohCTGMaogaDSWN4Zo0ACdDDhBPlkypAAAAAElFTkSuQmCC",
      "base64",
    );
    let dispatches = 0;
    const adapters = workersMedia(
      {
        OYSTER_ORIGIN,
        AI_GATEWAY_ID: "default",
        AI: {
          run: async () => {
            dispatches += 1;
            return { image: Buffer.from(png).toString("base64") };
          },
        },
        MEDIA_OPERATION: operations,
      },
      workspace,
      "media-proof-tenant",
    );
    const fixture = await capabilityFixture({
      capabilities: ["media.generation", "computer.list", "computer.readFile"],
      adapters: [...adapters, ...fileCapabilities(files)],
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "artist" },
          role: "owner",
        },
      }),
    });
    const headers = {
      "X-Oyster-Installation": "capability-fixture",
      "Content-Type": "application/json",
    };
    let savedBytes;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fixture.app.request("/media/generate", {
        method: "POST",
        headers,
        body: JSON.stringify(generation),
      });
      assert.equal(response.status, 200);
      const outcome = await response.json();
      assert.equal(outcome.kind, "succeeded", JSON.stringify(outcome));
      assert.deepEqual(outcome.result.destination, {
        computerId: "computer-media",
        path: "/image.png",
      });
      savedBytes ??= outcome.result.bytes;
      assert.equal(outcome.result.bytes, savedBytes);
    }
    assert.equal(dispatches, 1);
    const read = await fixture.app.request("/files/content?path=%2Fimage.png", {
      headers,
    });
    assert.equal(read.status, 200);
    const saved = new Uint8Array(await read.arrayBuffer());
    assert.equal(saved.length, savedBytes);
    assert.deepEqual(
      saved.slice(0, 8),
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const metadata = new globalThis.TextDecoder().decode(saved);
    assert.ok(metadata.includes("trainedAlgorithmicMedia"));
    assert.ok(!metadata.includes("fungi:prompt"));
    assert.ok(!metadata.includes(generation.settings.prompt));
    const listing = await fixture.app.request(
      "/files/list?path=%2F&limit=10&offset=0",
      { headers },
    );
    assert.deepEqual(
      (await listing.json()).entries.map(({ name }) => name),
      ["image.png"],
    );
  });
  test(`${filename}: Seedance polling finishes after the alarm retains its output, without redispatch`, async (t) => {
    const config = parse(
      readFileSync(
        new URL(`../../deploy/${filename}`, import.meta.url),
        "utf8",
      ),
    );
    const mp4 = Uint8Array.from([
      0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0,
      0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
    ]);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const providerReply = Promise.withResolvers();
    let dispatches = 0;
    const ai = {
      run: async () => {
        dispatches += 1;
        return providerReply.promise;
      },
    };
    let pickups = 0;
    t.mock.method(globalThis, "fetch", async (url) => {
      assert.equal(url, "https://media-results.example/clip.mp4");
      pickups += 1;
      if (pickups === 1) return new globalThis.Response(null, { status: 503 });
      return new globalThis.Response(mp4);
    });
    const { bucket, operations, runAlarms } = mediaStorage(
      t,
      config.r2_buckets.map(({ binding }) => binding),
      createWorkersAiMediaProvider(ai, { gateway: { id: "default" } }, {}),
    );
    const files = r2FileSource(bucket, "selected-computer/");
    const adapters = workersMedia(
      {
        AI: ai,
        OYSTER_ORIGIN,
        AI_GATEWAY_ID: "default",
        MEDIA_OPERATION: operations,
      },
      { computerId: "computer-media", files },
      "media-proof-tenant",
    );
    const fixture = await capabilityFixture({
      capabilities: ["media.generation", "computer.readFile"],
      adapters: [...adapters, ...fileCapabilities(files)],
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "artist" },
          role: "owner",
        },
      }),
    });
    const headers = {
      "X-Oyster-Installation": "capability-fixture",
      "Content-Type": "application/json",
    };
    const poll = async () => {
      const response = await fixture.app.request("/media/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...generation,
          destination: { path: "/clip.mp4" },
          settings: {
            model: "bytedance/seedance-2.0-mini",
            prompt: "A mushroom",
            width: 854,
            height: 480,
            durationSeconds: 5,
          },
        }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.equal((await poll()).kind, "pending");
    assert.equal(dispatches, 0);
    const alarm = runAlarms();
    // The alarm is independent of HTTP polling; the provider is still working.
    assert.equal((await poll()).kind, "pending");
    assert.equal(dispatches, 1);
    providerReply.resolve({
      state: "Completed",
      result: { video: "https://media-results.example/clip.mp4" },
    });
    const alarmResult = await Promise.allSettled([alarm]);
    assert.equal(alarmResult[0].status, "fulfilled");
    const bringingHome = await poll();
    assert.equal(bringingHome.kind, "bringing-home");
    assert.ok(bringingHome.retryAfterMs >= 1_000);
    assert.equal(pickups, 1);
    assert.equal(dispatches, 1);
    // Replay the same ID at the background lease boundary, as in the live receipt.
    t.mock.timers.tick(20 * 60 * 1000 + 1);
    await runAlarms();
    const outcome = await poll();
    assert.equal(outcome.kind, "succeeded", JSON.stringify(outcome));
    assert.equal(outcome.result.format, "mp4");
    assert.equal(alarmResult[0].status, "fulfilled");
    assert.deepEqual(await poll(), outcome);
    assert.equal(dispatches, 1);
    assert.equal(pickups, 2);
    const read = await fixture.app.request("/files/content?path=%2Fclip.mp4", {
      headers,
    });
    assert.equal(read.status, 200);
    assert.deepEqual(new Uint8Array(await read.arrayBuffer()), mp4);
  });
}

for (const [gateway, model] of [
  [undefined, generation.settings.model],
  [" ", generation.settings.model],
  // A named gateway without the account id and token Flux 2 needs.
  ["default", "@cf/black-forest-labs/flux-2-klein-4b"],
]) {
  test(`an unconfigured gateway is named without calling a provider (${String(gateway)}, ${model})`, async (t) => {
    const { bucket, operations } = mediaStorage(t);
    const bindings = {
      OYSTER_ORIGIN,
      AI: {
        run: () => assert.fail("missing gateway must not call a provider"),
      },
      MEDIA_OPERATION: operations,
    };
    if (gateway !== undefined) bindings.AI_GATEWAY_ID = gateway;
    const adapters = workersMedia(
      bindings,
      {
        computerId: "computer-media",
        files: r2FileSource(bucket, "selected-computer/"),
      },
      "media-proof-tenant",
    );
    const fixture = await capabilityFixture({
      capabilities: ["media.generation"],
      adapters,
    });
    const response = await fixture.app.request("/media/generate", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...generation,
        settings: { ...generation.settings, model },
      }),
    });
    assert.equal(response.status, 200);
    const outcome = await response.json();
    assert.equal(outcome.kind, "failed", JSON.stringify(outcome));
    assert.equal(
      outcome.failure.message,
      "Images are not available right now. Set AI_GATEWAY_ID in your Oyster's configuration. Flux 2 pictures also need AI_GATEWAY_ACCOUNT_ID and AI_GATEWAY_AUTH_TOKEN.",
    );
    assert.equal(outcome.failure.provider.reason, "gateway_not_configured");
    assert.equal(outcome.failure.retryable, false);
  });
}

// The binding sends JSON models; a multipart one goes to the same gateway's
// REST API.
for (const model of [
  "@cf/black-forest-labs/flux-1-schnell",
  "@cf/black-forest-labs/flux-2-klein-4b",
]) {
  test(`Oyster sends ${model} through the AI_GATEWAY_ID gateway`, async (t) => {
    const { bucket, operations } = mediaStorage(t, ["APP_ARTIFACTS"]);
    const files = r2FileSource(bucket, "selected-computer/");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAlklEQVRogeXOMQEAIAzAsMqZJgSgBtGTkYMjf5rz7s/SAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gFtAcdLcQBrp4b3AAAAAElFTkSuQmCC",
      "base64",
    );
    let seenGateway;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const request = new globalThis.Request(input, init);
      const form = await request.formData();
      assert.equal(form.get("prompt"), generation.settings.prompt);
      seenGateway = { id: request.headers.get("cf-aig-gateway-id") };
      return globalThis.Response.json({
        result: { image: Buffer.from(png).toString("base64") },
      });
    });
    const adapters = workersMedia(
      {
        OYSTER_ORIGIN,
        AI: {
          run: async (_model, _input, options) => {
            seenGateway = options?.gateway;
            return { image: Buffer.from(png).toString("base64") };
          },
        },
        MEDIA_OPERATION: operations,
        AI_GATEWAY_ID: "bonsai-preview",
        AI_GATEWAY_ACCOUNT_ID: "fixture-account",
        AI_GATEWAY_AUTH_TOKEN: "fixture-token",
      },
      { computerId: "computer-media", files },
      "media-proof-tenant",
    );
    const fixture = await capabilityFixture({
      capabilities: ["media.generation", "computer.list", "computer.readFile"],
      adapters: [...adapters, ...fileCapabilities(files)],
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "artist" },
          role: "owner",
        },
      }),
    });
    const response = await fixture.app.request("/media/generate", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...generation,
        settings: { ...generation.settings, model },
      }),
    });
    assert.equal(response.status, 200);
    const outcome = await response.json();
    assert.equal(outcome.kind, "succeeded", JSON.stringify(outcome));
    assert.deepEqual(seenGateway, { id: "bonsai-preview" });
  });
}

test("media preserves safe provider facts without a private marker in its response body", async (t) => {
  const marker = "synthetic-private-oyster-provider-body";
  const { bucket, operations } = mediaStorage(t);
  let dispatches = 0;
  const adapters = workersMedia(
    {
      OYSTER_ORIGIN,
      AI_GATEWAY_ID: "default",
      AI: {
        run: () => {
          dispatches++;
          const cause = new Error(`3031: ${marker}`);
          cause.name = "InferenceUpstreamError";
          return Promise.reject(cause);
        },
      },
      MEDIA_OPERATION: operations,
    },
    { computerId: "computer-media", files: r2FileSource(bucket, "computer/") },
    "media-proof-tenant",
  );
  const fixture = await capabilityFixture({
    capabilities: ["media.generation"],
    adapters,
    authenticate: async () => ({
      kind: "admitted",
      principal: {
        actor: { kind: "member", memberId: "artist" },
        role: "owner",
      },
    }),
  });
  for (let replay = 0; replay < 2; replay++) {
    const response = await fixture.app.request("/media/generate", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(generation),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!body.includes(marker));
    assert.deepEqual(JSON.parse(body), {
      kind: "failed",
      failure: {
        message:
          "The model couldn't complete this generation, and it may still have been charged. Change the prompt or model and send again.",
        stage: "provider",
        code: "MEDIA_PROVIDER_FAILURE",
        retryable: false,
        provider: { category: "InferenceUpstreamError", code: 3031 },
      },
    });
  }
  assert.equal(dispatches, 1);
});

test("media refuses paths outside the workspace and forged Computer authority before dispatch", async () => {
  const fixture = await mediaFixture();
  for (const destination of [
    { path: "relative.png" },
    { path: "/../escaped.png" },
    { path: "/" },
    { path: "/image.png", computerId: "someone-elses-computer" },
  ]) {
    const response = await fixture.app.request(
      "https://oyster.test/media/generate",
      {
        method: "POST",
        headers: {
          "X-Oyster-Installation": "capability-fixture",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requestId: "media_request_000000000000000000001",
          destination,
          settings: {
            model: "@cf/black-forest-labs/flux-1-schnell",
            prompt: "A mushroom",
            width: 1024,
            height: 1024,
          },
        }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      kind: "failed",
      failure: {
        message: "Invalid workspace media request",
        stage: "settings",
        code: "INVALID_ARGUMENT",
        retryable: false,
      },
    });
  }
});

test("cancel acknowledges only an admitted workspace reference without dispatching or changing durable work", async (t) => {
  // A stop now asks the operation itself, so this needs a real one.
  const { bucket, operations } = mediaStorage(t);
  const adapters = workersMedia(
    {
      OYSTER_ORIGIN,
      AI_GATEWAY_ID: "default",
      AI: { run: () => assert.fail("a cancel must not call a provider") },
      MEDIA_OPERATION: operations,
    },
    { computerId: "computer-media", files: r2FileSource(bucket, "computer/") },
    "media-proof-tenant",
  );
  const fixture = await capabilityFixture({
    capabilities: ["media.generation"],
    adapters,
  });
  const cancel = (computerId) =>
    fixture.app.request("/media/cancel-attempt", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ requestId: generation.requestId, computerId }),
    });
  assert.equal((await cancel("another-computer")).status, 400);
  const response = await cancel("computer-media");
  assert.equal(response.status, 200);
  assert.equal(await response.json(), null);
});

test("Prints references use the captured Computer through native MEDIA and saved output replays without generation", async (t) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAlklEQVRogeXOMQEAIAzAsMqZJgSgBtGTkYMjf5rz7s/SAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gFtAcdLcQBrp4b3AAAAAElFTkSuQmCC",
    "base64",
  );
  const { bucket, operations } = mediaStorage(t);
  const files = r2FileSource(bucket, "computer-media/");
  await files.mkdir("/canon");
  await files.write("/canon/style.png", png);
  let dispatches = 0;
  const env = {
    MEDIA_OPERATION: operations,
    IMAGES: {
      info: async (stream) => {
        assert.deepEqual(
          new Uint8Array(await new globalThis.Response(stream).arrayBuffer()),
          Uint8Array.from(png),
        );
        return { format: "image/png", width: 64, height: 48 };
      },
      input: () => assert.fail("a bounded reference needs no resize"),
    },
    OYSTER_ORIGIN,
    AI_GATEWAY_ID: "default",
    AI_GATEWAY_ACCOUNT_ID: "fixture-account",
    AI_GATEWAY_AUTH_TOKEN: "fixture-token",
    AI: { run: () => assert.fail("a Flux 2 reference goes over REST") },
  };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    dispatches += 1;
    const form = await new globalThis.Request(input, init).formData();
    assert.equal(form.getAll("input_image_0").length, 1);
    const image = z
      .instanceof(globalThis.Blob)
      .parse(form.get("input_image_0"));
    assert.deepEqual(
      new Uint8Array(await image.arrayBuffer()),
      Uint8Array.from(png),
    );
    return globalThis.Response.json({
      result: { image: png.toString("base64") },
    });
  });
  const browser = await capabilityFixture({
    capabilities: ["media.generation", "computer.list", "computer.readFile"],
    adapters: [
      ...workersMedia(
        env,
        { computerId: "computer-media", files },
        "media-proof-tenant",
      ),
      ...fileCapabilities(files),
    ],
  });
  const reads = t.mock.method(files, "read");
  const foreign = await browser.app.request("/media/generate", {
    method: "POST",
    headers: {
      "X-Oyster-Installation": "capability-fixture",
      "x-who": "owner",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...generation,
      requestId: "media_request_333333333333333333333",
      settings: {
        ...generation.settings,
        references: [
          { computerId: "computer-other", path: "/canon/style.png" },
        ],
      },
    }),
  });
  assert.equal((await foreign.json()).kind, "failed");
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(dispatches, 0);

  const instanceId = instanceIds.instance.generate();
  const caller = {
    scope: { kind: "standalone", tenant: "default" },
    computerId: "computer-media",
    actor: { kind: "member", memberId: "artist" },
  };
  const facts = invocationFacts.fromCaller(
    {
      instanceId,
      selection: {
        instanceId,
        owner: { kind: "installation", id: "prints" },
        appId: "app_prints",
        releaseId: "rel_fixture",
        authorityVersion: 1,
      },
      artifactDigest: `sha256:${"1".repeat(64)}`,
      grants: [{ binding: "MEDIA", operations: ["models", "generate"] }],
      ancestry: [],
    },
    caller,
    { deadlineAt: Date.now() + 60000, grantExpiresAt: Date.now() + 60000 },
  );
  const gate = createInvocationGate({
    abortGuest: () => Promise.resolve(),
    close: () => Promise.resolve(),
  });
  const owner = createNativeSqliteOwnerFixture();
  t.after(() => owner.close());
  await gate.run(facts, {}, async (frame) => {
    const media = new OysterBinding(
      {
        props: {
          instanceId,
          binding: "MEDIA",
          frameId: frame.frameId,
        },
      },
      {
        ...env,
        INSTANCES: {
          getByName: () => ({
            bindingCall: (props, method, args) =>
              captureFrameBindingReply(() =>
                dispatchMediaBinding(
                  env,
                  frame,
                  props,
                  method,
                  args,
                  {
                    computerId: "computer-media",
                    files,
                  },
                  "media-proof-tenant",
                ),
              ),
          }),
        },
      },
    );
    const context = new Prints(
      { storage: owner.owner },
      createFrameBindingWire(appInstanceErrorCodeSchema.literals).wrap({
        MEDIA: media,
      }),
    );
    const input = {
      requestId: "media_request_111111111111111111111",
      settings: {
        model: "@cf/black-forest-labs/flux-2-klein-4b",
        prompt: "A mushroom in this style",
        width: 1024,
        height: 1024,
        references: [{ path: "/canon/style.png" }],
      },
    };
    const { models } = await printsBackend.call(
      "listModels",
      {},
      context,
      caller,
    );
    assert.ok(Array.isArray(models));
    assert.ok(models.length > 0);
    for (const model of models) {
      assert.equal(model.priceEstimate.kind, "estimate");
      assert.equal(model.priceEstimate.basis, "provider-cost");
      assert.equal(model.priceEstimate.settings.model, model.id);
      assert.ok(model.priceEstimate.costMilliunits >= 0);
    }
    const output = await printsBackend.call(
      "generateImage",
      input,
      context,
      caller,
    );
    assert.equal(output.format, "png", JSON.stringify(output));
    assert.match(output.receipt, /charge \$/u);
    assert.equal(output.destination.computerId, "computer-media");
    assert.ok(output.destination.path.startsWith("/workspace/prints/"));
    const saved = await files.read(output.destination.path);
    assert.equal(saved.length, output.bytes);
    assert.deepEqual(saved.slice(0, 8), Uint8Array.from(png.slice(0, 8)));
    assert.deepEqual(
      await printsBackend.call("generateImage", input, context, caller),
      output,
    );
    assert.equal(dispatches, 1);
    const refused = await printsBackend.call(
      "generateImage",
      {
        ...input,
        requestId: "media_request_222222222222222222222",
        settings: {
          ...input.settings,
          model: "@cf/black-forest-labs/flux-1-schnell",
        },
      },
      context,
      caller,
    );
    assert.equal(refused.error, "INVALID_ARGUMENT");
    assert.equal(refused.stage, "settings");
    assert.equal(dispatches, 1);
  });
});

test("a local trial has no account behind its AI binding, so generation reports setup, not a provider failure", async () => {
  const adapters = workersMedia(
    {
      OYSTER_ORIGIN: "http://localhost:8787",
      AI: { run: () => assert.fail("a trial must not reach the provider") },
      MEDIA_OPERATION: {
        getByName: () => assert.fail("a trial must not create an operation"),
      },
    },
    { computerId: "computer-media", files: r2FileSource({}, "unused/") },
    "media-proof-tenant",
  );
  const fixture = await capabilityFixture({
    capabilities: ["media.generation"],
    adapters,
  });
  const headers = {
    "X-Oyster-Installation": "capability-fixture",
    "Content-Type": "application/json",
  };
  const response = await fixture.app.request("/media/generate", {
    method: "POST",
    headers,
    body: JSON.stringify(generation),
  });
  const outcome = await response.json();
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.failure.code, "SETUP_REQUIRED");
  assert.equal(outcome.failure.need, "an image provider");
  assert.equal(outcome.failure.retryable, false);
  const described = await fixture.app.request("/media/describe", { headers });
  assert.equal((await described.json()).canGenerate, false);
});

const DAILY_LIMIT_COPY =
  "Today's spending limit for this Oyster is used up. It resets at 00:00 UTC.";

/** A deployed-shaped Oyster with the daily media limit var set to `limit`. */
async function dailyLimitFixture(t, limit) {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAlklEQVRogeXOMQEAIAzAsMqZJgSgBtGTkYMjf5rz7s/SAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gEtHdDSAS0d0NIBLR3Q0gFtAcdLcQBrp4b3AAAAAElFTkSuQmCC",
    "base64",
  );
  const { bucket, operations } = mediaStorage(t);
  let dispatches = 0;
  const adapters = workersMedia(
    {
      OYSTER_ORIGIN,
      AI_GATEWAY_ID: "default",
      AI: {
        run: async () => {
          dispatches += 1;
          return { image: Buffer.from(png).toString("base64") };
        },
      },
      MEDIA_OPERATION: {
        getByName: (name) =>
          name === "oyster-daily-media-meter"
            ? operations.getMeterByName(name)
            : operations.getByName(name),
      },
      OYSTER_DAILY_MEDIA_LIMIT_USD: limit,
    },
    {
      computerId: "computer-media",
      files: r2FileSource(bucket, "selected-computer/"),
    },
    "media-proof-tenant",
  );
  const fixture = await capabilityFixture({
    capabilities: ["media.generation"],
    adapters,
    authenticate: async () => ({
      kind: "admitted",
      principal: {
        actor: { kind: "member", memberId: "artist" },
        role: "owner",
      },
    }),
  });
  const generate = (requestId) =>
    fixture.app.request("/media/generate", {
      method: "POST",
      headers: {
        "X-Oyster-Installation": "capability-fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...generation, requestId }),
    });
  return { generate, dispatches: () => dispatches };
}

test("a set daily media limit refuses generation before dispatch with one plain sentence", async (t) => {
  for (const limit of ["0", "not-a-number", ""]) {
    const { generate, dispatches } = await dailyLimitFixture(t, limit);
    const response = await generate("media_request_000000000000000000002");
    const body = await response.json();
    const failure = body.failure ?? body;
    assert.equal(failure.code ?? body.code, "DAILY_LIMIT_REACHED", limit);
    assert.equal(failure.message ?? failure.error, DAILY_LIMIT_COPY);
    assert.equal(dispatches(), 0, `limit ${JSON.stringify(limit)}`);
  }
});

test("a daily media limit with room admits generation, and an unset var stays unmetered", async (t) => {
  for (const limit of ["100", undefined]) {
    const { generate, dispatches } = await dailyLimitFixture(t, limit);
    const response = await generate("media_request_000000000000000000003");
    const outcome = await response.json();
    assert.equal(outcome.kind, "succeeded", JSON.stringify(outcome));
    assert.equal(dispatches(), 1);
  }
});

test("erase removes a file that landed after the erase and leaves a reused path alone", async () => {
  const { mediaWrittenDigest } =
    await import("@fungi.computer/darkroom/server");
  const { workspaceMediaRemove } =
    await import("../../src/standalone/media.ts");
  const files = new Map();
  const source = {
    read: (path) => Promise.resolve(files.get(path) ?? null),
    delete: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
  };
  const remove = workspaceMediaRemove(source);
  const written = new TextEncoder().encode("generated");
  const sha256 = await mediaWrittenDigest(written);
  // The generation's file lands after the erase began.
  files.set("/image.png", written);
  assert.equal(await remove("/image.png", { sha256 }), "removed");
  assert.equal(files.has("/image.png"), false);
  assert.equal(await remove("/image.png", { sha256 }), "absent");
  // The path was reused for something else.
  files.set("/image.png", new TextEncoder().encode("someone else's file"));
  assert.equal(await remove("/image.png", { sha256 }), "not-ours");
  assert.equal(files.has("/image.png"), true);
  await assert.rejects(remove("relative.png", { sha256 }));
});
