import { runPreviewConsumerConformance } from "./preview-consumer.fixture.mjs";
import assert from "node:assert/strict";

/** The same Files preview laws, exercised against each real host. */
export async function runHostConformance(host) {
  const response = await host.read(
    new globalThis.URLSearchParams({
      path: "/workspace/preview.png",
      width: "64",
      format: "png",
      byteOffset: "0",
    }),
  );
  assert.equal(
    response.status,
    400,
    `${host.name}: a preview cannot also select a source byte window`,
  );
  const length = await host.read(
    new globalThis.URLSearchParams({
      path: "/workspace/preview.png",
      width: "64",
      byteLength: "1",
    }),
  );
  assert.equal(length.status, 400);
  for (const [stage, run] of [
    ["media", runPreviewMediaConformance],
    ["validator model", runPreviewValidatorModel],
    ["revocation", runPreviewRevocationConformance],
    ["bounds", runPreviewBoundsConformance],
    ["Inkcap consumer", runPreviewConsumerConformance],
  ]) {
    try {
      await run(host);
    } catch (cause) {
      throw new Error(`${host.name}: ${stage}`, { cause });
    }
  }
}

/** A bounded model of content replacement and validator replay. */
async function runPreviewValidatorModel(host) {
  const query = new globalThis.URLSearchParams({
    path: "/workspace/preview.png",
    width: "64",
    format: "png",
  });
  const validators = new Map();
  // Every pair of replacement/replay actions, including repeated invalid bytes.
  for (const before of ["red", "blue", "invalid"]) {
    for (const after of ["red", "blue", "invalid"]) {
      let previous;
      for (const content of [before, after]) {
        await host.write(host.sources[content]);
        const response = await host.read(
          query,
          previous ? { headers: { "If-None-Match": previous } } : {},
        );
        assert.equal(
          response.status,
          content === "invalid"
            ? 400
            : previous !== undefined && previous === validators.get(content)
              ? 304
              : 200,
          `${host.name}: ${before} -> ${after}, replay must describe the current decoded bytes`,
        );
        if (content === "invalid") {
          assert.equal(
            response.headers.get("Cache-Control"),
            "private, no-store",
          );
          assert.equal(response.headers.get("ETag"), null);
        } else {
          const etag = response.headers.get("ETag");
          assert.ok(etag);
          if (validators.has(content))
            assert.equal(etag, validators.get(content));
          validators.set(content, etag);
          previous = etag;
          if (response.status === 200) {
            assert.equal(
              (await host.info(await response.arrayBuffer())).width,
              64,
            );
          }
        }
      }
    }
  }
  await host.write(host.sources.red);
}

