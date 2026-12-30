import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ownerOrKeyAuth } from "../../src/auth.js";
import { serveHost } from "../../src/authorization.js";
import { createDiscordBindings } from "../../src/channels/discord-binding.js";
import { channelIds } from "../../src/channels/ids.js";
import {
  narrowest,
  outsideCapabilities,
} from "../../src/channels/outside-access.js";
import { createWebsiteBindings } from "../../src/channels/web-binding.js";
import {
  standaloneDiscordControl,
  standaloneDiscordRoutes,
} from "../../src/standalone/discord-channels.js";
import {
  standaloneWebsiteControl,
  standaloneWebsiteRoutes,
} from "../../src/standalone/website-channels.js";
import { memoryOwnerSessions } from "../owner-sessions.fixture.js";
import {
  applicationId,
  botToken,
  discordDirectoryFixture,
  guildId,
  origin,
} from "./discord-channel.fixture.js";

const ownerKey = ["fixture", "owner", "word"].join("-").padEnd(30, "o");
const stored = z.object({
  binding: z.object({
    bindingId: z.string(),
    authorityVersion: z.number(),
    outsideAccess: z.string().optional(),
  }),
});
const publicKey = "ab".repeat(32);

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The real owner routes over the real directory, signed in as the owner. */
function host() {
  const fixture = discordDirectoryFixture();
  closers.push(fixture.close);
  Object.defineProperty(fixture.env, "AGENT_DIRECTORY", {
    value: { getByName: () => fixture.directory },
  });
  const directoryOf = () => fixture.env.AGENT_DIRECTORY.getByName("agents");
  const served = (routes: ReturnType<typeof standaloneWebsiteRoutes>) =>
    serveHost(
      routes,
      ownerOrKeyAuth(ownerKey, "owner", memoryOwnerSessions(), () => ({
        verify: () =>
          Promise.resolve({ kind: "error", error: { code: "denied" } }),
        touch: () => Promise.resolve({ kind: "ok", value: undefined }),
      })).authenticate,
      { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
    );
  const websites = served(
    standaloneWebsiteRoutes(standaloneWebsiteControl(fixture.env, directoryOf)),
  );
  const discord = served(
    standaloneDiscordRoutes(standaloneDiscordControl(fixture.env, directoryOf)),
  );
  const send = (
    app: typeof websites,
    method: "POST" | "PUT",
    path: string,
    json: string,
    requestId = "request-1",
  ) =>
    app.request(`${origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${ownerKey}`,
        "content-type": "application/json",
        "x-request-id": requestId,
      },
      body: json,
    });
  return { fixture, websites, discord, send };
}

describe("the outside-access choice on a standalone Oyster", () => {
  it.each(["website", "Discord"] as const)(
    "starts a new %s channel at chat, saves the owner's choice and logs codes only",
    async (kind) => {
      const f = host();
      const agentId = f.fixture.agent.agentId;
      const { app, path, input, provider } = {
        website: {
          app: f.websites,
          path: "/api/websites",
          input: {
            agentId,
            selector: { provider: "web", origins: ["https://shop.example"] },
            persona: "Private persona text",
          },
          provider: "web",
        },
        Discord: {
          app: f.discord,
          path: "/api/discord",
          input: {
            agentId,
            applicationId,
            publicKey,
            guildIds: [guildId],
            persona: "Private persona text",
            botToken,
          },
          provider: "discord",
        },
      }[kind];
      const logged = vi
        .spyOn(console, "info")
        .mockImplementation(() => undefined);
      const changes = () =>
        logged.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.includes("channel_outside_access_changed"))
          .map((line) =>
            z.record(z.string(), z.json()).parse(JSON.parse(line)),
          );

      const created = await f.send(app, "POST", path, JSON.stringify(input));
      expect(created.status).toBe(201);
      const { binding } = stored.parse(await created.json());
      expect(binding.outsideAccess).toBe("chat");
      expect(changes()).toEqual([]);

      const edit = JSON.stringify({
        expectedVersion: 1,
        outsideAccess: "everything",
      });
      const updated = await f.send(
        app,
        "PUT",
        `${path}/${binding.bindingId}`,
        edit,
      );
      expect(updated.status).toBe(200);
      expect(stored.parse(await updated.json()).binding).toMatchObject({
        outsideAccess: "everything",
        authorityVersion: 2,
      });
      const stale = await f.send(
        app,
        "PUT",
        `${path}/${binding.bindingId}`,
        edit,
      );
      expect(stale.status).toBe(409);
      expect(changes()).toEqual([
        {
          event: "channel_outside_access_changed",
          level: "info",
          agentId,
          bindingId: binding.bindingId,
          channelProvider: provider,
          memberDigest: createHash("sha256").update("owner").digest("hex"),
          outsideAccess: { from: "chat", to: "everything" },
        },
      ]);
    },
  );

  it("logs a create that starts above chat once, not again on its replay", async () => {
    const f = host();
    const input = {
      agentId: f.fixture.agent.agentId,
      selector: { provider: "web", origins: ["https://shop.example"] },
      outsideAccess: "read-notes",
    };
    const logged = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect(
        (
          await f.send(
            f.websites,
            "POST",
            "/api/websites",
            JSON.stringify(input),
          )
        ).status,
      ).toBe(201);
    expect(
      logged.mock.calls.filter(([line]) =>
        String(line).includes("channel_outside_access_changed"),
      ),
    ).toHaveLength(1);
  });
});

