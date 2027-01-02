import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import type { BirdDogMail } from "@fungi.computer/bird-dog";
import type {
  PostDeliveryResult,
  PostEnvelope,
} from "@fungi.computer/carrier/post";
import * as Schema from "effect/Schema";
import {
  createMachineLinkPostChannel,
  machineDirectorySchema,
  machineLinkPostFrame,
  machineWorkRefusalReceipt,
  type MachineAgentMode,
  type MachineWorkFrom,
} from "@fungi.computer/seam/machine-link-protocol";
import {
  MachineLinkRefused,
  type MachineLinkAuthority,
} from "../../src/machine-link/authority.js";
import {
  createMachineLink,
  type MachineLinkState,
} from "../../src/machine-link/workers.js";

const target = { teamId: "team", deviceId: "sender-device" };
const relay = { teamId: "team", deviceId: "relay-device" };
const original: PostEnvelope = {
  key: "original-key",
  kind: "agentMail",
  address: { scopeId: "team", agentId: "recipient" },
  event: {
    key: "original-key",
    from: { kind: "agent", agentId: "sender", sessionId: "sender-session" },
    to: {
      kind: "agent",
      agentId: "recipient",
      sessionId: "recipient-session",
    },
    replyTo: [],
    content: "work",
    createdAt: 1,
  },
};
const reply: PostEnvelope = {
  key: "original-key:reply:0",
  kind: "agentMail",
  address: { scopeId: "team", agentId: "sender" },
  event: {
    key: "original-key:reply:0",
    from: { kind: "system", systemId: "hub" },
    to: { kind: "agent", agentId: "sender", sessionId: "sender-session" },
    replyTo: [],
    content: "undeliverable",
    createdAt: 2,
    reply: { outcome: "undeliverable", reason: "recipient_offline" },
  },
};

function installAutoResponsePair(): void {
  Object.defineProperty(globalThis, "WebSocketRequestResponsePair", {
    configurable: true,
    value: class {
      constructor(
        readonly request: string,
        readonly response: string,
      ) {}
    },
  });
}

function link(
  overrides: Partial<Omit<MachineLinkAuthority, "deliverControlFact">> = {},
  /** A live device socket, over a link that already knows its device. */
  sockets: WebSocket[] = [],
) {
  const pinned = sockets.length > 0;
  const saved = new Map<string, Schema.Json>();
  const reports: unknown[] = [];
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  // This route proof exercises staged-disposition authority and duplicate
  // refusal with an empty Durable Object key-value store.
  // SAFETY: the link reads and saves single keys only.
  const keyed = {
    get: (key: string) => Promise.resolve(saved.get(key)),
    put: (key: string, value: Schema.Json) => {
      saved.set(key, value);
      return Promise.resolve();
    },
  } as Pick<MachineLinkState["storage"], "get" | "put">;
  if (pinned) saved.set("machine-link:identity", target);
  const storage: MachineLinkState["storage"] = {
    ...owner,
    ...keyed,
    setAlarm: () => Promise.resolve(),
  };
  const authority: Omit<MachineLinkAuthority, "deliverControlFact"> = {
    membersCurrent: () => Promise.resolve(true),
    channelLetterAdmitted: () => Promise.resolve(true),
    admitDevice: (identity) =>
      Promise.resolve({
        ...identity,
        live: true,
        memberId: "member",
        publicKey: "device-key",
        fenceEpoch: 1,
      }),
    currentFence: (identity) =>
      Promise.resolve(
        identity.teamId === "team" &&
          ["relay-device", "forged-device"].includes(identity.deviceId)
          ? { ...identity, live: true, fenceEpoch: 1 }
          : null,
      ),
    directory: () => Promise.resolve([]),
    agentHome: (_identity, agentId) =>
      Promise.resolve(
        agentId === "sender"
          ? { kind: "machine", deviceId: target.deviceId }
          : null,
      ),
    resolveTarget: () => {
      throw new Error("relay disposition does not resolve ordinary targets");
    },
    deliverHome: () => Promise.resolve("accepted"),
    deliverUndeliverable: () => Promise.resolve("accepted"),
    verifyRelayDisposition: (identity, held, undeliverable) =>
      Promise.resolve(
        identity.teamId === relay.teamId &&
          identity.deviceId === relay.deviceId &&
          held.key === original.key &&
          undeliverable.key === reply.key,
      ),
    canErase: () => Promise.resolve(true),
    ...overrides,
  };
  const machineLink = createMachineLink(
    {
      storage,
      getWebSockets: () => sockets,
      acceptWebSocket: () => undefined,
      setWebSocketAutoResponse: () => undefined,
      waitUntil: () => undefined,
    },
    {
      authority,
      addressed: (identity) =>
        identity.teamId === target.teamId &&
        identity.deviceId === target.deviceId,
      erasure: {
        erased: () => Promise.resolve(false),
        erase: () => Promise.resolve(undefined),
        read: () => Promise.resolve(undefined),
      },
      report: (operation, cause) => reports.push({ operation, cause }),
    },
  );
  return { database, machineLink, reports };
}

