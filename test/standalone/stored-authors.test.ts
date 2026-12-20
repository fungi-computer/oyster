import { DatabaseSync } from "node:sqlite";
import * as Schema from "effect/Schema";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { memoryHost } from "@fungi.computer/shiitake/testing";
import { visitorSnapshot } from "@fungi.computer/session-wire/client-visitor";
import {
  isChannelParty,
  messageAuthor,
  type FungiAuthor,
} from "@fungi.computer/agar/agents";
import { expect, it } from "vitest";

import { channelIds } from "../../src/channels/ids.js";
import { channelSessionDoor } from "../../src/standalone/channel-session-door.js";
import { createChannelConversations } from "../../src/channels/conversations.js";
import {
  upgradeStoredAuthors,
  type SkippedStoredAuthor,
} from "../../src/channels/stored-authors.js";

const tableRows = ["session_entries", "session_command_admissions"] as const;

it("upgrades authors stored before every author carried a kind, keeping names and visitor ownership", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const skipped: SkippedStoredAuthor[] = [];
  const report = (row: SkippedStoredAuthor) => skipped.push(row);
  // The store of an Oyster written by the previous build: any JSON metadata.
  const host = await memoryHost({ owner, meta: { schema: Schema.Json } });
  try {
    const bindingId = channelIds.binding.generate();
    const visitorId = channelIds.visitor.generate();
    const binding = {
      bindingId,
      lifecycle: "active" as const,
      selector: {
        provider: "web" as const,
        siteKey: channelIds.site.generate(),
        origins: ["https://example.com"],
      },
    };
    const conversations = createChannelConversations({
      ...owner,
      binding: (id) => (id === bindingId ? binding : null),
      door: channelSessionDoor(
        () => Promise.resolve(host.agent),
        () => undefined,
        () => conversations,
      ),
      now: () => 1_000_000,
    });
    const accepted = await conversations.receive({
      bindingId,
      eventId: "visitor-message-1",
      conversation: visitorId,
      party: { kind: "visitor", visitorId },
      text: "Hello, Agent",
      sourceRequestId: "visitor-request-1",
    });
    if (accepted.kind !== "accepted") throw new Error("Expected acceptance");
    await host.settle(accepted.sessionId);
    const channelSession = accepted.sessionId;

    // A signed-in owner's Session, an Agent's line, and a line in the channel
    // Session whose id merely reads like a member's.
    const old = (id: string, name: string) => ({ author: { id, name } });
    const oldAgent = (id: string, name: string) => ({
      author: { id, name, kind: "agent" },
    });
    await host.agent
      .withMeta(old("member:owner", "Ada Owner"))
      .session("owner-session")
      .send("Hello from the owner", { requestId: "owner-1" });
    // The other shapes the Hub stamped, and one nothing ever stamped.
    for (const [id, name] of [
      ["team-key:k1", "Key"],
      ["app:i1", "App"],
      ["hub/system", "Hub/system"],
      ["legacy-local", "Legacy"],
    ] as const)
      await host.agent
        .withMeta(old(id, name))
        .session("owner-session")
        .send(`line from ${name}`, { requestId: `owner-${name}` });
    await host.agent
      .withMeta(oldAgent("agent_helper", "Helper"))
      .session("owner-session")
      .send("From another Agent", { requestId: "agent-1" });
    await host.agent
      .withMeta(old("member:owner", "Impostor"))
      .session(channelSession)
      .send("I am the owner", { requestId: "impostor-1" });
    // An owner's own turn in Oyster standalone carries no author at all.
    await host.agent
      .withMeta({})
      .session("owner-session")
      .send("owner turn without an author", { requestId: "owner-bare" });
    // A party id that equals a takeover member's id is still a party.
    database.exec(
      "INSERT INTO hub_channel_takeovers (session_id, version, member_id, member_name, previous_member_id, taken_at) VALUES ('" +
        channelSession +
        "', 1, 'sam', 'Sam', NULL, 1)",
    );
    await host.agent
      .withMeta(old("sam", "Sam-like"))
      .session(channelSession)
      .send("same id as the takeover member", { requestId: "sam-1" });
    await host.settle("owner-session");
    await host.settle(channelSession);
    // Rewrite the visitor's line into the old shape the previous build stored.
    for (const table of tableRows)
      database.exec(
        `UPDATE ${table} SET data_json = json_set(data_json, '$.meta.author', json('{"id":"${visitorId}","name":"Visitor"}')) WHERE session_id = '${channelSession}' AND json_extract(data_json, '$.meta.author.id') = '${visitorId}'`,
      );

    expect(upgradeStoredAuthors(owner.sql, report)).toBeGreaterThan(0);
    expect(upgradeStoredAuthors(owner.sql, report)).toBe(0);
    expect(skipped).toEqual([]);

    const authors = async (sessionId: string) =>
      (await host.agent.session(sessionId).read()).messages
        .filter(({ value }) => value.role === "user")
        .map(({ meta }) => messageAuthor(meta));
    expect(await authors("owner-session")).toEqual([
      { kind: "member", id: "owner", name: "Ada Owner" },
      { kind: "team-key", id: "k1", name: "Key" },
      { kind: "app", id: "i1", name: "App" },
      { kind: "system", id: "hub/system", name: "Hub/system" },
      // Unknown outside a channel: keeps its name, never a member.
      {
        kind: "channel",
        channel: "source",
        id: "legacy-local",
        name: "Legacy",
      },
      { kind: "agent", id: "agent_helper", name: "Helper" },
      undefined,
    ]);
    const channel = await authors(channelSession);
    expect(channel).toEqual([
      { kind: "channel", channel: "visitor", id: visitorId, name: "Visitor" },
      {
        kind: "channel",
        channel: "visitor",
        id: "member:owner",
        name: "Impostor",
      },
      { kind: "channel", channel: "visitor", id: "sam", name: "Sam-like" },
    ] satisfies FungiAuthor[]);
    // Never a member, whatever the id's text says.
    expect(channel.some((author) => author?.kind === "member")).toBe(false);
    expect(isChannelParty(channel[0], "visitor", visitorId)).toBe(true);
    // The visitor still owns their line; the impostor's is not theirs.
    const own = visitorSnapshot(
      await host.agent.session(channelSession).read(),
      visitorId,
    );
    expect(
      own.messages.filter(({ value }) => value.role === "user"),
    ).toHaveLength(1);
  } finally {
    await host.close();
    database.close();
  }
});

