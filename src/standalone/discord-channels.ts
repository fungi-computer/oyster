import { discordChannelAction } from "../channels/discord-interactions.js";
import { bodyLimit } from "hono/body-limit";
import { DISCORD_INTERACTION_BODY_LIMIT } from "../channels/discord-interactions.js";
import { causeClass } from "../cause-class.js";
import { discordApprovalInteraction } from "../channels/discord-approvals.js";
import type { OysterWorkerEnv } from "../workers.js";
import type { DiscordInstallError } from "../channels/discord-install.js";
/**
 * The standalone Discord channel: the owner brings their own Discord
 * application and puts one of their Agents behind it. The directory owns the
 * bindings; the bot token is sealed in the instance credential store and never
 * leaves it except inside a request to Discord. Fungi holds no Discord
 * credential.
 */
import { Hono, type Context } from "hono";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  CredentialError,
  type CredentialStore,
} from "@fungi.computer/veil/credential-store";
import { owner, routes, type Routes } from "../authorization.js";
import {
  createDiscordInputSchema,
  DiscordBindingError,
  updateDiscordInputSchema,
  discordPlaceAllowed,
  isDiscordBinding,
  type CreateDiscordInput,
  type DiscordBinding,
  type UpdateDiscordInput,
} from "../channels/discord-binding.js";
import {
  deferredResponse,
  discordDenial,
  discordDisplayName,
  ephemeralResponse,
  admitDiscordInteraction,
  pongResponse,
  type DiscordAsk,
} from "../channels/discord-interactions.js";
import type { WebsiteTranscript } from "@fungi.computer/nacre/website-channels";
import type { DiscordClosedReply } from "../channels/discord-replies.js";
import type { OysterEnv } from "../host.js";
import { defaultTenant, tenantScope, type TenantPrincipal } from "../tenant.js";
import { agentDirectoryForScope } from "./agent-directory.js";
import type { StandaloneAgentsEnv } from "./agents.js";

/** Why an owner's Discord command was refused. */
export type DiscordRefusal = Readonly<{
  error:
    | DiscordInstallError["code"]
    | "not_granted"
    | "not_found"
    | "version_conflict"
    | "request_conflict"
    | "application_taken"
    | "invalid_input"
    | "custody_unavailable"
    | "limit";
}>;

/** Run one binding command, turning its closed failures into data. */
export function discordOutcome<T>(command: () => T): T | DiscordRefusal {
  try {
    return command();
  } catch (error) {
    if (error instanceof DiscordBindingError) return { error: error.code };
    throw error;
  }
}

/** Seal one bot token; the credential id is all that leaves custody. */
export async function sealDiscordToken(
  vault: CredentialStore,
  botToken: string,
): Promise<Readonly<{ credentialId: string }> | DiscordRefusal> {
  try {
    const record = await vault.put({
      kind: "discord-bot-token",
      label: "Discord bot token",
      secret: botToken,
    });
    return { credentialId: record.credentialId };
  } catch (error) {
    if (error instanceof CredentialError)
      return {
        error: error.code === "limit" ? "limit" : "custody_unavailable",
      };
    throw error;
  }
}

/** What the owner's Discord controls call on the directory. */
export type DiscordDirectoryDoor = Readonly<{
  list: () => Promise<readonly Readonly<{ agentId: string; name: string }>[]>;
  discordList: (
    principal: TenantPrincipal,
  ) => Promise<readonly DiscordBinding[] | DiscordRefusal>;
  discordCreate: (
    principal: TenantPrincipal,
    input: CreateDiscordInput,
    requestId: string,
  ) => Promise<DiscordBinding | DiscordRefusal>;
  discordUpdate: (
    principal: TenantPrincipal,
    bindingId: string,
    input: UpdateDiscordInput,
  ) => Promise<DiscordBinding | DiscordRefusal>;
  discordRegisterCommands: (
    principal: TenantPrincipal,
    bindingId: string,
  ) => Promise<
    | Readonly<{ registered: readonly string[]; failed: readonly string[] }>
    | DiscordRefusal
  >;
}>;

/** What the owner's Discord routes need from the directory. */
export type StandaloneDiscordControl = Readonly<{
  read: (principal: TenantPrincipal) => Promise<
    Readonly<{
      interactionsOrigin: string;
      agents: readonly Readonly<{ agentId: string; name: string }>[];
      discords: readonly DiscordBinding[];
    }>
  >;
  create: (
    principal: TenantPrincipal,
    input: CreateDiscordInput,
    requestId: string,
  ) => Promise<DiscordBinding | DiscordRefusal>;
  update: (
    principal: TenantPrincipal,
    bindingId: string,
    input: UpdateDiscordInput,
  ) => Promise<DiscordBinding | DiscordRefusal>;
  registerCommands: (
    principal: TenantPrincipal,
    bindingId: string,
  ) => Promise<
    | Readonly<{ registered: readonly string[]; failed: readonly string[] }>
    | DiscordRefusal
  >;
  conversations: (
    principal: TenantPrincipal,
    bindingId: string,
  ) => Promise<
    readonly Readonly<{
      sessionId: string;
      label: string;
      lastEventAt: number;
    }>[]
  >;
  transcript: (
    principal: TenantPrincipal,
    bindingId: string,
    sessionId: string,
  ) => Promise<WebsiteTranscript | null>;
  undelivered: (
    principal: TenantPrincipal,
    bindingId: string,
  ) => Promise<readonly DiscordClosedReply[]>;
}>;

