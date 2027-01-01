import { z } from "zod";
import * as Schema from "effect/Schema";
import { PromptImageSchema } from "@fungi.computer/session-wire/client-boundary";
import type { PromptCommand } from "@fungi.computer/session-wire";

type PromptImage = NonNullable<PromptCommand["images"]>[number];
const decodeImage = Schema.decodeUnknownSync(PromptImageSchema);
const image = z
  .custom<PromptImage>(Schema.is(PromptImageSchema))
  .transform((value) => decodeImage(value));

/** Channel JSON uses the Session owner's image grammar and canonical fields. */
export const channelMessageImagesSchema = z.array(image).min(1);
