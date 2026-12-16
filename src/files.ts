import { computerSlots } from "./computer.js";
/**
 * Files for Apps on a standalone Oyster: one file-source contract, routes the App
 * page calls. Apps reach files through Agar's
 * `computer.list`, `computer.readFile` and `computer.writeFile` contracts, so
 * an App written for a Computer (an editor, a workflow step) works against
 * the Oyster's workspace unchanged. Other sources (a git repository) implement
 * the same `FileSource`.
 */
import mime from "mime";
import { originalFileResponse } from "./file-response.js";
import rangeParser from "range-parser";
import { z } from "zod";
import { bodyAtMost } from "./body-limit.js";
import { computer, routes, type Routes } from "./authorization.js";
import * as Schema from "effect/Schema";
import { computerImageResizeSchema } from "@fungi.computer/agar/computer";
import type { CapabilityEnv, OysterCapability } from "./host.js";

/** One entry of a directory listing, in Agar's `computer.list` contract. */
export type FileEntry = Readonly<{
  name: string;
  type: "file" | "directory" | "symlink";
  size: number;
  modifiedAt: number;
}>;

/** A page of a directory, in Agar's `computer.list` contract. */
export type FileListing = Readonly<{
  path: string;
  entries: readonly FileEntry[];
  nextOffset: number | null;
}>;

/** What a conditional replace did, in Agar's `computer.writeFile` contract. */
export type FileReplaceOutcome =
  | Readonly<{ kind: "replaced"; path: string; bytes: number }>
  | Readonly<{ kind: "conflict" }>;

/**
 * Where an Oyster's files live. Paths are absolute (`/notes/a.md`) and
 * already normalized by the routes; a source never sees `..`.
 */
export type FileSource = Readonly<{
  /** File metadata without loading its body; null when absent. */
  stat(path: string): Promise<Readonly<{
    /** File byte length. */
    size: number;
  }> | null>;
  /** One page of a directory's entries, or `null` when it does not exist. */
  list(
    path: string,
    limit: number,
    offset: number,
  ): Promise<FileListing | null>;
  /** A file's bytes, or `null` when it does not exist. */
  read(path: string): Promise<Uint8Array | null>;
  /** Stream original bytes, optionally selecting a byte window; null if missing. */
  readStream(
    path: string,
    byteOffset?: number,
    byteLength?: number,
  ): Promise<Readonly<{
    body: ReadableStream<Uint8Array>;
    total: number;
    length: number;
  }> | null>;
  /** Create or replace a file. */
  write(path: string, content: Uint8Array): Promise<void>;
  /** Delete one file; resolves when nothing is left at the path. */
  delete(path: string): Promise<void>;
  /** Create a directory. */
  mkdir(path: string): Promise<void>;
  /** Write `content` only if the file still holds `expectedContent`. */
  replace(
    path: string,
    expectedContent: string,
    content: string,
  ): Promise<FileReplaceOutcome>;
}>;

const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** A replace carries the expected and the new text: each at most a file. */
const MAX_REPLACE_REQUEST_BYTES = 2 * MAX_FILE_BYTES + 64 * 1024;
/** A mkdir carries one path of at most 4,096 characters. */
const MAX_PATH_REQUEST_BYTES = 16 * 1024;
const MAX_LIST = 1000;

