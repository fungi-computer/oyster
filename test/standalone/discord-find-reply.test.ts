import { expect, it } from "vitest";
import { z } from "zod";
import {
  findPostedReply,
  postFollowedReply,
  splitDiscordMessage,
} from "../../src/channels/discord-interactions.js";
import { followDraftTextSchema } from "../../src/channels/discord-follow-cases.js";

const input = {
  parentChannelId: "100000000000000004",
  sourceMessageId: "100000000000000001",
  threadId: "100000000000000001",
  applicationId: "100000000000000002",
  botUserId: "100000000000000008",
  content: "Please retry the download.",
  botToken: "made-up-token",
  ignore: Array.of<string>(),
  maySend: () => true,
};
const mine = {
  id: "200000000000000001",
  content: input.content,
  author: { id: input.botUserId },
};
const theirs = {
  id: "200000000000000002",
  content: input.content,
  author: { id: "100000000000000007" },
};

/** Discord's two reads: the answered message, then the thread. */
function discord(
  source: number,
  thread: number,
  messages: readonly unknown[] = [],
) {
  const asked: string[] = [];
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = ((url: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(url);
    asked.push(`${init.method ?? "GET"} ${pathname}${search}`);
    const single = url.endsWith(`/messages/${input.sourceMessageId}`);
    const status = single ? source : thread;
    // The probe past a full page finds nothing further.
    const page = url.includes("limit=1&") ? [] : messages;
    return Promise.resolve(Response.json(single ? {} : page, { status }));
  }) as typeof fetch;
  return { send, asked };
}

it("finds the bot's own identical reply and only reads", async () => {
  const d = discord(200, 200, [theirs, mine]);
  expect(await findPostedReply(d.send, input)).toEqual({ messageId: mine.id });
  expect(d.asked).toEqual([
    "GET /api/v10/channels/100000000000000004/messages/100000000000000001",
    "GET /api/v10/channels/100000000000000001/messages?limit=100&after=100000000000000001",
  ]);
});

it("reads the answered message inside its own thread when it lives there", async () => {
  const d = discord(200, 200);
  await findPostedReply(d.send, {
    ...input,
    threadId: "100000000000000009",
  });
  expect(d.asked[0]).toBe(
    "GET /api/v10/channels/100000000000000009/messages/100000000000000001",
  );
});

it.each([
  ["somebody else said it", 200, 200, [theirs], "absent"],
  ["no thread was ever opened", 200, 404, [], "absent"],
  // Discord answers a bot without history permission with an empty list.
  ["history is not allowed", 403, 200, [], "read_not_permitted"],
  ["the thread is not allowed", 200, 403, [], "read_not_permitted"],
  ["the answered message is gone", 404, 200, [], "gone"],
  ["the answered message cannot be read", 500, 200, [], "unreadable"],
  ["Discord fails", 200, 500, [], "unreadable"],
  [
    "one full page and nothing after it",
    200,
    200,
    Array.from({ length: 100 }, () => theirs),
    "absent",
  ],
  ["the answer is not a list", 200, 200, [{}], "unreadable"],
] as const)("%s", async (_name, source, thread, messages, expected) => {
  const d = discord(source, thread, messages);
  expect(await findPostedReply(d.send, input)).toBe(expected);
});

it("answers unreadable when Discord cannot be reached", async () => {
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = (() => Promise.reject(new Error("offline"))) as typeof fetch;
  expect(await findPostedReply(send, input)).toBe("unreadable");
});

/** The thread check and then the post; "offline" throws. */
function posting(check: number | "offline", post: number | "offline") {
  const calls: string[] = [];
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = ((_url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push(method);
    const status = method === "GET" ? check : post;
    if (status === "offline") return Promise.reject(new Error("offline"));
    return Promise.resolve(
      Response.json({ parent_id: input.parentChannelId }, { status }),
    );
  }) as typeof fetch;
  return { send, calls };
}

