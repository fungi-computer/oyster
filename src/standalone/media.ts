import { oysterPrincipalId } from "../tenant.js";
import {
  createFilePreview,
  type FilePreview,
} from "@fungi.computer/darkroom/file-preview";
import { z } from "zod";
import type { MediaReference } from "@fungi.computer/darkroom";
import { AppInstanceError } from "../index.js";
import type { FrameBindingMethods, FrameBindingProps } from "../cloudflare.js";
import type { InvocationFrame } from "../invocation.js";
import type { OysterBindingResult } from "../workers.js";
import { readMediaFailure } from "@fungi.computer/darkroom/browser";
import { mediaModelsSchema } from "@fungi.computer/darkroom/app-media-contracts";
import { mediaSlot } from "../media.js";
import { computer, routes as routeTable } from "../authorization.js";
import * as Schema from "effect/Schema";
import { pendingSchema } from "@fungi.computer/agar/backend-definition";
import { mediaDeliveryPendingSchema } from "@fungi.computer/agar/media";
import {
  mediaGenerationDescriptionSchema,
  mediaGenerationJsonRequestSchema,
  mediaGenerationQuoteRequestSchema,
  mediaGenerationReferenceSchema,
} from "@fungi.computer/agar/media-json";
import {
  createDailyMediaMetering,
  type DailyMediaMeterPort,
  createMediaService,
  openVoiceLibrary,
  type VoicePort,
  readHostReference,
  readGuideVideoReference,
  removeMediaIfWritten,
  referenceFilename,
  estimateMediaModel,
  mediaPendingSchema,
  mediaResultSchema,
  type MediaServiceHost,
  mediaBindingCallSchema,
  mediaBindingRequest,
  mediaAssemblyBindingRequest,
  mediaBindingServiceResponse,
  mediaVoiceBindingRequest,
  parseMediaBindingCall,
  readMediaBindingReply,
} from "@fungi.computer/darkroom/server";
import {
  createWorkersAiMediaProvider,
  type MediaAiPort,
  createImagesReferenceFitter,
  createImagesResizer,
  type MediaImagePort,
} from "@fungi.computer/darkroom/cloudflare";
import type { CapabilityEnv, OysterCapability } from "../host.js";
import type { TenantPrincipal } from "../tenant.js";
import { normalizeFilePath } from "../files.js";
import { cloudflareAccountReady } from "./cloudflare-account.js";
import type { FileSource } from "../files.js";

/** Bindings for Media generation into the standalone Oyster workspace. */
export type OysterMediaEnv = Readonly<{
  /** Workers AI provider, admitted by this Worker. */
  AI: MediaAiPort;
  /** This Worker's own origin; a loopback origin has no Cloudflare account. */
  OYSTER_ORIGIN?: string | undefined;
  /** Darkroom's durable operation namespace; the named daily-meter object lives here too. */
  MEDIA_OPERATION: Readonly<{
    getByName(
      name: string,
    ): ReturnType<MediaServiceHost["operations"]["getByName"]> &
      Partial<DailyMediaMeterPort> &
      VoicePort;
  }>;
  /** Hard stop on one UTC day's media spend, in US dollars (for example `100`).
   * Unset leaves media unmetered. A set but invalid value refuses all media. */
  OYSTER_DAILY_MEDIA_LIMIT_USD?: string | undefined;
  /** Native image decoding and bounded reference fitting. */
  IMAGES?: MediaImagePort;
  /** The AI Gateway all generation, including Flux, must route through.
   * The background retry owner already reads this same binding
   * name for its own provider, so one var wires both doors. */
  AI_GATEWAY_ID?: string;
  /** With the token below, lets multipart models (Flux 2) use that gateway. */
  AI_GATEWAY_ACCOUNT_ID?: string;
  /** Host secret; only the gateway call receives it. */
  AI_GATEWAY_AUTH_TOKEN?: string;
}>;

// Workspace selection runs per request; the Images binding owns one live pipeline.
const imagePreviews = new WeakMap<MediaImagePort, FilePreview>();

