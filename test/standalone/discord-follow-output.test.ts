import { followOutputRedactor } from "../../src/channels/discord-follow-cases.js";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { ApprovalLedger } from "@fungi.computer/approvals";
import {
  DiscordFollowOutput,
  followBlockedWords,
  followSendWords,
  type FollowOutputBinding,
  type FollowOutputPorts,
  type FollowReply,
} from "../../src/channels/discord-follow-output.js";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});
const event = {
  bindingId: "binding-one",
  sessionId: "session-one",
  sourceMessageId: "100000000000000001",
  authorId: "100000000000000007",
  applicationId: "100000000000000002",
  guildId: "100000000000000003",
  parentChannelId: "100000000000000004",
  threadId: "100000000000000001",
  authorityVersion: 1,
  receivedAt: Date.parse("2026-12-30T06:00:00Z"),
};
const owner = {
  kind: "human" as const,
  memberId: "owner-one",
  role: "owner" as const,
  actingForAgent: false,
  mayUseOperation: true,
};
const draftText = "Please retry the download. We have not verified a fix yet.";
const syntheticToken = "ghp_" + "mF8qR2vC5nT9xH3jL6pW0sK4dY7bA1eU5zN8";
const output = {
  bindingId: event.bindingId,
  sessionId: event.sessionId,
  sourceMessageId: event.sourceMessageId,
  threadId: event.threadId,
  draftText,
};

function world(
  send?: FollowOutputPorts["sendReply"],
  find?: FollowOutputPorts["findReply"],
  redact = followOutputRedactor([]),
) {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  const storage = fromNodeSqlite(database);
  let now = event.receivedAt + 1000;
  const ledger = new ApprovalLedger({
    owner: storage,
    home: { kind: "team", id: "ordinary-team" },
    now: () => now,
  });
  let binding: FollowOutputBinding = {
    agentId: "ordinary-agent",
    applicationId: event.applicationId,
    guildId: event.guildId,
    parentChannelId: event.parentChannelId,
    authorityVersion: 1,
    lifecycle: "active",
    enabled: true,
    approval: "required",
    retentionDays: 7 as const,
  };
  const replies: FollowReply[] = [];
  const build = () =>
    new DiscordFollowOutput({
      storage,
      ledger,
      now: () => now,
      current: () => Promise.resolve(binding),
      redact,
      sendReply:
        send ??
        ((_bindingId, reply) => {
          replies.push(reply);
          return Promise.resolve({ messageId: "200000000000000001" });
        }),
      findReply: find ?? (() => Promise.resolve("unreadable" as const)),
      halted: () => Promise.resolve(null),
    });
  return {
    database,
    ledger,
    replies,
    build,
    edit: (change: Partial<FollowOutputBinding>) => {
      binding = { ...binding, authorityVersion: 2, ...change };
    },
    pause: () => {
      binding = { ...binding, lifecycle: "suspended" };
    },
    later: (ms: number) => {
      now += ms;
    },
  };
}

async function filed(w: ReturnType<typeof world>) {
  const follow = w.build();
  const { approvalId } = await follow
    .portsFor(event)
    .recordFollowOutput(output);
  if (approvalId === undefined) throw new Error("Missing request");
  return { follow, approvalId };
}

async function answer(
  w: ReturnType<typeof world>,
  recordId: string,
  decision: "approve" | "deny",
) {
  const review = await w.ledger.review(recordId, owner);
  if (review.kind !== "review") return review;
  return w.ledger.answer(
    {
      recordId,
      decision,
      expectedRevision: review.record.revision,
      fingerprint: review.fingerprint,
    },
    owner,
  );
}

