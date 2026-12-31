import rangeParser from "range-parser";
import mime from "mime";
import { computerSavedCopyHeader } from "@fungi.computer/agar/computer-contracts";
import {
  maximumFileBytes,
  type ComputerFileByteReadInput,
} from "@fungi.computer/computer-contract";

/** One already-authorized, bounded native byte read. */
export type FileDownloadWindow = Readonly<{
  offset: number;
  total: number;
  length: number;
  savedCopy: boolean;
  version?: string;
  body: ReadableStream<Uint8Array>;
}>;

/**
 * Original file delivery over the ordinary file door. Only one native window
 * is retained; backpressure and cancellation stop further reads. Every window
 * re-enters the caller's existing acceptance fence, never a bearer capability.
 */
export async function fileDownloadResponse(
  request: Request,
  path: string,
  read: (input: ComputerFileByteReadInput) => Promise<FileDownloadWindow>,
): Promise<Response> {
  request.signal.throwIfAborted();
  const first = await read({
    path,
    byteOffset: 0,
    byteLength: maximumFileBytes,
  });
  if (request.signal.aborted) {
    await first.body.cancel(request.signal.reason);
    request.signal.throwIfAborted();
  }
  let initial: FileDownloadWindow | undefined = first;
  let offset = 0;
  let length = first.total;
  // Without an immutable validator, If-Range must start a fresh download.
  const range = request.headers.has("If-Range")
    ? null
    : request.headers.get("Range");
  if (range !== null) {
    await first.body.cancel();
    initial = undefined;
    const selected = singleByteRange(range, first.total);
    if (selected === null)
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${String(first.total)}`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        },
      });
    offset = selected.offset;
    length = selected.length;
  }
  const start = offset;
  const end = start + length;
  const cancellation = new AbortController();
  const cancelled = () => cancellation.signal.aborted;
  let active: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const aborted = () => {
    output?.error(request.signal.reason);
    void cancel().catch((cause: unknown) => output?.error(cause));
  };
  const cancel = async () => {
    cancellation.abort();
    request.signal.removeEventListener("abort", aborted);
    if (initial !== undefined) {
      await initial.body.cancel();
      initial = undefined;
    }
    await active?.cancel();
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        request.signal.addEventListener("abort", aborted, { once: true });
        if (request.signal.aborted) aborted();
      },
      async pull(controller) {
        try {
          if (cancelled()) return;
          if (offset >= end) {
            await cancel();
            controller.close();
            return;
          }
          const file =
            initial ??
            (await read({
              path,
              byteOffset: offset,
              byteLength: Math.min(maximumFileBytes, end - offset),
            }));
          initial = undefined;
          if (cancelled()) {
            await file.body.cancel();
            return;
          }
          if (file.savedCopy !== first.savedCopy) {
            await file.body.cancel();
            throw new FileDownloadMixedError({ byteOffset: offset });
          }
          if (
            file.total !== first.total ||
            file.offset !== offset ||
            file.length !== Math.min(maximumFileBytes, end - offset) ||
            file.version !== first.version
          ) {
            await file.body.cancel();
            throw new FileDownloadChangedError({
              expectedSize: first.total,
              actualSize: file.total,
              byteOffset: offset,
              receivedBytes: file.length,
            });
          }
          active = file.body.getReader();
          let received = 0;
          try {
            for (;;) {
              const next = await active.read();
              if (next.done) break;
              received += next.value.byteLength;
              if (received > file.length)
                throw new Error("File window exceeds its declared length");
              if (!cancelled()) controller.enqueue(next.value);
            }
          } finally {
            active.releaseLock();
            active = undefined;
          }
          if (received !== file.length)
            throw new Error("Incomplete file window");
          offset += received;
        } catch (cause) {
          await cancel();
          controller.error(cause);
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  const response = originalFileResponse(body, {
    contentType: mime.getType(path) ?? "application/octet-stream",
    length,
    savedCopy: first.savedCopy,
    ...(range !== null && { range: { offset: start, total: first.total } }),
  });
  const filename = path.split("/").at(-1) ?? "download";
  const deliveredName = first.savedCopy ? `last-saved-${filename}` : filename;
  response.headers.set("Accept-Ranges", "bytes");
  response.headers.set(
    "Content-Disposition",
    `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(deliveredName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  );
  response.headers.set(
    "Content-Security-Policy",
    "sandbox; default-src 'none'",
  );
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

/** An opened file changed extent while a download was reading its next window. */
export class FileDownloadChangedError extends Error {
  readonly code = "file_changed";
  constructor(
    cause: Readonly<{
      expectedSize: number;
      actualSize: number;
      byteOffset: number;
      receivedBytes: number;
    }>,
  ) {
    super("File changed during download. Try downloading it again.", { cause });
    this.name = "FileDownloadChangedError";
  }
}

/**
 * The Computer stopped or started answering while a download read its next
 * window. Saved and live bytes together are not one file's state.
 */
export class FileDownloadMixedError extends Error {
  readonly code = "file_mixed";
  constructor(cause: Readonly<{ byteOffset: number }>) {
    super(
      "Your Computer stopped or started answering during the download. Try downloading it again.",
      { cause },
    );
    this.name = "FileDownloadMixedError";
  }
}

/**
 * Mark a response whose Computer could not be asked: its bytes are the last
 * saved copy. Never cached, so a later answer does not inherit the mark.
 */
export function markSavedCopy(response: Response): void {
  response.headers.set(computerSavedCopyHeader, "1");
  response.headers.set("Cache-Control", "private, no-store");
}

/** Original-byte HTTP policy shared by Oyster and Hub, including byte windows. */
export function originalFileResponse(
  body: ReadableStream<Uint8Array>,
  file: Readonly<{
    contentType: string;
    length: number;
    range?: Readonly<{ offset: number; total: number }>;
    /** The Computer could not be asked: these bytes are its last saved copy. */
    savedCopy?: boolean;
  }>,
): Response {
  const response = new Response(body, {
    status: file.range === undefined ? 200 : 206,
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": file.contentType,
      "Content-Length": String(file.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      ...(file.range !== undefined && {
        "Content-Range": `bytes ${String(file.range.offset)}-${String(file.range.offset + file.length - 1)}/${String(file.range.total)}`,
      }),
    },
  });
  if (file.savedCopy === true) markSavedCopy(response);
  return response;
}

/**
 * The one byte window a Range header asks for, or null when it names none that
 * a file of `total` bytes has: malformed, past the end, or several at once.
 */
export function singleByteRange(
  header: string,
  total: number,
): Readonly<{ offset: number; length: number }> | null {
  // Reject lists up front. range-parser drops unsatisfiable members,
  // so even one parsed window could have come from a multi-range request.
  const ranges = header.includes(",") ? undefined : rangeParser(total, header);
  if (
    ranges === undefined ||
    ranges === -1 ||
    ranges === -2 ||
    ranges.type.toLowerCase() !== "bytes" ||
    ranges.length !== 1
  )
    return null;
  const selected = ranges[0];
  if (selected === undefined) throw new Error("Missing parsed byte range");
  return {
    offset: selected.start,
    length: selected.end - selected.start + 1,
  };
}