// The rows and requests exactly as the release before this choice saved them.
describe("channels stored before the choice existed", () => {
  function owner<T>(
    create: (
      options: ReturnType<typeof fromNodeSqlite> & {
        agentExists: () => boolean;
      },
    ) => T,
  ) {
    const db = fromNodeSqlite(new DatabaseSync(":memory:"));
    return {
      sql: db.sql,
      bindings: create({ ...db, agentExists: () => true }),
    };
  }

  it("opens an old website and replays its create", () => {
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
    };
    sql.exec(
      "INSERT INTO oyster_website_bindings (binding_id,agent_id,site_key,request_id,input_json,payload) VALUES (?,?,?,?,?,?)",
      binding.bindingId,
      binding.agentId,
      binding.selector.siteKey,
      "before",
      '{"agentId":"agent_1","selector":{"provider":"web","origins":["https://shop.example"]},"persona":""}',
      JSON.stringify(binding),
    );
    expect(bindings.read(binding.bindingId)).toEqual(binding);
    expect(bindings.read(binding.bindingId)).not.toHaveProperty(
      "outsideAccess",
    );
    expect(
      bindings.create(
        {
          agentId: "agent_1",
          selector: { provider: "web", origins: ["https://shop.example"] },
        },
        "before",
      ),
    ).toEqual(binding);
    expect(
      bindings.update(binding.bindingId, {
        expectedVersion: 1,
        persona: "Still unset",
      }),
    ).not.toHaveProperty("outsideAccess", expect.anything());
  });

  it("opens an old Discord channel and replays its create", () => {
    const { sql, bindings } = owner(createDiscordBindings);
    bindings.list();
    const binding = {
      bindingId: channelIds.binding.generate(),
      agentId: "agent_1",
      selector: {
        provider: "discord",
        applicationId,
        publicKey,
        guildIds: [guildId],
        channelIds: [],
      },
      lifecycle: "active",
      authorityVersion: 1,
      persona: "",
    };
    sql.exec(
      "INSERT INTO oyster_discord_bindings (binding_id,agent_id,application_id,token_credential_id,request_id,input_json,payload) VALUES (?,?,?,?,?,?,?)",
      binding.bindingId,
      binding.agentId,
      applicationId,
      "cred_1",
      "before",
      `{"agentId":"agent_1","applicationId":"${applicationId}","publicKey":"${publicKey}","guildIds":["${guildId}"],"channelIds":[],"persona":""}`,
      JSON.stringify(binding),
    );
    expect(bindings.read(binding.bindingId)).toEqual(binding);
    const facts = {
      agentId: "agent_1",
      applicationId,
      publicKey,
      guildIds: [guildId],
    };
    expect(bindings.replay(facts, "before")).toEqual(binding);
    expect(bindings.create(facts, "cred_2", "before")).toEqual(binding);
  });
});

describe("what each step allows", () => {
  it("opens more at each step and keeps an unset channel as it was", () => {
    expect(outsideCapabilities("chat", "oyster")).toEqual({
      notes: "none",
      tools: false,
      connections: false,
    });
    expect(outsideCapabilities("read-notes", "oyster")).toEqual({
      notes: "read",
      tools: false,
      connections: false,
    });
    expect(outsideCapabilities("write-notes", "hub")).toEqual({
      notes: "write",
      tools: false,
      connections: false,
    });
    expect(outsideCapabilities("everything", "hub")).toEqual({
      notes: "write",
      tools: true,
      connections: true,
    });
    expect(outsideCapabilities(undefined, "hub")).toEqual({
      notes: "none",
      tools: true,
      connections: false,
    });
    expect(outsideCapabilities(undefined, "oyster")).toEqual({
      notes: "none",
      tools: true,
      connections: true,
    });
  });

  it("takes the narrower of two sources field by field", () => {
    expect(
      narrowest(
        outsideCapabilities(undefined, "oyster"),
        outsideCapabilities("write-notes", "oyster"),
      ),
    ).toEqual({ notes: "none", tools: false, connections: false });
    expect(
      narrowest(
        outsideCapabilities("everything", "hub"),
        outsideCapabilities("read-notes", "hub"),
      ),
    ).toEqual({ notes: "read", tools: false, connections: false });
  });
});