/** Compose the Images decoder at the standalone host's media boundary. */
export function standaloneImagePreview(
  env: Pick<OysterMediaEnv, "IMAGES">,
): FilePreview | undefined {
  if (env.IMAGES === undefined) return undefined;
  const images = env.IMAGES;
  let preview = imagePreviews.get(images);
  if (preview === undefined) {
    preview = createFilePreview(() => createImagesResizer(images));
    imagePreviews.set(images, preview);
  }
  return preview;
}

/** One Durable Object holds the whole Oyster's UTC-day media total. */
const DAILY_METER_NAME = "oyster-daily-media-meter";

/** $1 is 100,000 milliunits (1 cent is 1,000). */
const MILLIUNITS_PER_USD = 100_000;

const dailyLimitUsdSchema = z
  .string()
  .trim()
  .min(1)
  .transform(Number)
  .pipe(z.number().nonnegative());

/** Customer copy for the daily limit; the Oyster-wide limit is not holder-specific. */
const DAILY_LIMIT_COPY =
  "Today's spending limit for this Oyster is used up. It resets at 00:00 UTC.";

/** The daily limit in milliunits, or undefined when the var is unset. A set but invalid
 * value fails closed with a zero limit, so a typo never silently removes the cap. */
function dailyLimitMilliunits(env: OysterMediaEnv): number | undefined {
  const raw = env.OYSTER_DAILY_MEDIA_LIMIT_USD;
  if (raw === undefined) return undefined;
  const parsed = dailyLimitUsdSchema.safeParse(raw);
  return parsed.success ? Math.floor(parsed.data * MILLIUNITS_PER_USD) : 0;
}

/** The service's provider-cost quote for one exact request. */
const mediaQuoteSchema = z.object({
  providerCostMilliunits: z.number().int().nonnegative(),
});

