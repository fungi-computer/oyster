import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { BirdDogMailSchema } from "@fungi.computer/bird-dog/effect";
import {
  createMachineLinkPostChannel,
  machineDirectorySchema,
  machineLinkAudience,
  machineLinkDialUrl,
} from "@fungi.computer/seam/machine-link-protocol";
import {
  seamHeader,
  signSeamRequest,
  unsignedPayload,
} from "@fungi.computer/seam";
import type {
  PostDeliveryResult,
  PostEnvelope,
} from "@fungi.computer/carrier/post";
import { PostRowSchema } from "@fungi.computer/carrier/post";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { createLocalBackendReplayStore } from "../../../computer/src/local-backend-replay.js";
import {
  MachineLinkHost,
  type MachineLinkDevice,
} from "../../src/machine-link/host.js";
// The package's test script names its files one by one and leaves these two out.
import "./disposition.test.js";
import "./relay-disposition-route.test.js";

const device: MachineLinkDevice = {
  deviceId: "device",
  memberId: "member",
  publicKey: "key",
  fenceEpoch: 1,
};
const held = {
  status: "accepted",
  receipt: {
    status: "held",
    reason: "recipient_offline",
    message: "waiting: recipient offline",
  },
};

const envelope = (key: string, agentId: string): PostEnvelope => ({
  key,
  kind: "agentMail",
  address: { scopeId: "team", agentId },
  event: {
    key,
    from: { kind: "agent", agentId: "sender", sessionId: "creator" },
    to: { kind: "agent", agentId, sessionId: "local-session" },
    replyTo: [],
    content: key,
    createdAt: 1,
  },
});

function context(
  sockets: FakeWebSocket[] = [],
  waitUntil: (promise: Promise<unknown>) => void = (promise) => {
    void promise;
  },
) {
  return {
    getWebSockets: (tag?: string) =>
      tag === undefined || tag === `machine-link:${device.deviceId}`
        ? sockets
        : [],
    acceptWebSocket: (socket: WebSocket) => {
      if (socket instanceof FakeWebSocket && !sockets.includes(socket))
        sockets.push(socket);
      socket.accept();
    },
    setWebSocketAutoResponse: () => undefined,
    waitUntil,
  };
}

function host(
  owner: ReturnType<typeof fromNodeSqlite>,
  sockets: FakeWebSocket[] = [],
  disposition: (
    original: PostEnvelope,
    reply: PostEnvelope,
  ) => Promise<PostDeliveryResult> = () => Promise.resolve("accepted"),
  overrides: Partial<ConstructorParameters<typeof MachineLinkHost>[2]> = {},
) {
  return new MachineLinkHost(context(sockets), owner, {
    teamId: "team",
    directory: () => Promise.resolve([]),
    authorize: () => Promise.resolve(device),
    receive: () => Promise.resolve("accepted"),
    release: () => Promise.resolve(undefined),
    disposition,
    replay: () =>
      Promise.resolve(createLocalBackendReplayStore(owner, "machine-link")),
    scheduleWake: () => Promise.resolve(),
    report: (operation, cause) => {
      throw new Error(operation, { cause });
    },
    ...overrides,
  });
}

type FakeSocketAttachment = Readonly<{
  deviceId: string;
  fenceEpoch: number;
}>;

