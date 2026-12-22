import * as Schema from "effect/Schema";
import { appIdSchema } from "@fungi.computer/puffball/effect";
import { appCatalogResponseSchema } from "@fungi.computer/nacre/app-directory";
import type { FrameBindingMethods } from "./cloudflare.js";
import type { OysterBindingResult } from "./workers.js";

/** Guest input for `APPS.fork`: the installed App to fork and a chosen label. */
export const appForkInputSchema = Schema.Struct({
  platformAppId: appIdSchema,
  name: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(63)),
  ),
});

/** Shared native source-fork reply, also consumed by App authoring clients. */
export { appSourceForkResultSchema as appForkResultSchema } from "@fungi.computer/puffball/publisher";
import { appSourceForkResultSchema as appForkResultSchema } from "@fungi.computer/puffball/publisher";

/** The plain host exposes only `catalog`; a Git-capable host also wires `fork`. */
export const catalogFrameMethods = {
  APPS: {
    catalog: {
      decodeArgs: Schema.decodeUnknownSync(Schema.Tuple([Schema.Struct({})]), {
        onExcessProperty: "error",
      }),
      decodeResult: (raw): OysterBindingResult =>
        appCatalogResponseSchema.parse(raw),
      requiredOperations: () => ["catalog"],
    },
    fork: {
      decodeArgs: Schema.decodeUnknownSync(Schema.Tuple([appForkInputSchema]), {
        onExcessProperty: "error",
      }),
      decodeResult: (raw): OysterBindingResult =>
        Schema.decodeUnknownSync(appForkResultSchema)(raw),
      requiredOperations: () => ["fork"],
    },
  },
} satisfies FrameBindingMethods<OysterBindingResult>;
