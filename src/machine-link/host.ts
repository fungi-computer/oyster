import { Hono } from "hono";
import { z } from "zod";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { correlationKey } from "@fungi.computer/cairn";
import {
  createMachineLinkPostChannel,
  machineDirectoryOf,
  MachineLinkPostUnavailable,
  machineLinkAudience,
  machineLinkProtocolVersion,
  machineWorkRefusalText,
} from "@fungi.computer/seam/machine-link-protocol";
import {
  importSeamVerifiers,
  seamHeader,
  verifySeamRequest,
  type SeamReplayStore,
} from "@fungi.computer/seam";
import {
  createPost,
  definePostRoute,
  PostDeliveryResultSchema,
  type PostEnvelope,
  type PostDeliveryResult,
  type PostRegistryRoute,
  type PostRow,
  type PostRuntime,
} from "@fungi.computer/carrier/post";
import { undeliverableReply } from "@fungi.computer/bird-dog";
import {
  BirdDogMailSchema,
  BIRD_DOG_MAIL_KEY_MAX_LENGTH,
} from "@fungi.computer/bird-dog/effect";
import { machineAgentOperationSchema } from "@fungi.computer/seam/machine-link-protocol";
import {
  Watchdog,
  type WatchdogRuntime,
  type WatchdogSqliteOwner,
} from "@fungi.computer/watchdog";
import { createMachineLinkSockets } from "./presence.js";
import { machineLinkDisposition } from "./disposition.js";
import {
  machineLinkCallerSchema,
  machineLinkHubCallerSchema,
  type MachineLinkCaller,
} from "./authority.js";
import { hostSchema } from "./host-schema.js";

// The Hub own authorship is kept and read back here, never in the schema a
// request is parsed with.
const mailSourceSchema = z.union([
  machineLinkCallerSchema,
  machineLinkHubCallerSchema,
  z.literal("relay"),
]);
type MailSource = z.infer<typeof mailSourceSchema>;
type SocketWrite = {
  frame: string;
  envelope?: PostEnvelope;
  failure?: unknown;
};
class ReleaseRefused extends Error {
  constructor(readonly result: PostDeliveryResult) {
    super("Machine mail refused before release");
  }
}

const attachmentSchema = z.strictObject({
  deviceId: z.string().min(1).max(256),
  fenceEpoch: z.int().nonnegative(),
});
export type MachineLinkDevice = Readonly<{
  deviceId: string;
  memberId: string;
  publicKey: string;
  fenceEpoch: number;
}>;
/** One post its receiver could not carry; the connection itself is sound. */
class PostNotCarried extends Error {
  override readonly name = "PostNotCarried";
}
type Channel = ReturnType<typeof createMachineLinkPostChannel>;
const maximumInFlight = 32;
const custodyDeadlineMs = 7 * 24 * 60 * 60 * 1_000;
const recipientOffline: PostDeliveryResult = {
  status: "accepted",
  receipt: {
    status: "held",
    reason: "recipient_offline",
    message: "waiting: recipient offline",
  },
};
// Carrier persists the nested application receipt, not the Post result wrapper.
const custodyReceipt = (
  status: "accepted" | "refused",
  receipt: Schema.Json,
): PostDeliveryResult =>
  Schema.decodeUnknownSync(PostDeliveryResultSchema)({ status, receipt });
const previousCustodyReceipt = (existing: PostRow): PostDeliveryResult => {
  if (existing.state === "delivered")
    return existing.receipt === undefined
      ? "accepted"
      : custodyReceipt("accepted", existing.receipt);
  if (existing.state === "dead" && existing.receipt !== undefined)
    return custodyReceipt("refused", existing.receipt);
  return recipientOffline;
};
type PostRuntimeCell = {
  current: PostRuntime<Record<string, PostRegistryRoute>> | undefined;
};
type MachineLinkDeadLetter = ReturnType<
  PostRuntime<Record<string, PostRegistryRoute>>["deadLetters"]