/** Normalize an absolute path; `null` when it is not one or escapes the root. */
export function normalizeFilePath(raw: string): string | null {
  if (!raw.startsWith("/") || raw.length > 4096 || raw.includes("\0"))
    return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

const replaceSchema = Schema.Struct({
  path: Schema.String,
  expectedContent: Schema.String,
  content: Schema.String,
});
const mkdirSchema = Schema.Struct({ path: Schema.String });
// Workers RPC preserves the error name, not the Computer's custom prototype.
const fileReadTooLarge = z.object({
  name: z.literal("ComputerFileTooLargeError"),
});

function refusal(status: number, error: string): Response {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}

/** A host's raster preview, with the encoded media type in its HTTP response. */
export type FileImagePreview = (
  request: Request,
  readBytes: (limit: number) => Promise<Response>,
) => Promise<Response>;

/** File capabilities sharing the existing `/files/` wire and one file source. */
export function fileCapabilities(
  source: FileSource,
  imagePreview?: FileImagePreview,
): readonly OysterCapability[] {
  const routes = createFileRoutes(source, imagePreview);
  return [
    { ...computerSlots.list, permission: "computer.list", routes },
    { ...computerSlots.readFile, permission: "computer.readFile", routes },
    { ...computerSlots.writeFile, permission: "computer.writeFile", routes },
  ];
}

/** The workspace is the Computer's: a key needs `computer.use` (see `authorization.ts`). */
function createFileRoutes(
  source: FileSource,
  imagePreview?: FileImagePreview,
): Routes<CapabilityEnv> {
  const table = routes<CapabilityEnv>();
  const pathOf = (raw: string | undefined) => normalizeFilePath(raw ?? "");
  table.get("/list", computer(), async (context) => {
    const path = pathOf(context.req.query("path"));
    if (path === null) return refusal(400, "Invalid path");
    const limit = Math.min(
      MAX_LIST,
      Math.max(1, Number(context.req.query("limit") ?? "256") || 256),
    );
    const offset = Math.max(0, Number(context.req.query("offset") ?? "0") || 0);
    const listing = await source.list(path, limit, offset);
    return listing === null
      ? refusal(404, "No such directory")
      : Response.json(listing);
  });
  table.get("/content", computer(), async (context) => {
    const path = pathOf(context.req.query("path"));
    if (path === null) return refusal(400, "Invalid path");
    const query = context.req.query();
    const resized =
      query.width !== undefined ||
      query.quality !== undefined ||
      query.format !== undefined;
    const settings = z
      .object({
        width: z.coerce.number().optional(),
        quality: z.coerce.number().optional(),
        format: z.string().optional(),
      })
      .pipe(computerImageResizeSchema)
      .safeParse(query);
    if (!settings.success) return refusal(400, "invalid");
    const read = async (limit: number): Promise<Response> => {
      let bytes: Uint8Array | null;
      try {
        bytes = await source.read(path);
      } catch (cause) {
        if (fileReadTooLarge.safeParse(cause).success)
          return refusal(413, "too_large");
        throw cause;
      }
      if (bytes === null) return refusal(404, "No such file");
      if (bytes.byteLength > limit) return refusal(413, "too_large");
      return new Response(bytes, {
        headers: { "Content-Length": String(bytes.byteLength) },
      });
    };
    if (resized) {
      if (imagePreview === undefined) return refusal(503, "unavailable");
      return imagePreview(context.req.raw, read);
    }
    const range = context.req.header("Range");
    let byteOffset = 0;
    let byteLength: number | undefined;
    if (range !== undefined) {
      // Opening exposes the size before consuming the body, even for an empty file.
      const probe = await source.readStream(path);
      if (probe === null) return refusal(404, "No such file");
      await probe.body.cancel();
      const ranges = rangeParser(probe.total, range, { combine: true });
      // This endpoint serves one byte window, never a multipart representation.
      if (
        ranges === -1 ||
        ranges === -2 ||
        ranges.type !== "bytes" ||
        ranges.length !== 1
      ) {
        const response = refusal(416, "Invalid byte range");
        response.headers.set("Content-Range", `bytes */${String(probe.total)}`);
        return response;
      }
      const selected = ranges[0];
      if (selected === undefined) throw new Error("Missing parsed byte range");
      byteOffset = selected.start;
      byteLength = selected.end - selected.start + 1;
    }
    const file = await source.readStream(path, byteOffset, byteLength);
    if (file === null) return refusal(404, "No such file");
    const original = originalFileResponse(file.body, {
      length: file.length,
      contentType: mime.getType(path) ?? "application/octet-stream",
      ...(range !== undefined && {
        range: { offset: byteOffset, total: file.total },
      }),
    });
    original.headers.set("Accept-Ranges", "bytes");
    return original;
  });
  table.put(
    "/content",
    computer(),
    async (context) => {
      const path = pathOf(context.req.query("path"));
      if (path === null || path === "/") return refusal(400, "Invalid path");
      await source.write(path, new Uint8Array(await context.req.arrayBuffer()));
      return new Response(null, { status: 204 });
    },
    bodyAtMost(MAX_FILE_BYTES, "File too large"),
  );
  table.post(
    "/mkdir",
    computer(),
    async (context) => {
      const body = Schema.decodeUnknownOption(mkdirSchema)(
        await context.req.json(),
      );
      const path =
        body._tag === "Some" ? normalizeFilePath(body.value.path) : null;
      if (path === null || path === "/") return refusal(400, "Invalid path");
      await source.mkdir(path);
      return new Response(null, { status: 204 });
    },
    bodyAtMost(MAX_PATH_REQUEST_BYTES),
  );
  table.post(
    "/replace",
    computer(),
    async (context) => {
      const body = Schema.decodeUnknownOption(replaceSchema)(
        await context.req.json(),
      );
      const path =
        body._tag === "Some" ? normalizeFilePath(body.value.path) : null;
      if (body._tag === "None" || path === null)
        return refusal(400, "Invalid request");
      const outcome = await source.replace(
        path,
        body.value.expectedContent,
        body.value.content,
      );
      return outcome.kind === "conflict"
        ? Response.json({ error: "conflict" }, { status: 409 })
        : Response.json({ path: outcome.path, bytes: outcome.bytes });
    },
    bodyAtMost(MAX_REPLACE_REQUEST_BYTES),
  );
  return table;
}
