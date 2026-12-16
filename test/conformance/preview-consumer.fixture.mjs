import assert from "node:assert/strict";
import { createCapabilityRegistry } from "@fungi.computer/agar";
import { computerReadFile } from "@fungi.computer/agar/computer";
import { ComputerReadFileHost } from "@fungi.computer/agar/host";
import { readOpenedFile } from "../../../../apps/inkcap/src/open-file.ts";

/** Inkcap consumes the same stored image through Agar's retained file handle. */
export async function runPreviewConsumerConformance(
  host,
  mediaType = "image/webp",
) {
  const capabilities = createCapabilityRegistry();
  capabilities.provide(computerReadFile, new ComputerReadFileHost(host.read));
  const opened = await readOpenedFile(
    { capabilities },
    "/workspace/preview.png",
    new globalThis.AbortController().signal,
  );
  assert.equal(
    opened.kind,
    "image",
    `${host.name}: Inkcap must open the native preview`,
  );
  assert.equal(opened.blob.type, mediaType);
  const decoded = await host.info(await opened.blob.arrayBuffer());
  assert.equal(decoded.format, mediaType);
  assert.equal(decoded.width, 128);
  assert.equal(decoded.height, 64);
}