>["letters"][number];
const custodyAddress = Schema.Struct({
  scopeId: Schema.String,
  agentId: Schema.String,
});
const machineAgentEvent = Schema.Struct({
  actorAgentId: Schema.String,
  operation: machineAgentOperationSchema,
});
const machineMailEnvelope = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literal("agentMail"),
  address: custodyAddress,
  event: BirdDogMailSchema,
});
const machineDispositionEnvelope = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literal("machineLinkDisposition"),
  address: custodyAddress,
  event: Schema.Struct({
    original: machineMailEnvelope,
    reply: BirdDogMailSchema,
  }),
});
const machineAgentEnvelope = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literal("machineAgent"),
  address: custodyAddress,
  event: machineAgentEvent,
});
/**
 * Native device socket I/O. Pins/member authority and mail admission are supplied
 * by their existing owners. Native attachments survive hibernation; Carrier
 * owns durable custody and per-Agent ordering across socket lifetimes.
 */
export class MachineLinkHost {
  /** Old pre-accept pins were lost on celld's cold restore. Redial, never infer authority. */
  static reconnectUnattached(
    context: Pick<DurableObjectState, "getWebSockets">,
  ): void {
    for (const socket of context.getWebSockets())
      if (!attachmentSchema.safeParse(socket.deserializeAttachment()).success)
        socket.close(4000, "machine link state unavailable; reconnect");
  }
  private readonly channels = new Map<WebSocket, Channel>();
  private replayRuntime: Promise<SeamReplayStore> | undefined;
  private readonly router;
  private readonly custodyRoutes: Record<string, PostRegistryRoute>;
  private deviceId: string | undefined;
  private custodyRuntime:
    | Promise<
        Readonly<{
          post: PostRuntime<Record<string, PostRegistryRoute>>;
          watchdog: WatchdogRuntime;
        }>
      >
    | undefined;
  private readonly receipts = new Map<string, PostDeliveryResult>();
  /** Letters whose caller still waits to hear what the device answers. */
  private readonly awaited = new Set<string>();
  private readonly drainLock = Semaphore.makeUnsafe(1);

  constructor(
    private readonly context: Pick<
      DurableObjectState,
      | "getWebSockets"
      | "acceptWebSocket"
      | "setWebSocketAutoResponse"
      | "waitUntil"
    >,
    private readonly owner: WatchdogSqliteOwner,
    private readonly options: Readonly<{
      teamId: string;
      directory: () => Promise<readonly { agentId: string; name: string }[]>;
      authorize: (deviceId: string) => Promise<MachineLinkDevice>;
      replay: () => Promise<SeamReplayStore>;
      receive: (
        device: MachineLinkDevice,
        envelope: PostEnvelope,
      ) => Promise<PostDeliveryResult>;
      /** Called at the native write, after every queued wait and recipient check. */
      release: (
        envelope: PostEnvelope,
        source: MachineLinkCaller | "relay" | undefined,
      ) => Promise<PostDeliveryResult | undefined>;
      /** Deliver one relay-authored reply to its original sender. */
      disposition: (
        original: PostEnvelope,
        reply: PostEnvelope,
      ) => Promise<PostDeliveryResult>;
      /** Arm the Durable Object alarm for Carrier/Watchdog progress. */
      scheduleWake: (at: number) => Promise<void>;
      /** The host's failure log for refused dials and closed links. */
      report: (operation: string, cause: unknown) => void;
    }>,
  ) {
    // Keep Carrier's envelope unchanged: older releases ignore this extra table.
    this.owner.sql.exec(hostSchema.createHubMachineMailAuthority);
    // Refusals already answered to their sender, who needs no notice as well.
    // A row lasts as long as the dead letter it answers for: every alarm reads
    // that letter again, and Carrier keeps it until the link is erased.
    this.owner.sql.exec(hostSchema.createHubMachineMailRefused);
    this.custodyRoutes = {
      agentMail: definePostRoute({
        addressKind: "machineLinkAgent",
        deadlineMs: custodyDeadlineMs,
        address: custodyAddress,
        event: BirdDogMailSchema,
        name: ({ agentId }) => agentId,
        namespace: {
          getByName: () => ({
            deliver: (envelope) => this.deliverToSocket(envelope),
          }),
        },
      }),
      machineLinkDisposition: definePostRoute({
        addressKind: "machineLinkAgent",
        address: custodyAddress,
        event: machineDispositionEnvelope.fields.event,
        name: ({ agentId }) => agentId,
        namespace: {
          getByName: () => ({
            deliver: async (envelope) => {
              const typed = Schema.decodeUnknownSync(
                machineDispositionEnvelope,
                { onExcessProperty: "error" },
              )(envelope);
              return await this.options.disposition(typed.event.original, {
                key: typed.key,
                kind: "agentMail",
                address: typed.address,
                event: typed.event.reply,
              });
            },
          }),
        },
      }),
    };
    context.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    this.router = new Hono().get(
      "/api/teams/:teamId/local/mesh/:deviceId/connect",
      async (context) => {
        if (context.req.param("teamId") !== options.teamId)
          return context.body(null, 403);
        const request = context.req.raw;
        const deviceId = context.req.param("deviceId");
        try {
          const device = await options.authorize(deviceId);
          const keyId = await verifySeamRequest(
            await importSeamVerifiers({ [deviceId]: device.publicKey }),
            machineLinkAudience(options.teamId, deviceId),
            request.method,
            request.url,
            request.headers.get(seamHeader),
            null,
            await this.replayStore(),
          );
          if (keyId !== deviceId) return context.body(null, 403);
          // Seam verifies the signed path and query before we decide whether
          // this client speaks the one supported wire contract.
          const versions = new URL(request.url).searchParams.getAll("version");
          if (
            versions.length !== 1 ||
            versions[0] !== machineLinkProtocolVersion
          )
            return context.body("upgrade fungi", 426, {
              "x-fungi-machine-link-action": "upgrade fungi",
            });
          if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
            return context.body(null, 426);
          const pair = new WebSocketPair();
          // celld owns attachment persistence only after native acceptance.
          // A pre-accept write lives in JS but disappears on a cold wake.
          createMachineLinkSockets(this.context, deviceId).accept(pair[1]);
          pair[1].serializeAttachment({
            deviceId,
            fenceEpoch: device.fenceEpoch,
          });
          const response = new Response(null, {
            status: 101,
            webSocket: pair[0],
          });
          this.context.waitUntil(this.connected(pair[1], deviceId));
          return response;
        } catch (cause) {
          this.options.report("machine-link.dial", cause);
          return context.body(null, 403);
        }
      },
    );
  }

