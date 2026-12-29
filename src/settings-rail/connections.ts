import {
  connectionsActions,
  connectionSchema,
} from "@fungi.computer/agar/settings/connections";
import * as z from "zod";
import { answer, oysterPath, settled, type OysterAnswer } from "./answer.js";

const listed = z.object({
  callbackUrl: z.string().min(1).nullable(),
  agents: z.array(z.object({ agentId: z.string(), name: z.string() })),
  connections: z.array(connectionSchema),
});

const reasons = {
  not_found: "That Agent or service was not found. Reload the page.",
  limit:
    "This Agent already uses as many services as it can. Remove one first.",
};

/** How this Oyster answers the Connections page: its remote services. */
export const connectionsAnswers: readonly OysterAnswer[] = [
  answer(connectionsActions.list, ({ oyster }) =>
    oyster.request(oysterPath`/api/connections`, listed),
  ),
  answer(connectionsActions.tools, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/connections/${input.connectionId}/tools`,
      z.object({ tools: z.array(z.string().min(1)) }),
    ),
  ),
  answer(connectionsActions.reads, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/connections/${input.connectionId}/reads`,
      connectionsActions.reads.output,
    ),
  ),
  answer(
    connectionsActions.confirmReads,
    ({ input: { connectionId, names }, oyster }) =>
      settled(
        oyster.request(
          oysterPath`/api/connections/${connectionId}/reads`,
          z.unknown(),
          { method: "PUT", body: { names }, reasons },
        ),
      ),
  ),
  answer(
    connectionsActions.changeAccess,
    ({ input: { connectionId, agentId, access }, oyster }) =>
      settled(
        oyster.request(
          oysterPath`/api/connections/${connectionId}/agents/${agentId}`,
          z.unknown(),
          access === null
            ? { method: "DELETE" }
            : { method: "PUT", body: { access }, reasons },
        ),
      ),
  ),
  answer(connectionsActions.remove, ({ input, oyster }) =>
    settled(
      oyster.request(
        oysterPath`/api/connections/${input.connectionId}`,
        z.unknown(),
        { method: "DELETE" },
      ),
    ),
  ),
];