it("keeps the true token-limit reason and sends one disclosed notice per person and post in a rolling day, across restart", async () => {
  const w = world();
  const disclosure = "AI Agent: messages are sent to an AI model provider.";
  w.edit({
    approval: "automatic",
    authorityVersion: 1,
    readingNotice: disclosure,
  });
  const failed = event;
  const follow = w.build();
  const first = await follow.portsFor(failed).recordFollowOutput({
    ...output,
    draftText: undefined,
    refusal: "token_limit",
  });
  // The source identity and existing disclosure remain unchanged.
  expect(
    w.database
      .prepare(
        "SELECT json_extract(payload_json,'$.event') AS event, json_extract(payload_json,'$.binding.readingNotice') AS notice FROM discord_follow_output_events",
      )
      .get(),
  ).toEqual({ event: JSON.stringify(event), notice: disclosure });
  expect(first.approvalId).toBeDefined();
  if (first.approvalId === undefined) throw new Error("Missing first approval");
  await w.ledger.apply(first.approvalId, w.build().applyHost);
  await w.ledger.apply(first.approvalId, w.build().applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([
    disclosure + "\n\nI've reached my limit for today in this channel.",
  ]);
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    state: "posted",
    problem: "The channel's rolling-day token limit stopped this answer.",
  });
  const later = { ...failed, sourceMessageId: "100000000000000008" };
  const second = await w
    .build()
    .portsFor(later)
    .recordFollowOutput({
      ...output,
      sourceMessageId: later.sourceMessageId,
      draftText: undefined,
      refusal: "token_limit",
    });
  expect(second.approvalId).toBeUndefined();
  expect(w.build().cases(event.bindingId)[0]?.problem).toContain("token limit");
  expect(w.replies).toHaveLength(1);
  w.later(86_400_000);
  const tomorrow = { ...failed, sourceMessageId: "100000000000000009" };
  const third = await w
    .build()
    .portsFor(tomorrow)
    .recordFollowOutput({
      ...output,
      sourceMessageId: tomorrow.sourceMessageId,
      draftText: undefined,
      refusal: "token_limit",
    });
  if (third.approvalId === undefined)
    throw new Error("Missing next-day approval");
  await w.ledger.apply(third.approvalId, w.build().applyHost);
  expect(w.replies).toHaveLength(2);
  expect(w.replies[1]?.content).toBe(
    "I've reached my limit for today in this channel.",
  );
  const completed = await w
    .build()
    .portsFor({ ...event, sourceMessageId: "100000000000000010" })
    .recordFollowOutput({
      ...output,
      sourceMessageId: "100000000000000010",
    });
  if (completed.approvalId === undefined)
    throw new Error("Missing answer approval");
  await w.ledger.apply(completed.approvalId, w.build().applyHost);
  expect(w.replies[2]?.content).toBe(draftText);
});

it("posts only one notice for parallel token-limit records while masking waits", async () => {
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const redact = followOutputRedactor([]);
  let waiting = 0;
  const w = world(undefined, undefined, async (text) => {
    waiting += 1;
    if (waiting === 2) entered.resolve(undefined);
    await release.promise;
    return redact(text);
  });
  w.edit({ approval: "automatic", authorityVersion: 1 });
  const follow = w.build();
  const events = [event, { ...event, sourceMessageId: "100000000000000008" }];
  const records = events.map((from) =>
    follow.portsFor(from).recordFollowOutput({
      ...output,
      sourceMessageId: from.sourceMessageId,
      draftText: undefined,
      question: "Why " + syntheticToken,
      refusal: "token_limit",
    }),
  );
  // Both independent hand-overs are inside the outside masking service.
  await entered.promise;
  release.resolve(undefined);
  const receipts = await Promise.all(records);
  for (const receipt of receipts)
    if (receipt.approvalId !== undefined)
      await w.ledger.apply(receipt.approvalId, follow.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([
    "I've reached my limit for today in this channel.",
  ]);
  expect(follow.cases(event.bindingId).map((item) => item.question)).toEqual([
    "Why [REDACTED]",
    "Why [REDACTED]",
  ]);
});

it("files a token-limit notice for review without posting in Asks me first", async () => {
  const w = world();
  const follow = w.build();
  const receipt = await follow.portsFor(event).recordFollowOutput({
    ...output,
    draftText: undefined,
    refusal: "token_limit",
  });
  if (receipt.approvalId === undefined)
    throw new Error("Missing review approval");
  expect(w.ledger.get(receipt.approvalId)?.state).toBe("pending");
  await w.ledger.apply(receipt.approvalId, follow.applyHost);
  expect(w.replies).toEqual([]);
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    state: "waiting",
    problem: "The channel's rolling-day token limit stopped this answer.",
  });
});