const decodeReceipt = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Json })),
);

/** The device's live socket, with every answer the link sent on it. */
function liveSocket(send?: (frame: string) => void, unattached = false) {
  const answers: Schema.Json[] = [];
  const closed: (number | undefined)[] = [];
  let readyState: number = WebSocket.OPEN;
  const attachment = { deviceId: target.deviceId, fenceEpoch: 1 };
  const fake: Pick<
    WebSocket,
    "readyState" | "deserializeAttachment" | "send" | "close"
  > = {
    get readyState() {
      return readyState;
    },
    deserializeAttachment: () => (unattached ? undefined : attachment),
    send: (frame) => {
      if (send === undefined) answers.push(decodeReceipt(frame).result);
      else send(Schema.decodeUnknownSync(Schema.String)(frame));
    },
    close: (code = 1000) => {
      if (
        !Number.isInteger(code) ||
        (code !== 1000 && (code < 3000 || code > 4999))
      )
        throw new DOMException(
          "WebSocket close code is not permitted",
          "InvalidAccessError",
        );
      closed.push(code);
      readyState = WebSocket.CLOSING;
    },
  };
  // SAFETY: the link reads only these members of a live device socket.
  return { socket: fake as WebSocket, answers, closed };
}

await test("device mail from a removed or replaced sender gets a final refusal on its live link", async () => {
  installAutoResponsePair();
  for (const removed of [true, false]) {
    const peer = liveSocket();
    const fixture = link(
      {
        directory: () =>
          Promise.resolve([{ agentId: "recipient", name: "Recipient" }]),
        resolveTarget: (identity, caller, agentId) => {
          if (removed)
            return Promise.reject(new MachineLinkRefused("actor_not_allowed"));
          return Promise.resolve({
            teamId: identity.teamId,
            callerAgentId: caller.agentId,
            targetAgentId: agentId,
            actorAgentId: caller.agentId,
            callerHome: { kind: "hosted" },
            targetHome: { kind: "hosted" },
          });
        },
      },
      [peer.socket],
    );
    try {
      await fixture.machineLink.webSocketMessage(
        peer.socket,
        machineLinkPostFrame(original),
      );
      assert.deepEqual(peer.answers, [
        {
          status: "refused",
          receipt: machineWorkRefusalReceipt("removed"),
        },
      ]);
      assert.deepEqual(peer.closed, [], "one refusal does not close the link");
      assert.equal(fixture.reports.length, 1);
      assert.deepEqual(fixture.reports[0], {
        operation: "machine-link.mail-refused",
        cause: new MachineLinkRefused("actor_not_allowed"),
      });
    } finally {
      fixture.database.close();
    }
  }
});

await test("opening a link retires its old unpinned socket before any directory or message", () => {
  const old = liveSocket(undefined, true);
  const good = liveSocket();
  const fixture = link({}, [old.socket, good.socket]);
  try {
    assert.deepEqual(old.closed, [4000]);
    assert.deepEqual(good.closed, []);
  } finally {
    fixture.database.close();
  }
});

await test("a queued cold-wake message cannot reparse the old socket after recovery closed it", async () => {
  installAutoResponsePair();
  const old = liveSocket(undefined, true);
  const fixture = link(
    {
      admitDevice: () => {
        throw new Error("An unpinned socket cannot authorize a message");
      },
    },
    [old.socket],
  );
  try {
    await fixture.machineLink.webSocketMessage(old.socket, "{}");
    assert.deepEqual(old.closed, [4000]);
    assert.deepEqual(fixture.reports, []);
  } finally {
    fixture.database.close();
  }
});

