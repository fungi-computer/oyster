import { expect, it } from "vitest";
import {
  followAnswerDataSchema,
  FOLLOW_DRAFT_MAX_CHARS,
} from "../../src/channels/discord-follow-cases.js";

it("stores plain text without interpreting code, JSON or outer whitespace", () => {
  for (const draftText of [
    "GM!",
    '  {"relevant":false}  ',
    '```json\n{"ok": true}\n```\nDone.',
  ])
    expect(followAnswerDataSchema.parse({ draftText })).toEqual({ draftText });
});
it("keeps the existing single-review length bound and has no relevance/report fields", () => {
  expect(
    followAnswerDataSchema.safeParse({
      draftText: "x".repeat(FOLLOW_DRAFT_MAX_CHARS),
    }).success,
  ).toBe(true);
  expect(
    followAnswerDataSchema.safeParse({
      draftText: "x".repeat(FOLLOW_DRAFT_MAX_CHARS + 1),
    }).success,
  ).toBe(false);
  expect(followAnswerDataSchema.safeParse({ relevant: false }).success).toBe(
    false,
  );
  expect(followAnswerDataSchema.safeParse({ caseReport: {} }).success).toBe(
    false,
  );
});
