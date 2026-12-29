import * as oauth from "oauth4webapi";
import { SignJWT, jwtVerify, errors, type JWTPayload } from "jose";
import { z } from "zod";
import { discordSnowflakeSchema } from "./binding.js";
import { verifyDiscordApplication } from "./discord-interactions.js";
import type { VisitorSql } from "./visitors.js";

const server: oauth.AuthorizationServer = {
  issuer: "https://discord.com",
  authorization_endpoint: "https://discord.com/oauth2/authorize",
  token_endpoint: "https://discord.com/api/oauth2/token",
  revocation_endpoint: "https://discord.com/api/oauth2/token/revoke",
};
const guildSchema = z.object({
  id: discordSnowflakeSchema,
  name: z.string().min(1).max(100),
});
const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("shared") }),
  z.object({ kind: z.literal("own"), applicationId: discordSnowflakeSchema }),
]);
/** The two supported bot models; credentials never enter an OAuth cookie. */
export const discordInstallTargetSchema = targetSchema;
const flowSchema = z.object({
  sub: z.string(),
  sessionId: z.string(),
  authority: z.string(),
  state: z.string(),
  verifier: z.string(),
  target: targetSchema,
});
const proofSchema = z.object({
  sub: z.string(),
  authority: z.string().min(1),
  discordUserId: discordSnowflakeSchema,
  applicationId: discordSnowflakeSchema,
  guilds: z.array(guildSchema).min(1).max(200),
});
/** Public provider facts only, scoped to the host's tenant and application. */
export type DiscordInstallation = Readonly<{
  applicationId: string;
  guildId: string;
  name: string;
}>;
/** Provider failures carry a closed reason, never a response containing credentials. */
export class DiscordInstallError extends Error {
  constructor(
    readonly code:
      | "denied"
      | "installation_required"
      | "guild_admin_required"
      | "session_expired"
      | "session_not_fresh"
      | "owner_unavailable"
      | "invalid_flow"
      | "access_denied"
      | "provider_timeout"
      | "provider_unavailable"
      | "provider_rejected"
      | "invalid_provider_response"
      | "bot_not_installed"
      | "wrong_channel",
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}
function providerFailure(cause: unknown): DiscordInstallError {
  if (cause instanceof DiscordInstallError) return cause;
  if (
    cause instanceof Error &&
    (cause.name === "TimeoutError" || cause.name === "AbortError")
  )
    return new DiscordInstallError("provider_timeout");
  if (
    cause instanceof oauth.ResponseBodyError ||
    cause instanceof oauth.WWWAuthenticateChallengeError
  )
    return new DiscordInstallError("provider_rejected");
  if (
    cause instanceof z.ZodError ||
    cause instanceof SyntaxError ||
    cause instanceof oauth.OperationProcessingError
  )
    return new DiscordInstallError("invalid_provider_response");
  return new DiscordInstallError("provider_unavailable");
}

/** Separate tenant- and purpose-bound keys; the authentication secret never signs these JWTs. */
export async function discordInstallSigningKey(
  secret: string,
  scope: string,
  purpose: "flow" | "proof",
): Promise<CryptoKey> {
  if (secret.length < 32) throw new DiscordInstallError("owner_unavailable");
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("fungi.discord.install.v1"),
      info: encoder.encode(JSON.stringify([scope, purpose])),
    },
    material,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

/** One OAuth flow; hosts supply their live owner and tenant bindings. */
export function createDiscordInstall(
  options: Readonly<{
    scope: string;
    secret: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
    applicationId: string;
    owner: () => Promise<
      Readonly<{ userId: string; sessionId: string; authority: string }>
    >;
    fetch?: typeof fetch;
    now?: () => number;
  }>,
) {
  const now = options.now ?? Date.now;
  const client: oauth.Client = { client_id: options.clientId };
  const auth = oauth.ClientSecretPost(options.clientSecret);
  const audience = `discord-install:${options.scope}`;
  const transport = {
    [oauth.customFetch]: (
      url: string,
      init: oauth.CustomFetchOptions<
        string,
        oauth.ProtectedResourceRequestBody
      >,
    ) => {
      const { body, ...rest } = init;
      return (options.fetch ?? fetch)(
        url,
        body === undefined
          ? rest
          : {
              ...rest,
              body: body instanceof Uint8Array ? new Uint8Array(body) : body,
            },
      );
    },
    signal: () => AbortSignal.timeout(10_000),
  };
  const sign = async (payload: JWTPayload, purpose: "flow" | "proof") =>
    new SignJWT(payload)
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(`${audience}:${purpose}`)
      .setIssuedAt(Math.floor(now() / 1000))
      .setExpirationTime(Math.floor(now() / 1000) + 300)
      .sign(
        await discordInstallSigningKey(options.secret, options.scope, purpose),
      );
  return {
    async start(raw: z.input<typeof targetSchema>) {
      const owner = await options.owner();
      const target = targetSchema.parse(raw);
      if (
        target.kind === "own" &&
        target.applicationId === options.applicationId
      )
        throw new DiscordInstallError("denied");
      const state = oauth.generateRandomState();
      const verifier = oauth.generateRandomCodeVerifier();
      const flow = await sign(
        {
          scope: options.scope,
          sub: owner.userId,
          sessionId: owner.sessionId,
          authority: owner.authority,
          state,
          verifier,
          target,
        },
        "flow",
      );
      const url = new URL("https://discord.com/oauth2/authorize");
      url.search = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: options.redirectUri,
        response_type: "code",
        state,
        code_challenge_method: "S256",
        code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
        scope:
          target.kind === "shared"
            ? "bot applications.commands guilds identify"
            : "guilds identify",
      }).toString();
      if (target.kind === "shared") {
        url.searchParams.set("permissions", "309237664768");
        url.searchParams.set("integration_type", "0");
      }
      return { flow, url: url.href };
    },
    async finish(url: URL, cookie: string | undefined) {
      let flow: z.infer<typeof flowSchema>;
      let owner: Awaited<ReturnType<typeof options.owner>>;
      let parameters: URLSearchParams;
      try {
        if (
          cookie === undefined ||
          cookie.length > 4096 ||
          `${url.origin}${url.pathname}` !== options.redirectUri
        )
          throw new DiscordInstallError("invalid_flow");
        const verified = await jwtVerify(
          cookie,
          await discordInstallSigningKey(options.secret, options.scope, "flow"),
          {
            algorithms: ["HS256"],
            audience: `${audience}:flow`,
            currentDate: new Date(now()),
            maxTokenAge: "300s",
            requiredClaims: ["exp", "iat", "sub"],
          },
        );
        flow = flowSchema.parse(verified.payload);
        // Asked only for a flow this scope signed: the caller may have chosen
        // the scope from the unverified cookie.
        owner = await options.owner();
        if (
          flow.sub !== owner.userId ||
          flow.sessionId !== owner.sessionId ||
          flow.authority !== owner.authority
        )
          throw new DiscordInstallError("invalid_flow");
        parameters = oauth.validateAuthResponse(
          server,
          client,
          url,
          flow.state,
        );
      } catch (cause) {
        if (cause instanceof oauth.AuthorizationResponseError)
          throw new DiscordInstallError(
            cause.error === "access_denied" ? "access_denied" : "invalid_flow",
          );
        if (
          cause instanceof errors.JOSEError ||
          cause instanceof z.ZodError ||
          cause instanceof oauth.OperationProcessingError
        )
          throw new DiscordInstallError("invalid_flow");
        throw cause;
      }
      try {
        const response = await oauth.authorizationCodeGrantRequest(
          server,
          client,
          auth,
          parameters,
          options.redirectUri,
          flow.verifier,
          transport,
        );
        // Discord's maintained OAuth decoder owns tokens; Zod reads the additional guild fact.
        // Read once and handed on as text, which the decoder may copy. Never
        // `clone()` what was fetched: celld throws on it.
        const answered = await response.text();
        const extra: unknown = JSON.parse(answered);
        const token = await oauth.processAuthorizationCodeResponse(
          server,
          client,
          new Response(answered, response),
        );
        let guilds: z.infer<typeof guildSchema>[];
        let discordUserId: string;
        try {
          const identity = await oauth.protectedResourceRequest(
            token.access_token,
            "GET",
            new URL("https://discord.com/api/v10/users/@me"),
            undefined,
            undefined,
            transport,
          );
          if (!identity.ok) throw new DiscordInstallError("provider_rejected");
          discordUserId = z
            .object({ id: discordSnowflakeSchema })
            .parse(await identity.json()).id;
          if (flow.target.kind === "shared")
            guilds = [z.object({ guild: guildSchema }).parse(extra).guild];
          else {
            const response = await oauth.protectedResourceRequest(
              token.access_token,
              "GET",
              new URL("https://discord.com/api/v10/users/@me/guilds?limit=200"),
              undefined,
              undefined,
              transport,
            );
            if (!response.ok)
              throw new DiscordInstallError("provider_rejected");
            guilds = z
              .array(
                guildSchema.extend({
                  owner: z.boolean().optional(),
                  permissions: z.string().regex(/^[0-9]+$/u),
                }),
              )
              .max(200)
              .parse(await response.json())
              .filter(
                (guild) =>
                  guild.owner === true ||
                  (BigInt(guild.permissions) & 40n) !== 0n,
              );
          }
        } finally {
          await oauth.revocationRequest(
            server,
            client,
            auth,
            token.access_token,
            {
              ...transport,
              additionalParameters: { token_type_hint: "access_token" },
            },
          );
        }
        if (guilds.length === 0) throw new DiscordInstallError("denied");
        const current = await options.owner();
        if (
          current.userId !== owner.userId ||
          current.sessionId !== owner.sessionId ||
          current.authority !== owner.authority
        )
          throw new DiscordInstallError("denied");
        return {
          proof: await sign(
            {
              sub: owner.userId,
              authority: owner.authority,
              discordUserId,
              applicationId:
                flow.target.kind === "shared"
                  ? options.applicationId
                  : flow.target.applicationId,
              guilds: guilds.map(({ id, name }) => ({ id, name })),
            },
            "proof",
          ),
        };
      } catch (cause) {
        throw providerFailure(cause);
      }
    },
  };
}

