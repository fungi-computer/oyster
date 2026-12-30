import { describe, expect, it } from "vitest";
import {
  followModelOutputSchema,
  readFollowModelOutput,
} from "../../src/channels/discord-follow-cases.js";

describe("follow case output", () => {
  it("identifies the AI before storing or approving the reply", () => {
    const output = readFollowModelOutput({
      relevant: true,
      draftText: "Please retry.",
    });
    expect(output).toEqual({
      relevant: true,
      draftText: "AI support Agent: Please retry.",
    });
    expect(readFollowModelOutput(output)).toEqual(output);
  });

  it("shortens an overlong provider answer at the last whole sentence", () => {
    const sentence = "Here is a complete support sentence. ";
    const output = readFollowModelOutput({
      relevant: true,
      draftText: sentence.repeat(100),
    });
    expect(output.relevant && output.draftText).toBe(
      "AI support Agent: " + sentence.repeat(48).trimEnd(),
    );
    if (!output.relevant) throw new Error("Missing draft");
    expect(output.draftText?.length).toBeLessThanOrEqual(1800);
  });

  it.each(["word ".repeat(600), "😀".repeat(1500)])(
    "fits one enormous sentence without broken Unicode",
    (draftText) => {
      const output = readFollowModelOutput({ relevant: true, draftText });
      if (!output.relevant) throw new Error("Missing draft");
      expect(output.draftText?.length).toBeLessThanOrEqual(1800);
      expect(output.draftText?.isWellFormed()).toBe(true);
      expect(output.draftText).toMatch(/…$/u);
    },
  );
  it("accepts a bounded factual report without granting a path or Computer tool", () => {
    const output = followModelOutputSchema.parse({
      relevant: true,
      caseReport: {
        title: "Download did not finish",
        impact: "The download stopped; current status is not proven.",
        observed: "DOWNLOAD_INTERRUPTED",
        owner: "Support",
        state: "new",
        evidence: "not proven",
        next: {
          action: "Reproduce the download",
          owner: "Support",
          dueAt: "2026-12-30T09:00:00+01:00",
        },
        fix: "none yet",
        verified: "not proven",
      },
    });
    expect(output.relevant).toBe(true);
    if (!output.relevant || output.caseReport === undefined)
      throw new Error("Missing case");
    expect(
      followModelOutputSchema.safeParse({
        relevant: true,
        caseReport: {
          ...output.caseReport,
          state: "resolved",
          fix: "merged",
          verified: "fixed and live",
        },
      }).success,
    ).toBe(false);
    expect(
      followModelOutputSchema.safeParse({
        relevant: false,
        draftText: "send anyway",
      }).success,
    ).toBe(false);
    expect(
      followModelOutputSchema.safeParse({
        relevant: true,
        path: "/etc/config",
      }).success,
    ).toBe(false);
  });
});
