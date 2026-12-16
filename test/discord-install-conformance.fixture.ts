import { describe, expect, it, vi, afterEach } from "vitest";
export type TestHost = Readonly<{
  create: () => Promise<object>;
  count: () => readonly object[];
  close: () => void;
}>;
export function discordInstallationConformance(
  name: "hub" | "oyster",
  hostFixture: (actor: "owner" | "member") => Promise<TestHost>,
  facts: Readonly<{
    applicationId: string;
    publicKey: string;
    guildId: string;
    channelId: string;
  }>,
) {
  const { applicationId, publicKey, guildId, channelId } = facts;
  afterEach(() => vi.unstubAllGlobals());
  describe(`${name} Discord installation conformance`, () => {
    it.each([
      "ready",
      "wrong_app",
      "wrong_channel",
      "bot_removed",
      "provider_busy",
    ])("creates a verified binding only for %s", async (state) => {
      const host = await hostFixture("owner");
      vi.stubGlobal(
        "fetch",
        vi.fn((input: string | URL | Request) => {
          const url = new Request(input).url;
          if (url.endsWith("/applications/@me"))
            return Promise.resolve(
              Response.json({
                id:
                  state === "wrong_app" ? "8234567890123456789" : applicationId,
                verify_key: publicKey,
              }),
            );
          if (url.endsWith(`/guilds/${guildId}`))
            return Promise.resolve(
              Response.json({
                id: guildId,
                owner_id: "4567890123456789012",
              }),
            );
          if (state === "bot_removed")
            return Promise.resolve(new Response(null, { status: 403 }));
          if (state === "provider_busy")
            return Promise.resolve(new Response(null, { status: 503 }));
          return Promise.resolve(
            Response.json([
              {
                id:
                  state === "wrong_channel" ? "9234567890123456789" : channelId,
                guild_id: guildId,
              },
            ]),
          );
        }),
      );
      try {
        if (state === "ready") {
          const result = await host.create();
          expect("error" in result).toBe(false);
          expect(host.count()).toHaveLength(1);
        } else {
          let refused = false;
          try {
            const result = await host.create();
            refused = "error" in result;
          } catch (cause) {
            if (!(cause instanceof Error)) throw cause;
            refused = true;
          }
          expect(refused).toBe(true);
          expect(host.count()).toHaveLength(0);
        }
      } finally {
        host.close();
      }
    });
    it("refuses a member before provider work or storage mutation", async () => {
      const host = await hostFixture("member");
      const send = vi.fn();
      vi.stubGlobal("fetch", send);
      try {
        let refused = false;
        try {
          const result = await host.create();
          refused = "error" in result;
        } catch (cause) {
          if (!(cause instanceof Error)) throw cause;
          refused = true;
        }
        expect(refused).toBe(true);
        expect(send).not.toHaveBeenCalled();
        expect(host.count()).toHaveLength(0);
      } finally {
        host.close();
      }
    });
  });
}
