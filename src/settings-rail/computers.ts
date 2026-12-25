import { computerUnsavedFilesSchema } from "@fungi.computer/agar/computer-contracts";
import { computersActions } from "@fungi.computer/agar/settings/computers";
import {
  teamComputerDirectorySchema,
  teamComputerSchema,
} from "@fungi.computer/nacre/workbench";
import { workbenchDirectorySchema } from "@fungi.computer/nacre/workbench-directory";
import * as z from "zod";
import {
  answer,
  oysterPath,
  settled,
  type OysterAnswer,
  type OysterCalls,
} from "./answer.js";

const reasons = {
  no_runtime:
    "This Computer has no runtime. Use the workspace Computer supplied by oyster try, or attach a runtime.",
  local_limit: "A local trial runs its own Computer only.",
  unavailable: "This Computer does not have that setting.",
};

const unsavedFilesRefusal = {
  error: z.literal("unsaved_files"),
  unsavedFiles: computerUnsavedFilesSchema,
  confirmation: z.string().min(1),
  repeated: z.boolean(),
};
/** It still runs: stopping it would lose the files it names. */
const stopLosesFiles = z
  .object({ ...unsavedFilesRefusal, runtimeId: z.string().min(1) })
  .transform(({ unsavedFiles, confirmation, repeated, runtimeId }) => ({
    kind: "loses-files" as const,
    unsavedFiles,
    confirmation,
    repeated,
    runtimeId,
  }));
/** It still runs: restarting it would lose changes, or the files it names. */
const restartRefusal = z.union([
  z
    .object({
      error: z.literal("save_failed"),
      lastSavedAt: z.number().int().nullable(),
    })
    .transform(({ lastSavedAt }) => ({
      kind: "unsaved" as const,
      lastSavedAt,
    })),
  z
    .object(unsavedFilesRefusal)
    .transform(({ unsavedFiles, confirmation, repeated }) => ({
      kind: "loses-files" as const,
      unsavedFiles,
      confirmation,
      repeated,
    })),
]);

/** One owner switch: read it, or save it when `enabled` is given. */
const ownerSwitch = (
  oyster: OysterCalls,
  path: Parameters<OysterCalls["request"]>[0],
  enabled?: boolean,
) =>
  oyster.request(path, z.strictObject({ enabled: z.boolean() }), {
    reasons,
    ...(enabled !== undefined && { method: "PUT", body: { enabled } }),
  });

/** How this Oyster answers the Computers page. */
export const computersAnswers: readonly OysterAnswer[] = [
  answer(computersActions.list, ({ input, oyster }) =>
    oyster.request(oysterPath`/api/computers`, teamComputerDirectorySchema, {
      query: { limit: "100", offset: String(input.offset) },
    }),
  ),
  answer(
    computersActions.create,
    async ({ input: { name, size }, oyster, requestId }) => ({
      computer: await oyster.request(
        oysterPath`/api/computers`,
        teamComputerSchema,
        {
          method: "POST",
          body: { requestId, size, ...(name !== undefined && { name }) },
          reasons,
        },
      ),
    }),
  ),
  answer(computersActions.state, ({ input, oyster }) =>
    oyster.request(
      oysterPath`/api/computers/${input.computerId}/state`,
      computersActions.state.output,
      { query: { reason: "true" }, reasons },
    ),
  ),
  answer(computersActions.start, ({ input, oyster }) =>
    settled(
      oyster.request(
        oysterPath`/api/computers/${input.computerId}/start`,
        z.unknown(),
        { method: "POST", reasons },
      ),
    ),
  ),
  answer(computersActions.stop, ({ input: { computerId, agreed }, oyster }) =>
    oyster.request<z.output<typeof computersActions.stop.output>>(
      oysterPath`/api/computers/${computerId}/stop`,
      z.unknown().transform(() => ({ kind: "stopped" as const })),
      {
        method: "POST",
        ...(agreed !== undefined && {
          query: {
            runtimeId: agreed.runtimeId,
            losingFiles: agreed.losingFiles,
            ...(agreed.losingOthers && { losingOthers: "true" }),
          },
        }),
        reasons,
        refusal: stopLosesFiles,
      },
    ),
  ),
  answer(
    computersActions.restart,
    ({ input: { computerId, ...asked }, oyster }) =>
      oyster.request<z.output<typeof computersActions.restart.output>>(
        oysterPath`/api/computers/${computerId}/start`,
        z.unknown().transform(() => ({ kind: "requested" as const })),
        {
          method: "POST",
          body: {
            operation: "restart",
            ...asked,
            confirmUnsavedFileLoss: true,
          },
          reasons,
          refusal: restartRefusal,
        },
      ),
  ),
  answer(computersActions.internetAccess, ({ input, oyster }) =>
    ownerSwitch(
      oyster,
      oysterPath`/api/computers/${input.computerId}/internet-access`,
    ),
  ),
  answer(computersActions.setInternetAccess, ({ input, oyster }) =>
    ownerSwitch(
      oyster,
      oysterPath`/api/computers/${input.computerId}/internet-access`,
      input.enabled,
    ),
  ),
  answer(computersActions.keepAwake, ({ input, oyster }) =>
    ownerSwitch(
      oyster,
      oysterPath`/api/computers/${input.computerId}/keep-awake`,
    ),
  ),
  answer(computersActions.setKeepAwake, ({ input, oyster }) =>
    ownerSwitch(
      oyster,
      oysterPath`/api/computers/${input.computerId}/keep-awake`,
      input.enabled,
    ),
  ),
  answer(computersActions.appsComputer, async ({ oyster }) => {
    const { computer } = await oyster.request(
      oysterPath`/api/workbench/directory`,
      workbenchDirectorySchema,
    );
    return { computerId: computer?.computerId ?? null };
  }),
  answer(computersActions.setAppsComputer, async ({ input, oyster }) => ({
    computer: await oyster.request(
      oysterPath`/api/computers/selected`,
      teamComputerSchema,
      { method: "PUT", body: { computerId: input.computerId }, reasons },
    ),
  })),
];
