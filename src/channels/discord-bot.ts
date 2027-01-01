import { z } from "zod";
import {
  discordBotChannelReadable,
  discordBotDiscoverySchema,
  discordChannelTypeSchema,
  discordBotLookupSchema,
  type DiscordBotDiscovery,
} from "@fungi.computer/agar/settings/channels";
import { discordSnowflakeSchema } from "./binding.js";

/** Closed, credential-free failures at the bot-authenticated Discord boundary. */
export class DiscordBotError extends Error {
  constructor(
    readonly code:
      | "invalid_token"
      | "provider_unavailable"
      | "invalid_response"
      | "bot_not_installed"
      | "wrong_channel"
      | "message_content_disabled"
      | "view_channel"
      | "send_messages"
      | "read_message_history"
      | "send_messages_in_threads"
      | "lookup_limited"
      | "application_taken",
  ) {
    super(code);
  }
}

const named = z.object({
  id: discordSnowflakeSchema,
  name: z.string().min(1).max(100),
});
const decimal = z.string().regex(/^[0-9]{1,30}$/u);
const guildRolesSchema = z
  .array(
    z.object({
      id: discordSnowflakeSchema,
      permissions: decimal,
      tags: z.object({ bot_id: discordSnowflakeSchema.optional() }).optional(),
    }),
  )
  .max(250);
const overwrite = z.object({
  id: discordSnowflakeSchema,
  type: z.union([z.literal(0), z.literal(1)]),
  allow: decimal,
  deny: decimal,
});
const channel = named.extend({
  guild_id: discordSnowflakeSchema,
  type: z.number().int(),
  permission_overwrites: z.array(overwrite).max(1_000),
});

async function readBotFact<T>(
  send: typeof fetch,
  botToken: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    const response = await send(`https://discord.com/api/v10${path}`, {
      headers: { authorization: `Bot ${botToken}` },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DiscordBotError(
        response.status === 401
          ? "invalid_token"
          : response.status === 403 || response.status === 404
            ? "bot_not_installed"
            : "provider_unavailable",
      );
    }
    return schema.parse(await response.json());
  } catch (cause) {
    if (cause instanceof DiscordBotError) throw cause;
    throw new DiscordBotError(
      cause instanceof z.ZodError || cause instanceof SyntaxError
        ? "invalid_response"
        : "provider_unavailable",
    );
  }
}

/** The bot-managed role is provider identity, never a guild's chosen name. */
export async function discordBotManagedRole(
  send: typeof fetch,
  input: Readonly<{ botToken: string; guildId: string; botId: string }>,
): Promise<Readonly<{ roleId: string | null; roleIds: readonly string[] }>> {
  const roles = await readBotFact(
    send,
    input.botToken,
    "/guilds/" + discordSnowflakeSchema.parse(input.guildId) + "/roles",
    guildRolesSchema,
  );
  return {
    roleId: roles.find((role) => role.tags?.bot_id === input.botId)?.id ?? null,
    roleIds: roles.map((role) => role.id),
  };
}