await test("link error and peer-close handlers use only celld's legal application close codes", () => {
  const peer = liveSocket();
  const fixture = link({}, [peer.socket]);
  try {
    fixture.machineLink.webSocketError(peer.socket);
    for (const code of [1000, 4001, 1011, 1006, 1005, 1003])
      fixture.machineLink.webSocketClose(peer.socket, code, "peer closed");
    assert.deepEqual(peer.closed, [4000, 1000, 4001, 1000, 1000, 1000, 1000]);
  } finally {
    fixture.database.close();
  }
});

/** Work for an Agent on the target machine, with what its sender's host stated. */
function workFor(meta: NonNullable<BirdDogMail["meta"]>): PostEnvelope {
  const from = {
    kind: "agent",
    agentId: "hosted",
    sessionId: "hosted-session",
  } as const;
  return {
    key: "work",
    kind: "agentMail",
    address: { scopeId: "team", agentId: "local" },
    event: {
      key: "work",
      from,
      to: { kind: "agent", agentId: "local", sessionId: "local-session" },
      replyTo: [from],
      content: "work",
      createdAt: 1,
      meta,
    },
  };
}

function queuedDelivery(
  overrides: Partial<Omit<MachineLinkAuthority, "deliverControlFact">> = {},
  receiveMail: () => PostDeliveryResult = () => "accepted",
) {
  installAutoResponsePair();
  const sockets: WebSocket[] = [];
  const received: PostEnvelope[] = [];
  const notices: PostEnvelope[] = [];
  const { database, machineLink } = link(
    {
      resolveTarget: (identity, caller, agentId) => {
        return Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome:
            caller.kind === "device"
              ? { kind: "machine", deviceId: caller.deviceId }
              : { kind: "hosted" },
          targetHome: {
            kind: "machine",
            deviceId: target.deviceId,
            workFrom: { kind: "team" },
            approvedMode: "read-only",
          },
        });
      },
      deliverUndeliverable: (_identity, _original, notice) => {
        notices.push(notice);
        return Promise.resolve("accepted");
      },
      ...overrides,
    },
    sockets,
  );
  const { socket } = liveSocket((frame) => {
    void channel.receive(frame);
  });
  const channel = createMachineLinkPostChannel({
    limits: {
      maxInFlight: 32,
      maxFrameBytes: 512 * 1024,
      acknowledgmentMs: 10_000,
    },
    send: (frame) => machineLink.webSocketMessage(socket, frame),
    receive: (envelope) => {
      if (envelope.kind === "agentMail") {
        received.push(envelope);
        return Promise.resolve(receiveMail());
      }
      return Promise.resolve("accepted");
    },
  });
  return {
    database,
    machineLink,
    received,
    notices,
    channel,
    connect: () => {
      sockets.push(socket);
    },
    close: () => {
      channel.close();
      database.close();
    },
    send: (
      caller:
        | { kind: "hosted"; agentId: string }
        | { kind: "device"; deviceId: string; agentId: string } = {
        kind: "hosted",
        agentId: "hosted",
      },
    ) =>
      machineLink.deliver(
        target,
        caller,
        "local",
        workFor({ workOrigin: null, workMembers: ["member"] }),
      ),
  };
}

await test("held work refused after its Agent is archived notifies its sender exactly once", async () => {
  let archived = false;
  const fixture = queuedDelivery({}, () =>
    archived
      ? { status: "refused", receipt: machineWorkRefusalReceipt("removed") }
      : "accepted",
  );
  try {
    assert.deepEqual(await fixture.send(), {
      status: "accepted",
      receipt: {
        status: "held",
        reason: "recipient_offline",
        message: "waiting: recipient offline",
      },
    });
    archived = true;
    fixture.connect();
    await fixture.machineLink.alarm();
    await fixture.machineLink.alarm();
    assert.equal(fixture.received.length, 1);
    assert.deepEqual(
      fixture.notices.map(({ key }) => key),
      ["work:reply:0"],
    );
    assert.match(
      JSON.stringify(fixture.notices[0]?.event),
      /could not confirm current permission/u,
    );
    await fixture.send();
    await fixture.machineLink.alarm();
    assert.equal(fixture.notices.length, 1);
  } finally {
    fixture.close();
  }
});

