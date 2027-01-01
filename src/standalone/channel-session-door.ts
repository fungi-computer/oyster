import { authorMeta } from "@fungi.computer/agar/agents";
import type { ShiitakeOwnerAgent } from "@fungi.computer/shiitake/cloudflare";
import {
  participantSnapshot,
  visitorPendingPrompt,
  visitorSnapshot,
  type ParticipantPolicy,
} from "@fungi.computer/session-wire";
import { visitorStream } from "@fungi.computer/shiitake/server-visitor-stream";
import {
  sessionDoorErrorKind,
  type ChannelConversations,
  type SessionDoor,
} from "../channels/conversations.js";

/** Translate a standalone Agent's Shiitake owner into Oyster's channel Session port. */
export function channelSessionDoor(
  open: () => Promise<ShiitakeOwnerAgent>,
  deliverGrants: (sessionId: string) => void,
  conversations: () => ChannelConversations,
): SessionDoor {
  const policy = (): ParticipantPolicy => conversations();
  return {
    createSession: async (requestId) => (await open()).createSession(requestId),
    deliverGrants,
    withdraw: async (sessionId, requestId) =>
      (await open()).session(sessionId).withdraw(requestId),
    latestPending: async (sessionId, visitor) => {
      const prompt = await (
        await open()
      )
        .withMeta(authorMeta(visitor))
        .session(sessionId)
        .latestPending();
      return prompt === null ? null : visitorPendingPrompt(prompt, visitor.id);
    },
    participantDocument: async (sessionId, visitorId, options) => {
      const snapshot = await (await open()).session(sessionId).read(options);
      return JSON.stringify(
        visitorSnapshot(participantSnapshot(snapshot, policy()), visitorId),
      );
    },
    participantStream: async (sessionId, visitorId, options) => {
      let watch;
      try {
        watch = await (await open()).session(sessionId).watch();
      } catch (cause) {
        options.release();
        throw cause;
      }
      return visitorStream({
        ...options,
        watch,
        visitorId,
        filter: (snapshot) => participantSnapshot(snapshot, policy()),
        read: async () => (await open()).session(sessionId).read(),
        onError: (event, cause) => {
          console.warn(event, cause);
        },
      });
    },
    prompt: async (sessionId, { requestId, text, images, meta }) => {
      // The conversation row exists now, so its channel admission is known;
      // deliver Agent tools before the first run can call one.
      deliverGrants(sessionId);
      const agent = await open();
      // A retry continues the original admission, not today's metadata builder.
      // The command door still rejects a changed input under this request ID.
      const admitted = await agent.readAdmittedMeta(sessionId, requestId);
      const frozen = admitted === null ? meta : admitted.meta;
      return await agent
        .withMeta(frozen)
        .session(sessionId)
        .command({
          type: "prompt",
          requestId,
          text,
          ...(images !== undefined && { images }),
          delivery: "followUp",
        });
    },
    line: async (sessionId, input) => {
      const agent = await open();
      const meta =
        input.author === "operator" ? authorMeta(input.identity) : input.meta;
      await agent
        .withMeta(meta)
        .session(sessionId)
        .command({
          type: "operator",
          requestId: input.requestId,
          author: input.author,
          text: input.text,
          ...(input.author === "party" &&
            input.images !== undefined && {
              images: input.images,
            }),
        });
    },
    errorKind: sessionDoorErrorKind,
  };
}