/** Short-lived setup attestations. Every read resolves the current host owner; no proof authorizes delivery. */
export function discordInstallations(
  options: Readonly<{
    sql: VisitorSql;
    scope: string;
    secret: string;
    now?: () => number;
    owner: () => Promise<Readonly<{
      userId: string;
      authority: string;
    }> | null>;
  }>,
) {
  const now = options.now ?? Date.now;
  const ensure = () => {
    // Disposable pre-release attestations have no authority under the current contract.
    options.sql.exec("DROP TABLE IF EXISTS discord_installations");
    options.sql.exec(
      "CREATE TABLE IF NOT EXISTS discord_installation_proofs (application_id TEXT NOT NULL,guild_id TEXT NOT NULL,name TEXT NOT NULL,installed_by TEXT NOT NULL,discord_user_id TEXT NOT NULL,owner_authority TEXT NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(application_id,guild_id)) STRICT",
    );
    options.sql.exec(
      "CREATE TABLE IF NOT EXISTS discord_installation_epoch (id INTEGER PRIMARY KEY CHECK(id=1),generation INTEGER NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991)) STRICT",
    );
    options.sql.exec(
      "INSERT INTO discord_installation_epoch VALUES (1,1) ON CONFLICT DO NOTHING",
    );
  };
  const epoch = () => {
    ensure();
    return z
      .object({ generation: z.number().int().positive() })
      .parse(
        options.sql
          .exec("SELECT generation FROM discord_installation_epoch WHERE id=1")
          .toArray()[0],
      ).generation;
  };
  const clear = () => {
    ensure();
    options.sql.exec(
      "UPDATE discord_installation_epoch SET generation=generation+1 WHERE id=1",
    );
    options.sql.exec("DELETE FROM discord_installation_proofs");
  };
  const current = async () => {
    ensure();
    const currentOwner = await options.owner();
    const owner =
      currentOwner === null
        ? null
        : {
            ...currentOwner,
            authority: `${currentOwner.authority}:${String(epoch())}`,
          };
    if (owner === null) {
      clear();
      return null;
    }
    options.sql.exec(
      "DELETE FROM discord_installation_proofs WHERE installed_by<>? OR owner_authority<>? OR expires_at<=?",
      owner.userId,
      owner.authority,
      now(),
    );
    return owner;
  };
  const rowSchema = z.object({
    discordUserId: discordSnowflakeSchema,
    authority: z.string(),
    expiresAt: z.number(),
  });
  const read = (applicationId: string, guildId: string, userId: string) => {
    ensure();
    const [row] = options.sql
      .exec(
        "SELECT discord_user_id AS discordUserId,owner_authority AS authority,expires_at AS expiresAt FROM discord_installation_proofs WHERE application_id=? AND guild_id=? AND installed_by=? AND expires_at>?",
        applicationId,
        guildId,
        userId,
        now(),
      )
      .toArray();
    return row === undefined ? null : rowSchema.parse(row);
  };
  return {
    clear,
    authority: async () => (await current())?.authority ?? null,

    async accept(proof: string, userId: string) {
      if (options.secret.length < 32 || proof.length > 65536)
        throw new DiscordInstallError("invalid_flow");
      let value: z.infer<typeof proofSchema>;
      let expiresAt: number;
      try {
        const verified = await jwtVerify(
          proof,
          await discordInstallSigningKey(
            options.secret,
            options.scope,
            "proof",
          ),
          {
            algorithms: ["HS256"],
            audience: `discord-install:${options.scope}:proof`,
            currentDate: new Date(now()),
            maxTokenAge: "300s",
            requiredClaims: ["exp", "iat", "sub"],
          },
        );
        value = proofSchema.parse(verified.payload);
        expiresAt = Math.min(
          z.number().parse(verified.payload.exp) * 1000,
          z.number().parse(verified.payload.iat) * 1000 + 300_000,
        );
      } catch (cause) {
        throw new DiscordInstallError("invalid_flow", { cause });
      }
      const owner = await current();
      if (
        owner?.userId !== userId ||
        value.sub !== userId ||
        value.authority !== owner.authority
      )
        throw new DiscordInstallError("denied");
      const acceptedGeneration = epoch();
      return () => {
        if (acceptedGeneration !== epoch() || expiresAt <= now())
          throw new DiscordInstallError("invalid_flow");
        for (const guild of value.guilds)
          options.sql.exec(
            "INSERT INTO discord_installation_proofs VALUES (?,?,?,?,?,?,?) ON CONFLICT(application_id,guild_id) DO UPDATE SET name=excluded.name,installed_by=excluded.installed_by,discord_user_id=excluded.discord_user_id,owner_authority=excluded.owner_authority,expires_at=excluded.expires_at",
            value.applicationId,
            guild.id,
            guild.name,
            userId,
            value.discordUserId,
            value.authority,
            expiresAt,
          );
      };
    },
    async list(): Promise<readonly DiscordInstallation[]> {
      await current();
      return options.sql
        .exec(
          "SELECT application_id AS applicationId,guild_id AS guildId,name FROM discord_installation_proofs ORDER BY name,guild_id",
        )
        .toArray()
        .map((row) =>
          z
            .object({
              applicationId: discordSnowflakeSchema,
              guildId: discordSnowflakeSchema,
              name: z.string(),
            })
            .parse(row),
        );
    },
    async grant(applicationId: string, guildId: string, userId: string) {
      const owner = await current();
      const proof = read(applicationId, guildId, userId);
      if (owner?.userId !== userId) throw new DiscordInstallError("denied");
      if (proof?.authority !== owner.authority)
        throw new DiscordInstallError("installation_required");
      return {
        discordUserId: proof.discordUserId,
        commit: () => {
          const latest = read(applicationId, guildId, userId);
          if (
            latest?.authority !== proof.authority ||
            latest.discordUserId !== proof.discordUserId
          )
            throw new DiscordInstallError("installation_required");
        },
      };
    },
  };
}