class FakeWebSocket extends EventTarget implements WebSocket {
  binaryType: WebSocket["binaryType"] = "arraybuffer";
  bufferedAmount = 0;
  extensions = "";
  onclose: ((this: WebSocket, ev: CloseEvent) => void) | null = null;
  onerror: ((this: WebSocket, ev: Event) => void) | null = null;
  onmessage: ((this: WebSocket, ev: MessageEvent) => void) | null = null;
  onopen: ((this: WebSocket, ev: Event) => void) | null = null;
  protocol = "";
  readyState = WebSocket.OPEN;
  url = "wss://device.test";
  #attachment: FakeSocketAttachment | undefined = {
    deviceId: device.deviceId,
    fenceEpoch: device.fenceEpoch,
  };
  #persistedAttachment = this.#attachment;
  #sendFrame: ((frame: string) => void) | undefined;
  #accepted = false;
  #upgradeAccepted = true;
  #pendingFrames: string[] = [];
  closeCode: number | undefined;

  accept(): void {
    this.#accepted = true;
  }
  get wasAccepted(): boolean {
    return this.#accepted;
  }
  holdUntilUpgrade(): void {
    this.#upgradeAccepted = false;
    this.#attachment = undefined;
    this.#persistedAttachment = undefined;
  }
  acceptUpgrade(): void {
    this.#upgradeAccepted = true;
    for (const frame of this.#pendingFrames.splice(0)) this.#sendFrame?.(frame);
  }
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    const frame = Schema.decodeUnknownSync(Schema.String)(data);
    if (!this.#upgradeAccepted) {
      this.#pendingFrames.push(frame);
      return;
    }
    this.#sendFrame?.(frame);
  }
  close(code = 1000): void {
    if (
      !Number.isInteger(code) ||
      (code !== 1000 && (code < 3000 || code > 4999))
    )
      throw new DOMException(
        "WebSocket close code is not permitted",
        "InvalidAccessError",
      );
    this.closeCode = code;
    this.readyState = WebSocket.CLOSED;
  }
  serializeAttachment(value: FakeSocketAttachment): void {
    this.#attachment = value;
    // celld's native metadata exists only after acceptWebSocket.
    if (this.#accepted) this.#persistedAttachment = value;
  }
  deserializeAttachment(): FakeSocketAttachment | undefined {
    return this.#attachment;
  }
  restoreAttachment(): void {
    this.#attachment = this.#persistedAttachment;
  }
  sendFrameWith(send: (frame: string) => void): void {
    this.#sendFrame = send;
  }
}

