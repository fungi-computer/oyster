import { describe, expect, it } from "vitest";
import {
  discoverDiscordBot,
  discordBotManagedRole,
  verifyDiscordBotChannel,
} from "../../src/channels/discord-bot.js";

const app = "1234567890123456789";
const bot = "2234567890123456789";
const guild = "3234567890123456789";
const channel = "4234567890123456789";
const token = "fixture-only-never-a-real-token";

function discord() {
  let permissions = "309237713920"; // Required message/thread permissions, deliberately without Add Reactions.
  let flags = 1 << 19; // Gateway Message Content Limited.
  let guilds = [{ id: guild, name: "Garden" }];
  let actual = { id: channel, guild_id: guild, type: 0 };
  const calls: string[] = [];
  const send: typeof fetch = (input, init) =>
    Promise.resolve().then(() => {
      const url = new URL(new Request(input).url);
      calls.push(url.href);
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bot ${token}`,
      );
      expect(url.href).not.toContain(token);
      if (url.pathname.endsWith("/applications/@me"))
        return Response.json({ id: app, verify_key: "ab".repeat(32), flags });
      if (url.pathname.endsWith("/users/@me"))
        return Response.json({ id: bot, username: "Shiitake", bot: true });
      if (url.pathname.endsWith("/users/@me/guilds"))
        return Response.json(guilds);
      if (url.pathname.endsWith(`/members/${bot}`))
        return Response.json({ user: { id: bot }, roles: [] });
      if (url.pathname.endsWith("/roles"))
        return Response.json([{ id: guild, permissions }]);
      if (url.pathname.endsWith("/channels"))
        return Response.json([
          {
            id: channel,
            guild_id: guild,
            name: "help",
            type: actual.type,
            permission_overwrites: [],
          },
          {
            id: "5234567890123456789",
            guild_id: guild,
            name: "voice",
            type: 2,
            permission_overwrites: [],
          },
        ]);
      if (url.pathname.endsWith(`/channels/${channel}`))
        return Response.json(actual);
      throw new Error("Unexpected stand-in Discord endpoint");
    });
  return {
    send,
    calls,
    permissions: (value: string) => {
      permissions = value;
    },
    intentOff: () => {
      flags = 0;
    },
    noServers: () => {
      guilds = [];
    },
    channel: (guildId: string, type = 0) => {
      actual = { id: channel, guild_id: guildId, type };
    },
  };
}

describe("token-only Discord discovery", () => {
  for (const type of [15, 16])
    it.each([
      ["0", "view_channel"],
      ["1024", "read_message_history"],
    ])(
      "names only the missing forum permission for %s (type " +
        String(type) +
        ")",
      async (permissions, code) => {
        const f = discord();
        f.channel(guild, type);
        f.permissions(permissions);
        await expect(
          verifyDiscordBotChannel(f.send, {
            botToken: token,
            guildId: guild,
            channelId: channel,
          }),
        ).rejects.toMatchObject({ code });
      },
    );
  it.each([15, 16])(
    "connects forum/media type %s using only post permissions",
    async (type) => {
      const f = discord();
      f.channel(guild, type);
      f.permissions("274877973504"); // View Channel | History | Send Messages in Threads.
      const found = await verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      });
      expect(found.channel).toMatchObject({ id: channel, type });
      expect(found.channel.problem).toBeUndefined();
    },
  );
  it("reads bot identity and named servers/text channels without OAuth or storing the token", async () => {
    const f = discord();
    const found = await discoverDiscordBot(f.send, { botToken: token });
    expect(found).toMatchObject({
      applicationId: app,
      botUserId: bot,
      publicKey: "ab".repeat(32),
      name: "Shiitake",
      messageContent: true,
      guildId: guild,
      guilds: [{ id: guild, name: "Garden" }],
      channels: [{ id: channel, name: "help" }],
    });
    expect(found.channels).toHaveLength(1);
    expect(JSON.stringify(found)).not.toContain(token);
    expect(f.calls.some((url) => url.includes("oauth2/token"))).toBe(false);
  });
  it("re-reads the exact channel and refuses a different server or non-text channel", async () => {
    const f = discord();
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).resolves.toMatchObject({ botUserId: bot });
    expect(f.calls.some((url) => url.endsWith(`/channels/${channel}`))).toBe(
      true,
    );
    f.channel("9234567890123456789");
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).rejects.toMatchObject({ code: "wrong_channel" });
    f.channel(guild, 2);
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).rejects.toMatchObject({ code: "wrong_channel" });
  });
  it("admits the message channel without the optional Add Reactions permission", async () => {
    const f = discord();
    f.permissions("309237713920");
    const found = await discoverDiscordBot(f.send, { botToken: token });
    expect(found.channels[0]).not.toHaveProperty("problem");
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).resolves.toMatchObject({ botUserId: bot });
  });
  it("answers text directly without Create Public Threads and does not request that permission", async () => {
    const f = discord();
    f.permissions("274877975552");
    const found = await verifyDiscordBotChannel(f.send, {
      botToken: token,
      guildId: guild,
      channelId: channel,
    });
    expect(found.channel.problem).toBeUndefined();
    const invitation = BigInt(
      new URL(found.invitationUrl).searchParams.get("permissions") ?? "0",
    );
    expect(invitation & 34359738368n).toBe(0n);
    expect(invitation & 274877906944n).toBe(274877906944n);
  });
  it("refuses saving when Message Content Intent is off", async () => {
    const f = discord();
    f.intentOff();
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).rejects.toMatchObject({ code: "message_content_disabled" });
  });
  it.each([
    ["0", "view_channel"],
    ["1024", "read_message_history"],
    ["3072", "read_message_history"],
  ])("names the missing permission for %s", async (permissions, code) => {
    const f = discord();
    f.permissions(permissions);
    await expect(
      verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      }),
    ).rejects.toMatchObject({ code });
  });
  it.each([0, 5, 15, 16])(
    "connects a readable type %s without Send rights and keeps its warning",
    async (type) => {
      const f = discord();
      f.channel(guild, type);
      f.permissions("66560"); // View Channel | Read Message History.
      const found = await verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      });
      expect(found.channel.problem).toBe(
        type === 15 || type === 16
          ? "send_messages_in_threads"
          : "send_messages",
      );
      expect(f.calls.some((url) => url.endsWith("/messages"))).toBe(false);
    },
  );
  it.each(["68608", "34359806976"])(
    "keeps missing thread Send rights as a warning for %s",
    async (permissions) => {
      const f = discord();
      f.permissions(permissions);
      const found = await verifyDiscordBotChannel(f.send, {
        botToken: token,
        guildId: guild,
        channelId: channel,
      });
      expect(found.channel.problem).toBe("send_messages_in_threads");
    },
  );
  it("offers a ready bot-only invitation when the bot is in no server", async () => {
    const f = discord();
    f.noServers();
    const found = await discoverDiscordBot(f.send, { botToken: token });
    expect(found.guilds).toEqual([]);
    expect(found.channels).toEqual([]);
    const invitation = new URL(found.invitationUrl);
    expect(invitation.searchParams.get("client_id")).toBe(app);
    expect(invitation.searchParams.get("scope")).toBe("bot");
    expect(invitation.searchParams.get("permissions")).toBe("274877975616");
    expect(JSON.stringify(found)).not.toContain(token);
  });
  it("does not leak transport errors or Discord error bodies", async () => {
    await expect(
      discoverDiscordBot(
        () => Promise.reject(new Error(`Authorization: Bot ${token}`)),
        { botToken: token },
      ),
    ).rejects.toMatchObject({ message: "provider_unavailable" });
    await expect(
      discoverDiscordBot(
        () =>
          Promise.resolve(
            Response.json(
              {
                message: token,
              },
              { status: 401 },
            ),
          ),
        { botToken: token },
      ),
    ).rejects.toMatchObject({ message: "invalid_token" });
  });
});

it("finds the managed role by the actual bot user tag, never role name or application ID", async () => {
  const roleId = "713456789012345678";
  const send: typeof fetch = (input, init) => {
    expect(new URL(new Request(input).url).pathname).toBe(
      "/api/v10/guilds/" + guild + "/roles",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bot " + token,
    );
    return Promise.resolve(
      Response.json([
        { id: guild, name: "@everyone", permissions: "0" },
        {
          id: "723456789012345678",
          name: "Shiitake",
          permissions: "0",
          tags: { bot_id: app },
        },
        {
          id: roleId,
          name: "Renamed by the server",
          permissions: "0",
          managed: true,
          tags: { bot_id: bot },
        },
      ]),
    );
  };
  expect(
    await discordBotManagedRole(send, {
      botToken: token,
      guildId: guild,
      botId: bot,
    }),
  ).toEqual({ roleId, roleIds: [guild, "723456789012345678", roleId] });
});
it("does not invent a bot role from a same-name normal role or @everyone", async () => {
  const send: typeof fetch = () =>
    Promise.resolve(
      Response.json([
        { id: guild, name: "@everyone", permissions: "0" },
        { id: "723456789012345678", name: "Shiitake", permissions: "0" },
      ]),
    );
  expect(
    await discordBotManagedRole(send, {
      botToken: token,
      guildId: guild,
      botId: bot,
    }),
  ).toMatchObject({ roleId: null });
});