it("shows exactly the text an approval posts, and posts it once", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  const review = await w.ledger.review(approvalId, owner);
  if (review.kind !== "review") throw new Error("Missing review");
  expect(review.inputJson).not.toContain(draftText);
  expect(await follow.shown(approvalId, review.inputJson)).toEqual({
    text: draftText,
    event,
  });
  expect(w.replies).toEqual([]);
  await answer(w, approvalId, "approve");
  // Recreate the owner over durable state, not an in-memory decision.
  const restarted = w.build();
  expect(await w.ledger.apply(approvalId, restarted.applyHost)).toMatchObject({
    kind: "applied",
  });
  await w.ledger.apply(approvalId, restarted.applyHost);
  await answer(w, approvalId, "approve");
  expect(w.replies).toEqual([
    {
      approvedBy: "person",
      applicationId: event.applicationId,
      authorId: event.authorId,
      parentChannelId: event.parentChannelId,
      sourceMessageId: event.sourceMessageId,
      threadId: event.threadId,
      content: draftText,
      nonce: w.replies[0]?.nonce,
    },
  ]);
  expect(w.replies[0]?.nonce).toMatch(/^f/u);
});

it("posts nothing when the owner denies", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  await answer(w, approvalId, "deny");
  await w.ledger.apply(approvalId, follow.applyHost);
  expect(w.ledger.get(approvalId)?.state).toBe("denied");
  expect(w.replies).toEqual([]);
});

it("refuses a draft that is no longer the one shown", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  const review = await w.ledger.review(approvalId, owner);
  if (review.kind !== "review") throw new Error("Missing review");
  await answer(w, approvalId, "approve");
  w.database.exec(
    "UPDATE discord_follow_output_events SET payload_json=json_set(payload_json,'$.output.draftText','Changed after it was shown')",
  );
  expect(await follow.shown(approvalId, review.inputJson)).toBeNull();
  expect(await w.ledger.apply(approvalId, follow.applyHost)).toMatchObject({
    kind: "refused",
  });
  expect(w.replies).toEqual([]);
});

it("posts nothing once the draft expired", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  w.later(25 * 60 * 60_000);
  w.ledger.expirePending();
  expect(await answer(w, approvalId, "approve")).toMatchObject({
    kind: "refused",
    reason: "expired",
  });
  await w.ledger.apply(approvalId, follow.applyHost);
  expect(w.replies).toEqual([]);
});

it("removes the text when retention ends and refuses a repeat", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  expect(follow.nextSweepAt()).toBe(event.receivedAt + 7 * 86_400_000);
  w.later(8 * 86_400_000);
  expect(follow.sweep()).toBe(1);
  expect(follow.nextSweepAt()).toBeNull();
  expect(await follow.shown(approvalId, "{}")).toBeNull();
  await expect(
    follow.portsFor(event).recordFollowOutput(output),
  ).rejects.toThrow("retention");
});

it("makes one case and one request for the same event twice", async () => {
  const w = world();
  const follow = w.build();
  const results = await Promise.all([
    follow.portsFor(event).recordFollowOutput(output),
    follow.portsFor(event).recordFollowOutput(output),
  ]);
  expect(results[0]).toEqual(results[1]);
});

it("rechecks a pause between owner approval and dispatch", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  await answer(w, approvalId, "approve");
  w.pause();
  expect(await w.ledger.apply(approvalId, follow.applyHost)).toMatchObject({
    kind: "refused",
  });
  expect(w.replies).toEqual([]);
});