await test("a refusal its sender hears directly makes no second notice", async () => {
  const fixture = queuedDelivery({}, () => ({
    status: "refused",
    receipt: machineWorkRefusalReceipt("removed"),
  }));
  const refused = { status: "refused", receipt: { refused: "removed" } };
  try {
    fixture.connect();
    // An alarm may drain and look for notices while this send still waits.
    const [answer] = await Promise.all([
      fixture.send(),
      fixture.machineLink.alarm(),
    ]);
    assert.deepEqual(answer, refused);
    await fixture.machineLink.alarm();
    assert.deepEqual(await fixture.send(), refused);
    await fixture.machineLink.alarm();
    assert.equal(fixture.received.length, 1);
    assert.deepEqual(fixture.notices, []);
  } finally {
    fixture.close();
  }
});

await test("held work is refused and its sender notified when sender authority is lost before release", async () => {
  let allowed = true;
  const fixture = queuedDelivery({
    resolveTarget: (identity, caller, agentId) => {
      if (!allowed)
        return Promise.reject(new MachineLinkRefused("actor_not_allowed"));
      return Promise.resolve({
        teamId: identity.teamId,
        callerAgentId: caller.agentId,
        targetAgentId: agentId,
        actorAgentId: caller.agentId,
        callerHome: { kind: "hosted" },
        targetHome: {
          kind: "machine",
          deviceId: target.deviceId,
          workFrom: { kind: "team" },
        },
      });
    },
  });
  try {
    await fixture.send();
    allowed = false;
    fixture.connect();
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(
      fixture.notices.length,
      1,
      "the held sender gets a terminal notice",
    );
    assert.match(JSON.stringify(fixture.notices[0]?.event), /refused/iu);
  } finally {
    fixture.close();
  }
});

await test("mail held by an older release without sender authority fails closed", async () => {
  const fixture = queuedDelivery();
  try {
    await fixture.send();
    fixture.database.exec("DELETE FROM hub_machine_mail_authority");
    fixture.connect();
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(fixture.notices.length, 1);
    assert.match(
      JSON.stringify(fixture.notices[0]?.event),
      /cannot tell which member/u,
    );
  } finally {
    fixture.close();
  }
});

await test("held work rechecks every member and retains custody across a membership outage", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let membership: "live" | "gone" | "unavailable" = "live";
  const fixture = queuedDelivery({
    membersCurrent: (_identity, members) => {
      assert.deepEqual(members, ["member"]);
      if (membership === "unavailable")
        return Promise.reject(new Error("membership unavailable"));
      return Promise.resolve(membership === "live");
    },
  });
  try {
    await fixture.send();
    membership = "unavailable";
    fixture.connect();
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(fixture.notices.length, 0);
    assert.deepEqual(
      (await fixture.machineLink.deadLetters(target)).letters,
      [],
    );
    membership = "gone";
    t.mock.timers.tick(60_000);
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(fixture.notices.length, 1);
    assert.match(JSON.stringify(fixture.notices[0]?.event), /refused/iu);
  } finally {
    fixture.close();
  }
});

await test("waiting work observes setting and mode changes, not its admission's old setting", async () => {
  for (const change of ["setting", "mode"] as const) {
    let changed = false;
    const fixture = queuedDelivery({
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "hosted" },
          targetHome: {
            kind: "machine",
            deviceId: target.deviceId,
            workFrom:
              changed && change === "setting"
                ? { kind: "member", memberId: "someone-else" }
                : { kind: "team" },
            approvedMode: "read-only",
          },
        }),
    });
    try {
      await fixture.send();
      changed = true;
      fixture.connect();
      if (change === "mode")
        await fixture.channel.deliver({
          key: "mode-change",
          kind: "machineModes",
          address: target,
          event: { agents: [{ agentId: "local", mode: "full-access" }] },
        });
      await fixture.machineLink.alarm();
      assert.deepEqual(fixture.received, [], change);
      assert.equal(fixture.notices.length, 1, change);
      assert.match(
        JSON.stringify(fixture.notices[0]?.event),
        change === "mode" ? /wider permission mode/u : /personal computer/u,
      );
    } finally {
      fixture.close();
    }
  }
});

await test("a removed sending device cannot release mail it queued while live", async () => {
  let live = true;
  const fixture = queuedDelivery({
    admitDevice: (identity) =>
      Promise.resolve(
        live || identity.deviceId === target.deviceId
          ? {
              ...identity,
              live: true,
              memberId: "member",
              publicKey: "key",
              fenceEpoch: 1,
            }
          : { live: false },
      ),
  });
  try {
    await fixture.send({
      kind: "device",
      deviceId: "source-device",
      agentId: "hosted",
    });
    live = false;
    fixture.connect();
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(fixture.notices.length, 1);
  } finally {
    fixture.close();
  }
});

