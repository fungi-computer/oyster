import { afterEach, expect, it, vi } from "vitest";

import {
  outsideCeiling,
  outsideCeilingReasons,
  sharedSourceRead,
  withheldTools,
  withheldRepeat,
  type SourceChoice,
} from "../../src/channels/outside-ceiling.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("names the person's Resume control only for repeating unknown work", async () => {
  const ceiling = await outsideCeiling(
    { workOrigin: { kind: "unknown" } },
    "hub",
    choices({}),
  );
  expect(withheldRepeat(ceiling, { workOrigin: { kind: "unknown" } })).toBe(
    "Paused: we cannot tell who started this. Press Resume to continue it as your Team's own work.",
  );
  expect(withheldTools(ceiling)).not.toContain("Resume");
  expect(withheldRepeat(null, undefined)).toBeUndefined();
  expect(
    withheldRepeat(ceiling, {
      workOrigin: { kind: "unknown", sources: outside("a").workOrigin.sources },
    }),
  ).not.toContain("Resume");
});

const outside = (...bindingIds: string[]) => ({
  workOrigin: {
    kind: "outside",
    sources: bindingIds.map((bindingId) => ({
      sessionId: `session-${bindingId}`,
      bindingId,
      provider: "web",
    })),
  },
});
const choices = (entries: Readonly<Record<string, SourceChoice>>) =>
  vi.fn(() => Promise.resolve(new Map(Object.entries(entries))));
const open = { step: "everything" } as const;

it("does not promise takeover for a known channel author with no source binding", async () => {
  const meta = {
    author: { kind: "channel", channel: "visitor", id: "guest", name: "Guest" },
    workOrigin: { kind: "unknown" },
  };
  const ceiling = await outsideCeiling(meta, "hub", choices({}));
  expect(withheldRepeat(ceiling, meta)).not.toContain("Resume");
});

it("limits nothing and reads nothing for member work", async () => {
  const read = choices({});
  for (const meta of [undefined, { author: { kind: "member", id: "m" } }])
    await expect(outsideCeiling(meta, "hub", read)).resolves.toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ["no source named", { workOrigin: { kind: "unknown" } }],
  [
    "a source named beside the doubt",
    {
      workOrigin: { kind: "unknown", sources: outside("a").workOrigin.sources },
    },
  ],
  ["unreadable metadata", { workOrigin: "someone" }],
])("gives unknown work no tools: %s", async (_, meta) => {
  const read = choices({ a: open });
  const ceiling = await outsideCeiling(meta, "hub", read);
  expect(withheldTools(ceiling)).toBe(outsideCeilingReasons.unknown);
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ["both open", { a: open, b: open }, undefined],
  ["one lowered", { a: open, b: { step: "chat" } }, "choice"],
  ["one unavailable", { a: open, b: null }, "choice"],
  ["one missing", { a: open }, "choice"],
  ["both never chosen", { a: { step: undefined }, b: open }, undefined],
] as const)(
  "allows only what every source allows: %s",
  async (_, stored, reason) => {
    const ceiling = await outsideCeiling(
      outside("a", "b"),
      "hub",
      choices(stored),
    );
    expect(withheldTools(ceiling)).toBe(
      reason === undefined ? undefined : outsideCeilingReasons[reason],
    );
  },
);

it("refuses, and says it could not check, when the read fails or never answers", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const failed = await outsideCeiling(outside("a"), "hub", () =>
    Promise.reject(new Error("Team is down")),
  );
  expect(withheldTools(failed)).toBe(outsideCeilingReasons.unreadable);

  vi.useFakeTimers();
  const pending = outsideCeiling(
    outside("a"),
    "hub",
    () => new Promise(() => undefined),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(withheldTools(await pending)).toBe(outsideCeilingReasons.unreadable);
});

it("shares one read between calls made together and keeps nothing after it", async () => {
  const read = choices({ a: open });
  const shared = sharedSourceRead(read);
  await Promise.all([shared(["a"]), shared(["a"])]);
  expect(read).toHaveBeenCalledTimes(1);
  await shared(["a"]);
  expect(read).toHaveBeenCalledTimes(2);
});