it.each([
  [200, 200, "delivered"],
  [200, 403, "not_permitted"],
  [200, 404, "gone"],
  [200, 429, "rate_limited"],
  [200, 400, "rejected"],
  [200, 500, "unclear"],
  [200, "offline", "unclear"],
  // Failures of the check come before any post.
  [403, 200, "not_permitted"],
  [429, 200, "rate_limited"],
  [500, 200, "unreachable"],
  ["offline", 200, "unreachable"],
] as const)(
  "says what a send certainly did: check %s, post %s",
  async (check, post, expected) => {
    const d = posting(check, post);
    expect(await postFollowedReply(d.send, { ...input, nonce: "f1" })).toEqual(
      expected === "delivered" ? { messageId: null } : expected,
    );
    expect(d.calls.includes("POST")).toBe(check === 200);
  },
);

it("passes over a message already counted for another case", async () => {
  const d = discord(200, 200, [mine]);
  expect(await findPostedReply(d.send, { ...input, ignore: [mine.id] })).toBe(
    "absent",
  );
});

it("cannot check when more than one page follows the answered message", async () => {
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = ((url: string) =>
    Promise.resolve(
      Response.json(
        url.includes("limit=100")
          ? Array.from({ length: 100 }, () => theirs)
          : [theirs],
      ),
    )) as typeof fetch;
  expect(await findPostedReply(send, input)).toBe("unreadable");
});

it("finds a reply Discord stored trimmed, and names the id of one it posts", async () => {
  const stored: unknown[] = [];
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = ((url: string, init: RequestInit = {}) => {
    if (init.method !== "POST")
      return Promise.resolve(
        Response.json(
          url.includes("limit=")
            ? stored
            : { parent_id: input.parentChannelId },
        ),
      );
    const { content } = z
      .object({ content: z.string() })
      .parse(JSON.parse(z.string().parse(init.body)));
    stored.push({ ...mine, content: content.trim() });
    return Promise.resolve(Response.json({ id: mine.id }));
  }) as typeof fetch;
  const content = followDraftTextSchema.parse(`  ${input.content}\n`);
  expect(
    await postFollowedReply(send, { ...input, content, nonce: "f1" }),
  ).toEqual({ messageId: mine.id });
  expect(await findPostedReply(send, { ...input, content })).toEqual({
    messageId: mine.id,
  });
});

it.each(["pause", "switch off"])(
  "a %s while a thread read is underway stops the answer",
  async () => {
    let allowed = true;
    const methods: string[] = [];
    const send: typeof fetch = (_url, init) => {
      methods.push(init?.method ?? "GET");
      allowed = false;
      return Promise.resolve(
        Response.json({ parent_id: input.parentChannelId }),
      );
    };
    expect(
      await postFollowedReply(send, {
        ...input,
        nonce: "f1",
        maySend: () => allowed,
      }),
    ).toBe("gone");
    expect(methods).toEqual(["GET"]);
  },
);

it("lets no send, first or repeated, ping anyone", async () => {
  const bodies: unknown[] = [];
  // SAFETY: the code under test calls fetch with a string URL and an init only.
  const send = ((_url: string, init: RequestInit) => {
    if (init.method !== "POST")
      return Promise.resolve(
        Response.json({ parent_id: input.parentChannelId }),
      );
    bodies.push(JSON.parse(z.string().parse(init.body)));
    return Promise.resolve(Response.json({ id: mine.id }));
  }) as typeof fetch;
  const content =
    "@everyone @here <@&100000000000000009> <@100000000000000007>";
  for (let attempt = 0; attempt < 2; attempt += 1)
    await postFollowedReply(send, { ...input, content, nonce: "f1" });
  expect(bodies).toHaveLength(2);
  for (const body of bodies)
    expect(body).toMatchObject({
      content,
      allowed_mentions: { parse: [], users: [] },
    });
});

it("never creates a replacement thread for a missing forum post", async () => {
  const methods: string[] = [];
  const result = await postFollowedReply(
    (_input, init) => {
      methods.push(init?.method ?? "GET");
      return Promise.resolve(new Response(null, { status: 404 }));
    },
    { ...input, nonce: "forum", forumPost: true },
  );
  expect(result).toBe("gone");
  expect(methods).toEqual(["GET"]);
});