/** Read the real member and current roles with the bot credential; OAuth credentials remain transient. */
export async function verifyDiscordGuildAdmin(
  send: typeof fetch,
  input: Readonly<{ guildId: string; discordUserId: string; botToken: string }>,
): Promise<void> {
  const get = async (path: string) => {
    const response = await send(`https://discord.com/api/v10${path}`, {
      headers: { authorization: `Bot ${input.botToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DiscordInstallError(
        response.status === 403 || response.status === 404
          ? "denied"
          : response.status === 429 || response.status >= 500
            ? "provider_unavailable"
            : "provider_rejected",
      );
    }
    return response.json();
  };
  try {
    const guild = z
      .object({ id: discordSnowflakeSchema, owner_id: discordSnowflakeSchema })
      .parse(await get(`/guilds/${input.guildId}`));
    if (guild.id !== input.guildId)
      throw new DiscordInstallError("invalid_provider_response");
    if (guild.owner_id === input.discordUserId) return;
    const member = z
      .object({
        user: z.object({ id: discordSnowflakeSchema }),
        roles: z.array(discordSnowflakeSchema),
      })
      .parse(
        await get(`/guilds/${input.guildId}/members/${input.discordUserId}`),
      );
    if (member.user.id !== input.discordUserId)
      throw new DiscordInstallError("invalid_provider_response");
    const roles = z
      .array(
        z.object({
          id: discordSnowflakeSchema,
          permissions: z.string().regex(/^[0-9]+$/u),
        }),
      )
      .parse(await get(`/guilds/${input.guildId}/roles`));
    const ids = new Set([input.guildId, ...member.roles]);
    const permissions = roles
      .filter((role) => ids.has(role.id))
      .reduce((all, role) => all | BigInt(role.permissions), 0n);
    if ((permissions & 40n) === 0n)
      throw new DiscordInstallError("guild_admin_required");
  } catch (cause) {
    throw providerFailure(cause);
  }
}

/** Both hosts use the same provider checks before publishing a bot's binding. */
export async function verifyDiscordBinding(
  send: typeof fetch,
  input: Readonly<{
    applicationId: string;
    discordUserId?: string;
    publicKey: string;
    botToken: string;
    guildIds: readonly string[];
    channelIds: readonly string[];
  }>,
): Promise<void> {
  const app = await verifyDiscordApplication(send, input);
  if (app !== "verified")
    throw new DiscordInstallError(
      app === "provider_unavailable"
        ? "provider_unavailable"
        : "provider_rejected",
    );
  try {
    const verifiedChannels = new Set<string>();
    for (const guildId of input.guildIds) {
      if (input.discordUserId !== undefined)
        await verifyDiscordGuildAdmin(send, {
          guildId,
          discordUserId: input.discordUserId,
          botToken: input.botToken,
        });
      const response = await send(
        `https://discord.com/api/v10/guilds/${guildId}/channels`,
        {
          headers: { authorization: `Bot ${input.botToken}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new DiscordInstallError(
          response.status === 403 || response.status === 404
            ? "bot_not_installed"
            : response.status === 429 || response.status >= 500
              ? "provider_unavailable"
              : "provider_rejected",
        );
      }
      const channels = z
        .array(
          z.object({
            id: discordSnowflakeSchema,
            guild_id: discordSnowflakeSchema,
          }),
        )
        .parse(await response.json());
      if (channels.some((channel) => channel.guild_id !== guildId))
        throw new DiscordInstallError("invalid_provider_response");
      for (const channel of channels) verifiedChannels.add(channel.id);
    }
    if (input.channelIds.some((id) => !verifiedChannels.has(id)))
      throw new DiscordInstallError("wrong_channel");
  } catch (cause) {
    throw providerFailure(cause);
  }
}
