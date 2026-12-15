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

/** Original-byte HTTP policy shared by Oyster and Hub, including byte windows. */
export function originalFileResponse(
  body: ReadableStream<Uint8Array>,
  file: Readonly<{
    contentType: string;
    length: number;
    range?: Readonly<{ offset: number; total: number }>;
  }>,
): Response {
  return new Response(body, {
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
}