  fetch(request: Request): Promise<Response> {
    return Promise.resolve(this.router.fetch(request));
  }

  private replayStore(): Promise<SeamReplayStore> {
    this.replayRuntime ??= this.options.replay();
    return this.replayRuntime;
  }

  /** Start the fresh socket and then hand durable rows to its live channel. */
  async connected(socket: WebSocket, deviceId: string): Promise<void> {
    this.deviceId = deviceId;
    await this.publishDirectory(socket, deviceId);
    await this.releaseCustody();
    await this.drainCustody();
    await this.stageUndeliverableReplies();
    await this.drainCustody();
  }

  private async publishDirectory(
    socket: WebSocket,
    deviceId: string,
    senderId?: string,
  ): Promise<void> {
    this.deviceId = deviceId;
    // Ordered before the addressed operation, but its metadata ACK is not a
    // prerequisite for work admission (including the deliberately lost ACK).
    const agents = await this.options.directory();
    this.context.waitUntil(
      this.channel(socket, deviceId)
        .deliver({
          key: `directory:${correlationKey()}`,
          kind: "machineDirectory",
          address: { teamId: this.options.teamId, deviceId },
          event: machineDirectoryOf(agents, senderId),
        })
        .then(
          () => undefined,
          (cause: unknown) => {
            this.options.report("machine-link.directory", cause);
            socket.close(4000, "directory unavailable");
          },
        ),
    );
  }