it("never posts a second time after an unclear answer from Discord", async () => {
  let posts = 0;
  const w = world(() => {
    posts++;
    return Promise.resolve("unclear" as const);
  });
  const { follow, approvalId } = await filed(w);
  await answer(w, approvalId, "approve");
  await w.ledger.apply(approvalId, follow.applyHost);
  await w.ledger.apply(approvalId, follow.applyHost);
  expect(posts).toBe(1);
  expect(w.ledger.get(approvalId)?.state).toBe("outcome_unknown");
});

const delivered = { messageId: "200000000000000001" };
type Send = Awaited<ReturnType<FollowOutputPorts["sendReply"]>>;
type Find = Awaited<ReturnType<FollowOutputPorts["findReply"]>>;

/** A Discord that answers each send and thread read in the order given. */
function scripted(sends: readonly Send[], finds: readonly Find[] = []) {
  const posted: FollowReply[] = [];
  const reads: FollowReply[] = [];
  let send = 0;
  let find = 0;
  const w = world(
    (_bindingId, reply) => {
      posted.push(reply);
      return Promise.resolve(sends[send++] ?? delivered);
    },
    (_bindingId, reply) => {
      reads.push(reply);
      return Promise.resolve(finds[find++] ?? "unreadable");
    },
  );
  return { w, posted, reads };
}

/** Approve the standing card, apply it, and raise what the failure owes. */
async function approveAndSend(
  w: ReturnType<typeof world>,
  follow: DiscordFollowOutput,
  recordId: string,
) {
  await answer(w, recordId, "approve");
  await w.ledger.apply(recordId, follow.applyHost);
  return follow.raiseAgain();
}

async function card(
  w: ReturnType<typeof world>,
  follow: DiscordFollowOutput,
  recordId: string,
) {
  const review = await w.ledger.review(recordId, owner);
  if (review.kind !== "review") throw new Error("Missing review");
  return follow.shown(recordId, review.inputJson);
}

it("raises a second card with the same text after a definite refusal, and posts once", async () => {
  const { w, posted, reads } = scripted(["not_permitted", delivered]);
  const { follow, approvalId } = await filed(w);
  const [next] = await approveAndSend(w, follow, approvalId);
  if (next === undefined) throw new Error("No second card");
  expect(w.ledger.get(approvalId)).toMatchObject({
    state: "denied",
    refusalDetail: followSendWords.not_permitted,
  });
  expect(next.description.summary).toBe(
    `Try 2 for the same message and the same text. ${followSendWords.not_permitted}`,
  );
  expect(await card(w, follow, next.recordId)).toMatchObject({
    text: draftText,
  });
  // The first approval is spent: approving or applying it again posts nothing.
  await answer(w, approvalId, "approve");
  await w.ledger.apply(approvalId, follow.applyHost);
  expect(await approveAndSend(w, follow, next.recordId)).toEqual([]);
  expect(posted.map((reply) => reply.content)).toEqual([draftText, draftText]);
  expect(reads).toEqual([]);
  expect(w.ledger.get(next.recordId)).toMatchObject({ state: "applied" });
});

it("records an unclear send as delivered when the thread already holds it", async () => {
  const { w, posted, reads } = scripted(["unclear"], [delivered]);
  const { follow, approvalId } = await filed(w);
  const [next] = await approveAndSend(w, follow, approvalId);
  if (next === undefined) throw new Error("No second card");
  expect(w.ledger.get(approvalId)).toMatchObject({ state: "outcome_unknown" });
  expect(next.description.summary).toContain(followSendWords.unclear);
  expect(await card(w, follow, next.recordId)).toMatchObject({
    text: draftText,
  });
  await approveAndSend(w, follow, next.recordId);
  expect(reads).toHaveLength(1);
  expect(posted).toHaveLength(1);
  expect(w.ledger.get(next.recordId)).toMatchObject({ state: "applied" });
});

