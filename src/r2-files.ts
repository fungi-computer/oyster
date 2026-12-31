import type { FileContent, FileEntry, FileSource } from "./files.js";

/** R2 takes an object of unknown length in equal parts; one is held at a time. */
const partBytes = 8 * 1024 * 1024;

/** The content cut into full parts; only the last one may be shorter. */
async function* partsOf(content: FileContent): AsyncGenerator<Uint8Array> {
  if (content instanceof Uint8Array) {
    yield content;
    return;
  }
  let part = new Uint8Array(partBytes);
  let filled = 0;
  for await (const chunk of content) {
    let rest = chunk;
    while (rest.byteLength > 0) {
      const taken = rest.subarray(0, partBytes - filled);
      part.set(taken, filled);
      filled += taken.byteLength;
      rest = rest.subarray(taken.byteLength);
      if (filled < partBytes) continue;
      yield part;
      part = new Uint8Array(partBytes);
      filled = 0;
    }
  }
  yield part.subarray(0, filled);
}

const onlyNew = { onlyIf: new Headers({ "If-None-Match": "*" }) };

/**
 * Store a file as it arrives. `false`: an object already has the key and
 * `exclusive` kept it. A failed upload leaves what was there before.
 */
async function store(
  bucket: R2Bucket,
  key: string,
  content: FileContent,
  exclusive: boolean,
): Promise<boolean> {
  const parts = partsOf(content);
  const first = await parts.next();
  const head = first.done === true ? new Uint8Array() : first.value;
  if (content instanceof Uint8Array || head.byteLength < partBytes) {
    if (exclusive) return (await bucket.put(key, head, onlyNew)) !== null;
    await bucket.put(key, head);
    return true;
  }
  const upload = await bucket.createMultipartUpload(key);
  let claimed = false;
  try {
    const stored = [await upload.uploadPart(1, head)];
    for await (const part of parts)
      if (part.byteLength > 0)
        stored.push(await upload.uploadPart(stored.length + 1, part));
    // A multipart upload has no condition of its own. An empty object takes
    // the key first, so of two new files with one name only one wins.
    if (exclusive) {
      claimed = (await bucket.put(key, new Uint8Array(), onlyNew)) !== null;
      if (!claimed) {
        await upload.abort();
        return false;
      }
    }
    await upload.complete(stored);
    return true;
  } catch (cause) {
    await upload.abort();
    if (claimed) await bucket.delete(key);
    throw cause;
  }
}

/** Files in an R2 bucket under `prefix` (one workspace per prefix). */
export function r2FileSource(bucket: R2Bucket, prefix: string): FileSource {
  const key = (path: string) => `${prefix}${path.slice(1)}`;
  const dirKey = (path: string) => (path === "/" ? prefix : `${key(path)}/`);
  return {
    async stat(path) {
      const object = await bucket.head(key(path));
      return object === null ? null : { size: object.size };
    },
    async list(path, limit, offset) {
      const base = dirKey(path);
      const entries: FileEntry[] = [];
      let cursor: string | undefined;
      do {
        const options: R2ListOptions = { prefix: base, delimiter: "/" };
        if (cursor !== undefined) options.cursor = cursor;
        const page = await bucket.list(options);
        for (const folder of page.delimitedPrefixes)
          entries.push({
            name: folder.slice(base.length, -1),
            type: "directory",
            size: 0,
            modifiedAt: 0,
          });
        for (const object of page.objects) {
          const name = object.key.slice(base.length);
          // A directory marker is the directory itself, not an entry.
          if (name === "") continue;
          entries.push({
            name,
            type: "file",
            size: object.size,
            modifiedAt: object.uploaded.getTime(),
          });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined && entries.length < offset + limit + 1);
      // An empty, unmarked directory other than the root does not exist.
      if (
        entries.length === 0 &&
        path !== "/" &&
        (await bucket.head(dirKey(path))) === null
      )
        return null;
      entries.sort((a, b) =>
        a.type === b.type
          ? a.name.localeCompare(b.name)
          : a.type === "directory"
            ? -1
            : 1,
      );
      const page = entries.slice(offset, offset + limit);
      return {
        path,
        entries: page,
        nextOffset: offset + limit < entries.length ? offset + limit : null,
      };
    },
    async read(path) {
      const object = await bucket.get(key(path));
      return object === null
        ? null
        : new Uint8Array(await object.arrayBuffer());
    },
    async readStream(path, byteOffset = 0, byteLength) {
      // An empty R2 object has no byte interval to select.
      const empty =
        byteOffset === 0 &&
        byteLength !== undefined &&
        (await bucket.head(key(path)))?.size === 0;
      const object = await bucket.get(
        key(path),
        byteOffset === 0 && (byteLength === undefined || empty)
          ? undefined
          : {
              range: {
                offset: byteOffset,
                ...(byteLength !== undefined && { length: byteLength }),
              },
            },
      );
      if (object === null) return null;
      return {
        // Normalize the binding's generic stream to byte chunks without accumulating a file.
        body: object.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              controller.enqueue(new Uint8Array(chunk));
            },
          }),
        ),
        total: object.size,
        version: object.etag,
        length: Math.min(byteLength ?? object.size, object.size - byteOffset),
      };
    },
    async write(path, content) {
      await store(bucket, key(path), content, false);
    },
    async create(path, content) {
      // A folder is a key prefix here, so a put alone would not see one.
      const under = await bucket.list({ prefix: dirKey(path), limit: 1 });
      if (under.objects.length > 0) return "exists";
      return (await store(bucket, key(path), content, true))
        ? "created"
        : "exists";
    },
    async delete(path) {
      await bucket.delete(key(path));
    },
    async mkdir(path) {
      await bucket.put(dirKey(path), new Uint8Array());
    },
    async replace(path, expectedContent, content) {
      const current = await bucket.get(key(path));
      if (current === null || (await current.text()) !== expectedContent)
        return { kind: "conflict" };
      const bytes = new TextEncoder().encode(content);
      // Compare-and-swap: R2 refuses the write if the object changed since the read.
      const written = await bucket.put(key(path), bytes, {
        onlyIf: { etagMatches: current.etag },
      });
      return written === null
        ? { kind: "conflict" }
        : { kind: "replaced", path, bytes: bytes.length };
    },
  };
}
