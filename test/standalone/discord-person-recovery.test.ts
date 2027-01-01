import { DatabaseSync } from "node:sqlite";
import { encode as encodeBase64Url } from "effect/encoding/Base64Url";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { expect, it } from "vitest";
import {
  createDiscordReplies,
  discordReplies002,
} from "../../src/channels/discord-replies.js";
import { instanceSecretCustody } from "../../src/standalone/model-key-vault.js";

it("a failed policy read defers only its own reply; healthy rows deliver and old rows expire", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    let now = 1_800_000_000_000;
    let outage = false;
    let reads = 0;
    const delivered: string[] = [];
    const expired: string[] = [];
    const failures: string[] = [];
    const replies = createDiscordReplies({
      sql: owner.sql,
      now: () => now,
      ...instanceSecretCustody({
        owner,
        ownerId: "agent",
        env: {
          OYSTER_CREDENTIAL_KEY: encodeBase64Url(new Uint8Array(32).fill(7)),
          OYSTER_CREDENTIAL_KEY_ID: "fixture",
        },
        tables: [discordReplies002],
      }),
      personAllowed: (bindingId) => {
        reads++;
        if (outage && bindingId === "removed")
          return Promise.reject(new Error("synthetic person authority outage"));
        return Promise.resolve(true);
      },
      deliver: (reply) => {
        delivered.push(reply.interactionId);
        return Promise.resolve("delivered");
      },
      onExpired: (id) => {
        expired.push(id);
      },
      onFailed: (stage) => {
        failures.push(stage);
      },
    });
    for (const bindingId of ["removed", "healthy"]) {
      await replies.record(
        bindingId,
        {
          interactionId: bindingId,
          applicationId: "app",
          interactionToken: "fixture-not-a-credential",
          guildId: "guild",
          channelId: "channel",
          userId: "person",
          text: "Synthetic question",
        },
        () => null,
      );
    }
    outage = true;
    await expect(replies.work.run()).resolves.toBeUndefined();
    expect(delivered).toEqual(["healthy"]);
    expect(failures).toEqual(["person_policy"]);
    const pending = database
      .prepare(
        "SELECT state,next_at FROM oyster_discord_replies WHERE interaction_id=?",
      )
      .get("removed");
    expect(pending).toEqual({ state: "waiting", next_at: now + 10_000 });
    const previousReads = reads;
    now += 90 * 86_400_000;
    await expect(replies.work.run()).resolves.toBeUndefined();
    expect(expired).toEqual(["removed"]);
    expect(reads).toBe(previousReads);
  } finally {
    database.close();
  }
});
