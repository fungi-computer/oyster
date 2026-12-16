import { discordInstallationConformance } from "../discord-install-conformance.fixture.js";
import {
  discordDirectoryFixture,
  owner,
  applicationId,
  guildId,
  channelId,
  botToken,
  credentialKey,
} from "./discord-channel.fixture.js";
const publicKey = "ab".repeat(32);
discordInstallationConformance(
  "oyster",
  (actor: "owner" | "member") => {
    const f = discordDirectoryFixture({ credentialKey });
    return Promise.resolve({
      create: () =>
        f.directory.discordCreate(
          actor === "owner"
            ? owner
            : { actor: { kind: "member", memberId: "member" }, role: "member" },
          {
            agentId: f.agent.agentId,
            applicationId,
            publicKey,
            guildIds: [guildId],
            channelIds: [channelId],
            botToken,
          },
          "install-fixture",
        ),
      count: () => {
        const result = f.directory.discordList(owner);
        if ("error" in result)
          throw new Error("Owner fixture could not read its Discord bindings");
        return result;
      },
      close: f.close,
    });
  },
  { applicationId, publicKey, guildId, channelId },
);
