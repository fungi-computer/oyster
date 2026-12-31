/* global Request, ReadableStream, TextEncoder, TextDecoder, console */
import assert from "node:assert/strict";
import { test } from "node:test";
import { expectOriginalFileConformance } from "./file-response-conformance.fixture.ts";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { Miniflare } from "miniflare";
import {
  ComputerFileExistsError,
  ComputerFileWriteError,
} from "@fungi.computer/computer-contract";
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
  const filesFixture = async (files) => {
    const { app: routes } = await capabilityFixture({
      adapters: fileCapabilities(files),
      capabilities: [
        "computer.list",
        "computer.readFile",
        "computer.writeFile",
      ],
    });
    return (path, init = {}, who = "owner") =>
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
  };
  const call = await filesFixture(source);
  const downloadWindows = [];
  const downloadCall = await filesFixture({
    ...source,
    readStream: async (path, offset, length) => {
      downloadWindows.push({ path, offset, length });
      return source.readStream(path, offset, length);
    },
  });
  const attachment = await downloadCall(
    "/files/content?path=/notes/a.md&download=true",
  );
  assert.equal(attachment.status, 200);
  assert.match(attachment.headers.get("Content-Disposition"), /^attachment;/);
  assert.equal(attachment.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(attachment.headers.get("Cache-Control"), "private, no-store");
  assert.equal(await attachment.text(), "# B");
  assert.equal(downloadWindows.length, 1);
  assert.ok(downloadWindows[0].length > 0);
  assert.ok(downloadWindows[0].length <= 128 * 1024);
  await source.write("/empty.txt", new Uint8Array());
  const emptyAttachment = await downloadCall(
    "/files/content?path=/empty.txt&download=true",
  );
  assert.equal(emptyAttachment.status, 200);
  assert.equal(await emptyAttachment.text(), "");
  assert.equal(
    (
      await downloadCall(
        "/files/content?path=/notes/a.md&download=true",
        {},
        "anonymous",
      )
    ).status,
    401,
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

  // A create-only upload never replaces a file or takes a folder's name.
  const create = (path, content) =>
    call(`/files/content?path=${path}&exclusive=true`, {
      method: "PUT",
      body: content,
    });
  assert.equal((await create("/made.txt", "first")).status, 204);
  const taken = await create("/made.txt", "second");
  assert.equal(taken.status, 409);
  assert.deepEqual(await taken.json(), { error: "exists" });
  assert.equal(
    await (await call("/files/content?path=/made.txt")).text(),
    "first",
  );
  await source.write("/shelf/book.txt", encode("book"));
  assert.equal((await create("/shelf", "x")).status, 409);

  // A file goes to its store as it arrives, never held whole.
  const megabytes = (count) => {
    let sent = 0;
    return new ReadableStream({
      pull(controller) {
        if (sent === count) controller.close();
        else controller.enqueue(new Uint8Array(1024 * 1024));
        sent += 1;
      },
    });
  };
  let stored = 0;
  const counting = await filesFixture({
    ...source,
    write: async (_path, content) => {
      assert.ok(content instanceof ReadableStream);
      stored = 0;
      for await (const chunk of content) stored += chunk.byteLength;
    },
  });
  const send = (count) =>
    counting("/files/content?path=/big.bin", {
      method: "PUT",
      body: megabytes(count),
      duplex: "half",
    });
  assert.equal((await send(60)).status, 204);
  assert.equal(stored, 60 * 1024 * 1024);

  // R2 gets a large file part by part, with one part in memory.
  {
    let taken = 0;
    let ahead = 0;
    let uploaded = 0;
    const counted = (count) => {
      taken = 0;
      ahead = 0;
      uploaded = 0;
      let sent = 0;
      return new ReadableStream(
        {
          pull(controller) {
            if (sent === count) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(1024 * 1024).fill(sent % 251));
            sent += 1;
            taken += 1024 * 1024;
            ahead = Math.max(ahead, taken - uploaded);
          },
        },
        { highWaterMark: 0 },
      );
    };
    const watched = r2FileSource(
      {
        head: (key) => bucket.head(key),
        list: (options) => bucket.list(options),
        put: (...args) => bucket.put(...args),
        delete: (key) => bucket.delete(key),
        createMultipartUpload: async (key) => {
          const upload = await bucket.createMultipartUpload(key);
          return {
            uploadPart: async (number, part) => {
              const stored = await upload.uploadPart(number, part);
              uploaded += part.byteLength;
              return stored;
            },
            complete: (parts) => upload.complete(parts),
            abort: () => upload.abort(),
          };
        },
      },
      "workspace/",
    );
    await watched.write("/parts.bin", counted(20));
    assert.ok(ahead <= 9 * 1024 * 1024, `${String(ahead)} bytes held`);
    const whole = await source.read("/parts.bin");
    assert.equal(whole.byteLength, 20 * 1024 * 1024);
    assert.equal(
      whole.findIndex((byte, at) => byte !== Math.floor(at / 1048576) % 251),
      -1,
    );
    assert.equal(await watched.create("/parts.bin", counted(17)), "exists");
    assert.deepEqual(await source.stat("/parts.bin"), { size: 20971520 });
    // Two new files with one name: one wins, also for a whole number of parts.
    const both = await Promise.all([
      source.create("/once.bin", megabytes(16)),
      source.create("/once.bin", megabytes(16)),
    ]);
    assert.deepEqual(both.sort(), ["created", "exists"]);
    assert.deepEqual(await source.stat("/once.bin"), { size: 16777216 });
    // A sender that breaks off leaves the old file and nothing new.
    const broken = () => {
      let sent = 0;
      return new ReadableStream({
        pull(controller) {
          sent += 1;
          if (sent > 10) controller.error(new Error("connection lost"));
          else controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
    };
    await assert.rejects(source.write("/parts.bin", broken()), /lost/u);
    assert.deepEqual(await source.stat("/parts.bin"), { size: 20971520 });
    await assert.rejects(source.create("/never.bin", broken()), /lost/u);
    assert.equal(await source.stat("/never.bin"), null);
    for (const path of ["/parts.bin", "/once.bin"]) await source.delete(path);
  }

  // Every save route answers the Computer's refusal with its cause. Workers RPC
  // delivers the error with its fields but without its class.
  const acrossRpc = (cause) =>
    Object.assign(new Error(cause.message), { ...cause, name: cause.name });
  for (const [cause, status, error] of [
    [new ComputerFileWriteError("read_only"), 400, "read_only"],
    [new ComputerFileWriteError("storage_full"), 400, "storage_full"],
    [new ComputerFileExistsError("/a"), 409, "exists"],
    [
      Object.assign(new Error("no such path"), { code: "ENOENT" }),
      404,
      "not_found",
    ],
  ]) {
    const refuse = () => Promise.reject(acrossRpc(cause));
    const refusing = await filesFixture({
      ...source,
      write: refuse,
      create: refuse,
      mkdir: refuse,
      replace: refuse,
    });
    const json = (body) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    for (const [path, init] of [
      ["content?path=/a", { method: "PUT", body: "x" }],
      ["content?path=/a&exclusive=true", { method: "PUT", body: "x" }],
      ["mkdir", json({ path: "/a" })],
      ["replace", json({ path: "/a", expectedContent: "", content: "x" })],
    ]) {
      const refused = await refusing(`/files/${path}`, init);
      assert.equal(refused.status, status, `${path} ${error}`);
      assert.equal((await refused.json()).error, error);
    }
  }

  await source.write("/photo.png", encode("original image"));
  await source.write("/video.mp4", encode("original video"));
  for (const [path, contentType, content] of [
    ["/page.html", "text/html", "<script>alert(1)</script>"],
    ["/drawing.svg", "image/svg+xml", '<svg onload="alert(1)"/>'],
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
  await test("streams video with bytes or Bytes", async () => {
    for (const [range, start, end] of [
      ["bytes=0-1023", 0, 1023],
      ["Bytes=0-1023", 0, 1023],
      ["bytes=15728640-15729663", 15728640, 15729663],
      ["bytes=-1024", video.length - 1024, video.length - 1],
      [`bytes=${video.length - 1024}-`, video.length - 1024, video.length - 1],
    ]) {
      const response = await call("/files/content?path=/large.mp4", {
        headers: { Range: range },
      });
      assert.equal(response.status, 206, range);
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
  });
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
  await test("rejects invalid and multiple video ranges", async () => {
    for (const range of [
      "malformed",
      "bytes=oops",
      "bytes=31457280-",
      "bytes=10-1",
      "bytes=0-1,4-5",
      "bytes=0-1,2-3",
      "bytes=0-3,1-2",
      "bytes=0-1,31457280-",
    ]) {
      const response = await call("/files/content?path=/large.mp4", {
        headers: { Range: range },
      });
      assert.equal(response.status, 416, range);
      assert.equal(
        response.headers.get("Content-Range"),
        `bytes */${video.length}`,
      );
    }
  });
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
  const upload = chunkedBody(140, MiB);
  const tooLarge = await call("/files/content?path=/big.bin", {
    method: "PUT",
    body: upload.stream,
    duplex: "half",
  });
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json()).error, /One upload can carry 100 MiB/);
  assert.ok(upload.pulled() < 110, `read ${String(upload.pulled())} MiB`);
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