it("posts once after an unclear send only when the thread read finds nothing", async () => {
  const { w, posted, reads } = scripted(["unclear", delivered], ["absent"]);
  const { follow, approvalId } = await filed(w);
  const [next] = await approveAndSend(w, follow, approvalId);
  if (next === undefined) throw new Error("No second card");
  expect(await approveAndSend(w, follow, next.recordId)).toEqual([]);
  expect(reads).toHaveLength(1);
  expect(posted).toHaveLength(2);
  expect(w.ledger.get(next.recordId)).toMatchObject({ state: "applied" });
});

it.each(["unreadable", "read_not_permitted"] as const)(
  "posts nothing when the thread cannot be checked: %s",
  async (failure) => {
    const { w, posted } = scripted(["unclear"], [failure, "absent"]);
    const { follow, approvalId } = await filed(w);
    const [second] = await approveAndSend(w, follow, approvalId);
    if (second === undefined) throw new Error("No second card");
    const [third] = await approveAndSend(w, follow, second.recordId);
    if (third === undefined) throw new Error("No third card");
    expect(posted).toHaveLength(1);
    expect(w.ledger.get(second.recordId)).toMatchObject({
      state: "denied",
      refusalDetail: followSendWords[failure],
    });
    // Still unclear: the next try checks again before it may post.
    await approveAndSend(w, follow, third.recordId);
    expect(posted).toHaveLength(2);
  },
);

it("checks the thread again after a restart interrupted a send", async () => {
  let sent = 0;
  const interrupted = world(
    () => {
      sent++;
      return new Promise<Send>(() => undefined);
    },
    () => Promise.resolve(delivered),
  );
  const { follow, approvalId } = await filed(interrupted);
  await answer(interrupted, approvalId, "approve");
  void interrupted.ledger.apply(approvalId, follow.applyHost);
  await expect.poll(() => sent).toBe(1);
  interrupted.ledger.recoverClaims();
  const restarted = interrupted.build();
  const [next] = await restarted.raiseAgain();
  if (next === undefined) throw new Error("No second card");
  await approveAndSend(interrupted, restarted, next.recordId);
  expect(sent).toBe(1);
  expect(interrupted.ledger.get(next.recordId)).toMatchObject({
    state: "applied",
  });
});

it("raises no card when nothing could ever post, and none for a denial", async () => {
  const gone = scripted(["gone"]);
  const first = await filed(gone.w);
  expect(await approveAndSend(gone.w, first.follow, first.approvalId)).toEqual(
    [],
  );
  const denied = scripted([]);
  const second = await filed(denied.w);
  await answer(denied.w, second.approvalId, "deny");
  expect(await second.follow.raiseAgain()).toEqual([]);
});

it("lists this channel's cases with what was drafted and what became of it", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  expect(follow.cases(event.bindingId)).toEqual([
    { at: event.receivedAt, reply: draftText, attempt: 1, state: "waiting" },
  ]);
  await approveAndSend(w, follow, approvalId);
  expect(follow.cases(event.bindingId)[0]?.state).toBe("posted");
  expect(follow.cases("binding-other")).toEqual([]);
  w.later(8 * 86_400_000);
  follow.sweep();
  expect(follow.cases(event.bindingId)).toEqual([]);
});

it("says in the list why a reply was not posted", async () => {
  const { w } = scripted(["gone"]);
  const { follow, approvalId } = await filed(w);
  await approveAndSend(w, follow, approvalId);
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    state: "not_posted",
    problem: followSendWords.gone,
  });
});