await test("sender removal during directory publication wins before the native write", async () => {
  let live = true;
  const fixture = queuedDelivery({
    directory: () => {
      live = false;
      return Promise.resolve([]);
    },
    resolveTarget: (identity, caller, agentId) => {
      if (!live)
        return Promise.reject(new MachineLinkRefused("actor_not_allowed"));
      return Promise.resolve({
        teamId: identity.teamId,
        callerAgentId: caller.agentId,
        targetAgentId: agentId,
        actorAgentId: caller.agentId,
        callerHome: { kind: "hosted" },
        targetHome: {
          kind: "machine",
          deviceId: target.deviceId,
          workFrom: { kind: "team" },
        },
      });
    },
  });
  try {
    await fixture.send();
    fixture.connect();
    await fixture.machineLink.alarm();
    assert.deepEqual(fixture.received, []);
    assert.equal(fixture.notices.length, 1);
  } finally {
    fixture.close();
  }
});

await test("the Hub's link refuses before it holds or relays, by the setting it reads now", async () => {
  installAutoResponsePair();
  const personal = { kind: "member", memberId: "member" } as const;
  let workFrom: MachineWorkFrom | undefined = personal;
  const { database, machineLink } = link({
    resolveTarget: (identity, caller, agentId) =>
      Promise.resolve({
        teamId: identity.teamId,
        callerAgentId: caller.agentId,
        targetAgentId: agentId,
        actorAgentId: caller.agentId,
        callerHome: { kind: "hosted" },
        targetHome: {
          kind: "machine",
          deviceId: target.deviceId,
          ...(workFrom && { workFrom }),
        },
      }),
  });
  const send = (meta: NonNullable<BirdDogMail["meta"]>) =>
    machineLink.deliver(
      target,
      { kind: "hosted", agentId: "hosted" },
      "local",
      workFor(meta),
    );
  const refused = (reason: string) => ({
    status: "refused",
    receipt: { refused: reason },
  });
  const bob = { workOrigin: null, workMembers: ["bob"] };
  const outside = {
    workOrigin: {
      kind: "outside",
      sources: [{ sessionId: "s", bindingId: "b", provider: "web" }],
    },
    workMembers: ["member"],
  };
  try {
    assert.deepEqual(await send(bob), refused("another_member"));
    for (const [meta, reason] of [
      [{}, "unknown"],
      [bob, "another_member"],
      [outside, "outside"],
    ] as const) {
      const work = workFor(meta);
      const key = "earlier-work:report:x:reply:0";
      assert.deepEqual(
        await machineLink.deliver(
          target,
          { kind: "hosted", agentId: "hosted" },
          "local",
          {
            ...work,
            key,
            event: {
              ...Object(work.event),
              key,
              replyTo: [],
              reply: { outcome: "completed", commandId: "x:reply" },
            },
          },
        ),
        refused(reason),
      );
    }
    assert.deepEqual(await send(outside), refused("outside"));
    assert.deepEqual(await send({}), refused("unknown"));
    workFrom = undefined;
    assert.deepEqual(
      await send({ workOrigin: null, workMembers: ["member"] }),
      refused("unknown"),
    );
    workFrom = { kind: "team" };
    assert.deepEqual(await send(outside), refused("outside"));
    // Only now is anything held for the machine, which is off.
    assert.deepEqual(await send(bob), {
      status: "accepted",
      receipt: {
        status: "held",
        reason: "recipient_offline",
        message: "waiting: recipient offline",
      },
    });
  } finally {
    database.close();
  }
});

await test("a machine cannot name another member as the one who asked", async () => {
  installAutoResponsePair();
  const passedOn: PostEnvelope[] = [];
  const { socket } = liveSocket();
  const { database, machineLink } = link(
    {
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "machine", deviceId: target.deviceId },
          targetHome: { kind: "hosted" },
        }),
      deliverHome: (_identity, _caller, _target, envelope) => {
        passedOn.push(envelope);
        return Promise.resolve("accepted");
      },
    },
    [socket],
  );
  try {
    for (const claimed of ["member", "bob"])
      await machineLink.webSocketMessage(
        socket,
        JSON.stringify({
          type: "post",
          envelope: workFor({ workOrigin: null, workMembers: [claimed] }),
        }),
      );
    assert.deepEqual(
      passedOn.map(({ event }) => event),
      [["member"], null].map(
        (workMembers) => workFor({ workOrigin: null, workMembers }).event,
      ),
    );
  } finally {
    database.close();
  }
});