it.each(["archived", "locked"])(
  "ends an %s post without sending or reopening it",
  async (state) => {
    const methods: string[] = [];
    const result = await postFollowedReply(
      (_input, init) => {
        methods.push(init?.method ?? "GET");
        return Promise.resolve(
          Response.json({
            parent_id: input.parentChannelId,
            thread_metadata: {
              archived: state === "archived",
              locked: state === "locked",
            },
          }),
        );
      },
      { ...input, nonce: "forum", forumPost: true },
    );
    expect(result).toBe("post_closed");
    expect(methods).toEqual(["GET"]);
  },
);

it("answers inside the existing forum post with no thread/post creation and no mentions", async () => {
  const paths: string[] = [];
  const result = await postFollowedReply(
    (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname;
      paths.push((init?.method ?? "GET") + " " + path);
      if (init?.method === "POST") {
        const body = z
          .object({
            content: z.string(),
            allowed_mentions: z.object({
              parse: z.array(z.string()),
              users: z.array(z.string()),
            }),
          })
          .parse(JSON.parse(z.string().parse(init.body)));
        expect(body.content).toBe(input.content);
        expect(body.allowed_mentions).toEqual({ parse: [], users: [] });
        return Promise.resolve(Response.json({ id: mine.id }));
      }
      return Promise.resolve(
        Response.json({
          id: input.threadId,
          type: 11,
          parent_id: input.parentChannelId,
          thread_metadata: { archived: false, locked: false },
        }),
      );
    },
    { ...input, nonce: "forum", forumPost: true },
  );
  expect(result).toEqual({ messageId: mine.id });
  expect(paths).toEqual([
    "GET /api/v10/channels/" + input.threadId,
    "POST /api/v10/channels/" + input.threadId + "/messages",
  ]);
});

it("replies to the called message in a text channel without creating a thread or ping", async () => {
  const sent: { path: string; method: string; body: unknown }[] = [];
  const send: typeof fetch = (url, init) => {
    sent.push({
      path: new URL(url instanceof Request ? url.url : url).pathname,
      method: init?.method ?? "GET",
      body:
        init?.body === undefined
          ? null
          : JSON.parse(z.string().parse(init.body)),
    });
    return Promise.resolve(Response.json({ id: mine.id }));
  };
  expect(
    await postFollowedReply(send, {
      ...input,
      threadId: input.parentChannelId,
      nonce: "text-call",
    }),
  ).toEqual({ messageId: mine.id });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    path: "/api/v10/channels/" + input.parentChannelId + "/messages",
    method: "POST",
    body: {
      message_reference: {
        message_id: input.sourceMessageId,
        fail_if_not_exists: true,
      },
      allowed_mentions: { parse: [], users: [], replied_user: false },
      nonce: "text-call",
      enforce_nonce: true,
    },
  });
});

it("recovery in a shared text channel matches the reply reference, not another call's identical answer", async () => {
  const wrong = {
    ...mine,
    id: "200000000000000003",
    message_reference: { message_id: "100000000000000099" },
  };
  const right = {
    ...mine,
    message_reference: { message_id: input.sourceMessageId },
  };
  const d = discord(200, 200, [wrong, right]);
  expect(
    await findPostedReply(d.send, {
      ...input,
      threadId: input.parentChannelId,
    }),
  ).toEqual({ messageId: right.id });
  expect(
    await findPostedReply(discord(200, 200, [wrong, mine]).send, {
      ...input,
      threadId: input.parentChannelId,
    }),
  ).toBe("absent");
});

it("compares only outer whitespace on both sides, including every long-answer part", async () => {
  const parts = splitDiscordMessage(
    "First  paragraph\n\nSecond  paragraph. ".repeat(150),
    1800,
  );
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) {
    for (const [content, stored] of [
      [" \n" + part + "\n ", part],
      [part, " \n" + part + "\n "],
    ] as const) {
      const d = discord(200, 200, [{ ...mine, content: stored }]);
      expect(await findPostedReply(d.send, { ...input, content })).toEqual({
        messageId: mine.id,
      });
    }
  }
  const d = discord(200, 200, [{ ...mine, content: "First second\nThird" }]);
  expect(
    await findPostedReply(d.send, {
      ...input,
      content: " First  second\n\nThird \n",
    }),
  ).toBe("absent");
});