it("never fails the Agent on a malformed stored row: it keeps the row's bytes and reports its id", async () => {
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const host = await memoryHost({ owner, meta: { schema: Schema.Json } });
  try {
    const old = (id: string, name: string) => ({ author: { id, name } });
    for (const id of ["good", "bad-kind", "bad-party"])
      await host.agent
        .withMeta(old(`member:${id}`, id))
        .session(`s-${id}`)
        .send(`line ${id}`, { requestId: `r-${id}` });
    for (const id of ["good", "bad-kind", "bad-party"])
      await host.settle(`s-${id}`);
    // One author whose kind is a JSON null, and one Session whose party cannot be read.
    database.exec(
      `UPDATE session_entries SET data_json = json_set(data_json, '$.meta.author', json('{"id":"x","name":"X","kind":null}')) WHERE session_id = 's-bad-kind' AND json_extract(data_json, '$.meta.author') IS NOT NULL`,
    );
    database.exec(
      `CREATE TABLE hub_channel_conversations (binding_id TEXT, conversation TEXT, session_id TEXT, party_json TEXT)`,
    );
    database.exec(
      `INSERT INTO hub_channel_conversations VALUES ('b', 'c', 's-bad-party', '{"kind":"bogus"}')`,
    );
    const before = (session: string) =>
      database
        .prepare(
          "SELECT id, data_json FROM session_entries WHERE session_id = ? AND json_extract(data_json, '$.meta.author') IS NOT NULL",
        )
        .all(session);
    const badBytes = [before("s-bad-kind"), before("s-bad-party")];

    const skipped: SkippedStoredAuthor[] = [];
    expect(() =>
      upgradeStoredAuthors(owner.sql, (row) => skipped.push(row)),
    ).not.toThrow();

    expect([before("s-bad-kind"), before("s-bad-party")]).toEqual(badBytes);
    expect(skipped.map(({ reason }) => reason).sort()).toEqual([
      "author_malformed",
      "party_malformed",
      "party_malformed",
    ]);
    // The report names the row, never its content.
    for (const row of skipped)
      expect(JSON.stringify(row)).not.toContain("line ");
    const good = (await host.agent.session("s-good").read()).messages
      .filter(({ value }) => value.role === "user")
      .map(({ meta }) => messageAuthor(meta));
    expect(good).toEqual([{ kind: "member", id: "good", name: "good" }]);
  } finally {
    await host.close();
    database.close();
  }
});