function installAutoResponsePair() {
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

const limits = {
  maxInFlight: 32,
  maxFrameBytes: 512 * 1024,
  acknowledgmentMs: 10_000,
};

await test("a cold old connection without its persisted attachment redials without borrowing another pin", () => {
  const good = new FakeWebSocket();
  const old = new FakeWebSocket();
  old.holdUntilUpgrade();
  old.accept();
  old.restoreAttachment();
  MachineLinkHost.reconnectUnattached(context([good, old]));
  assert.equal(old.readyState, WebSocket.CLOSED);
  assert.equal(old.closeCode, 4000);
  assert.equal(good.readyState, WebSocket.OPEN);
});

await test("socket fakes enforce celld's application close-code range", () => {
  for (const code of [1001, 1003, 1008, 1011, 1013, 2999, 5000])
    assert.throws(
      () => {
        new FakeWebSocket().close(code);
      },
      {
        name: "InvalidAccessError",
      },
    );
  for (const code of [1000, 3000, 4000, 4002, 4403, 4999])
    assert.doesNotThrow(() => {
      new FakeWebSocket().close(code);
    });
});

await test("offline custody survives reopen and expires after seven days", async () => {
  installAutoResponsePair();
  const directory = await mkdtemp(join(tmpdir(), "machine-link-custody-"));
  const path = join(directory, "machine.sqlite");
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const custodyDeadlineMs = 7 * 24 * 60 * 60 * 1_000;
  const dispositions: PostEnvelope[] = [];
  let database = new DatabaseSync(path);
  let owner = fromNodeSqlite(database);
  const replay = createLocalBackendReplayStore(owner, "machine-link");
  assert.equal(
    replay.admit({ nonce: "before-post", now: 1, expiresAt: 10_000 }),
    "admitted",
  );
  const firstHost = host(owner, [], (_original, reply) => {
    dispositions.push(reply);
    return Promise.resolve("accepted");
  });
  try {
    assert.equal(
      database
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='carrier_post_rows'",
        )
        .get(),
      undefined,
      "existing replay-only DOs have no Carrier table until first Post use",
    );
    const admitted = await firstHost.deliver(
      device.deviceId,
      envelope("one", "agent-a"),
    );
    assert.deepEqual(admitted, held);
    assert.equal(
      database
        .prepare("SELECT value FROM carrier_post_rows WHERE key=?")
        .get("post:one")?.value !== undefined,
      true,
    );
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM computer_local_dial_replay")
        .get()?.count,
      1,
      "creating the Post table preserves the DO's existing replay-store data",
    );
    assert.deepEqual(
      await firstHost.deliver(device.deviceId, envelope("one", "agent-a")),
      held,
    );
    await assert.rejects(
      firstHost.deliver(device.deviceId, envelope("one", "other-agent")),
      /conflicting post key/,
    );
    const persisted = Schema.decodeUnknownSync(PostRowSchema)(
      database
        .prepare("SELECT value FROM carrier_post_rows WHERE key=?")
        .get("post:one")?.value,
    );
    assert.equal(persisted.state, "pending");
    assert.equal(persisted.deadlineAt, now + custodyDeadlineMs);

    database.close();
    database = new DatabaseSync(path);
    owner = fromNodeSqlite(database);
    assert.equal(
      createLocalBackendReplayStore(owner, "machine-link").admit({
        nonce: "before-post",
        now: 1,
        expiresAt: 10_000,
      }),
      "replayed",
      "Carrier initialization leaves prior replay-store rows intact across a physical reopen",
    );
    const reopened = host(owner, [], (_original, reply) => {
      dispositions.push(reply);
      return Promise.resolve("accepted");
    });
    await reopened.alarm();
    let dead = await reopened.deadLetters();
    assert.equal(
      dead.letters.some((letter) => letter.key === "post:one"),
      false,
      "offline custody remains pending before its seven-day deadline",
    );
    assert.equal(dispositions.length, 0);

    now = persisted.deadlineAt - 1;
    await reopened.alarm();
    dead = await reopened.deadLetters();
    assert.equal(
      dead.letters.some((letter) => letter.key === "post:one"),
      false,
      "the relay does not expire custody before seven full days",
    );
    assert.equal(dispositions.length, 0);

    now = persisted.deadlineAt;
    await reopened.alarm();
    dead = await reopened.deadLetters();
    assert.equal(
      dead.letters.some(
        (letter) => letter.key === "post:one" && letter.reason === "expired",
      ),
      true,
      "Carrier expires custody at the seven-day deadline",
    );
    assert.equal(dispositions.length, 1);
    assert.deepEqual(
      Schema.decodeUnknownSync(BirdDogMailSchema)(dispositions[0]?.event).from,
      { kind: "system", systemId: "hub" },
    );
  } finally {
    Date.now = originalNow;
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

await test("fresh dial drains durable held mail in FIFO order independently for each Agent", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const firstHost = host(owner);
  const first = envelope("agent-a-1", "agent-a");
  const second = envelope("agent-b-1", "agent-b");
  const third = envelope("agent-a-2", "agent-a");
  assert.deepEqual(await firstHost.deliver(device.deviceId, first), held);
  assert.deepEqual(await firstHost.deliver(device.deviceId, second), held);
  assert.deepEqual(await firstHost.deliver(device.deviceId, third), held);

  const socket = new FakeWebSocket();
  const sockets = [socket];
  const reopened = host(owner, sockets);
  const received: PostEnvelope[] = [];
  const machineToRelay = (frame: string) => {
    void reopened.message(socket, frame);
  };
  const machine = createMachineLinkPostChannel({
    limits,
    send: machineToRelay,
    receive: (message) => {
      if (message.kind === "agentMail" || message.kind === "machineAgent")
        received.push(message);
      return Promise.resolve("accepted");
    },
  });
  socket.sendFrameWith((frame) => {
    void machine.receive(frame);
  });
  try {
    await reopened.connected(socket, device.deviceId);
    assert.equal(await reopened.deliver(device.deviceId, first), "accepted");
    const fromA = received
      .filter((message) => {
        const address = Schema.decodeUnknownSync(
          Schema.Struct({ scopeId: Schema.String, agentId: Schema.String }),
        )(message.address);
        return address.agentId === "agent-a";
      })
      .map((message) => message.key);
    const fromB = received
      .filter((message) => {
        const address = Schema.decodeUnknownSync(
          Schema.Struct({ scopeId: Schema.String, agentId: Schema.String }),
        )(message.address);
        return address.agentId === "agent-b";
      })
      .map((message) => message.key);
    assert.deepEqual(fromA, ["agent-a-1", "agent-a-2"]);
    assert.deepEqual(fromB, ["agent-b-1"]);
  } finally {
    machine.close();
    database.close();
  }
});

await test("fresh dial releases a settled offline retry after a physical reopen", async () => {
  installAutoResponsePair();
  const directory = await mkdtemp(join(tmpdir(), "machine-link-retry-"));
  const path = join(directory, "machine.sqlite");
  let database = new DatabaseSync(path);
  try {
    let owner = fromNodeSqlite(database);
    const firstHost = host(owner);
    const message = envelope("offline-then-redial", "agent-a");
    assert.deepEqual(await firstHost.deliver(device.deviceId, message), held);
    const retryStartedAt = Date.now();
    await firstHost.alarm();
    const attempted = Schema.decodeUnknownSync(PostRowSchema)(
      database
        .prepare("SELECT value FROM carrier_post_rows WHERE key=?")
        .get("post:offline-then-redial")?.value,
    );
    assert.equal(attempted.state, "pending");
    const retry = Schema.decodeUnknownSync(
      Schema.Struct({
        attempt_count: Schema.Number,
        not_before: Schema.Number,
      }),
    )(
      database
        .prepare(
          "SELECT attempt_count,not_before FROM watchdog_jobs WHERE job_id=?",
        )
        .get(attempted.jobId),
    );
    assert.ok(retry.attempt_count > 0);
    assert.ok(retry.not_before > retryStartedAt);

    database.close();
    database = new DatabaseSync(path);
    owner = fromNodeSqlite(database);
    const socket = new FakeWebSocket();
    socket.accept();
    const reopened = host(owner, [socket]);
    const received: PostEnvelope[] = [];
    const machine = createMachineLinkPostChannel({
      limits,
      send: (frame) => {
        void reopened.message(socket, frame);
      },
      receive: (incoming) => {
        if (incoming.kind === "agentMail") received.push(incoming);
        return Promise.resolve("accepted");
      },
    });
    socket.sendFrameWith((frame) => {
      void machine.receive(frame);
    });
    try {
      await reopened.connected(socket, device.deviceId);
      assert.deepEqual(
        received.map(({ key }) => key),
        ["offline-then-redial"],
      );
    } finally {
      machine.close();
    }
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

await test("identical live machine-agent operations keep their application receipt", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const socket = new FakeWebSocket();
  const reopened = host(owner, [socket]);
  const receipt: PostDeliveryResult = {
    status: "accepted",
    receipt: { status: "accepted", commandId: "command" },
  };
  const machine = createMachineLinkPostChannel({
    limits,
    send: (frame) => {
      void reopened.message(socket, frame);
    },
    receive: () => Promise.resolve(receipt),
  });
  socket.sendFrameWith((frame) => {
    void machine.receive(frame);
  });
  const operation: PostEnvelope = {
    key: "settlement:command",
    kind: "machineAgent",
    address: { scopeId: "team", agentId: "agent-a" },
    event: {
      actorAgentId: "agent-a",
      operation: {
        type: "settlement",
        requesterAgentId: "agent-a",
        sessionId: "session",
        commandId: "command",
      },
    },
  };
  try {
    assert.deepEqual(
      await reopened.deliver(device.deviceId, operation),
      receipt,
    );
    assert.deepEqual(
      await reopened.deliver(device.deviceId, operation),
      receipt,
    );
  } finally {
    machine.close();
    database.close();
  }
});

await test("accepted duplicate mail after host reconstruction returns the original application receipt", async () => {
  installAutoResponsePair();
  const directory = await mkdtemp(join(tmpdir(), "machine-link-receipt-"));
  const path = join(directory, "machine.sqlite");
  let database = new DatabaseSync(path);
  try {
    const owner = fromNodeSqlite(database);
    const socket = new FakeWebSocket();
    socket.accept();
    const firstHost = host(owner, [socket]);
    const originalReceipt: PostDeliveryResult = {
      status: "accepted",
      receipt: { status: "accepted", commandId: "original-command" },
    };
    const machine = createMachineLinkPostChannel({
      limits,
      send: (frame) => {
        void firstHost.message(socket, frame);
      },
      receive: () => Promise.resolve(originalReceipt),
    });
    socket.sendFrameWith((frame) => {
      void machine.receive(frame);
    });
    const message = envelope("mail-with-application-receipt", "agent-a");
    try {
      await firstHost.connected(socket, device.deviceId);
      assert.deepEqual(
        await firstHost.deliver(device.deviceId, message),
        originalReceipt,
      );
    } finally {
      machine.close();
    }

    database.close();
    database = new DatabaseSync(path);
    const reconstructedHost = host(fromNodeSqlite(database));
    assert.deepEqual(
      await reconstructedHost.deliver(device.deviceId, message),
      originalReceipt,
    );
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

await test("live mail waits for the drain an immediate alarm started, not a Held receipt", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const socket = new FakeWebSocket();
  socket.accept();
  // A Durable Object alarm set for now can run while deliver() still awaits;
  // its drain then owns the job when deliver's own drain ticks. Like the
  // runtime, one alarm runs at a time and starts on a later turn.
  let alarm: Promise<void> | undefined;
  const relay: MachineLinkHost = new MachineLinkHost(context([socket]), owner, {
    teamId: "team",
    // The real directory read is I/O; the alarm starts while it awaits.
    directory: () =>
      new Promise((done) => {
        setTimeout(() => {
          done([]);
        }, 10);
      }),
    authorize: () => Promise.resolve(device),
    receive: () => Promise.resolve("accepted"),
    release: () => Promise.resolve(undefined),
    disposition: () => Promise.resolve("accepted"),
    replay: () =>
      Promise.resolve(createLocalBackendReplayStore(owner, "machine-link")),
    scheduleWake: (at) => {
      if (at <= Date.now() && alarm === undefined)
        alarm = new Promise<void>((done) => setImmediate(done))
          .then(() => relay.alarm())
          .finally(() => {
            alarm = undefined;
          });
      return Promise.resolve();
    },
    report: (operation, cause) => {
      throw new Error(operation, { cause });
    },
  });
  const receipt: PostDeliveryResult = {
    status: "accepted",
    receipt: { status: "accepted", commandId: "live-command" },
  };
  let acknowledge = (): void => undefined;
  const acknowledged = new Promise<void>((done) => {
    acknowledge = done;
  });
  const machine = createMachineLinkPostChannel({
    limits,
    send: (frame) => {
      void relay.message(socket, frame);
    },
    receive: async () => {
      await acknowledged;
      return receipt;
    },
  });
  socket.sendFrameWith((frame) => {
    void machine.receive(frame);
  });
  try {
    await relay.connected(socket, device.deviceId);
    await alarm;
    let settled = false;
    const delivering = relay
      .deliver(device.deviceId, envelope("live-held-ack", "agent-a"))
      .finally(() => {
        settled = true;
      });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(settled, false, "the device has not acknowledged yet");
    acknowledge();
    assert.deepEqual(await delivering, receipt);
    await alarm;
  } finally {
    machine.close();
    database.close();
  }
});

await test("a resent pending mail waits for the reconnect drain delivering it", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const message = envelope("resent-during-redial", "agent-a");
  assert.deepEqual(await host(owner).deliver(device.deviceId, message), held);

  const socket = new FakeWebSocket();
  socket.accept();
  const relay = host(owner, [socket]);
  const receipt: PostDeliveryResult = {
    status: "accepted",
    receipt: { status: "accepted", commandId: "original-command" },
  };
  let acknowledge = (): void => undefined;
  const acknowledged = new Promise<void>((done) => {
    acknowledge = done;
  });
  const machine = createMachineLinkPostChannel({
    limits,
    send: (frame) => {
      void relay.message(socket, frame);
    },
    receive: async (incoming) => {
      if (incoming.kind === "agentMail") await acknowledged;
      return receipt;
    },
  });
  socket.sendFrameWith((frame) => {
    void machine.receive(frame);
  });
  try {
    // The redial's drain is redelivering the held row when the sender retries.
    const redialed = relay.connected(socket, device.deviceId);
    await new Promise((done) => setTimeout(done, 20));
    let settled = false;
    const resent = relay.deliver(device.deviceId, message).finally(() => {
      settled = true;
    });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(settled, false, "the device has not acknowledged yet");
    acknowledge();
    assert.deepEqual(await resent, receipt);
    await redialed;
  } finally {
    machine.close();
    database.close();
  }
});

await test("offline mail remains in Carrier custody for seven days, then stages one reply", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const dispositions: {
    original: PostEnvelope;
    reply: PostEnvelope;
  }[] = [];
  try {
    const owner = fromNodeSqlite(database);
    const relay = host(owner, [], (original, reply) => {
      dispositions.push({ original, reply });
      return Promise.resolve("accepted");
    });
    const original = envelope("exhausted-incoming-mail", "agent-a");
    const deadlineAt = now + 7 * 24 * 60 * 60 * 1_000;
    assert.deepEqual(await relay.deliver(device.deviceId, original), held);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      now += 300_001;
      await relay.alarm();
    }
    await relay.alarm();
    assert.equal(
      dispositions.length,
      0,
      "twenty delivery attempts do not shorten the seven-day custody hold",
    );
    assert.equal(
      (await relay.deadLetters()).letters.some(
        (letter) => letter.key === `post:${original.key}`,
      ),
      false,
    );

    now = deadlineAt - 1;
    await relay.alarm();
    assert.equal(
      dispositions.length,
      0,
      "custody remains live one millisecond before expiry",
    );
    now = deadlineAt;
    await relay.alarm();

    assert.equal(
      dispositions.length,
      1,
      JSON.stringify((await relay.deadLetters()).letters),
    );
    const [disposition] = dispositions;
    assert.ok(disposition, "expiry emits one undeliverable disposition");
    assert.equal(disposition.original.key, original.key);
    assert.equal(disposition.reply.key, `${original.key}:reply:0`);
    assert.deepEqual(disposition.reply.event, {
      key: `${original.key}:reply:0`,
      from: { kind: "system", systemId: "hub" },
      to: { kind: "agent", agentId: "sender", sessionId: "creator" },
      replyTo: [],
      content: "undeliverable",
      createdAt: now,
      reply: { outcome: "undeliverable", reason: "recipient_offline" },
    });
    const dead = await relay.deadLetters();
    assert.ok(
      dead.letters.some(
        (letter) =>
          letter.key === "post:exhausted-incoming-mail" &&
          letter.reason === "expired",
      ),
    );
  } finally {
    Date.now = originalNow;
    database.close();
  }
});

await test("a held letter whose notice key cannot fit does not stop later notices", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const noticed: string[] = [];
  const reported: string[] = [];
  try {
    const relay = host(
      fromNodeSqlite(database),
      [],
      (original) => {
        noticed.push(original.key);
        return Promise.resolve("accepted");
      },
      {
        report: (operation) => {
          reported.push(operation);
        },
      },
    );
    // Held by the host before its door refused such a key.
    await relay.deliver(device.deviceId, envelope("k".repeat(250), "agent-a"));
    now += 1;
    await relay.deliver(device.deviceId, envelope("z-later", "agent-b"));
    now += 7 * 24 * 60 * 60 * 1_000;
    await relay.alarm();
    await relay.alarm();
    assert.deepEqual(noticed, ["z-later"]);
    assert.ok(reported.includes("machine-link.notice_key_too_long"));
  } finally {
    Date.now = originalNow;
    database.close();
  }
});

await test("a failed disposition exhausts Carrier's twenty attempts without another reply", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  let attempts = 0;
  try {
    const owner = fromNodeSqlite(database);
    const relay = host(owner, [], () => {
      attempts += 1;
      throw new Error("sender home unavailable");
    });
    assert.deepEqual(
      await relay.deliver(
        device.deviceId,
        envelope("exhausted-disposition", "agent-a"),
      ),
      held,
    );
    now += 7 * 24 * 60 * 60 * 1_000;
    await relay.alarm();
    for (let attempt = 1; attempt < 20; attempt += 1) {
      now += 300_001;
      await relay.alarm();
    }
    await relay.alarm();

    assert.equal(attempts, 20);
    const dead = await relay.deadLetters();
    assert.equal(
      dead.letters.filter(
        (letter) =>
          letter.key === "post:exhausted-disposition:reply:0" &&
          letter.reason === "exhausted",
      ).length,
      1,
    );
    assert.equal(
      dead.letters.filter((letter) => letter.envelope.kind === "agentMail")
        .length,
      1,
      "the undeliverable itself is not treated as a new failed incoming mail",
    );
  } finally {
    Date.now = originalNow;
    database.close();
  }
});

