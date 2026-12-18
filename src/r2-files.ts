import type { FileEntry, FileSource } from "./files.js";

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
      const object = await bucket.get(
        key(path),
        byteOffset === 0 && byteLength === undefined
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
        length: Math.min(byteLength ?? object.size, object.size - byteOffset),
      };
    },
    async write(path, content) {
      await bucket.put(key(path), content);
    },
    async create(path, content) {
      // A folder is a key prefix here, so a put alone would not see one.
      const under = await bucket.list({ prefix: dirKey(path), limit: 1 });
      if (under.objects.length > 0) return "exists";
      // R2 refuses the put when any object already has this key.
      const written = await bucket.put(key(path), content, {
        onlyIf: new Headers({ "If-None-Match": "*" }),
      });
      return written === null ? "exists" : "created";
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
