import {
  channelsActions,
  settingsDiscordApplicationSchema,
} from "@fungi.computer/agar/settings/channels";
import * as z from "zod";
import {
  answer,
  oysterPath,
  type OysterAnswer,
  type OysterCalls,
} from "./answer.js";

const reasons = {
  not_found: "That Agent or channel was not found. Reload the page.",
  version_conflict: "It changed elsewhere. Reload, then try again.",
  invalid_input: "Check what you entered, then try again.",
};

const websites = z.object({
  embedOrigin: z.string(),
  missing: z.json(),
  agents: z.json(),
  websites: z.array(z.json()),
});
const discords = z.object({
  interactionsOrigin: z.string(),
  agents: z.json(),
  discords: z.json(),
});
const websitesOf = (oyster: OysterCalls) =>
  oyster.request(oysterPath`/api/websites`, websites);
const {
  list,
  agents,
  createWebsite,
  updateWebsite,
  conversations,
  transcript,
  discordApplications,
  setDiscordApplicationLifecycle,
  registerDiscordCommands,
  discordConversations,
  discordTranscript,
  discordUndelivered,
} = channelsActions;

/** How this Oyster answers the Channels page. */
export const channelsAnswers: readonly OysterAnswer[] = [
  answer(list, async ({ oyster }) => {
    const held = await websitesOf(oyster);
    return list.output.parse({
      embedOrigin: held.embedOrigin,
      missing: held.missing,
      // An Agent here reads its website's settings itself: nothing to deliver.
      channels: held.websites.map((binding) => ({ binding, delivery: null })),
    });
  }),
  answer(agents, async ({ oyster }) =>
    agents.output.parse({ agents: (await websitesOf(oyster)).agents }),
  ),
  answer(createWebsite, ({ input: { agentId, origins, persona }, oyster }) =>
    oyster.request(oysterPath`/api/websites`, createWebsite.output, {
      method: "POST",
      body: { agentId, selector: { provider: "web", origins }, persona },
      reasons,
    }),
  ),
  answer(updateWebsite, ({ input: { bindingId, ...change }, oyster }) =>
    oyster.request(
      oysterPath`/api/websites/${bindingId}`,
      updateWebsite.output,
      { method: "PUT", body: change, reasons },
    ),
  ),
  answer(conversations, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/websites/${input.bindingId}/conversations`,
      conversations.output,
      { reasons },
    ),
  ),
  answer(transcript, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/websites/${input.bindingId}/conversations/${input.sessionId}`,
      transcript.output,
      { reasons },
    ),
  ),
  answer(discordApplications, async ({ oyster }) => {
    const { discords: applications, ...held } = await oyster.request(
      oysterPath`/api/discord`,
      discords,
    );
    return discordApplications.output.parse({ ...held, applications });
  }),
  answer(
    setDiscordApplicationLifecycle,
    async ({ input: { bindingId, ...change }, oyster }) => {
      const { binding } = await oyster.request(
        oysterPath`/api/discord/${bindingId}`,
        z.object({
          binding: settingsDiscordApplicationSchema,
        }),
        { method: "PUT", body: change, reasons },
      );
      return { application: binding };
    },
  ),
  answer(registerDiscordCommands, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/discord/${input.bindingId}/commands`,
      registerDiscordCommands.output,
      { method: "POST", reasons },
    ),
  ),
  answer(discordConversations, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/discord/${input.bindingId}/conversations`,
      discordConversations.output,
      { reasons },
    ),
  ),
  answer(discordTranscript, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/discord/${input.bindingId}/conversations/${input.sessionId}`,
      discordTranscript.output,
      { reasons },
    ),
  ),
  answer(discordUndelivered, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/discord/${input.bindingId}/undelivered`,
      discordUndelivered.output,
      { reasons },
    ),
  ),
];
