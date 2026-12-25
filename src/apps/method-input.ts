import { appCallInputMaxBytes } from "@fungi.computer/agar/apps";
import * as Schema from "effect/Schema";

/** A streamed method body exceeds the shared wire contract. */
export class AppMethodInputTooLarge extends Error {
  constructor() {
    super("App method input exceeds its byte limit");
    this.name = "AppMethodInputTooLarge";
  }
}

/** Oyster's existing bounded JSON method decoder, shared by both hosts. */
export async function readAppMethodInput(
  request: Request,
): Promise<Schema.Json> {
  let bytes = 0;
  const body = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > appCallInputMaxBytes) throw new AppMethodInputTooLarge();
        controller.enqueue(chunk);
      },
    }),
  );
  return Schema.decodeUnknownSync(Schema.Json)(
    await new Response(body ?? null).json(),
  );
}