  private channel(socket: WebSocket, deviceId: string): Channel {
    let channel = this.channels.get(socket);
    if (channel === undefined) {
      // Native stream ordering survives asynchronous authority pulls. Bound
      // writes to the combined send/receive budgets independently of receipt
      // timeouts; this is not a custody or retry queue.
      const writer = new WritableStream<SocketWrite>(
        {
          write: async (write: SocketWrite) => {
            // A per-letter refusal/outage must not poison the socket's writer.
            await this.writeFrame(socket, deviceId, write).catch(
              (cause: unknown) => {
                write.failure = cause;
              },
            );
          },
        },
        new CountQueuingStrategy({ highWaterMark: 2 * maximumInFlight }),
      ).getWriter();
      channel = createMachineLinkPostChannel({
        limits: {
          maxInFlight: maximumInFlight,
          maxFrameBytes: 512 * 1024,
          acknowledgmentMs: 10_000,
        },
        send: async (frame, envelope) => {
          // A receipt timeout releases Post custody, not a still-blocked
          // native write. Enforce the stream's bound before enqueueing again.
          if (writer.desiredSize === null || writer.desiredSize <= 0)
            throw new MachineLinkPostUnavailable({ reason: "busy" });
          const write: SocketWrite =
            envelope === undefined ? { frame } : { frame, envelope };
          await writer.write(write);
          if ("failure" in write) throw write.failure;
        },
        receive: async (envelope) => {
          const device = await this.authorizeSocket(socket, deviceId);
          try {
            return await this.options.receive(device, envelope);
          } catch (cause) {
            throw new PostNotCarried("Machine link post not carried", {
              cause,
            });
          }
        },
      });
      this.channels.set(socket, channel);
    }
    return channel;
  }

  /** Check the socket and the letter's release, then send its frame. */
  private async writeFrame(
    socket: WebSocket,
    deviceId: string,
    { frame, envelope }: SocketWrite,
  ): Promise<void> {
    await this.authorizeSocket(socket, deviceId);
    if (envelope?.kind === "agentMail") {
      const row = this.owner.sql
        .exec(
          "SELECT source FROM hub_machine_mail_authority WHERE mail_key = ?",
          envelope.key,
        )
        .toArray()[0];
      const source =
        row === undefined
          ? undefined
          : mailSourceSchema.parse(
              JSON.parse(z.object({ source: z.string() }).parse(row).source),
            );
      const refusal = await this.options.release(envelope, source);
      if (refusal !== undefined) throw new ReleaseRefused(refusal);
    }
    socket.send(frame);
  }

  async deliver(
    deviceId: string,
    envelope: PostEnvelope,
    options: Readonly<{
      refuseDuplicate?: boolean;
      source?: MachineLinkCaller | "relay";
    }> = {},
  ): Promise<PostDeliveryResult> {
    this.deviceId = deviceId;
    await this.options.authorize(deviceId);
    const links = createMachineLinkSockets(this.context, deviceId);
    const socket = this.context
      .getWebSockets(`machine-link:${deviceId}`)
      .find((candidate) => links.isCurrent(candidate));
    const typedEnvelope = Schema.decodeUnknownSync(
      Schema.Union([machineMailEnvelope, machineAgentEnvelope]),
    )(envelope);
    if (typedEnvelope.kind === "machineAgent")
      return await this.deliverLiveOperation(deviceId, socket, typedEnvelope);
    return await this.answerCustodyMail(
      socket,
      typedEnvelope,
      options.refuseDuplicate === true,
      options.source,
    );
  }

  /** Take custody, and remember a refusal this answer itself tells the sender. */
  private async answerCustodyMail(
    socket: WebSocket | undefined,
    envelope: Schema.Schema.Type<typeof machineMailEnvelope>,
    refuseDuplicate: boolean,
    source: MailSource | undefined,
  ): Promise<PostDeliveryResult> {
    // Without a socket no answer can come while this caller waits.
    if (socket !== undefined) this.awaited.add(envelope.key);
    try {
      const result = await this.deliverCustodyMail(
        socket,
        envelope,
        refuseDuplicate,
        source,
      );
      if (
        result !== "accepted" &&
        result !== "duplicate" &&
        result !== "refused" &&
        result.status === "refused"
      )
        this.owner.sql.exec(
          "INSERT OR IGNORE INTO hub_machine_mail_refused(mail_key) VALUES (?)",
          envelope.key,
        );
      return result;
    } finally {
      this.awaited.delete(envelope.key);
    }
  }

  private async deliverLiveOperation(
    deviceId: string,
    socket: WebSocket | undefined,
    envelope: Schema.Schema.Type<typeof machineAgentEnvelope>,
  ): Promise<PostDeliveryResult> {
    if (socket === undefined)
      throw new MachineLinkPostUnavailable({ reason: "closed" });
    await this.publishDirectory(socket, deviceId);
    return await this.channel(socket, deviceId).deliver(envelope);
  }

