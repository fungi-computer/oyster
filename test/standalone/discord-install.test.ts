import type { TokenEndpointResponse } from "oauth4webapi";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { describe, it, expect, vi } from "vitest";
import {
  createDiscordInstall,
  discordInstallations,
  DiscordInstallError,
  verifyDiscordGuildAdmin,
  discordInstallSigningKey,
} from "../../src/channels/discord-install.js";

const applicationId = "1234567890123456789";
const ownApplicationId = "2234567890123456789";
const guildId = "2345678901234567890";
const redirectUri = "https://hub.test/account/discord/install/callback";
const secret = "disposable-install-fixture-signing-key-never-live";
const fixedNow = 2_000_000;

function requestUrl(input: string | URL | Request): string {
  return new Request(input).url;
}

function fixture(scope = "team_one") {
  let actor = { userId: "owner", sessionId: "session" };
  let allowed = true;
  let authority = "1";
  let currentNow = fixedNow;
  type TokenFixture = Pick<
    TokenEndpointResponse,
    "access_token" | "expires_in" | "scope"
  > & { token_type: string; guild?: { id: string; name: string } };
  let tokenBody: TokenFixture = {
    token_type: "Bearer",
    access_token: "disposable-access-token",
    expires_in: 3600,
    scope: "guilds",
    guild: { id: guildId, name: "Garden" },
  };
  let guilds = [{ id: guildId, name: "Garden", permissions: "32" }];
  const send = vi.fn((input: string | URL | Request) => {
    const url = requestUrl(input);
    if (url.endsWith("/oauth2/token"))
      return Promise.resolve(Response.json(tokenBody));
    if (url.endsWith("/oauth2/token/revoke"))
      return Promise.resolve(new Response(null, { status: 200 }));
    if (url.endsWith("/users/@me"))
      return Promise.resolve(Response.json({ id: "4567890123456789012" }));
    if (url.includes("/users/@me/guilds"))
      return Promise.resolve(Response.json(guilds));
    throw new Error("Unexpected fixture endpoint");
  });
  const sql = fromNodeSqlite(new DatabaseSync(":memory:"));
  const options = {
    scope,
    secret,
    redirectUri,
    clientId: applicationId,
    clientSecret: "disposable-client-secret",
    applicationId,
    fetch: send,
    now: () => currentNow,
    owner: () =>
      allowed
        ? Promise.resolve({ ...actor, authority: `${authority}:1` })
        : Promise.reject(new DiscordInstallError("denied")),
  };
  const install = createDiscordInstall(options);
  return {
    install,
    advance: (delta: number) => {
      currentNow += delta;
    },
    transfer: () => {
      authority = "2";
    },
    options,
    send,
    sql,
    proofs: discordInstallations({
      ...sql,
      scope,
      secret,
      owner: () =>
        allowed
          ? Promise.resolve({ userId: actor.userId, authority })
          : Promise.resolve(null),
      now: () => currentNow,
    }),
    actor: (next: typeof actor) => {
      actor = next;
    },
    deny: () => {
      allowed = false;
    },
    body: (next: typeof tokenBody) => {
      tokenBody = next;
    },
    guilds: (next: typeof guilds) => {
      guilds = next;
    },
  };
}
function callback(url: string) {
  const result = new URL(redirectUri);
  result.search = new URLSearchParams({
    code: "one-use-fixture-code",
    state: new URL(url).searchParams.get("state") ?? "",
    iss: "https://discord.com",
  }).toString();
  return result;
}