/** Media capability using Darkroom execution and the existing workspace FileSource. */
export function workersMedia(
  env: OysterMediaEnv,
  workspace: Readonly<{ computerId: string; files: FileSource }>,
  voiceNamespace: string,
): readonly OysterCapability[] {
  const { computerId } = workspace;
  // Media reads and writes the Computer's workspace: a key needs `computer.use`.
  const routes = routeTable<CapabilityEnv>();
  const service = (principal: TenantPrincipal) =>
    standaloneMediaService(
      env,
      oysterPrincipalId(principal),
      workspace,
      voiceNamespace,
    );
  routes.get("/describe", computer(), async (context, { principal }) => {
    const models = await offeredModels(env, service(principal));
    return context.json(
      Schema.decodeUnknownSync(mediaGenerationDescriptionSchema)({
        computerId,
        canGenerate: cloudflareAccountReady(env),
        models,
      }),
    );
  });
  routes.post("/generate", computer(), async (context, { principal }) => {
    const input = Schema.decodeUnknownOption(
      Schema.fromJsonString(mediaGenerationJsonRequestSchema),
      { onExcessProperty: "error" },
    )(await context.req.text());
    if (input._tag === "None") return context.json(invalidRequest());
    const path = normalizeFilePath(input.value.destination.path);
    if (path === null || path === "/") return context.json(invalidRequest());
    const references = input.value.settings.references?.map((reference) => ({
      computerId,
      ...reference,
      path: normalizeFilePath(reference.path),
    }));
    if (
      references?.some(
        (reference) => reference.path === null || reference.path === "/",
      )
    )
      return context.json(invalidRequest());
    if (!cloudflareAccountReady(env)) return context.json(setupRequired());
    const response = await service(principal).request("http://media/generate", {
      method: "POST",
      signal: context.req.raw.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": input.value.requestId,
      },
      body: JSON.stringify({
        path,
        settings: { ...input.value.settings, references },
      }),
    });
    if (!response.ok) {
      const failure = await readMediaFailure(response);
      const projected =
        failure === null
          ? {
              message: "Invalid media service response",
              code: "PROTOCOL",
              retryable: false,
            }
          : {
              message: failure.error,
              code: failure.code,
              stage: failure.stage,
              retryable: failure.retryable,
              ...(failure.reason !== undefined && { reason: failure.reason }),
              ...(failure.ref !== undefined && { ref: failure.ref }),
            };
      if (failure?.provider !== undefined)
        return context.json({
          kind: "failed",
          failure: { ...projected, provider: failure.provider },
        });
      return context.json({ kind: "failed", failure: projected });
    }
    if (response.status === 202) {
      const pending = mediaPendingSchema.parse(await response.json());
      if (pending.delivery === "bringing-home")
        return context.json(
          mediaDeliveryPendingSchema.parse({
            kind: "bringing-home",
            retryAfterMs: pending.retryAfterSeconds * 1_000,
          }),
        );
      return context.json(
        pendingSchema.parse({
          kind: "pending",
          retryAfterMs: pending.retryAfterSeconds * 1_000,
        }),
      );
    }
    const { path: destination, ...result } = mediaResultSchema.parse(
      await response.json(),
    );
    return context.json({
      kind: "succeeded",
      result: {
        ...result,
        destination: { computerId, path: destination },
      },
    });
  });
  routes.post("/quote", computer(), async (context, { principal }) => {
    const input = Schema.decodeUnknownOption(
      Schema.fromJsonString(mediaGenerationQuoteRequestSchema),
      { onExcessProperty: "error" },
    )(await context.req.text());
    if (input._tag === "None") return context.json(invalidRequest(), 400);
    const references = input.value.settings.references?.map((reference) => ({
      computerId,
      ...reference,
      path: normalizeFilePath(reference.path),
    }));
    if (
      references?.some(
        (reference) => reference.path === null || reference.path === "/",
      )
    )
      return context.json(invalidRequest(), 400);
    const response = await service(principal).request("http://media/quote", {
      method: "POST",
      signal: context.req.raw.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: { ...input.value.settings, references },
      }),
    });
    if (!response.ok)
      return context.json({ error: "These settings cannot be priced" }, 400);
    // A self-hosted Oyster is unmetered: the price is the provider's cost.
    const { providerCostMilliunits } = mediaQuoteSchema.parse(
      await response.json(),
    );
    return context.json({ costMilliunits: providerCostMilliunits });
  });
  routes.post("/cancel-attempt", computer(), async (context, { principal }) => {
    const reference = Schema.decodeUnknownOption(
      Schema.fromJsonString(mediaGenerationReferenceSchema),
      { onExcessProperty: "error" },
    )(await context.req.text());
    if (reference._tag === "None" || reference.value.computerId !== computerId)
      return context.json({ error: "Invalid workspace media reference" }, 400);
    // Share stop custody with Hub while keeping a dispatched result restorable.
    return service(principal).request("http://media/stop", {
      method: "POST",
      headers: { "X-Request-Id": reference.value.requestId },
    });
  });
  return [
    {
      ...mediaSlot,
      permission: "media.generation",
      routes,
    },
  ];
}

/** A missing provider or account is setup, not a failed generation. */
function setupRequired() {
  return {
    kind: "failed",
    failure: {
      message: "Media generation needs an image provider",
      stage: "admission",
      code: "SETUP_REQUIRED",
      need: "an image provider",
      retryable: false,
    },
  };
}

function invalidRequest() {
  return {
    kind: "failed",
    failure: {
      message: "Invalid workspace media request",
      stage: "settings",
      code: "INVALID_ARGUMENT",
      retryable: false,
    },
  };
}

function workspacePath(path: string): string {
  const normalized = normalizeFilePath(path);
  if (normalized === null || normalized === "/")
    throw new Error(
      "Media destination must be an absolute workspace file path",
    );
  return normalized;
}

/** Erase a written file from the workspace only while it still holds the written bytes. */
export function workspaceMediaRemove(
  files: Pick<FileSource, "read" | "delete">,
): MediaServiceHost["destination"]["remove"] {
  return async (path, written) => {
    const target = workspacePath(path);
    return await removeMediaIfWritten(
      {
        read: () => files.read(target),
        delete: () => files.delete(target),
      },
      written.sha256,
    );
  };
}

/** Both the HTTP capability and guest binding construct the existing Darkroom service. */
/**
 * The models this Oyster can run. A multipart model (Flux 2) goes over the
 * gateway's REST API, so without its account and token it is not offered and
 * Prints starts on a model that works.
 */