  private async deliverCustodyMail(
    socket: WebSocket | undefined,
    envelope: Schema.Schema.Type<typeof machineMailEnvelope>,
    refuseDuplicate: boolean,
    source: MailSource | undefined,
  ): Promise<PostDeliveryResult> {
    const { post } = await this.custody();
    const existing = post.read(envelope.key);
    if (existing !== undefined) {
      if (refuseDuplicate) return "refused";
      this.owner.transactionSync(() => {
        post.send(envelope);
      });
      // A pending row may be in a running drain right now (a reconnect
      // redelivering it): with a live device, wait for custody, then answer.
      if (existing.state !== "pending" || socket === undefined)
        return previousCustodyReceipt(existing);
      await this.drainCustody();
      this.receipts.delete(envelope.key);
      return previousCustodyReceipt(post.read(envelope.key) ?? existing);
    }
    const duplicate = this.owner.transactionSync(() => {
      if (post.read(envelope.key) !== undefined) return true;
      post.send(envelope);
      if (source !== undefined)
        this.owner.sql.exec(
          "INSERT INTO hub_machine_mail_authority(mail_key,source) VALUES (?,?)",
          envelope.key,
          JSON.stringify(source),
        );
      return false;
    });
    if (duplicate) {
      if (refuseDuplicate) return "refused";
      const raced = post.read(envelope.key);
      return raced === undefined
        ? recipientOffline
        : previousCustodyReceipt(raced);
    }
    await this.options.scheduleWake(Date.now());
    if (socket === undefined) return recipientOffline;
    await this.drainCustody();
    const receipt = this.receipts.get(envelope.key);
    this.receipts.delete(envelope.key);
    return receipt ?? recipientOffline;
  }

  /** Run due Carrier work; expired rows remain visible as Carrier dead letters. */
  async alarm(): Promise<void> {
    await this.drainCustody();
    await this.stageUndeliverableReplies();
    await this.drainCustody();
  }

