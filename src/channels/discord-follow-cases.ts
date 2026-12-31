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

const line = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .refine(
      (text) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text),
      "Use one factual line",
    );

/** The supplied short report form, without host-owned times, source identity or paths. */
export const followCaseReportSchema = z
  .strictObject({
    title: line(80),
    impact: line(400),
    observed: line(400),
    owner: line(80),
    state: z.enum(["new", "investigating", "fixing", "waiting", "resolved"]),
    evidence: line(400),
    next: z.strictObject({
      action: line(240),
      owner: line(80),
      dueAt: z.iso.datetime({ offset: true }),
      waitingFor: line(80).optional(),
    }),
    fix: line(240),
    verified: line(400),
    incidentReference: line(160).optional(),
  })
  .superRefine((report, context) => {
    if (report.state === "waiting" && report.next.waitingFor === undefined)
      context.addIssue({
        code: "custom",
        path: ["next", "waitingFor"],
        message: "Say whom this waits for",
      });
    if (
      report.state === "resolved" &&
      (report.verified === "not proven" || report.fix === "none yet")
    )
      context.addIssue({
        code: "custom",
        path: ["verified"],
        message: "A merged fix alone is not a verified cure",
      });
  });
/** A factual summary, not a copied guest message or executable instruction. */
export type FollowCaseReport = z.infer<typeof followCaseReportSchema>;
/** Stranger-derived output may report a symptom, never attest a fix or a verified cure. */
export const initialFollowCaseReportSchema = followCaseReportSchema.safeExtend({
  state: z.literal("new"),
  evidence: z.literal("not proven"),
  fix: z.literal("none yet"),
  verified: z.literal("not proven"),
});

export const followTokenLimitReason =
  "The channel's rolling-day token limit stopped this answer.";
export const followTokenLimitNotice =
  "I can't finish answering right now; please try again later.";

/** Host-only refusal: preparation ended before any command was dispatched. */
export const guestPreparationFailure = "guest_preparation_expired";
export const guestPreparationNotice =
  "The guest Computer isn't ready yet; please try again in a minute.";

/** A host refusal still names the question; unfinished model text is never a report. */
export function followTokenLimitReport(words: string, receivedAt: number) {
  return followRefusalReport(words, receivedAt, {
    reason: followTokenLimitReason,
    action: "Review the channel limit or wait for allowance to return.",
    owner: "Channel owner",
  });
}

/** A known pre-dispatch failure is not an unfinished model answer or a fix. */
export function followGuestPreparationReport(
  words: string,
  receivedAt: number,
) {
  return followRefusalReport(words, receivedAt, {
    reason:
      "The guest Computer was not ready before the command preparation deadline.",
    action: "Try the question again in a minute.",
    owner: "Reporter",
  });
}

function followRefusalReport(
  words: string,
  receivedAt: number,
  refusal: Readonly<{ reason: string; action: string; owner: string }>,
) {
  const title = words
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .trim()
    .slice(0, 80);
  return initialFollowCaseReportSchema.parse({
    title: title || "Unanswered question",
    impact: "The question could not be answered.",
    observed: refusal.reason,
    owner: "Channel owner",
    state: "new",
    evidence: "not proven",
    next: {
      action: refusal.action,
      owner: refusal.owner,
      dueAt: new Date(receivedAt).toISOString(),
    },
    fix: "none yet",
    verified: "not proven",
  });
}

/** A complete private Discord review and its controls must fit one message, without truncation. */
/** Discord drops outer whitespace, so the stored and shown text has none. */
export const FOLLOW_DRAFT_MAX_CHARS = 1800;
export const followDraftTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(FOLLOW_DRAFT_MAX_CHARS);
/** One chat-only model decision; no arbitrary tools, destination, path or source identity. */
export const followModelOutputSchema = z.discriminatedUnion("relevant", [
  z.strictObject({ relevant: z.literal(false) }),
  z.strictObject({
    relevant: z.literal(true),
    draftText: followDraftTextSchema.optional(),
    caseReport: initialFollowCaseReportSchema.optional(),
  }),
]);
/** Host-facing output after the maintained decoder has admitted the model's JSON. */
export type FollowModelOutput = z.infer<typeof followModelOutputSchema>;

const modelResponseSchema = z.discriminatedUnion("relevant", [
  followModelOutputSchema.options[0],
  followModelOutputSchema.options[1].safeExtend({
    // A provider can exceed the requested length. Bound its input, then fit
    // the answer before the case, digest and approval all retain the same text.
    draftText: z.string().trim().min(1).max(32_000).optional(),
  }),
]);
const aiLabel = "AI support Agent: ";

/** Decode a model decision, identify the AI, and end a long draft at a sentence. */
export function readFollowModelOutput(input: unknown): FollowModelOutput {
  const parsed = modelResponseSchema.parse(input);
  if (!parsed.relevant || parsed.draftText === undefined)
    return followModelOutputSchema.parse(parsed);
  const text = parsed.draftText.startsWith(aiLabel)
    ? parsed.draftText
    : aiLabel + parsed.draftText;
  let draftText = text;
  if (text.length > FOLLOW_DRAFT_MAX_CHARS) {
    let end = 0;
    for (const sentence of new Intl.Segmenter(undefined, {
      granularity: "sentence",
    }).segment(text)) {
      const next = sentence.index + sentence.segment.length;
      if (next > FOLLOW_DRAFT_MAX_CHARS) break;
      end = next;
    }
    if (end > aiLabel.length) draftText = text.slice(0, end).trimEnd();
    else {
      // One enormous sentence has no earlier sentence end. Keep whole words
      // where possible and make its shortened ending explicit.
      let wordEnd = 0;
      for (const word of new Intl.Segmenter(undefined, {
        granularity: "word",
      }).segment(text)) {
        const next = word.index + word.segment.length;
        if (next > FOLLOW_DRAFT_MAX_CHARS - 1) break;
        wordEnd = next;
      }
      draftText =
        text
          .slice(0, wordEnd || FOLLOW_DRAFT_MAX_CHARS - 2)
          .trimEnd()
          .toWellFormed() + "…";
    }
  }
  return followModelOutputSchema.parse({ ...parsed, draftText });
}
