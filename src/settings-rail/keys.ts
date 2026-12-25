import { apiKeySchema, keysActions } from "@fungi.computer/agar/settings/keys";
import * as z from "zod";
import { answer, oysterPath, type OysterAnswer } from "./answer.js";
import { keyPermissions } from "./key-permissions.js";

/** How this Oyster answers the API keys page. */
export const keysAnswers: readonly OysterAnswer[] = [
  answer(keysActions.list, ({ oyster }) =>
    oyster.request(
      oysterPath`/api/keys`,
      z.object({ keys: z.array(apiKeySchema) }),
    ),
  ),
  answer(keysActions.options, async ({ oyster }) => ({
    permissions: (await keyPermissions(oyster)).map(
      ({ capability, label, targets }) => ({
        capability,
        label,
        targets: [...targets],
      }),
    ),
  })),
  answer(keysActions.revoke, async ({ input, oyster }) => {
    const { key } = await oyster.request(
      oysterPath`/api/keys/revoke`,
      z.object({ key: apiKeySchema }),
      { method: "POST", body: input },
    );
    // Every use reads the key again, so nothing is left to catch up.
    return { key, delivery: { state: "unaffected" as const, outstanding: 0 } };
  }),
];