  /** Turn each terminal incoming-mail row into a durable reply outbox row. */
  private async stageUndeliverableReplies(): Promise<void> {
    const { post } = await this.custody();
    let cursor: string | undefined;
    do {
      const page = post.deadLetters(64, cursor);
      for (const letter of page.letters)
        this.stageUndeliverableReply(post, letter);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
  }

  private stageUndeliverableReply(
    post: PostRuntime<Record<string, PostRegistryRoute>>,
    letter: MachineLinkDeadLetter,
  ): void {
    const row = post.read(letter.envelope.key);
    const failure = machineWorkRefusalText(
      row?.state === "dead" ? row.receipt : undefined,
    );
    if (
      (letter.reason !== "exhausted" &&
        letter.reason !== "expired" &&
        failure === undefined) ||
      letter.envelope.kind !== "agentMail"
    )
      return;
    const original = Schema.decodeUnknownSync(machineMailEnvelope, {
      onExcessProperty: "error",
    })(letter.envelope);
    if (
      original.event.reply !== undefined ||
      original.event.from.kind !== "agent"
    )
      return;
    const replyKey = `${original.key}:reply:0`;
    // A row held before the door refused long keys. Sending this would throw
    // and stop the notices of every dead letter after it.
    if (replyKey.length > BIRD_DOG_MAIL_KEY_MAX_LENGTH) {
      this.options.report(
        "machine-link.notice_key_too_long",
        new RangeError("notice_key_too_long"),
      );
      return;
    }
    if (post.read(replyKey) !== undefined || this.senderHeard(original.key))
      return;
    const notice = undeliverableReply(original.event, Date.now());
    const reply: PostEnvelope = {
      key: replyKey,
      kind: "agentMail",
      address: {
        scopeId: original.address.scopeId,
        agentId: original.event.from.agentId,
      },
      event:
        failure === undefined
          ? notice
          : {
              ...notice,
              content: `Work refused before delivery. ${failure}`,
            },
    };
    const disposition: PostEnvelope = {
      key: replyKey,
      kind: "machineLinkDisposition",
      address: reply.address,
      event: { original, reply: reply.event },
    };
    this.owner.transactionSync(() => {
      if (post.read(replyKey) === undefined) post.send(disposition);
    });
  }

  /** Whether the sender has this letter's refusal, or is about to. */
  private senderHeard(key: string): boolean {
    return (
      this.awaited.has(key) ||
      this.owner.sql
        .exec(
          "SELECT mail_key FROM hub_machine_mail_refused WHERE mail_key = ?",
          key,
        )
        .toArray().length > 0
    );
  }

  /** An open socket with the current authority pin, not proof of Agent execution. */
  connection(
    deviceId: string,
    fenceEpoch: number,
  ): "connected" | "disconnected" {
    const connected = this.context
      .getWebSockets(`machine-link:${deviceId}`)
      .some((socket) => {
        if (socket.readyState !== WebSocket.OPEN) return false;
        const pin = attachmentSchema.safeParse(socket.deserializeAttachment());
        return (
          pin.success &&
          pin.data.deviceId === deviceId &&
          pin.data.fenceEpoch === fenceEpoch
        );
      });
    return connected ? "connected" : "disconnected";
  }

  /** Expose terminal custody rows for the device-owned diagnostic surface. */
  async deadLetters(afterKey?: string) {
    const { post } = await this.custody();
    return post.deadLetters(64, afterKey);
  }

  /** Prove a disposition is still present in this link's durable Post outbox. */
  async hasStagedDisposition(
    deviceId: string,
    original: PostEnvelope,
    reply: PostEnvelope,
  ): Promise<boolean> {
    this.deviceId = deviceId;
    await this.options.authorize(deviceId);
    const identity = { teamId: this.options.teamId, deviceId };
    const requested = machineLinkDisposition(identity, original, reply);
    if (requested === undefined) return false;
    const { post } = await this.custody();
    const row = post.read(requested.reply.key);
    if (row?.state !== "pending") return false;
    try {
      const staged = Schema.decodeUnknownSync(machineDispositionEnvelope, {
        onExcessProperty: "error",
      })(row.envelope);
      const stagedDisposition = machineLinkDisposition(
        identity,
        staged.event.original,
        {
          key: staged.key,
          kind: "agentMail",
          address: staged.address,
          event: staged.event.reply,
        },
      );
      return (
        stagedDisposition !== undefined &&
        JSON.stringify(stagedDisposition) === JSON.stringify(requested)
      );
    } catch {
      return false;
    }
  }

  private async deliverToSocket(
    envelope: PostEnvelope,
  ): Promise<PostDeliveryResult> {
    const deviceId = this.deviceId;
    if (deviceId === undefined)
      throw new MachineLinkPostUnavailable({ reason: "closed" });
    const links = createMachineLinkSockets(this.context, deviceId);
    const socket = this.context
      .getWebSockets(`machine-link:${deviceId}`)
      .find((candidate) => links.isCurrent(candidate));
    if (socket === undefined)
      throw new MachineLinkPostUnavailable({ reason: "closed" });
    const { event: mail } =
      Schema.decodeUnknownSync(machineMailEnvelope)(envelope);
    // The machine admits mail only from an Agent on its latest list.
    await this.publishDirectory(
      socket,
      deviceId,
      mail.from.kind === "agent" ? mail.from.agentId : undefined,
    );
    let result: PostDeliveryResult;
    try {
      result = await this.channel(socket, deviceId).deliver(envelope);
    } catch (cause) {
      if (
        !(cause instanceof MachineLinkPostUnavailable) ||
        !(cause.cause instanceof ReleaseRefused)
      )
        throw cause;
      result = cause.cause.result;
    }
    this.receipts.set(envelope.key, result);
    return result;
  }

  private async custody() {
    this.custodyRuntime ??= this.createCustody();
    return await this.custodyRuntime;
  }

  private async createCustody() {
    const postRef: PostRuntimeCell = { current: undefined };
    const watchdog: WatchdogRuntime = await Watchdog.make({
      owner: this.owner,
      isAlive: () => Promise.resolve(false),
      retryPolicy: (job) => {
        const post = postRef.current;
        if (post === undefined)
          throw new Error("Carrier Post runtime is not initialized");
        return post.retryPolicy(job);
      },
      execute: (job, signal, attempt) => {
        const post = postRef.current;
        if (post === undefined)
          throw new Error("Carrier Post runtime is not initialized");
        return post.execute(job, attempt, signal);
      },
      wake: {
        recompute: async () => {
          const now = Date.now();
          const state = await watchdog.wakeState(now);
          const at = state.pending ? now : state.nextWakeAt;
          if (at !== null) await this.options.scheduleWake(at);
        },
      },
    });
    const post = createPost({
      routes: this.custodyRoutes,
      owner: this.owner,
      transactional: watchdog.transactional,
      now: Date.now,
      scheduleWake: this.options.scheduleWake,
    });
    postRef.current = post;
    return { post, watchdog };
  }

  private async releaseCustody(): Promise<void> {
    const { post } = await this.custody();
    let cursor: string | undefined;
    do {
      cursor = await post.releaseNow(64, cursor);
    } while (cursor !== undefined);
  }

  /**
   * One drain at a time. An alarm can start a drain while deliver() awaits;
   * Watchdog answers a second concurrent tick "busy", which would end that
   * drain before the job it holds settles and lose the receipt. Callers wait
   * for the running drain, then drain again for anything it left.
   */
  private drainCustody(): Promise<void> {
    // The permit is released on failure too; the caller still gets the cause.
    return Effect.runPromise(
      this.drainLock.withPermits(1)(
        Effect.tryPromise({
          try: () => this.drainCustodyOnce(),
          catch: (cause) => cause,
        }),
      ),
    );
  }

  private async drainCustodyOnce(): Promise<void> {
    const { watchdog } = await this.custody();
    for (let count = 0; count < 64; count += 1) {
      const tick = await watchdog.tick();
      if (tick.status !== "settled" && tick.status !== "requeued") break;
    }
    const now = Date.now();
    const state = await watchdog.wakeState(now);
    const at = state.pending ? now : state.nextWakeAt;
    if (at !== null) await this.options.scheduleWake(at);
  }

  async message(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    // Cold-wake recovery can retire this socket before its queued message runs.
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      const { deviceId } = attachmentSchema.parse(
        socket.deserializeAttachment(),
      );
      this.deviceId = deviceId;
      if (!createMachineLinkSockets(this.context, deviceId).isCurrent(socket)) {
        socket.close(4001, "replaced");
        return;
      }
      await this.authorizeSocket(socket, deviceId);
      const text = z.string().safeParse(message);
      if (!text.success) {
        socket.close(4002, "text required");
        return;
      }
      await this.channel(socket, deviceId).receive(text.data);
    } catch (cause) {
      // Without a receipt the sender's own timeout and retry apply, and the
      // other work on this link goes on.
      if (cause instanceof PostNotCarried)
        this.options.report("machine-link.receive", cause.cause);
      else this.#fail(socket, cause);
    }
  }

