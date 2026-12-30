/**
 * What work that began outside the Team may do now, wherever it runs. It sits
 * apart from the choice itself so that pages do not load the work-record
 * grammar.
 */
import {
  FungiWorkOriginSchema,
  FungiMessageMetaSchema,
} from "@fungi.computer/agar/agents";
import type { Json } from "@fungi.computer/session-wire/extensions";
import { z } from "zod";

import {
  narrowest,
  outsideCapabilities,
  type OutsideAccess,
  type OutsideCapabilities,
} from "./outside-access.js";

/** One source channel now: its choice, or null when it cannot be used. */
export type SourceChoice = Readonly<{ step: OutsideAccess | undefined }> | null;

/** Why work that began outside the Team gets less than member work. */
export const outsideCeilingReasons = Object.freeze({
  choice:
    "This work began with someone outside your Team, and their channel no longer allows tools.",
  unknown:
    "Fungi cannot tell who started this work, so it gets no tools. Send the request again.",
  unreadable:
    "Fungi could not check the channel this work began on, so it gets no tools. Try again.",
});

/** The most one piece of outside work may do, whatever Session runs it. */
export type OutsideCeiling = Readonly<{
  capabilities: OutsideCapabilities;
  reason: keyof typeof outsideCeilingReasons;
}>;

const nothing = outsideCapabilities("chat", "hub");

/** A source read that takes longer refuses the call it was for. */
const sourceReadMilliseconds = 10_000;

const workMeta = z.object({
  workOrigin: FungiWorkOriginSchema.optional(),
});

/**
 * The limit the sources of one work put on it, read now. Null is member work:
 * nothing is limited and nothing is read. Metadata that cannot be read, and an
 * unknown cause, get nothing. So does a source that is missing, inactive or
 * unreadable; several sources get only what all of them allow.
 */
export async function outsideCeiling(
  meta: Json | undefined,
  host: "hub" | "oyster",
  read: (
    bindingIds: readonly string[],
  ) => Promise<ReadonlyMap<string, SourceChoice>>,
): Promise<OutsideCeiling | null> {
  if (meta === undefined) return null;
  const decoded = workMeta.safeParse(meta);
  const origin = decoded.success ? decoded.data.workOrigin : undefined;
  if (decoded.success && origin === undefined) return null;
  // The one place that decides what unknown work may do.
  if (origin?.kind !== "outside")
    return { capabilities: nothing, reason: "unknown" };
  const bindingIds = [
    ...new Set(origin.sources.map((source) => source.bindingId)),
  ].sort();
  let choices: ReadonlyMap<string, SourceChoice>;
  try {
    choices = await withinDeadline(read(bindingIds));
  } catch {
    console.warn(
      JSON.stringify({
        event: "outside_access_unreadable",
        reason: "source_read_failed",
      }),
    );
    return { capabilities: nothing, reason: "unreadable" };
  }
  return {
    capabilities: bindingIds
      .map((bindingId) => {
        const choice = choices.get(bindingId);
        return choice === undefined || choice === null
          ? nothing
          : outsideCapabilities(choice.step, host);
      })
      .reduce(narrowest),
    reason: "choice",
  };
}

async function withinDeadline<Value>(work: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Source read timed out"));
        }, sourceReadMilliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The sentence that refuses what needs tools, or undefined to allow it. */
export function withheldTools(
  ceiling: OutsideCeiling | null,
): string | undefined {
  return ceiling === null || ceiling.capabilities.tools
    ? undefined
    : outsideCeilingReasons[ceiling.reason];
}

/** Repeating work has a Resume control; ordinary tool refusals do not. */
export function withheldRepeat(
  ceiling: OutsideCeiling | null,
  meta: Json | undefined,
  resumeControl: "window" | "conversation" | "none" = "window",
): string | undefined {
  const parsed = FungiMessageMetaSchema.safeParse(meta);
  const origin = parsed.success ? parsed.data.workOrigin : undefined;
  const resumable =
    resumeControl !== "none" &&
    ceiling?.reason === "unknown" &&
    parsed.success &&
    parsed.data.author?.kind !== "channel" &&
    origin?.kind === "unknown" &&
    origin.sources === undefined;
  if (!resumable) return withheldTools(ceiling);
  return resumeControl === "conversation"
    ? "Paused: we cannot tell who started this. Use Resume in this conversation to continue as your Team's own work."
    : "Paused: we cannot tell who started this. Press Resume to continue it as your Team's own work.";
}

/** Calls made at the same moment share one read; nothing outlives the read. */
export function sharedSourceRead(
  read: (
    bindingIds: readonly string[],
  ) => Promise<ReadonlyMap<string, SourceChoice>>,
) {
  const pending = new Map<string, Promise<ReadonlyMap<string, SourceChoice>>>();
  return (bindingIds: readonly string[]) => {
    const key = JSON.stringify(bindingIds);
    const current = pending.get(key);
    if (current !== undefined) return current;
    const next = read(bindingIds).finally(() => {
      pending.delete(key);
    });
    pending.set(key, next);
    return next;
  };
}