/** Token-only discovery. Hosts authorize and rate-limit before entering here. */
export async function discoverDiscordBot(
  send: typeof fetch,
  raw: z.input<typeof discordBotLookupSchema>,
): Promise<DiscordBotDiscovery> {
  const parsed = discordBotLookupSchema.safeParse(raw);
  if (!parsed.success) throw new DiscordBotError("invalid_token");
  const input = parsed.data;
  const get = <T>(path: string, schema: z.ZodType<T>): Promise<T> =>
    readBotFact(send, input.botToken, path, schema);
  try {
    const app = await get(
      "/applications/@me",
      z.object({
        id: discordSnowflakeSchema,
        verify_key: z.string().regex(/^[a-f0-9]{64}$/iu),
        flags: z.number().int().nonnegative(),
      }),
    );
    const bot = await get(
      "/users/@me",
      z.object({
        id: discordSnowflakeSchema,
        username: z.string().min(1).max(100),
        bot: z.literal(true),
      }),
    );
    const guilds: z.output<typeof named>[] = [];
    for (let page = 0; page < 10; page++) {
      const after = guilds.at(-1)?.id;
      const found = await get(
        `/users/@me/guilds?limit=200${after === undefined ? "" : `&after=${after}`}`,
        z.array(named).max(200),
      );
      guilds.push(...found);
      if (found.length < 200) break;
      if (page === 9) throw new DiscordBotError("provider_unavailable");
    }
    const guildId = input.guildId ?? guilds[0]?.id ?? null;
    if (guildId !== null && !guilds.some(({ id }) => id === guildId))
      throw new DiscordBotError("bot_not_installed");
    const channels: DiscordBotDiscovery["channels"] = [];
    if (guildId !== null) {
      const member = await get(
        `/guilds/${guildId}/members/${bot.id}`,
        z.object({
          user: z.object({ id: discordSnowflakeSchema }),
          roles: z.array(discordSnowflakeSchema).max(250),
        }),
      );
      if (member.user.id !== bot.id)
        throw new DiscordBotError("invalid_response");
      const roles = await get(`/guilds/${guildId}/roles`, guildRolesSchema);
      const assigned = new Set([guildId, ...member.roles]);
      const base = roles
        .filter(({ id }) => assigned.has(id))
        .reduce((all, role) => all | BigInt(role.permissions), 0n);
      const found = await get(
        `/guilds/${guildId}/channels`,
        z.array(channel).max(500),
      );
      for (const place of found) {
        if (place.guild_id !== guildId)
          throw new DiscordBotError("invalid_response");
        const supported = discordChannelTypeSchema.safeParse(place.type);
        if (!supported.success) continue;
        const forum = place.type === 15 || place.type === 16;
        let permissions = base;
        if ((base & 8n) === 0n) {
          const apply = (entries: z.output<typeof overwrite>[]) => {
            const deny = entries.reduce(
              (all, entry) => all | BigInt(entry.deny),
              0n,
            );
            const allow = entries.reduce(
              (all, entry) => all | BigInt(entry.allow),
              0n,
            );
            permissions = (permissions & ~deny) | allow;
          };
          apply(
            place.permission_overwrites.filter(
              ({ id, type }) => type === 0 && id === guildId,
            ),
          );
          apply(
            place.permission_overwrites.filter(
              ({ id, type }) =>
                type === 0 && id !== guildId && assigned.has(id),
            ),
          );
          apply(
            place.permission_overwrites.filter(
              ({ id, type }) => type === 1 && id === bot.id,
            ),
          );
        }
        const missing =
          (base & 8n) !== 0n
            ? undefined
            : (permissions & 1024n) === 0n
              ? "view_channel"
              : (permissions & 65536n) === 0n
                ? "read_message_history"
                : !forum && (permissions & 2048n) === 0n
                  ? "send_messages"
                  : (permissions & 274877906944n) === 0n
                    ? "send_messages_in_threads"
                    : undefined;
        channels.push({
          id: place.id,
          name: place.name,
          type: supported.data,
          ...(missing && { problem: missing }),
        });
      }
    }
    const invitation = new URL("https://discord.com/oauth2/authorize");
    invitation.search = new URLSearchParams({
      client_id: app.id,
      scope: "bot",
      permissions: "274877975616",
      integration_type: "0",
    }).toString();
    return discordBotDiscoverySchema.parse({
      applicationId: app.id,
      botUserId: bot.id,
      publicKey: app.verify_key.toLowerCase(),
      name: bot.username,
      messageContent: (app.flags & ((1 << 18) | (1 << 19))) !== 0,
      invitationUrl: invitation.href,
      guilds,
      guildId,
      channels,
    });
  } catch (cause) {
    if (cause instanceof DiscordBotError) throw cause;
    // Neither a provider body, parser issue, nor a transport error may carry a token out.
    throw new DiscordBotError(
      cause instanceof z.ZodError || cause instanceof SyntaxError
        ? "invalid_response"
        : "provider_unavailable",
    );
  }
}

/** Re-read Discord on save: browser-supplied names and permissions authorize nothing. */
export async function verifyDiscordBotChannel(
  send: typeof fetch,
  input: Readonly<{ botToken: string; guildId: string; channelId: string }>,
) {
  const found = await discoverDiscordBot(send, {
    botToken: input.botToken,
    guildId: input.guildId,
  });
  if (!found.messageContent)
    throw new DiscordBotError("message_content_disabled");
  const channel = found.channels.find(({ id }) => id === input.channelId);
  if (channel === undefined) throw new DiscordBotError("wrong_channel");
  if (!discordBotChannelReadable(channel) && channel.problem !== undefined)
    throw new DiscordBotError(channel.problem);
  const actual = await readBotFact(
    send,
    input.botToken,
    `/channels/${input.channelId}`,
    z.object({
      id: discordSnowflakeSchema,
      guild_id: discordSnowflakeSchema,
      type: z.number().int(),
    }),
  );
  if (
    actual.id !== input.channelId ||
    actual.guild_id !== input.guildId ||
    ![0, 5, 15, 16].includes(actual.type) ||
    actual.type !== channel.type
  )
    throw new DiscordBotError("wrong_channel");
  return { ...found, channel };
}