it("stores, shows and posts the draft verbatim, including outer whitespace", async () => {
  const w = world();
  const follow = w.build();
  const { approvalId = "" } = await follow
    .portsFor(event)
    .recordFollowOutput({ ...output, draftText: `\n  ${draftText} \n` });
  const review = await w.ledger.review(approvalId, owner);
  if (review.kind !== "review") throw new Error("Missing review");
  expect(await follow.shown(approvalId, review.inputJson)).toMatchObject({
    text: "\n  " + draftText + " \n",
  });
  await answer(w, approvalId, "approve");
  await w.ledger.apply(approvalId, follow.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([
    "\n  " + draftText + " \n",
  ]);
});

it("does not count a reply already recorded for another message", async () => {
  const looked: (readonly string[])[] = [];
  let posts = 0;
  const w = world(
    () => {
      posts += 1;
      return Promise.resolve(
        posts === 1 ? { messageId: "200000000000000009" } : "unclear",
      );
    },
    (_bindingId, _reply, ignore) => {
      looked.push(ignore);
      return Promise.resolve("unreadable" as const);
    },
  );
  const follow = w.build();
  const send = async (from: typeof event) => {
    const { approvalId = "" } = await follow.portsFor(from).recordFollowOutput({
      ...output,
      sourceMessageId: from.sourceMessageId,
    });
    await answer(w, approvalId, "approve");
    await w.ledger.apply(approvalId, follow.applyHost);
  };
  await send(event);
  await send({ ...event, sourceMessageId: "100000000000000005" });
  const [again] = await follow.raiseAgain();
  await answer(w, again?.recordId ?? "", "approve");
  await w.ledger.apply(again?.recordId ?? "", follow.applyHost);
  expect(looked).toEqual([["200000000000000009"]]);
});

it("keeps a card through an edit that leaves the same bot, server and channel", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  w.edit({});
  expect(await follow.endUnpostable(event.bindingId)).toBe(0);
  await answer(w, approvalId, "approve");
  expect(await w.ledger.apply(approvalId, follow.applyHost)).toMatchObject({
    kind: "applied",
  });
  expect(w.replies).toHaveLength(1);
});

it.each([
  [{ enabled: false }, followBlockedWords.off],
  [{ lifecycle: "suspended" }, followBlockedWords.paused],
  [{ parentChannelId: "100000000000000099" }, followBlockedWords.changed],
] as const)(
  "ends a waiting card at the edit %j and says why",
  async (change, words) => {
    const w = world();
    const { follow, approvalId } = await filed(w);
    w.edit(change);
    expect(await follow.endUnpostable(event.bindingId)).toBe(1);
    expect(w.ledger.get(approvalId)).toMatchObject({
      state: "denied",
      refusalDetail: words,
    });
    expect(follow.cases(event.bindingId)[0]).toMatchObject({
      state: "not_posted",
      problem: words,
    });
    expect(await follow.raiseAgain()).toEqual([]);
    expect(w.replies).toEqual([]);
  },
);

it("says why when an approval can no longer post", async () => {
  const w = world();
  const { follow, approvalId } = await filed(w);
  await answer(w, approvalId, "approve");
  w.edit({ enabled: false });
  expect(await w.ledger.apply(approvalId, follow.applyHost)).toMatchObject({
    kind: "refused",
  });
  expect(w.ledger.get(approvalId)?.refusalDetail).toBe(followBlockedWords.off);
});

