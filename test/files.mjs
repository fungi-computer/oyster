/* global Request, ReadableStream, TextEncoder, TextDecoder, console */
import assert from "node:assert/strict";
import { expectOriginalFileConformance } from "./file-response-conformance.fixture.ts";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { Miniflare } from "miniflare";
import { fileCapabilities, normalizeFilePath } from "../dist/files.js";
import { capabilityFixture } from "../dist/testing/index.js";
import { r2FileSource } from "../dist/r2-files.js";

assert.equal(normalizeFilePath("/a//b/./c"), "/a/b/c");
assert.equal(normalizeFilePath("/a/../b"), null);
assert.equal(normalizeFilePath("relative"), null);
assert.equal(normalizeFilePath("/"), "/");

const stateRoot = fileURLToPath(
  new URL("../../../.botanical/r2-files/", import.meta.url),
);
mkdirSync(stateRoot, { recursive: true });
const state = mkdtempSync(join(stateRoot, "run-"));
const emulator = new Miniflare({
  port: 0,
  inspectorPort: 0,
  cf: false,
  enableDevRegistry: false,
  resourcePersistencePath: join(state, "storage"),
  resourceTmpPath: join(state, "tmp"),
  workers: [
    {
      config: {
        name: "files-fixture",
        compatibilityDate: "2026-09-04",
        manifest: {
          mainModule: "worker.js",
          modulesRoot: state,
          modules: {
            "worker.js": {
              type: "esm",
              contents:
                'export default { fetch() { return new Response("fixture"); } }',
            },
          },
        },
        env: { FILES: { type: "r2", name: "workspace-files" } },
      },
      dev: { rootPath: state },
    },
  ],
});
try {
  const bucket = await emulator.getR2Bucket("FILES", "files-fixture");
  const get = bucket.get.bind(bucket);
  let bufferedOriginalReads = 0;
  bucket.get = async (...args) => {
    const object = await get(...args);
    if (args[0].endsWith("/large.mp4") && object !== null) {
      const arrayBuffer = object.arrayBuffer.bind(object);
      object.arrayBuffer = () => {
        bufferedOriginalReads += 1;
        return arrayBuffer();
      };
    }
    return object;
  };
  const source = r2FileSource(bucket, "workspace/");

  const encode = (text) => new TextEncoder().encode(text);
  await source.write("/notes/a.md", encode("# A"));
  await source.mkdir("/empty");
  assert.deepEqual(
    (await source.list("/", 10, 0)).entries.map((entry) => [
      entry.name,
      entry.type,
    ]),
    [
      ["empty", "directory"],
      ["notes", "directory"],
    ],
  );
  assert.deepEqual((await source.list("/empty", 10, 0)).entries, []);
  assert.equal(await source.list("/missing", 10, 0), null);
  assert.equal(
    new TextDecoder().decode(await source.read("/notes/a.md")),
    "# A",
  );
  assert.deepEqual(await source.replace("/notes/a.md", "stale", "# B"), {
    kind: "conflict",
  });
  assert.deepEqual(await source.replace("/notes/a.md", "# A", "# B"), {
    kind: "replaced",
    path: "/notes/a.md",
    bytes: 3,
  });

  // Metadata checks use the real bucket's head and never open a mutable body.
  const metadataOnly = r2FileSource(
    {
      head: (key) => bucket.head(key),
      get: async () => {
        throw new Error("Metadata checks must use head");
      },
    },
    "workspace/",
  );
  assert.deepEqual(await metadataOnly.stat("/notes/a.md"), { size: 3 });
  assert.equal(await metadataOnly.stat("/absent.mp3"), null);

  // Routes: visitors are refused; the owner reaches files; paths cannot escape.
  const { app: routes } = await capabilityFixture({
    adapters: fileCapabilities(source),
    capabilities: ["computer.list", "computer.readFile", "computer.writeFile"],
  });
  const call = (path, init = {}, who = "owner") =>
    routes.fetch(
      new Request(`https://oyster.test${path}`, {
        ...init,
        headers: {
          ...init.headers,
          "x-who": who,
          "X-Oyster-Installation": "capability-fixture",
        },
      }),
    );
  assert.equal((await call("/files/list?path=/", {}, "anonymous")).status, 401);
  assert.equal((await call("/files/list?path=/../x")).status, 400);
  assert.equal(
    await (await call("/files/content?path=/notes/a.md")).text(),
    "# B",
  );
  assert.equal(
    (await call("/files/content?path=/n.md", { method: "PUT", body: "hi" }))
      .status,
    204,
  );
  const replaced = await call("/files/replace", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      path: "/n.md",
      expectedContent: "no",
      content: "x",
    }),
  });
  assert.equal(replaced.status, 409);
  assert.deepEqual(await replaced.json(), { error: "conflict" });
  const committed = await call("/files/replace", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      path: "/n.md",
      expectedContent: "hi",
      content: "saved",
    }),
  });
  assert.equal(committed.status, 200);
  assert.deepEqual(await committed.json(), { path: "/n.md", bytes: 5 });

  await source.write("/photo.png", encode("original image"));
  await source.write("/video.mp4", encode("original video"));
  for (const [path, contentType, content] of [
    ["/photo.png", "image/png", "original image"],
    ["/video.mp4", "video/mp4", "original video"],
    ["/unknown.bin", "application/octet-stream", "unknown"],
  ]) {
    await source.write(path, encode(content));
    const original = await call(`/files/content?path=${path}`);
    assert.equal(original.status, 200);
    assert.equal(original.headers.get("Content-Type"), contentType);
    assert.equal(original.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(original.headers.get("Content-Security-Policy"), "sandbox");
    assert.equal(await original.text(), content);
  }
  // Generated at runtime; only requested byte windows leave the source.
  const video = Uint8Array.from(
    { length: 30 * 1024 * 1024 },
    (_, i) => i % 251,
  );
  await source.write("/large.mp4", video);
  for (const [range, start, end] of [
    ["bytes=0-1023", 0, 1023],
    ["bytes=15728640-15729663", 15728640, 15729663],
    ["bytes=-1024", video.length - 1024, video.length - 1],
    [`bytes=${video.length - 1024}-`, video.length - 1024, video.length - 1],
  ]) {
    const response = await call("/files/content?path=/large.mp4", {
      headers: { Range: range },
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(
      response.headers.get("Content-Range"),
      `bytes ${start}-${end}/${video.length}`,
    );
    assert.equal(
      response.headers.get("Content-Length"),
      String(end - start + 1),
    );
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
    assert.deepEqual(
      new Uint8Array(await response.arrayBuffer()),
      video.subarray(start, end + 1),
    );
  }
  await expectOriginalFileConformance({
    write: (path, bytes) => source.write(path, bytes),
    read: (path, window) =>
      call(`/files/content?path=${encodeURIComponent(path)}`, {
        ...(window !== undefined && {
          headers: {
            Range: `bytes=${window.offset}-${window.offset + window.length - 1}`,
          },
        }),
      }),
  });
  for (const range of [
    "malformed",
    "bytes=oops",
    "bytes=31457280-",
    "bytes=10-1",
    "bytes=0-1,4-5",
  ]) {
    const response = await call("/files/content?path=/large.mp4", {
      headers: { Range: range },
    });
    assert.equal(response.status, 416);
    assert.equal(
      response.headers.get("Content-Range"),
      `bytes */${video.length}`,
    );
  }
  const wholeVideo = await call("/files/content?path=/large.mp4");
  assert.equal(wholeVideo.status, 200);
  assert.equal(wholeVideo.headers.get("Content-Length"), String(video.length));
  assert.deepEqual(new Uint8Array(await wholeVideo.arrayBuffer()), video);
  assert.equal(
    bufferedOriginalReads,
    0,
    "original downloads must stream the R2 body",
  );
  await source.write("/empty.bin", new Uint8Array());
  const empty = await call("/files/content?path=/empty.bin");
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), "");
  const emptyRange = await call("/files/content?path=/empty.bin", {
    headers: { Range: "bytes=0-" },
  });
  assert.equal(emptyRange.status, 416);
  assert.equal(emptyRange.headers.get("Content-Range"), "bytes */0");
  assert.equal((await call("/files/content?path=/missing")).status, 404);

  const fallback = await call(
    "/files/content?path=/photo.png&width=512&format=webp",
  );
  assert.equal(fallback.status, 503);
  assert.deepEqual(await fallback.json(), { error: "unavailable" });
  assert.equal(
    (await call("/files/content?path=/photo.png&width=nope")).status,
    400,
  );
  assert.equal(
    (await call("/files/content?path=/photo.png&format=exe")).status,
    400,
  );

  // A preview reports its actual encoding and never overwrites the workspace image.
  const previewBytes = encode("encoded webp");
  const resizeImage = async (request, readBytes) => {
    const bytes = await (await readBytes(12 * 1024 * 1024)).arrayBuffer();
    assert.equal(new TextDecoder().decode(bytes), "original image");
    const params = new globalThis.URL(request.url).searchParams;
    assert.equal(params.get("width"), "512");
    assert.equal(params.get("format"), "webp");
    return new globalThis.Response(previewBytes, {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(previewBytes.length),
      },
    });
  };
  const previewFixture = await capabilityFixture({
    capabilities: ["computer.readFile"],
    adapters: fileCapabilities(source, resizeImage),
  });
  const preview = await previewFixture.app.fetch(
    new Request(
      "https://oyster.test/files/content?path=/photo.png&width=512&format=webp",
      {
        headers: {
          "x-who": "owner",
          "X-Oyster-Installation": "capability-fixture",
        },
      },
    ),
  );
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("Content-Type"), "image/webp");
  assert.equal(
    Number(preview.headers.get("Content-Length")),
    previewBytes.length,
  );
  assert.equal(await preview.text(), "encoded webp");
  assert.equal(
    new TextDecoder().decode(await source.read("/photo.png")),
    "original image",
  );

  // A chunked body has no Content-Length to trust: the route stops reading as
  // soon as it passes the limit, instead of buffering all of it first.
  const chunkedBody = (chunks, chunkBytes, prefix = "") => {
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled === 0 && prefix !== "") controller.enqueue(encode(prefix));
        if (pulled === chunks) return controller.close();
        pulled += 1;
        controller.enqueue(new Uint8Array(chunkBytes).fill(97));
      },
    });
    return { stream, pulled: () => pulled };
  };
  const MiB = 1024 * 1024;
  const upload = chunkedBody(40, MiB);
  const tooLarge = await call("/files/content?path=/big.bin", {
    method: "PUT",
    body: upload.stream,
    duplex: "half",
  });
  assert.equal(tooLarge.status, 413);
  assert.ok(upload.pulled() < 30, `read ${String(upload.pulled())} MiB`);
  assert.equal(await source.read("/big.bin"), null);
  const edit = chunkedBody(80, MiB, '{"path":"/n.md","expectedContent":"');
  const editTooLarge = await call("/files/replace", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: edit.stream,
    duplex: "half",
  });
  assert.equal(editTooLarge.status, 413);
  assert.ok(edit.pulled() < 60, `read ${String(edit.pulled())} MiB`);
  const folder = await call("/files/mkdir", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: `/${"d".repeat(16 * 1024)}` }),
  });
  assert.equal(folder.status, 413);
  console.log("oyster files: ok");
} finally {
  await emulator.dispose();
  rmSync(state, { recursive: true, force: true });
}