await test("the Hub's door refuses a key its own notices would not fit after", async () => {
  installAutoResponsePair();
  const passedOn: string[] = [];
  const { socket, answers } = liveSocket();
  const { database, machineLink } = link(
    {
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "machine", deviceId: target.deviceId },
          targetHome: { kind: "hosted" },
        }),
      deliverHome: (_identity, _caller, _target, envelope) => {
        passedOn.push(envelope.key);
        return Promise.resolve("accepted");
      },
    },
    [socket],
  );
  const from = {
    kind: "agent",
    agentId: "hosted",
    sessionId: "hosted-session",
  } as const;
  const send = (length: number, replyTo: readonly (typeof from)[]) => {
    const key = "k".repeat(length);
    return machineLink.webSocketMessage(
      socket,
      JSON.stringify({
        type: "post",
        envelope: {
          key,
          kind: "agentMail",
          address: { scopeId: "team", agentId: "local" },
          event: {
            key,
            from,
            to: { kind: "agent", agentId: "local" },
            replyTo,
            content: "work",
            createdAt: 1,
          },
        },
      }),
    );
  };
  try {
    await send(178, [from]);
    await send(179, [from]);
    // No sender asks for replies here, yet a refusal is still named after it.
    await send(250, []);
    const refused = {
      status: "refused",
      receipt: { refused: "unacceptable" },
    };
    assert.deepEqual(answers, ["accepted", refused, refused]);
    assert.deepEqual(passedOn, ["k".repeat(178)]);
  } finally {
    database.close();
  }
});

await test("work for an Agent the Team removed is refused by name, on a link that stays", async () => {
  installAutoResponsePair();
  const { socket, answers, closed } = liveSocket();
  let listed = [{ agentId: "local", name: "Local" }];
  const { database, machineLink } = link(
    {
      directory: () => Promise.resolve(listed),
      // The Hub reports a refusal and an outage with the same words.
      resolveTarget: () => Promise.reject(new Error("unavailable")),
    },
    [socket],
  );
  const send = () =>
    machineLink.webSocketMessage(
      socket,
      JSON.stringify({
        type: "post",
        envelope: workFor({ workOrigin: null, workMembers: ["member"] }),
      }),
    );
  try {
    await send();
    assert.deepEqual(answers, [], "a listed Agent may answer later");
    listed = [];
    await send();
    assert.deepEqual(answers, [
      { status: "refused", receipt: { refused: "removed" } },
    ]);
    assert.deepEqual(closed, []);
  } finally {
    database.close();
  }
});

await test("a computer that asks for a large Team gets a list it can read", async () => {
  installAutoResponsePair();
  const { socket, answers } = liveSocket();
  const { database, machineLink } = link(
    {
      directory: () =>
        Promise.resolve(
          Array.from({ length: 300 }, (_, index) => ({
            agentId: `agent-${String(index)}`,
            name: "Agent",
          })),
        ),
    },
    [socket],
  );
  try {
    await machineLink.webSocketMessage(
      socket,
      JSON.stringify({
        type: "post",
        envelope: {
          key: "ask",
          kind: "machineDirectory",
          address: target,
          event: {},
        },
      }),
    );
    const { receipt } = Schema.decodeUnknownSync(
      Schema.Struct({ receipt: machineDirectorySchema }),
    )(answers[0]);
    assert.equal(receipt.agents.length, 256);
  } finally {
    database.close();
  }
});

