import {
  appWebsiteConversationSchema,
  type AppWebsiteConversation,
} from "@fungi.computer/agar/channels";
import type {
  ChannelConversation,
  ChannelConversations,
  ChannelHandoffResult,
  SessionDoor,
} from "./conversations.js";

/** The authenticated person answering; the host supplies both facts. */
export type ChannelOperatorPerson = Readonly<{ id: string; name: string }>;
/** One conversation, addressed under the binding that owns it. */
export type AddressedConversation = Readonly<{
  bindingId: string;
  sessionId: string;
}>;
/** What one person's reply came to. */
export type ChannelReplyResult = Readonly<{
  kind: "sent" | "not_found" | "not_held" | "not_holder" | "closed";
}>;

/** What a person hears when they try to act in a replaced conversation. */
export const CONVERSATION_CLOSED =
  "This conversation is closed. Answer in the newer one with the same name.";

/** A display name visitors can see: no control or direction marks, at most 128 units. */
function operatorDisplayName(name: string): string {
  const clean = name
    .replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim();
  let label = "";
  for (const point of clean) {
    if (label.length + point.length > 128) break;
    label += point;
  }
  return label || "A teammate";
}

/**
 * A person answering in place of the Agent. Every host admits the person
 * first, then acts here, so taking over, replying and handing back follow one
 * set of rules. A conversation answers only under its own binding.
 */
export function createChannelOperator(
  options: Readonly<{
    conversations: () => Pick<
      ChannelConversations,
      "sessionConversation" | "takeOver" | "handBack" | "dismiss"
    >;
    sessionDoor: () => Pick<SessionDoor, "line">;
    /** Stop the Agent's answer in progress; the person has the conversation now. */
    cancelRunningTurn: (sessionId: string) => Promise<void>;
  }>,
) {
  const addressed = ({ bindingId, sessionId }: AddressedConversation) => {
    const conversation = options.conversations().sessionConversation(sessionId);
    return conversation?.bindingId === bindingId ? conversation : null;
  };
  return {
    hold: async (
      person: ChannelOperatorPerson,
      input: AddressedConversation &
        Readonly<{ expectedVersion: number; confirm: boolean }>,
    ): Promise<ChannelHandoffResult> => {
      if (addressed(input) === null) return { kind: "not_found" };
      const held = options.conversations().takeOver(
        input.sessionId,
        {
          kind: "member",
          id: person.id,
          name: operatorDisplayName(person.name),
        },
        input.expectedVersion,
        input.confirm,
      );
      if (held.kind === "ok") await options.cancelRunningTurn(input.sessionId);
      return held;
    },
    release: (
      personId: string,
      input: AddressedConversation &
        Readonly<{ expectedVersion: number; confirm: boolean }>,
    ): ChannelHandoffResult =>
      addressed(input) === null
        ? { kind: "not_found" }
        : options
            .conversations()
            .handBack(
              input.sessionId,
              personId,
              input.expectedVersion,
              input.confirm,
            ),
    dismiss: (
      input: AddressedConversation & Readonly<{ expectedVersion: number }>,
    ): ChannelHandoffResult =>
      addressed(input) === null
        ? { kind: "not_found" }
        : options
            .conversations()
            .dismiss(input.sessionId, input.expectedVersion),
    /** Exactly once per person and request, and only while that person holds it. */
    reply: async (
      person: ChannelOperatorPerson,
      input: AddressedConversation &
        Readonly<{ requestId: string; text: string }>,
    ): Promise<ChannelReplyResult> => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([person.id, input.requestId])),
      );
      const requestId = `op:${Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")}`;
      const conversation = addressed(input);
      if (conversation === null) return { kind: "not_found" };
      if (conversation.closed) return { kind: "closed" };
      if (conversation.handoff.state !== "person") return { kind: "not_held" };
      if (conversation.handoff.memberId !== person.id)
        return { kind: "not_holder" };
      await options.sessionDoor().line(input.sessionId, {
        requestId,
        author: "operator",
        identity: {
          kind: "member",
          id: person.id,
          name: operatorDisplayName(person.name),
        },
        text: input.text,
      });
      return { kind: "sent" };
    },
  };
}

/** What an App sees of a conversation: its takeover state, relative to the person asking. */
export function projectWebsiteConversation(
  conversation: Pick<
    ChannelConversation,
    "sessionId" | "label" | "lastEventAt" | "handoff"
  > &
    Readonly<{ closed?: true | undefined }>,
  personId: string,
): AppWebsiteConversation {
  const { handoff } = conversation;
  return appWebsiteConversationSchema.parse({
    sessionId: conversation.sessionId,
    label: conversation.label,
    lastEventAt: conversation.lastEventAt,
    needsYou:
      handoff.state === "requested"
        ? { at: handoff.at, reason: handoff.reason }
        : null,
    held: handoff.state === "person",
    heldByYou: handoff.state === "person" && handoff.memberId === personId,
    heldByName: handoff.state === "person" ? handoff.memberName : null,
    holdVersion: handoff.version,
    closed: conversation.closed,
  });
}
