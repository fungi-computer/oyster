import { z } from "zod";
import {
  createKnownValueRedactor,
  loadPatternRedactor,
} from "@fungi.computer/veil/redaction";

/** Reuse Veil at host-side custody; known terms include guest identifiers, never handed to the model. */
export function followOutputRedactor(
  knownPrivateValues: readonly string[] | null,
) {
  const known = createKnownValueRedactor(knownPrivateValues);
  return async (text: string): Promise<string> => {
    const masked = await known.redact(text);
    if (masked.status === "unavailable")
      throw new Error("Follow output redaction unavailable");
    const result = (await loadPatternRedactor()).redact(masked.text);
    if (result.status === "unavailable")
      throw new Error("Follow output redaction unavailable");
    return result.text;
  };
}

export const followTokenLimitReason =
  "The channel's rolling-day token limit stopped this answer.";
export const followTokenLimitNotice =
  "I can't finish answering right now; please try again later.";
export const guestPreparationFailure = "guest_preparation_expired";
export const guestPreparationNotice =
  "The guest Computer isn't ready yet; please try again in a minute.";

/** A complete private Discord review and its controls must fit one message. */
export const FOLLOW_DRAFT_MAX_CHARS = 1800;
/** Text is not an output protocol: preserve its content, code fences and JSON. */
export const followDraftTextSchema = z
  .string()
  .min(1)
  .max(FOLLOW_DRAFT_MAX_CHARS);
export const followAnswerDataSchema = z.strictObject({
  draftText: followDraftTextSchema.optional(),
  /** Captured by the host from the admitted question, never a model summary. */
  question: z.string().max(4000).optional(),
  refusal: z.enum(["token_limit", "guest_preparation"]).optional(),
});

/** Pending Posts and rows from the report release retain their approved text.
 * No new writer emits a case report; this read only recovers its host refusal. */
export const storedFollowAnswerDataSchema = followAnswerDataSchema
  .extend({
    caseReport: z.object({ observed: z.string() }).optional(),
  })
  .transform(({ caseReport, ...answer }) => {
    if (
      answer.refusal === undefined &&
      caseReport?.observed === followTokenLimitReason
    )
      answer.refusal = "token_limit";
    return answer;
  });
