import { computerSavedCopyHeader } from "@fungi.computer/agar/computer-contracts";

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