async function offeredModels(
  env: OysterMediaEnv,
  service: ReturnType<typeof standaloneMediaService>,
) {
  const response = await service.request("http://media/models");
  const models = mediaModelsSchema.parse(await response.json());
  return env.AI_GATEWAY_ACCOUNT_ID && env.AI_GATEWAY_AUTH_TOKEN
    ? models
    : models.filter((model) => model.input.transport !== "multipart");
}

function standaloneMediaService(
  env: OysterMediaEnv,
  actorId: string,
  workspace: Readonly<{ computerId: string; files: FileSource }>,
  voiceNamespace: string,
  owner = "owner",
  libraryPath?: string,
) {
  const { computerId, files } = workspace;
  const fit =
    env.IMAGES === undefined
      ? undefined
      : createImagesReferenceFitter(env.IMAGES);
  const readWorkspaceReference = (
    kind: "image" | "audio" | "video",
    reference: MediaReference,
  ) =>
    readHostReference({
      reference,
      destinationId: computerId,
      kind,
      open: async (path) => {
        const bytes = await files.read(workspacePath(path));
        return bytes === null
          ? null
          : { size: bytes.byteLength, bytes: () => Promise.resolve(bytes) };
      },
    });
  const destination = {
    authorize: async (path: string) => {
      workspacePath(path);
      if (libraryPath !== undefined)
        await files.mkdir(workspacePath(libraryPath));
    },
    write: (path: string, bytes: Uint8Array) =>
      files.write(workspacePath(path), bytes),
    remove: workspaceMediaRemove(files),
    authorizeSourceRead: async (path: string) => {
      const source = await files.stat(workspacePath(path));
      return source !== null;
    },
    readAudioReference: (reference: MediaReference) =>
      readWorkspaceReference("audio", reference),
  };
  const admittedDestination: MediaServiceHost["destination"] =
    fit === undefined
      ? destination
      : {
          ...destination,
          readReference: async (reference, model) => ({
            ...(reference.role === "guide-video"
              ? await readGuideVideoReference(
                  await readWorkspaceReference("video", reference),
                )
              : await fit(
                  await readWorkspaceReference("image", reference),
                  model,
                )),
            filename: referenceFilename(reference),
          }),
        };
  const provider = createWorkersAiMediaProvider(
    env.AI,
    env.AI_GATEWAY_ID === undefined
      ? undefined
      : { gateway: { id: env.AI_GATEWAY_ID } },
    env,
  );
  const limit = dailyLimitMilliunits(env);
  const host = {
    scope: { actorId, namespace: "oyster", owner, destinationId: computerId },
    operations: env.MEDIA_OPERATION,
    voices: openVoiceLibrary(voiceNamespace, env.MEDIA_OPERATION),
    provider,
    gatewayUnavailableHelp:
      "Set AI_GATEWAY_ID in your Oyster's configuration. Flux 2 pictures also need AI_GATEWAY_ACCOUNT_ID and AI_GATEWAY_AUTH_TOKEN.",
    ownerPaysModel: true,
    destination: admittedDestination,
  };
  if (limit === undefined)
    return createMediaService({ ...host, metering: "unmetered" });
  const meter = env.MEDIA_OPERATION.getByName(DAILY_METER_NAME);
  const { dailyAdmit, dailySettle } = meter;
  // On an RPC stub this never fires (every name reads as a function); it only
  // names the misconfiguration for a non-RPC binding.
  if (dailyAdmit === undefined || dailySettle === undefined)
    throw new Error(
      "OYSTER_DAILY_MEDIA_LIMIT_USD needs a MEDIA_OPERATION object that serves the daily meter.",
    );
  return createMediaService({
    ...host,
    metering: createDailyMediaMetering(
      {
        // Call the stub's methods directly: on a Workers RPC stub every property
        // is a remote method path, so `dailyAdmit.call(meter, ...)` would ask the
        // object for a method named "dailyAdmit.call".
        dailyAdmit: (input) => dailyAdmit(input),
        dailySettle: (input) => dailySettle(input),
      },
      limit,
    ),
    refusalMessages: {
      insufficient_credits: DAILY_LIMIT_COPY,
      denied: DAILY_LIMIT_COPY,
      daily_limit_reached: DAILY_LIMIT_COPY,
    },
  });
}