/** The owner's Discord controls over the directory. */
export function standaloneDiscordControl(
  env: Pick<StandaloneAgentsEnv, "AGENTS" | "OYSTER_ORIGIN">,
  directoryOf: () => DiscordDirectoryDoor,
): StandaloneDiscordControl {
  // Only a binding the directory knows names an Agent whose conversations are read.
  const agentOf = async (principal: TenantPrincipal, bindingId: string) => {
    const listed = await directoryOf().discordList(principal);
    const binding =
      "error" in listed
        ? undefined
        : listed.find((item) => item.bindingId === bindingId);
    return binding === undefined ? null : env.AGENTS.getByName(binding.agentId);
  };
  return {
    read: async (principal) => {
      const listed = await directoryOf().discordList(principal);
      return {
        interactionsOrigin: env.OYSTER_ORIGIN,
        agents: (await directoryOf().list()).map(({ agentId, name }) => ({
          agentId,
          name,
        })),
        discords: "error" in listed ? [] : listed,
      };
    },
    create: (principal, input, requestId) =>
      directoryOf().discordCreate(principal, input, requestId),
    update: (principal, bindingId, input) =>
      directoryOf().discordUpdate(principal, bindingId, input),
    registerCommands: (principal, bindingId) =>
      directoryOf().discordRegisterCommands(principal, bindingId),
    conversations: async (principal, bindingId) => {
      const agent = await agentOf(principal, bindingId);
      return agent === null
        ? []
        : (await agent.bindingConversations(bindingId)).map(
            ({ sessionId, label, lastEventAt }) => ({
              sessionId,
              label,
              lastEventAt,
            }),
          );
    },
    transcript: async (principal, bindingId, sessionId) => {
      const agent = await agentOf(principal, bindingId);
      return agent === null
        ? null
        : agent.bindingTranscript(bindingId, sessionId);
    },
    undelivered: async (principal, bindingId) => {
      const agent = await agentOf(principal, bindingId);
      return agent === null ? [] : agent.discordUndelivered(bindingId);
    },
  };
}

const refusalStatus = {
  denied: 403,
  installation_required: 403,
  guild_admin_required: 403,
  session_expired: 401,
  session_not_fresh: 403,
  owner_unavailable: 503,
  invalid_flow: 400,
  access_denied: 403,
  provider_timeout: 503,
  provider_unavailable: 503,
  provider_rejected: 400,
  invalid_provider_response: 502,
  bot_not_installed: 400,
  wrong_channel: 400,
  not_granted: 403,
  not_found: 404,
  version_conflict: 409,
  request_conflict: 409,
  application_taken: 409,
  invalid_input: 400,
  custody_unavailable: 503,
  limit: 409,
} as const;

function refused(
  value: DiscordBinding | DiscordRefusal,
): value is DiscordRefusal {
  return "error" in value;
}

/**
 * The owner's Discord controls. Each route is owner-direct: an App cannot bind
 * a Discord application, or replace its sealed token, on the owner's behalf.
 */
export function standaloneDiscordRoutes(
  control: StandaloneDiscordControl,
): Routes<OysterEnv> {
  const table = routes<OysterEnv>();
  // A body that is not JSON is a malformed request, not a thrown failure.
  const parseBody = async (context: Context<OysterEnv>) => {
    const decoded = Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Json),
    )(await context.req.text());
    return Option.isSome(decoded)
      ? { ok: true as const, value: decoded.value }
      : { ok: false as const };
  };
  table.get("/api/discord", owner("direct"), async (context, { principal }) => {
    context.header("Cache-Control", "no-store");
    return context.json(await control.read(principal));
  });
  table.post(
    "/api/discord",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      const body = await parseBody(context);
      if (!body.ok) return context.json({ error: "invalid_input" }, 400);
      const parsed = createDiscordInputSchema.safeParse(body.value);
      if (!parsed.success) return context.json({ error: "invalid_input" }, 400);
      const result = await control.create(
        principal,
        parsed.data,
        context.req.header("x-request-id") ?? "",
      );
      return refused(result)
        ? context.json(result, refusalStatus[result.error])
        : context.json({ binding: result }, 201);
    },
  );
  table.put(
    "/api/discord/:bindingId",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      const body = await parseBody(context);
      if (!body.ok) return context.json({ error: "invalid_input" }, 400);
      const parsed = updateDiscordInputSchema.safeParse(body.value);
      if (!parsed.success) return context.json({ error: "invalid_input" }, 400);
      const result = await control.update(
        principal,
        context.req.param("bindingId"),
        parsed.data,
      );
      return refused(result)
        ? context.json(result, refusalStatus[result.error])
        : context.json({ binding: result });
    },
  );
  table.post(
    "/api/discord/:bindingId/commands",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      const result = await control.registerCommands(
        principal,
        context.req.param("bindingId"),
      );
      return "error" in result
        ? context.json(result, refusalStatus[result.error])
        : context.json(result);
    },
  );
  table.get(
    "/api/discord/:bindingId/conversations",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      return context.json({
        conversations: await control.conversations(
          principal,
          context.req.param("bindingId"),
        ),
      });
    },
  );
  table.get(
    "/api/discord/:bindingId/undelivered",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      return context.json({
        undelivered: await control.undelivered(
          principal,
          context.req.param("bindingId"),
        ),
      });
    },
  );
  table.get(
    "/api/discord/:bindingId/conversations/:sessionId",
    owner("direct"),
    async (context, { principal }) => {
      context.header("Cache-Control", "no-store");
      const transcript = await control.transcript(
        principal,
        context.req.param("bindingId"),
        context.req.param("sessionId"),
      );
      return transcript === null
        ? context.json({ error: "not_found" }, 404)
        : context.json(transcript);
    },
  );
  return table;
}