await test("the Hub's link holds a linked Agent to the mode a person approved", async () => {
  installAutoResponsePair();
  const { socket, answers } = liveSocket();
  const sockets = [socket];
  let approvedMode: MachineAgentMode | undefined = "workspace";
  let workFrom: MachineWorkFrom = { kind: "member", memberId: "member" };
  const { database, machineLink } = link(
    {
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "hosted" },
          targetHome: {
            kind: "machine",
            deviceId: target.deviceId,
            workFrom,
            ...(approvedMode && { approvedMode }),
          },
        }),
    },
    sockets,
  );
  let sent = 0;
  const report = async (mode: string) => {
    sockets.splice(0, 1, socket);
    await machineLink.webSocketMessage(
      socket,
      JSON.stringify({
        type: "post",
        envelope: {
          key: `modes-${mode}`,
          kind: "machineModes",
          address: target,
          event: { agents: [{ agentId: "local", mode }] },
        },
      }),
    );
    // The computer is off for the work itself, so only the link can refuse it.
    sockets.length = 0;
  };
  const outcome = async () => {
    sent += 1;
    const work = workFor({ workOrigin: null, workMembers: ["member"] });
    const key = `work-${String(sent)}`;
    const result = await machineLink.deliver(
      target,
      { kind: "hosted", agentId: "hosted" },
      "local",
      { ...work, key, event: { ...Object(work.event), key } },
    );
    return Schema.decodeUnknownSync(
      Schema.Struct({
        receipt: Schema.Struct({
          refused: Schema.optionalKey(Schema.String),
          status: Schema.optionalKey(Schema.String),
        }),
      }),
    )(result).receipt;
  };
  const wider = { refused: "wider_mode" };
  try {
    sockets.length = 0;
    assert.equal((await outcome()).status, "held", "nothing was reported yet");
    await report("full-access");
    assert.deepEqual(answers, ["accepted"]);
    assert.deepEqual(await outcome(), wider);
    await report("read-only");
    assert.equal((await outcome()).status, "held", "narrower is fine");
    await report("workspace");
    assert.equal((await outcome()).status, "held");
    // A mode the protocol does not have changes nothing and is not accepted.
    await report("root");
    assert.equal(answers.length, 3);
    assert.equal((await outcome()).status, "held");
    approvedMode = undefined;
    assert.deepEqual(await outcome(), wider, "nobody approved any mode");
    // A standalone Oyster's key is its owner's approval of every mode.
    workFrom = { kind: "owner" };
    assert.equal((await outcome()).status, "held");
  } finally {
    database.close();
  }
});

await test("a machine's report is taken whole when it says words this Hub has never read", async () => {
  installAutoResponsePair();
  const { socket, answers } = liveSocket();
  const sockets = [socket];
  const { database, machineLink } = link(
    {
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "hosted" },
          targetHome: {
            kind: "machine",
            deviceId: target.deviceId,
            workFrom: { kind: "member", memberId: "member" },
            approvedMode: "workspace",
          },
        }),
    },
    sockets,
  );
  let sent = 0;
  const report = async (key: string, event: Schema.Json) => {
    sockets.splice(0, 1, socket);
    await machineLink.webSocketMessage(
      socket,
      JSON.stringify({
        type: "post",
        envelope: { key, kind: "machineModes", address: target, event },
      }),
    );
    // The computer is off for the work itself, so only the link can refuse it.
    sockets.length = 0;
  };
  const outcome = async () => {
    sent += 1;
    const work = workFor({ workOrigin: null, workMembers: ["member"] });
    const key = `work-${String(sent)}`;
    const result = await machineLink.deliver(
      target,
      { kind: "hosted", agentId: "hosted" },
      "local",
      { ...work, key, event: { ...Object(work.event), key } },
    );
    return Schema.decodeUnknownSync(
      Schema.Struct({
        receipt: Schema.Struct({
          refused: Schema.optionalKey(Schema.String),
          status: Schema.optionalKey(Schema.String),
        }),
      }),
    )(result).receipt;
  };
  try {
    sockets.length = 0;
    // A program newer than this Hub names what it understands. The words it
    // knows are kept, a word from a later release is dropped, and the modes in
    // the same report are written down as if nothing unusual had arrived.
    await report("modes-understands", {
      agents: [{ agentId: "local", mode: "full-access" }],
      understands: ["channel-member", "a-word-from-a-later-release"],
      // A whole field a later release adds, which this reader never reads.
      spokenFor: [{ agentId: "local", memberId: "member" }],
    });
    assert.deepEqual(answers, ["accepted"]);
    assert.deepEqual(
      await outcome(),
      { refused: "wider_mode" },
      "the report arrived with it",
    );
    // Strictness that matters is untouched: a mode the protocol does not have
    // is still refused, whatever else the report says it understands.
    await report("modes-bad-mode", {
      agents: [{ agentId: "local", mode: "root" }],
      understands: ["channel-member"],
    });
    assert.equal(answers.length, 1, "a wrong mode is still refused");
    assert.deepEqual(await outcome(), { refused: "wider_mode" });
  } finally {
    database.close();
  }
});