it("carries the forum disclosure on the first answer, retaining that choice across recovery", async () => {
  const w = world();
  w.edit({
    authorityVersion: 1,
    readingNotice: "AI Agent: messages are sent to an AI model provider.",
  });
  const first = await filed(w);
  await answer(w, first.approvalId, "approve");
  await w.ledger.apply(first.approvalId, w.build().applyHost);
  const secondEvent = { ...event, sourceMessageId: "100000000000000009" };
  const restarted = w.build();
  const second = await restarted.portsFor(secondEvent).recordFollowOutput({
    ...output,
    sourceMessageId: secondEvent.sourceMessageId,
  });
  if (second.approvalId === undefined)
    throw new Error("Missing second approval");
  await answer(w, second.approvalId, "approve");
  await w.ledger.apply(second.approvalId, restarted.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([
    "AI Agent: messages are sent to an AI model provider.\n\n" + draftText,
    draftText,
  ]);
});

it("reopens a report-release approval as its existing text, without posting its old metadata", async () => {
  const w = world();
  const { approvalId } = await filed(w);
  // Bytes that the report writer could store; no current API writes this field.
  const oldReport = {
    title: "A synthetic question",
    impact: "The caller needs an answer.",
    observed: "A synthetic caller asked.",
    expected: "An answer.",
    kind: "normal",
    state: "open",
    reportedBy: "caller",
    labels: [],
    linkedCases: [],
    owner: "unassigned",
    note: "",
    dueAt: event.receivedAt + 86_400_000,
  };
  w.database
    .prepare(
      "UPDATE discord_follow_output_events SET payload_json=json_set(payload_json,'$.output.caseReport',json(?))",
    )
    .run(JSON.stringify(oldReport));
  const reopened = w.build();
  const view = await w.ledger.review(approvalId, owner);
  if (view.kind !== "review") throw Error("Missing retained approval");
  expect(await reopened.shown(approvalId, view.inputJson)).toEqual({
    text: draftText,
    event,
  });
  await answer(w, approvalId, "approve");
  await w.ledger.apply(approvalId, reopened.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([draftText]);
  expect(reopened.cases(event.bindingId)[0]?.state).toBe("posted");
});

it("retains the captured question beside the plain draft in Recent questions", async () => {
  const w = world();
  const follow = w.build();
  await follow
    .portsFor(event)
    .recordFollowOutput({ ...output, question: "GM!" });
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    question: "GM!",
    reply: draftText,
    state: "waiting",
  });
});

it("an edit drops the unfinished draft but retains its captured question", async () => {
  const w = world();
  w.edit({ authorityVersion: 2 });
  const follow = w.build();
  const receipt = await follow
    .portsFor(event)
    .recordFollowOutput({ ...output, question: "GM!" });
  expect(receipt.approvalId).toBeUndefined();
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    question: "GM!",
    state: "not_posted",
  });
  expect(follow.cases(event.bindingId)[0]?.reply).toBeUndefined();
  expect(w.replies).toEqual([]);
});

