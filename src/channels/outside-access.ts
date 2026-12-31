import { z } from "zod";

/**
 * What people outside the Team can get a channel's Agent to do, chosen per
 * channel. A stored binding without a choice was set up before this choice
 * existed; it is never rewritten. Hosts store the choice with the binding.
 */
export const outsideAccessSchema = z.enum([
  "chat",
  "read-notes",
  "write-notes",
  "guest-room",
  "everything",
]);
/** One step of the choice, narrowest first. */
export type OutsideAccess = z.infer<typeof outsideAccessSchema>;

/**
 * The choice on a stored binding. One this release cannot read, such as a step
 * a later release added, opens no more than chat.
 */
export const storedOutsideAccessSchema = z
  .string()
  .transform((stored): OutsideAccess => {
    const read = outsideAccessSchema.safeParse(stored);
    if (read.success) return read.data;
    console.warn(
      JSON.stringify({
        event: "outside_access_unreadable",
        reason: "unknown_step",
      }),
    );
    return "chat";
  });

/** What one step, or an unset channel, opens to outside people. */
export type OutsideCapabilities = Readonly<{
  /** The Agent's saved notes, reached for them. */
  notes: "none" | "read" | "write";
  /** Tools, commands, Apps and other Agents. */
  tools: boolean;
  /** The Agent's connections. */
  connections: boolean;
}>;

const STEPS = {
  chat: { notes: "none", tools: false, connections: false },
  "read-notes": { notes: "read", tools: false, connections: false },
  "write-notes": { notes: "write", tools: false, connections: false },
  // The host opens the versioned door explicitly; generic readers fail closed.
  "guest-room": { notes: "none", tools: false, connections: false },
  everything: { notes: "write", tools: true, connections: true },
} as const satisfies Readonly<Record<OutsideAccess, OutsideCapabilities>>;

/**
 * The capabilities of one stored choice. An unset channel keeps what it had:
 * tools, no notes, and connections only on a standalone Oyster.
 */
export function outsideCapabilities(
  step: OutsideAccess | undefined,
  host: "hub" | "oyster",
): OutsideCapabilities {
  return step === undefined
    ? { notes: "none", tools: true, connections: host === "oyster" }
    : STEPS[step];
}

const NOTES = ["none", "read", "write"] as const;

/** Work from two outside sources gets only what both of them allow. */
export function narrowest(
  a: OutsideCapabilities,
  b: OutsideCapabilities,
): OutsideCapabilities {
  return {
    notes: NOTES.indexOf(a.notes) < NOTES.indexOf(b.notes) ? a.notes : b.notes,
    tools: a.tools && b.tools,
    connections: a.connections && b.connections,
  };
}

/** What a person who may not let outside people do more is told. */
export const OUTSIDE_ACCESS_OWNER_ONLY =
  "Only the Team owner, signed in, can let people outside your Team do more here.";

/**
 * Anyone who may edit a channel may keep or lower its choice; raising it needs
 * the owner in person. A new or unset channel counts as chat: the steps above
 * it open notes an unset channel never had.
 */
export function mayChooseOutsideAccess(
  step: OutsideAccess | undefined,
  current: OutsideAccess | undefined,
  ownerInPerson: boolean,
): boolean {
  if (step === "guest-room" && current !== "guest-room") return ownerInPerson;
  // Notes are not a lowering of the note-free guest profile.
  if (
    current === "guest-room" &&
    step !== undefined &&
    step !== "chat" &&
    step !== "guest-room"
  )
    return ownerInPerson;
  const steps = outsideAccessSchema.options;
  return (
    ownerInPerson ||
    step === undefined ||
    steps.indexOf(step) <= steps.indexOf(current ?? "chat")
  );
}

/** One binding as its choice-change log line names it. */
export type ChosenBinding = Readonly<{
  agentId: string;
  bindingId: string;
  selector: Readonly<{ provider: string }>;
  outsideAccess?: OutsideAccess | undefined;
}>;

/**
 * The fields of the `channel_outside_access_changed` log line: ids, the host's
 * digest of the member id and closed codes, never channel or message text. Null when the
 * choice did not change. A new channel (`before` null) starts from chat.
 */
export function outsideAccessChange(
  memberDigest: string,
  before: ChosenBinding | null,
  after: ChosenBinding,
) {
  const from = before === null ? "chat" : (before.outsideAccess ?? "unset");
  const to = after.outsideAccess;
  if (to === undefined || to === from) return null;
  return {
    agentId: after.agentId,
    bindingId: after.bindingId,
    channelProvider: after.selector.provider,
    memberDigest,
    outsideAccess: { from, to },
  };
}