/** The Instance gate and native guest entrypoint share these argument codecs. */
export const mediaFrameMethods = {
  MEDIA: Object.fromEntries(
    mediaBindingCallSchema.options.map((option) => [
      option.shape.operation.value,
      {
        decodeArgs: (raw: readonly unknown[]) =>
          z.tuple([option.shape.input]).parse(raw),
        decodeResult: Schema.decodeUnknownSync(Schema.Json),
        requiredOperations: () => [option.shape.operation.value],
      },
    ]),
  ),
} satisfies FrameBindingMethods<OysterBindingResult>;

/** Called only after the Instance resolves the captured frame and current grants. */
export async function dispatchMediaBinding(
  env: OysterMediaEnv,
  frame: InvocationFrame,
  props: FrameBindingProps,
  method: string,
  args: readonly unknown[],
  workspace: Readonly<{ computerId: string; files: FileSource }>,
  voiceNamespace: string,
): Promise<OysterBindingResult> {
  frame.signal.throwIfAborted();
  if (
    props.binding !== "MEDIA" ||
    frame.facts.subject.kind !== "call" ||
    frame.facts.selection.owner.kind !== "installation"
  )
    throw new AppInstanceError("revoked");
  const caller = frame.facts.subject.context;
  if (
    caller.computerId !== workspace.computerId ||
    caller.actor.kind === "team-key"
  )
    throw new AppInstanceError("revoked");
  const parsed = parseMediaBindingCall(
    z.json().parse({
      operation: method,
      input: args[0],
    }),
  );
  if (parsed.kind === "refused")
    return Schema.decodeUnknownSync(Schema.Json)(parsed.result);
  const actorId =
    caller.actor.kind === "member"
      ? caller.actor.memberId
      : caller.actor.agentId;
  const input = parsed.call;
  const service = standaloneMediaService(
    env,
    actorId,
    workspace,
    voiceNamespace,
    frame.facts.selection.owner.id,
    input.operation === "generate" || input.operation === "assemble"
      ? input.input.libraryPath
      : undefined,
  );
  let response: Response;
  if (input.operation === "models" && input.input.quote !== undefined) {
    // Oyster's own provider accounts set the price; there is none to state.
    response = Response.json({ error: "unavailable" }, { status: 503 });
  } else if (input.operation === "models") {
    response = Response.json(
      (await offeredModels(env, service)).map((model) => ({
        ...model,
        priceEstimate: estimateMediaModel(model),
      })),
    );
  } else if (
    input.operation === "voices.list" ||
    input.operation === "voices.keep"
  ) {
    response = await service.fetch(
      mediaVoiceBindingRequest(input, frame.signal),
    );
  } else if (input.operation === "assemble") {
    const assembled = await service.request("/assemble", {
      method: "POST",
      signal: frame.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": input.input.requestId,
      },
      body: JSON.stringify(mediaAssemblyBindingRequest(input.input)),
    });
    response = await mediaBindingServiceResponse(
      assembled,
      workspace.computerId,
      "assemble",
    );
  } else if (
    input.input.kind !== "audio" &&
    input.input.spendLimitMilliunits !== undefined
  ) {
    // Without a price of its own this host cannot keep to one, so nothing runs.
    response = Response.json({ error: "unavailable" }, { status: 503 });
  } else {
    const body = mediaBindingRequest(input.input, workspace.computerId);
    const generated = await service.request("/generate", {
      method: "POST",
      signal: frame.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": input.input.requestId,
      },
      body: JSON.stringify(body),
    });
    response = await mediaBindingServiceResponse(
      generated,
      workspace.computerId,
      "generate",
    );
  }
  frame.signal.throwIfAborted();
  return Schema.decodeUnknownSync(Schema.Json)(
    await readMediaBindingReply(input, workspace.computerId, response),
  );
}
