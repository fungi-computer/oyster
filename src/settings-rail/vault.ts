import { vaultActions } from "@fungi.computer/agar/settings/vault";
import * as z from "zod";
import {
  answer,
  oysterPath,
  OysterRouteRefusal,
  settled,
  type OysterAnswer,
  type OysterCalls,
} from "./answer.js";
import { modelKeyReasons, secretReasons } from "./reasons.js";
import { computersOf } from "./targets.js";

const held = z.object({
  modelKeys: z.array(
    z.object({
      keyId: z.string(),
      provider: z.string(),
      label: z.string(),
      createdAt: z.number(),
    }),
  ),
  credentials: z.json(),
  coverage: z.json(),
});
const models = z.object({
  defaultChoice: z.json(),
  agents: z.array(z.looseObject({ agentId: z.string(), name: z.string() })),
  catalogs: z.json(),
  models: z.json(),
  providers: z.array(
    z.object({ id: z.string(), label: z.string(), accountId: z.boolean() }),
  ),
});
const modelsOf = (oyster: OysterCalls) =>
  oyster.request(oysterPath`/api/agent-models`, models);
const uses = z.object({ usage: z.json() });

/** How this Oyster answers the Model keys page. The owner manages all of it. */
export const vaultAnswers: readonly OysterAnswer[] = [
  answer(vaultActions.read, async ({ oyster }) => {
    const [stored, { agents, providers }, computers, { media }] =
      await Promise.all([
        oyster.request(oysterPath`/api/vault`, held),
        modelsOf(oyster),
        computersOf(oyster),
        oyster.request(oysterPath`/api/setup`, z.object({ media: z.json() })),
      ]);
    return vaultActions.read.output.parse({
      role: { manageTeam: true, managePersonal: true },
      coverage: stored.coverage,
      providers: providers.map((provider) => ({ ...provider, baseUrl: false })),
      scopes: ["team"],
      modelKeys: stored.modelKeys.map((key) => ({
        ...key,
        scope: "team",
        baseUrl: null,
      })),
      credentials: stored.credentials,
      subjects: {
        agents: agents.map(({ agentId, name }) => ({ id: agentId, name })),
        computers,
      },
      images: media,
    });
  }),
  answer(vaultActions.usage, async ({ input, oyster }) =>
    vaultActions.usage.output.parse({
      uses: (
        await oyster.request(
          oysterPath`/api/vault/credentials/${input.connectionId}/usage`,
          uses,
        )
      ).usage,
    }),
  ),
  answer(vaultActions.modelKeyUsage, async ({ input, oyster }) => {
    const { usage } = await oyster.request(
      oysterPath`/api/vault/model-keys/${input.keyId}/usage`,
      z.object({ usage: z.array(z.looseObject({})) }),
    );
    return vaultActions.modelKeyUsage.output.parse({
      uses: usage.map((use) => ({ ...use, host: null, method: null })),
    });
  }),
  answer(
    vaultActions.changeAccess,
    ({ input: { connectionId, subject, allowed }, oyster }) =>
      settled(
        oyster.request(
          oysterPath`/api/vault/credentials/${connectionId}/subjects/${subject.kind}/${subject.id}`,
          z.unknown(),
          { method: allowed ? "PUT" : "DELETE", reasons: secretReasons },
        ),
      ),
  ),
  answer(
    vaultActions.revoke,
    ({ input: { connectionId, expectedVersion }, oyster }) =>
      settled(
        oyster.request(
          oysterPath`/api/vault/credentials/${connectionId}`,
          z.unknown(),
          {
            method: "DELETE",
            body: { expectedVersion },
            reasons: secretReasons,
          },
        ),
      ),
  ),
  answer(vaultActions.removeModelKey, ({ input, oyster }) =>
    settled(
      oyster.request(oysterPath`/api/model-keys/${input.keyId}`, z.unknown(), {
        method: "DELETE",
        reasons: modelKeyReasons,
      }),
    ),
  ),
  answer(vaultActions.agentModels, async ({ oyster }) =>
    vaultActions.agentModels.output.parse(await modelsOf(oyster)),
  ),
  answer(
    vaultActions.chooseAgentModel,
    async ({ input: { agentId, model }, oyster }) => {
      if (model !== null && !("keyId" in model))
        throw new OysterRouteRefusal(
          400,
          "Fungi platform models are only available on the hosted Hub.",
        );
      return settled(
        oyster.request(oysterPath`/api/agent-models/${agentId}`, z.unknown(), {
          method: "PUT",
          body:
            model === null
              ? (await modelsOf(oyster)).defaultChoice
              : {
                  keySource: "byok",
                  keyId: model.keyId,
                  model: {
                    providerId: model.provider,
                    modelId: model.modelId,
                  },
                },
          reasons: modelKeyReasons,
        }),
      );
    },
  ),
];