  close(socket: WebSocket): void {
    this.channels.get(socket)?.close();
    this.channels.delete(socket);
  }

  // A message that is no frame, or a device that lost its authority, ends this
  // link: the device sees a private-range close, then reconnects with a fresh dial.
  #fail(socket: WebSocket, cause: unknown): void {
    this.options.report("machine-link.message", cause);
    this.close(socket);
    socket.close(4000, "machine link unavailable");
  }

  private async authorizeSocket(socket: WebSocket, deviceId: string) {
    const attachment = attachmentSchema.parse(socket.deserializeAttachment());
    const device = await this.options
      .authorize(deviceId)
      .catch((cause: unknown) => {
        this.close(socket);
        socket.close(4003, "authority unavailable");
        throw cause;
      });
    if (
      attachment.deviceId !== deviceId ||
      attachment.fenceEpoch !== device.fenceEpoch ||
      !createMachineLinkSockets(this.context, deviceId).isCurrent(socket)
    ) {
      this.close(socket);
      socket.close(4003, "authority changed");
      throw new MachineLinkPostUnavailable({ reason: "closed" });
    }
    return device;
  }

  /** A delayed old fence cannot retire a fresh connection at the current epoch. */
  fence(fenceEpoch: number, live: boolean): void {
    for (const socket of this.context.getWebSockets()) {
      const pin = attachmentSchema.safeParse(socket.deserializeAttachment());
      if (
        !pin.success ||
        pin.data.fenceEpoch < fenceEpoch ||
        (!live && pin.data.fenceEpoch === fenceEpoch)
      ) {
        this.close(socket);
        socket.close(4003, "authority changed");
      }
    }
  }

  /** Authorized physical erasure retires even hibernated sockets, at any epoch. */
  retireForErasure(): void {
    for (const socket of this.context.getWebSockets()) {
      this.close(socket);
      socket.close(4003, "erased");
    }
  }
}