/** The host values the public interactions door needs. */
type StandaloneDiscordEnv = Pick<
  StandaloneAgentsEnv,
  "AGENTS" | "AGENT_DIRECTORY" | "OYSTER_ORIGIN"
> &
  Pick<OysterWorkerEnv, "REGISTRY">;

/**
 * The public Discord door: one URL per bound application, which the owner
 * pastes into the Discord developer portal as its Interactions Endpoint URL.
 * Every request proves itself with the application's Ed25519 signature before
 * anything is decoded; the Agent is reached only after the guild and channel
 * pass the owner's allowlist.
 */
export function standaloneDiscordApp() {
  return new Hono<{ Bindings: StandaloneDiscordEnv }>().post(
    "/api/discord/interactions/:bindingId",
    bodyLimit({
      maxSize: DISCORD_INTERACTION_BODY_LIMIT,
      onError: (context) => context.json({ error: "too_large" }, 413),
    }),
    async (context) => {
      const { env } = context;
      const found = await agentDirectoryForScope(
        env,
        tenantScope(defaultTenant, env.OYSTER_ORIGIN),
      ).channelBinding(context.req.param("bindingId"));
      if (found === null || !isDiscordBinding(found))
        return context.json({ error: "not_found" }, 404);
      const binding = found;
      const admission = await admitDiscordInteraction({
        publicKey: binding.selector.publicKey,
        applicationId: binding.selector.applicationId,
        headers: context.req.raw.headers,
        body: await context.req.text(),
        nowSeconds: Date.now() / 1_000,
        // This standalone edge has no Fungi Team/bot policy.
        personAllowed: () => true,
        place: (guildId, channelId) =>
          binding.lifecycle !== "active" ||
          discordPlaceAllowed(binding.selector, { guildId, channelId }),
      });
      if (admission.kind === "refused") {
        if (admission.status === 401)
          return context.text("invalid request signature", 401);
        return context.json({ error: admission.reason }, admission.status);
      }
      if (admission.kind === "ignored") return context.body(null, 204);
      if (admission.kind === "pong") return context.json(pongResponse);
      if (binding.lifecycle !== "active")
        return context.json(ephemeralResponse(discordDenial.suspended));
      if (admission.kind === "ephemeral")
        return context.json(ephemeralResponse(admission.text));
      const { interaction, userId, guildId, channelId } = admission;
      const scope = tenantScope(defaultTenant, env.OYSTER_ORIGIN);
      const approval = discordApprovalInteraction(admission, {
        bindingId: binding.bindingId,
        limiter: {
          limit: ({ key }) =>
            agentDirectoryForScope(env, scope).discordApprovalLimit(
              "user",
              key,
            ),
        },
        waitUntil: (work) => {
          context.executionCtx.waitUntil(work);
        },
        report: (operation, cause) => {
          console.warn("discord_approval_failed", {
            operation,
            causeClass: causeClass(cause),
          });
        },
        decide: (input) =>
          env.REGISTRY.getByName(
            scope.durableName("registry"),
          ).approvalDiscordAnswer(
            { tenantId: scope.tenantId, origin: scope.origin },
            input,
          ),
      });
      if (approval !== null) return context.json(approval);
      const action = discordChannelAction(interaction);
      if (action.kind === "response") return context.json(action.response);
      const question: DiscordAsk = {
        interactionId: interaction.id,
        applicationId: interaction.application_id,
        interactionToken: interaction.token,
        userId,
        guildId,
        channelId,
        text: action.text,
        echo: action.echo,
        displayName: discordDisplayName(interaction),
      };
      const denied = await env.AGENTS.getByName(binding.agentId).askDiscord(
        binding.bindingId,
        question,
      );
      if (denied === "person_blocked") return context.body(null, 204);
      return context.json(
        denied === null
          ? deferredResponse
          : ephemeralResponse(discordDenial[denied]),
      );
    },
  );
}
