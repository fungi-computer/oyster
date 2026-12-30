import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { describe, expect, it } from "vitest";

import { createDiscordBindings } from "../../src/channels/discord-binding.js";
import { channelIds } from "../../src/channels/ids.js";
import { createWebsiteBindings } from "../../src/channels/web-binding.js";

const choices = [
  undefined,
  "chat",
  "read-notes",
  "write-notes",
  "everything",
] as const;

function owner<T>(
  create: (
    options: ReturnType<typeof fromNodeSqlite> & {
      agentExists: () => boolean;
    },
  ) => T,
) {
  const db = fromNodeSqlite(new DatabaseSync(":memory:"));
  return { sql: db.sql, bindings: create({ ...db, agentExists: () => true }) };
}

describe("a stored outside-access field, as a later release writes it", () => {
  it.each(choices)("opens and edits a website stored with %s", (choice) => {
    const { sql, bindings } = owner(createWebsiteBindings);
    bindings.list();
    const binding = {
      bindingId: channelIds.binding.generate(),
      agentId: "agent_1",
      selector: {
        provider: "web",
        siteKey: channelIds.site.generate(),
        origins: ["https://shop.example"],
      },
      lifecycle: "active",
      authorityVersion: 1,
      persona: "",
      ...(choice !== undefined && { outsideAccess: choice }),
    };
    sql.exec(
      "INSERT INTO oyster_website_bindings (binding_id,agent_id,site_key,request_id,input_json,payload) VALUES (?,?,?,?,?,?)",
      binding.bindingId,
      binding.agentId,
      binding.selector.siteKey,
      "written",
      "{}",
      JSON.stringify(binding),
    );
    expect(bindings.list()).toEqual([binding]);
    const edited = bindings.update(binding.bindingId, {
      expectedVersion: 1,
      persona: "Edited",
    });
    // An edit here must not drop what the later release chose.
    expect(edited.outsideAccess).toBe(choice);
    expect(bindings.read(binding.bindingId)?.outsideAccess).toBe(choice);
  });

  it.each(choices)("opens and edits Discord stored with %s", (choice) => {
    const { sql, bindings } = owner(createDiscordBindings);
    bindings.list();
    const binding = {
      bindingId: channelIds.binding.generate(),
      agentId: "agent_1",
      selector: {
        provider: "discord",
        applicationId: "123456789012345678",
        publicKey: "ab".repeat(32),
        guildIds: ["223456789012345678"],
        channelIds: [],
      },
      lifecycle: "active",
      authorityVersion: 1,
      persona: "",
      ...(choice !== undefined && { outsideAccess: choice }),
    };
    sql.exec(
      "INSERT INTO oyster_discord_bindings (binding_id,agent_id,application_id,token_credential_id,request_id,input_json,payload) VALUES (?,?,?,?,?,?,?)",
      binding.bindingId,
      binding.agentId,
      binding.selector.applicationId,
      "credential",
      "written",
      "{}",
      JSON.stringify(binding),
    );
    expect(bindings.list()).toEqual([binding]);
    const edited = bindings.update(
      binding.bindingId,
      { expectedVersion: 1, persona: "Edited" },
      null,
    );
    expect(edited.outsideAccess).toBe(choice);
    expect(bindings.read(binding.bindingId)?.outsideAccess).toBe(choice);
  });

  // A rollback to the reader release has to load exactly what create() writes.
  it("loads what create() writes", () => {
    const website = owner(createWebsiteBindings).bindings;
    const site = website.create(
      {
        agentId: "agent_1",
        selector: { provider: "web", origins: ["https://shop.example"] },
      },
      "written",
    );
    expect(website.list()).toEqual([
      expect.objectContaining({
        bindingId: site.bindingId,
        outsideAccess: "chat",
      }),
    ]);
    const discord = owner(createDiscordBindings).bindings;
    discord.create(
      {
        agentId: "agent_1",
        applicationId: "123456789012345678",
        publicKey: "ab".repeat(32),
        guildIds: ["223456789012345678"],
      },
      "credential",
      "written",
    );
    expect(discord.list()).toMatchObject([{ outsideAccess: "chat" }]);
  });
});