await test(
  "websocket upgrade completes before durable delivery waits for the client's acknowledgment",
  { timeout: 1_000 },
  async () => {
    installAutoResponsePair();
    const database = new DatabaseSync(":memory:");
    const owner = fromNodeSqlite(database);
    const firstHost = host(owner);
    assert.deepEqual(
      await firstHost.deliver(
        device.deviceId,
        envelope("after-upgrade", "agent-a"),
      ),
      held,
    );

    const keys = await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]);
    if (!("privateKey" in keys)) throw new Error("Expected a device key pair");
    const exported = await crypto.subtle.exportKey("raw", keys.publicKey);
    if (!(exported instanceof ArrayBuffer))
      throw new Error("Expected raw Ed25519 bytes");
    const authorizedDevice = {
      ...device,
      publicKey: btoa(String.fromCharCode(...new Uint8Array(exported))),
    };
    const sockets: FakeWebSocket[] = [];
    const background: Promise<unknown>[] = [];
    let pair:
      | {
          client: FakeWebSocket;
          server: FakeWebSocket;
        }
      | undefined;
    let dialHost: MachineLinkHost | undefined;
    const received: PostEnvelope[] = [];
    const machine = createMachineLinkPostChannel({
      limits,
      send: (frame) => {
        if (pair === undefined || dialHost === undefined)
          throw new Error("The WebSocket pair is not ready");
        void dialHost.message(pair.server, frame);
      },
      receive: (message) => {
        if (message.kind === "agentMail") received.push(message);
        return Promise.resolve("accepted");
      },
    });

    const responseDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "Response",
    );
    const pairDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "WebSocketPair",
    );
    class TestWebSocketPair {
      readonly 0: FakeWebSocket;
      readonly 1: FakeWebSocket;
      constructor() {
        const client = new FakeWebSocket();
        client.holdUntilUpgrade();
        const server = new FakeWebSocket();
        server.holdUntilUpgrade();
        server.acceptUpgrade();
        server.sendFrameWith((frame) => {
          void machine.receive(frame);
        });
        client.sendFrameWith((frame) => {
          if (dialHost === undefined) throw new Error("The host is not ready");
          void dialHost.message(server, frame);
        });
        pair = { client, server };
        this[0] = client;
        this[1] = server;
      }
    }
    class TestUpgradeResponse {
      readonly headers = new Headers();
      readonly status: number;
      readonly webSocket: WebSocket;
      constructor(_body: null, init: { status: number; webSocket: WebSocket }) {
        if (pair === undefined)
          throw new Error("The response preceded WebSocket construction");
        assert.equal(pair.server.wasAccepted, true);
        pair.server.restoreAttachment();
        this.status = init.status;
        this.webSocket = init.webSocket;
        pair.client.acceptUpgrade();
      }
    }
    Object.defineProperty(globalThis, "Response", {
      configurable: true,
      value: TestUpgradeResponse,
    });
    Object.defineProperty(globalThis, "WebSocketPair", {
      configurable: true,
      value: TestWebSocketPair,
    });
    try {
      dialHost = new MachineLinkHost(
        context(sockets, (promise) => background.push(promise)),
        owner,
        {
          teamId: "team",
          directory: () => Promise.resolve([]),
          authorize: () => Promise.resolve(authorizedDevice),
          replay: () =>
            Promise.resolve(
              createLocalBackendReplayStore(owner, "machine-link"),
            ),
          receive: () => Promise.resolve("refused"),
          release: () => Promise.resolve(undefined),
          disposition: () => Promise.resolve("accepted"),
          scheduleWake: () => Promise.resolve(),
          report: (operation, cause) => {
            throw new Error(operation, { cause });
          },
        },
      );
      const url = machineLinkDialUrl(
        "https://hub.test",
        "team",
        device.deviceId,
      );
      const signature = await signSeamRequest(
        { keyId: device.deviceId, key: keys.privateKey },
        machineLinkAudience("team", device.deviceId),
        "GET",
        url.href,
        unsignedPayload,
      );
      const response = await dialHost.fetch(
        new Request(url, {
          headers: { [seamHeader]: signature, Upgrade: "websocket" },
        }),
      );
      assert.equal(response.status, 101);
      assert.ok(pair !== undefined);
      assert.ok(sockets.includes(pair.server));
      for (const promise of background) await promise;
      assert.deepEqual(
        received.map(({ key }) => key),
        ["after-upgrade"],
      );
    } finally {
      machine.close();
      if (responseDescriptor !== undefined)
        Object.defineProperty(globalThis, "Response", responseDescriptor);
      else Reflect.deleteProperty(globalThis, "Response");
      if (pairDescriptor !== undefined)
        Object.defineProperty(globalThis, "WebSocketPair", pairDescriptor);
      else Reflect.deleteProperty(globalThis, "WebSocketPair");
      database.close();
    }
  },
);

