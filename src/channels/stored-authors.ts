import * as Schema from "effect/Schema";
import { z } from "zod";

import { channelPartySchema } from "./binding.js";
import type { ConversationSql } from "./conversations.js";

/** An author as stored before every author carried a `kind`. */
const storedAuthorSchema = z.strictObject({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(128),
  kind: z.literal("agent").optional(),
});
const authorRow = z.strictObject({
  id: z.string(),
  session_id: z.string(),
  author: z.string(),
});
const partyRow = z.strictObject({ party_json: z.string() });
const tableRow = z.strictObject({ name: z.string() });

const decodeJsonText = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Json),
);
/** Stored JSON text, or null when it is not JSON. */
const jsonOf = (text: string): typeof Schema.Json.Type | null => {
  const decoded = decodeJsonText(text);
  return decoded._tag === "Success" ? decoded.success : null;
};

const authoredTables = ["session_entries", "session_command_admissions"];

/** One stored row the upgrade left untouched; carries no message content. */
export type SkippedStoredAuthor = Readonly<{
  table: string;
  rowId: string;
  reason: "author_malformed" | "party_malformed";
}>;

/**
 * One-time, idempotent upgrade of authors stored before `FungiAuthor` was a
 * tagged union. It follows Oyster's in-place upgrade pattern (run when the
 * Agent opens, no-op once nothing old remains, same transaction as the
 * caller). It never throws on stored data: a row whose author or whose
 * conversation party cannot be read keeps its original bytes and is reported
 * through `report` (row id and reason only), so the Agent still opens.
 *
 * The kind comes from the Session's own context:
 * - In a channel Session every author is a channel party, full stop, whatever
 *   the id's text says; a party id equal to a member's id stays a party.
 * - Outside channel Sessions only host code ever wrote authors, so the shapes
 *   the Hub stamped are mapped exactly: `member:X`, `team-key:K`, `app:I`,
 *   `hub/system`, and kind `agent`. Anything else becomes a `channel` author
 *   on the unverified `source` channel with its original id: it keeps its
 *   stored name and is never treated as a member.
 * No bare owner id exists to map: at 8cf8ea17e4 Oyster standalone stamped an
 * author only for channel parties (`channels/conversations.ts:853`), takeover
 * operators (`standalone/channel-session-door.ts:77`, channel Sessions) and
 * delegated Agents (`shiitake/src/fleet.ts:549`); its own host schema
 * (`standalone/agents.ts:2521`) stamps nothing, so an owner's own turn carries
 * no author and needs no upgrade. A bare id outside a channel was never
 * host-written.
 * That prefix mapping exists ONLY here, ONLY for non-channel Sessions, and is
 * never reused at runtime: live authors are stamped as the tagged union.
 *
 * @returns how many stored authors were rewritten.
 */
export function upgradeStoredAuthors(
  sql: ConversationSql,
  report: (skipped: SkippedStoredAuthor) => void,
): number {
  const exists = (name: string): boolean =>
    sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        name,
      )
      .toArray()
      .map((row) => tableRow.parse(row)).length > 0;
  const channels = exists("hub_channel_conversations");
  /** The channel party of a Session; null outside channel Sessions, "malformed" if unreadable. */
  const partyOf = (
    sessionId: string,
  ): ReturnType<typeof channelPartySchema.parse> | null | "malformed" => {
    if (!channels) return null;
    const row = sql
      .exec(
        "SELECT party_json FROM hub_channel_conversations WHERE session_id = ?",
        sessionId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    const stored = partyRow.safeParse(row);
    if (!stored.success) return "malformed";
    const party = channelPartySchema.safeParse(jsonOf(stored.data.party_json));
    return party.success ? party.data : "malformed";
  };
  const parties = new Map<string, ReturnType<typeof partyOf>>();
  let rewritten = 0;
  for (const table of authoredTables) {
    if (!exists(table)) continue;
    const old = sql
      .exec(
        `SELECT id, session_id, json_extract(data_json, '$.meta.author') AS author FROM ${table} WHERE json_extract(data_json, '$.meta.author') IS NOT NULL AND json_type(data_json, '$.meta.author.kind') IS NOT 'text'`,
      )
      .toArray()
      .map((row) => authorRow.safeParse(row));
    for (const parsedRow of old) {
      if (!parsedRow.success) continue;
      const row = parsedRow.data;
      const skip = (reason: SkippedStoredAuthor["reason"]) => {
        report({ table, rowId: row.id, reason });
      };
      const author = storedAuthorSchema.safeParse(jsonOf(row.author));
      if (!author.success) {
        skip("author_malformed");
        continue;
      }
      if (!parties.has(row.session_id))
        parties.set(row.session_id, partyOf(row.session_id));
      const party = parties.get(row.session_id);
      if (party === "malformed") {
        skip("party_malformed");
        continue;
      }
      const upgraded =
        party === null || party === undefined
          ? hostAuthor(author.data)
          : {
              kind: "channel",
              channel: party.kind,
              id: author.data.id,
              name: author.data.name,
            };
      sql.exec(
        `UPDATE ${table} SET data_json = json_set(data_json, '$.meta.author', json(?)) WHERE id = ?`,
        JSON.stringify(upgraded),
        row.id,
      );
      rewritten += 1;
    }
  }
  return rewritten;
}

/** Outside channel Sessions: the Hub-stamped shapes, exactly; anything else is an unverified source. */
function hostAuthor(author: z.output<typeof storedAuthorSchema>) {
  const { id, name } = author;
  if (id === "hub/system") return { kind: "system", id, name };
  for (const [prefix, kind] of [
    ["member:", "member"],
    ["team-key:", "team-key"],
    ["app:", "app"],
  ] as const)
    if (id.startsWith(prefix) && id.length > prefix.length)
      return { kind, id: id.slice(prefix.length), name };
  return { kind: "channel", channel: "source", id, name };
}