await test("the receiver route accepts one staged reply and refuses its duplicate", async () => {
  installAutoResponsePair();
  const { database, machineLink } = link();
  try {
    assert.deepEqual(
      await machineLink.deliverRelayDisposition(target, relay, original, reply),
      {
        status: "accepted",
        receipt: {
          status: "held",
          reason: "recipient_offline",
          message: "waiting: recipient offline",
        },
      },
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(target, relay, original, reply),
      "refused",
    );
  } finally {
    database.close();
  }
});

await test("the receiver route refuses forged live relays and malformed dispositions", async () => {
  installAutoResponsePair();
  const { database, machineLink } = link();
  try {
    assert.equal(
      await machineLink.deliverRelayDisposition(
        target,
        { ...relay, deviceId: "forged-device" },
        original,
        reply,
      ),
      "refused",
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(
        target,
        { ...relay, teamId: "foreign-team" },
        original,
        reply,
      ),
      "refused",
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(target, relay, original, {
        ...reply,
        key: "unknown-key:reply:0",
      }),
      "refused",
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(target, relay, original, {
        ...reply,
        event: {
          key: reply.key,
          from: {
            kind: "agent",
            agentId: "forged-agent",
            sessionId: "recipient-session",
          },
          to: { kind: "agent", agentId: "sender", sessionId: "sender-session" },
          replyTo: [],
          content: "undeliverable",
          createdAt: 2,
          reply: { outcome: "undeliverable", reason: "recipient_offline" },
        },
      }),
      "refused",
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(
        target,
        relay,
        {
          ...original,
          address: { scopeId: "foreign-team", agentId: "recipient" },
        },
        reply,
      ),
      "refused",
    );
    assert.equal(
      await machineLink.deliverRelayDisposition(target, relay, original, {
        ...reply,
        event: {
          key: reply.key,
          from: {
            kind: "agent",
            agentId: "recipient",
            sessionId: "recipient-session",
          },
          to: { kind: "agent", agentId: "sender", sessionId: "sender-session" },
          replyTo: [],
          content: "completed",
          createdAt: 2,
          reply: { outcome: "completed", commandId: "command" },
        },
      }),
      "refused",
    );
  } finally {
    database.close();
  }
});

await test("a member's letter waiting on an absent computer is asked for again before it is released", async () => {
  for (const stillHis of [true, false]) {
    let good = true;
    const asked: unknown[] = [];
    const letter: PostEnvelope = {
      key: "channel:binding:900000000000000001",
      kind: "agentMail",
      address: { scopeId: "team", agentId: "local" },
      event: {
        key: "channel:binding:900000000000000001",
        from: {
          kind: "channel-member",
          teamId: "team",
          bindingId: "binding",
          memberId: "member",
          memberName: "Levi",
        },
        to: { kind: "agent", agentId: "local" },
        replyTo: [],
        content: "Only for my own computer",
        createdAt: 1,
        meta: { workOrigin: null, workMembers: ["member"] },
      },
    };
    const fixture = queuedDelivery({
      channelLetterAdmitted: (_identity, from) => {
        asked.push(from);
        return Promise.resolve(good);
      },
      resolveTarget: (identity, caller, agentId) =>
        Promise.resolve({
          teamId: identity.teamId,
          callerAgentId: caller.agentId,
          targetAgentId: agentId,
          actorAgentId: caller.agentId,
          callerHome: { kind: "hosted" },
          targetHome: {
            kind: "machine",
            deviceId: target.deviceId,
            workFrom: { kind: "member", memberId: "member" },
            approvedMode: "full-access",
          },
        }),
    });
    try {
      // His computer is off, so the letter waits in custody.
      const held = await fixture.machineLink.deliver(
        target,
        { kind: "hub", agentId: "local" },
        "local",
        letter,
      );
      assert.equal(
        JSON.stringify(held).includes("recipient_offline"),
        true,
        String(stillHis),
      );
      assert.deepEqual(fixture.received, []);
      // While it waits, he may take his account off that channel.
      good = stillHis;
      fixture.connect();
      await fixture.machineLink.alarm();
      // The same door is asked again, for this member, channel and computer.
      // The letter names the Agent it was written for, and that name travels
      // with the question: today's proof must still be for that very Agent.
      assert.deepEqual(asked, [
        {
          teamId: "team",
          bindingId: "binding",
          memberId: "member",
          agentId: "local",
        },
      ]);
      assert.equal(fixture.received.length, stillHis ? 1 : 0, String(stillHis));
    } finally {
      fixture.close();
    }
  }
});