describe("Discord installation owner", () => {
  it("uses PKCE and stores only verified provider facts, never OAuth tokens", async () => {
    const f = fixture();
    const start = await f.install.start({ kind: "shared" });
    expect(new URL(start.url).searchParams.get("code_challenge_method")).toBe(
      "S256",
    );
    const finished = await f.install.finish(callback(start.url), start.flow);
    const save = await f.proofs.accept(finished.proof, "owner");
    expect(await f.proofs.list()).toEqual([]);
    save();
    expect(await f.proofs.list()).toEqual([
      { applicationId, guildId, name: "Garden" },
    ]);
    expect(JSON.stringify(await f.proofs.list())).not.toContain("token");
    expect(
      f.send.mock.calls.some(([url]) => requestUrl(url).endsWith("/revoke")),
    ).toBe(true);
  });
  it("BYO proves management authority without installing the shared bot", async () => {
    const f = fixture();
    f.guilds([
      { id: guildId, name: "Garden", permissions: "32" },
      { id: "4345678901234567890", name: "Other", permissions: "1024" },
    ]);
    const start = await f.install.start({
      kind: "own",
      applicationId: ownApplicationId,
    });
    expect(new URL(start.url).searchParams.get("scope")).toBe(
      "guilds identify",
    );
    (
      await f.proofs.accept(
        (await f.install.finish(callback(start.url), start.flow)).proof,
        "owner",
      )
    )();
    expect(await f.proofs.list()).toEqual([
      { applicationId: ownApplicationId, guildId, name: "Garden" },
    ]);
  });
  it.each(["session", "owner", "scope", "state", "expired"])(
    "refuses changed %s before provider I/O",
    async (change) => {
      const f = fixture();
      const start = await f.install.start({ kind: "shared" });
      const url = callback(start.url);
      let install = f.install;
      if (change === "session")
        f.actor({ userId: "owner", sessionId: "other" });
      if (change === "owner") f.deny();
      if (change === "scope")
        install = createDiscordInstall({ ...f.options, scope: "team_other" });
      if (change === "state") url.searchParams.set("state", "other");
      if (change === "expired")
        install = createDiscordInstall({
          ...f.options,
          now: () => fixedNow + 301_000,
        });
      await expect(install.finish(url, start.flow)).rejects.toBeInstanceOf(
        DiscordInstallError,
      );
      expect(f.send).not.toHaveBeenCalled();
    },
  );
  it("asks for no owner until the flow's signature holds", async () => {
    const f = fixture();
    const { flow } = await f.install.start({ kind: "shared" });
    const owner = vi.fn(f.options.owner);
    const other = createDiscordInstall({
      ...f.options,
      scope: "team_other",
      owner,
    });
    for (const cookie of [undefined, "forged", flow])
      await expect(
        other.finish(new URL(redirectUri), cookie),
      ).rejects.toMatchObject({ code: "invalid_flow" });
    expect(owner).not.toHaveBeenCalled();
  });
  it("refuses ownership loss during provider exchange and revokes the access token", async () => {
    const f = fixture();
    const start = await f.install.start({ kind: "shared" });
    f.send.mockImplementationOnce(() => {
      f.deny();
      return Promise.resolve(
        Response.json({
          token_type: "Bearer",
          access_token: "disposable-token",
          expires_in: 60,
          guild: { id: guildId, name: "Garden" },
        }),
      );
    });
    await expect(
      f.install.finish(callback(start.url), start.flow),
    ).rejects.toMatchObject({ code: "denied" });
    expect(await f.proofs.list()).toEqual([]);
    expect(
      f.send.mock.calls.some(([url]) => requestUrl(url).endsWith("/revoke")),
    ).toBe(true);
  });
  it("refuses guessed guild query parameters, forged/cross-scope proofs and the wrong account", async () => {
    const f = fixture();
    const start = await f.install.start({ kind: "shared" });
    const url = callback(start.url);
    url.searchParams.set("guild_id", "9999999999999999999");
    const { proof } = await f.install.finish(url, start.flow);
    (await f.proofs.accept(proof, "owner"))();
    await expect(
      f.proofs.grant(applicationId, "9999999999999999999", "owner"),
    ).rejects.toMatchObject({ code: "installation_required" });
    await expect(f.proofs.accept(proof, "stranger")).rejects.toMatchObject({
      code: "denied",
    });
    await expect(
      fixture("team_other").proofs.accept(proof, "owner"),
    ).rejects.toMatchObject({ code: "invalid_flow" });
    await expect(
      f.proofs.accept(proof + "changed", "owner"),
    ).rejects.toMatchObject({ code: "invalid_flow" });
  });
  it.each(["transfer", "expiry", "disconnect"] as const)(
    "invalidates stored setup authority on %s",
    async (change) => {
      const f = fixture();
      const start = await f.install.start({ kind: "shared" });
      const { proof } = await f.install.finish(callback(start.url), start.flow);
      (await f.proofs.accept(proof, "owner"))();
      expect(await f.proofs.list()).toHaveLength(1);
      if (change === "transfer") f.transfer();
      if (change === "expiry") f.advance(300_001);
      if (change === "disconnect") f.proofs.clear();
      expect(await f.proofs.list()).toEqual([]);
      await expect(
        f.proofs.grant(applicationId, guildId, "owner"),
      ).rejects.toMatchObject({ code: "installation_required" });
      if (change !== "expiry")
        await expect(f.proofs.accept(proof, "owner")).rejects.toMatchObject({
          code: "denied",
        });
    },
  );
  it("removes a previous owner's permanent proof when authority has transferred", async () => {
    const f = fixture();
    f.sql.sql.exec(
      "CREATE TABLE discord_installations (application_id TEXT NOT NULL,guild_id TEXT NOT NULL,name TEXT NOT NULL,installed_by TEXT NOT NULL,installed_at INTEGER NOT NULL,PRIMARY KEY(application_id,guild_id)) STRICT",
    );
    f.sql.sql.exec(
      "INSERT INTO discord_installations VALUES (?,?,'Garden','owner',1)",
      applicationId,
      guildId,
    );
    f.actor({ userId: "next-owner", sessionId: "next-session" });
    expect(await f.proofs.list()).toEqual([]);
  });
  it("a disconnect fences an accepted callback that has not committed", async () => {
    const f = fixture();
    const start = await f.install.start({ kind: "shared" });
    const { proof } = await f.install.finish(callback(start.url), start.flow);
    const save = await f.proofs.accept(proof, "owner");
    f.proofs.clear();
    expect(save).toThrow(DiscordInstallError);
    expect(await f.proofs.list()).toEqual([]);
  });
  it("flow and proof keys are distinct from each other and the authentication key", async () => {
    const f = fixture();
    const { flow } = await f.install.start({ kind: "shared" });
    const { jwtVerify } = await import("jose");
    await expect(
      jwtVerify(flow, new TextEncoder().encode(secret)),
    ).rejects.toThrow();
    await expect(
      jwtVerify(
        flow,
        await discordInstallSigningKey(secret, "team_one", "proof"),
      ),
    ).rejects.toThrow();
  });
  it.each(["admin", "lost_admin", "removed", "owner"] as const)(
    "rechecks the actual guild member and current roles: %s",
    async (state) => {
      const send = vi.fn<typeof fetch>((input) => {
        const url = new Request(input).url;
        if (url.endsWith(`/guilds/${guildId}`))
          return Promise.resolve(
            Response.json({
              id: guildId,
              owner_id:
                state === "owner"
                  ? "4567890123456789012"
                  : "5678901234567890123",
            }),
          );
        if (url.includes("/members/"))
          return Promise.resolve(
            state === "removed"
              ? new Response(null, { status: 404 })
              : Response.json({
                  user: { id: "4567890123456789012" },
                  roles: ["6789012345678901234"],
                }),
          );
        return Promise.resolve(
          Response.json([
            {
              id: "6789012345678901234",
              permissions: state === "admin" ? "32" : "0",
            },
          ]),
        );
      });
      const check = verifyDiscordGuildAdmin(send, {
        guildId,
        discordUserId: "4567890123456789012",
        botToken: "disposable-bot-token",
      });
      if (state === "admin" || state === "owner")
        await expect(check).resolves.toBeUndefined();
      else
        await expect(check).rejects.toMatchObject({
          code: state === "removed" ? "denied" : "guild_admin_required",
        });
    },
  );
  it("requires provider guild proof and never fabricates it from a callback hint", async () => {
    const f = fixture();
    const start = await f.install.start({ kind: "shared" });
    f.body({
      token_type: "Bearer",
      access_token: "disposable-token",
      expires_in: 60,
    });
    await expect(
      f.install.finish(callback(start.url), start.flow),
    ).rejects.toMatchObject({ code: "invalid_provider_response" });
    expect(await f.proofs.list()).toEqual([]);
  });
});