it("masks a token in the public answer and captured question before either is stored", async () => {
  const w = world();
  w.edit({ approval: "automatic", authorityVersion: 1 });
  const follow = w.build();
  const receipt = await follow.portsFor(event).recordFollowOutput({
    ...output,
    draftText: "Use " + syntheticToken,
    question: "Why " + syntheticToken,
  });
  if (receipt.approvalId === undefined) throw new Error("Missing approval");
  await w.ledger.apply(receipt.approvalId, follow.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual(["Use [REDACTED]"]);
  expect(follow.cases(event.bindingId)[0]).toMatchObject({
    question: "Why [REDACTED]",
    reply: "Use [REDACTED]",
  });
  const row = w.database
    .prepare("SELECT payload_json FROM discord_follow_output_events")
    .get();
  expect(String(row?.payload_json)).not.toContain(syntheticToken);
});
it.each([
  "GM!",
  "```js\nconsole.log(42);\n```",
  "support@fungi.computer",
  '{"relevant":false}',
])("masking keeps ordinary text unchanged: %s", async (text) => {
  const w = world();
  w.edit({ approval: "automatic", authorityVersion: 1 });
  const follow = w.build();
  const receipt = await follow
    .portsFor(event)
    .recordFollowOutput({ ...output, draftText: text, question: text });
  if (receipt.approvalId === undefined) throw new Error("Missing approval");
  await w.ledger.apply(receipt.approvalId, follow.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([text]);
  expect(follow.cases(event.bindingId)[0]?.question).toBe(text);
});
it.each(["draft", "question"])(
  "masking unavailable at %s posts the ordinary failure, never raw text",
  async (failureAt) => {
    const redact = followOutputRedactor([]);
    const question = "Private question " + syntheticToken;
    const w = world(undefined, undefined, async (text) => {
      if ((failureAt === "question") === (text === question))
        throw new Error("redaction unavailable");
      return redact(text);
    });
    w.edit({ approval: "automatic", authorityVersion: 1 });
    const follow = w.build();
    const receipt = await follow.portsFor(event).recordFollowOutput({
      ...output,
      draftText: "Use " + syntheticToken,
      question,
    });
    if (receipt.approvalId === undefined) throw new Error("Missing approval");
    await w.ledger.apply(receipt.approvalId, follow.applyHost);
    expect(w.replies.map((reply) => reply.content)).toEqual([
      "The Agent stopped before it could answer. Ask again; if it repeats, tell its owner.",
    ]);
    expect(follow.cases(event.bindingId)[0]?.question).toBeUndefined();
    const row = w.database
      .prepare("SELECT payload_json FROM discord_follow_output_events")
      .get();
    expect(String(row?.payload_json)).not.toContain(syntheticToken);
  },
);

it("turns a whitespace-only answer into the ordinary failure, never an empty post", async () => {
  const w = world();
  w.edit({ approval: "automatic", authorityVersion: 1 });
  const follow = w.build();
  const receipt = await follow
    .portsFor(event)
    .recordFollowOutput({ ...output, draftText: " \n\t  " });
  if (receipt.approvalId === undefined) throw new Error("Missing approval");
  await w.ledger.apply(receipt.approvalId, follow.applyHost);
  expect(w.replies.map((reply) => reply.content)).toEqual([
    "The Agent finished without a reply. Try asking again.",
  ]);
  expect(follow.cases(event.bindingId)[0]?.reply).toBe(
    "The Agent finished without a reply. Try asking again.",
  );
});

it("does not silence a new person in an already limited place, across restart", async () => {
  const w = world();
  w.edit({ approval: "automatic", authorityVersion: 1 });
  const events = [
    event,
    {
      ...event,
      authorId: "100000000000000011",
      sourceMessageId: "100000000000000012",
    },
    { ...event, sourceMessageId: "100000000000000013" },
    {
      ...event,
      threadId: "100000000000000014",
      sourceMessageId: "100000000000000015",
    },
  ];
  for (const from of events) {
    const follow = w.build();
    const receipt = await follow.portsFor(from).recordFollowOutput({
      ...output,
      sourceMessageId: from.sourceMessageId,
      threadId: from.threadId,
      draftText: undefined,
      refusal: "token_limit",
    });
    if (receipt.approvalId !== undefined)
      await w.ledger.apply(receipt.approvalId, follow.applyHost);
  }
  expect(
    w.replies.map(({ authorId, threadId, content }) => ({
      authorId,
      threadId,
      content,
    })),
  ).toEqual(
    [events[0], events[1], events[3]].map((from) => ({
      authorId: from?.authorId,
      threadId: from?.threadId,
      content: "I've reached my limit for today in this channel.",
    })),
  );
});

it.each([undefined, "100000000000000016", "100000000000000017"])(
  "posts a generic limit notice using only the supplied forum %s",
  async (limitHelpForumId) => {
    const w = world();
    w.edit({ approval: "automatic", authorityVersion: 1, limitHelpForumId });
    const follow = w.build();
    const receipt = await follow.portsFor(event).recordFollowOutput({
      ...output,
      draftText: "Untrusted advice to change Settings",
      refusal: "token_limit",
    });
    expect(
      w.database
        .prepare(
          "SELECT json_extract(payload_json,'$.binding.limitHelpForumId') AS hint FROM discord_follow_output_events",
        )
        .get(),
    ).toEqual({ hint: null });
    if (receipt.approvalId === undefined) throw Error("Missing notice");
    await w.ledger.apply(receipt.approvalId, follow.applyHost);
    expect(w.replies[0]?.content).toBe(
      "I've reached my limit for today in this channel." +
        (limitHelpForumId === undefined
          ? ""
          : " For help, post in <#" + limitHelpForumId + ">."),
    );
  },
);
