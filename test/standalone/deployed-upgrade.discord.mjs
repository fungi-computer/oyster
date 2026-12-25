// Discord as deployed-upgrade.native.mjs needs it: the two reads that admit a
// bot, a record of what it posts, and interactions signed as Discord signs them.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";

const { fetch, URL } = globalThis;
const applicationId = "1234567890123456789";
const guildId = "2345678901234567890";
const channelId = "3456789012345678901";

export async function discordDouble() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const verifyKey = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("hex");
  const posts = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { pathname } = new URL(request.url, "http://discord.test");
    let reply = { id: "4567890123456789012" };
    if (pathname.endsWith("/applications/@me"))
      reply = { id: applicationId, verify_key: verifyKey };
    else if (pathname.endsWith(`/guilds/${guildId}/channels`))
      reply = [{ id: channelId, guild_id: guildId }];
    else posts.push(body);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(reply));
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  let interactions = 0;
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    /** What the owner gives to put one Agent behind their bot. */
    binding: (agentId) => ({
      agentId,
      applicationId,
      publicKey: verifyKey,
      guildIds: [guildId],
      channelIds: [channelId],
      botToken: [
        "fixtureAppBotIdentity",
        "AbCdEf",
        "fixtureBotTokenSecretPartNotReal0123456789",
      ].join("."),
    }),
    /** A member's `/ask`, delivered to the binding's public door. */
    async ask(origin, bindingId, question) {
      const id = String(5678901234567890000n + BigInt(++interactions));
      const body = JSON.stringify({
        id,
        application_id: applicationId,
        type: 2,
        token: `token-${id}`,
        version: 1,
        guild_id: guildId,
        channel_id: channelId,
        member: { user: { id: "6789012345678901234", username: "ava" } },
        data: {
          name: "ask",
          options: [{ name: "question", value: question }],
        },
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = sign(null, Buffer.from(timestamp + body), privateKey);
      const response = await fetch(
        `${origin}/api/discord/interactions/${bindingId}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-signature-timestamp": timestamp,
            "x-signature-ed25519": signature.toString("hex"),
          },
          body,
        },
      );
      const text = await response.text();
      // A deferred answer: the reply follows on Discord's own API.
      assert.equal(response.status, 200, text);
      assert.equal(JSON.parse(text).type, 5, text);
    },
    posted: () => posts.join("\n"),
    close: () => new Promise((closed) => server.close(closed)),
  };
}