async function runPreviewMediaConformance(host) {
  const query = (settings) =>
    new globalThis.URLSearchParams({
      path: "/workspace/preview.png",
      ...settings,
    });
  for (const format of ["png", "webp", "jpeg"]) {
    const response = await host.read(query({ width: "64", format }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), `image/${format}`);
    assert.equal(
      response.headers.get("Cache-Control"),
      "private, max-age=0, must-revalidate",
    );
    const info = await host.info(await response.arrayBuffer());
    assert.equal(info.format, `image/${format}`);
    assert.equal(info.width, 64);
    assert.equal(info.height, 32);
  }
  for (const settings of [
    { width: "NaN" },
    { format: "exe" },
    { quality: "Infinity" },
  ]) {
    const response = await host.read(query(settings));
    assert.equal(response.status, 400);
    assert.match((await response.json()).reason, /width, quality, or format/);
  }
  const missing = await host.read(
    new globalThis.URLSearchParams({
      path: "/workspace/missing.png",
      width: "64",
    }),
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("Cache-Control"), "private, no-store");
  const clamped = await host.read(
    query({ width: "1", quality: "0", format: "webp" }),
  );
  const canonical = await host.read(
    query({ width: "64", quality: "1", format: "webp" }),
  );
  assert.equal(clamped.status, 200);
  assert.equal(
    clamped.headers.get("ETag"),
    canonical.headers.get("ETag"),
    "Equivalent normalized settings share a validator",
  );
  const maximum = await host.read(
    query({ width: "99999", quality: "999", format: "webp" }),
  );
  const canonicalMaximum = await host.read(
    query({ width: "4096", quality: "100", format: "webp" }),
  );
  assert.equal(maximum.status, 200);
  assert.equal(canonicalMaximum.status, 200);
  assert.ok(maximum.headers.get("ETag"));
  assert.equal(
    maximum.headers.get("ETag"),
    canonicalMaximum.headers.get("ETag"),
  );
  for (const response of [clamped, canonical, maximum, canonicalMaximum])
    assert.equal(
      (await host.info(await response.arrayBuffer())).format,
      "image/webp",
    );
  const originals = await host.read(query({}));
  assert.equal(originals.status, 200);
  assert.deepEqual(
    new Uint8Array(await originals.arrayBuffer()),
    host.sources.red,
  );
  assert.equal(originals.headers.get("Cache-Control"), "private, no-store");
  for (let round = 0; round < 2; round++) {
    const replies = await Promise.all(
      Array.from({ length: 4 }, () =>
        host.read(query({ width: "64", format: "png" })),
      ),
    );
    assert.deepEqual(
      replies.map((response) => response.status),
      [200, 200, 200, 200],
    );
    assert.equal(
      new Set(replies.map((response) => response.headers.get("ETag"))).size,
      1,
    );
    for (const response of replies) {
      const info = await host.info(await response.arrayBuffer());
      assert.equal(info.format, "image/png");
      assert.equal(info.width, 64);
      assert.equal(info.height, 32);
    }
  }
  for (const bytes of [
    new Uint8Array(),
    new globalThis.TextEncoder().encode("not an image"),
  ]) {
    await host.write(bytes);
    const refusal = await host.read(query({ width: "64" }));
    assert.equal(refusal.status, 400);
    assert.equal(refusal.headers.get("Cache-Control"), "private, no-store");
  }
  await host.write(host.sources.red);
}

async function runPreviewRevocationConformance(host) {
  const query = new globalThis.URLSearchParams({
    path: "/workspace/preview.png",
    width: "64",
    format: "png",
  });
  const first = await host.read(query);
  assert.equal(first.status, 200);
  const etag = first.headers.get("ETag");
  assert.ok(etag);
  await host.permit(false);
  try {
    const denied = await host.read(query, {
      headers: { "If-None-Match": etag },
    });
    assert.equal(
      denied.status,
      403,
      `${host.name}: a warm validator never bypasses revoked read authority`,
    );
  } finally {
    await host.permit(true);
  }
  assert.equal(
    (await host.read(query, { headers: { "If-None-Match": etag } })).status,
    304,
  );
}

async function runPreviewBoundsConformance(host) {
  const query = new globalThis.URLSearchParams({
    path: "/workspace/preview.png",
    width: "64",
  });
  await host.write(new Uint8Array(12 * 1024 * 1024 + 1));
  const encoded = await host.read(query);
  assert.equal(
    encoded.status,
    413,
    `${host.name}: reject encoded bytes beyond the preview limit`,
  );
  assert.equal(encoded.headers.get("Cache-Control"), "private, no-store");
  await host.write(await host.oversizedPixels());
  const decoded = await host.read(query);
  assert.equal(
    decoded.status,
    400,
    `${host.name}: reject decoded pixels beyond the preview limit`,
  );
  assert.match((await decoded.json()).reason, /pixel|dimensions/i);
  await host.write(host.sources.red);
}

export async function runUnavailablePreviewConformance(host) {
  const preview = await host.read(
    new globalThis.URLSearchParams({
      path: "/workspace/preview.png",
      width: "64",
    }),
  );
  assert.equal(preview.status, 503);
  assert.deepEqual(await preview.json(), {
    error: "unavailable",
    code: "image_preview_not_configured",
    reason: "Image previews are not configured on this host",
  });
  assert.equal(preview.headers.get("Cache-Control"), "private, no-store");
  const original = await host.read(
    new globalThis.URLSearchParams({ path: "/workspace/preview.png" }),
  );
  assert.equal(original.status, 200);
  assert.deepEqual(
    new Uint8Array(await original.arrayBuffer()),
    host.sources.red,
  );
  await runPreviewConsumerConformance(host, "image/png");
}