await test("one post the host cannot carry leaves the link open and unanswered", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const socket = new FakeWebSocket();
  const answered: string[] = [];
  socket.sendFrameWith((frame) => answered.push(frame));
  const reported: unknown[] = [];
  const outage = new Error("the Team is unavailable");
  const relay = host(fromNodeSqlite(database), [socket], undefined, {
    receive: (_device, { key }) =>
      key === "lost" ? Promise.reject(outage) : Promise.resolve("accepted"),
    report: (_operation, cause) => reported.push(cause),
  });
  const post = (key: string) =>
    JSON.stringify({ type: "post", envelope: envelope(key, "agent-b") });
  try {
    await relay.message(socket, post("lost"));
    assert.deepEqual(reported, [outage]);
    assert.deepEqual(answered, [], "an outage is not a refusal");
    assert.equal(socket.readyState, WebSocket.OPEN);
    await relay.message(socket, post("next"));
    assert.equal(answered.length, 1);
    // A frame that is no frame still ends the link.
    await relay.message(socket, "{");
    assert.equal(socket.readyState, WebSocket.CLOSED);
  } finally {
    database.close();
  }
});

await test("a Team larger than one directory keeps its link, and mail arrives after its sender's name", async () => {
  installAutoResponsePair();
  const database = new DatabaseSync(":memory:");
  const owner = fromNodeSqlite(database);
  const team = Array.from({ length: 300 }, (_, index) => ({
    agentId: index === 299 ? "sender" : `agent-${String(index)}`,
    name: `Agent ${String(index)}`,
  }));
  const directory = () => Promise.resolve(team);
  const held = host(owner, [], undefined, { directory });
  await held.deliver(device.deviceId, envelope("while-off", "agent-a"));
  const socket = new FakeWebSocket();
  const relay = host(owner, [socket], undefined, { directory });
  let listed: readonly string[] = [];
  const known: boolean[] = [];
  const machine = createMachineLinkPostChannel({
    limits,
    send: (frame) => {
      void relay.message(socket, frame);
    },
    receive: (incoming) => {
      if (incoming.kind === "machineDirectory")
        listed = Schema.decodeUnknownSync(machineDirectorySchema)(
          incoming.event,
        ).agents.map(({ agentId }) => agentId);
      else known.push(listed.includes("sender"));
      return Promise.resolve("accepted");
    },
  });
  const unread: unknown[] = [];
  socket.sendFrameWith((frame) => {
    // As the computer does: a frame it cannot read ends the link.
    machine.receive(frame).catch((cause: unknown) => {
      unread.push(cause);
      socket.close();
    });
  });
  try {
    await relay.connected(socket, device.deviceId);
    await relay.deliver(device.deviceId, envelope("while-on", "agent-a"));
    assert.deepEqual(unread, []);
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.equal(listed.length, 256);
    assert.deepEqual(known, [true, true]);
  } finally {
    machine.close();
    database.close();
  }
});

await test("connection reads only an open socket pinned to this device and epoch without sending work", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const owner = fromNodeSqlite(database);
    assert.equal(
      host(owner).connection(device.deviceId, device.fenceEpoch),
      "disconnected",
    );
    const socket = new FakeWebSocket();
    const link = host(owner, [socket]);
    assert.equal(
      link.connection(device.deviceId, device.fenceEpoch),
      "connected",
    );
    assert.equal(
      link.connection(device.deviceId, device.fenceEpoch + 1),
      "disconnected",
    );
    assert.equal(
      link.connection("another-device", device.fenceEpoch),
      "disconnected",
    );
    socket.serializeAttachment({
      deviceId: "another-device",
      fenceEpoch: device.fenceEpoch,
    });
    assert.equal(
      link.connection(device.deviceId, device.fenceEpoch),
      "disconnected",
    );
    assert.equal(socket.closeCode, undefined);
    socket.serializeAttachment({
      deviceId: device.deviceId,
      fenceEpoch: device.fenceEpoch,
    });
    socket.readyState = WebSocket.CLOSED;
    assert.equal(
      link.connection(device.deviceId, device.fenceEpoch),
      "disconnected",
    );
    assert.equal(socket.closeCode, undefined);
  } finally {
    database.close();
  }
});
