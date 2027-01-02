import { createHash } from "node:crypto";
import { Hono } from "hono";
import * as Schema from "effect/Schema";
import {
  birdDogKeyLeavesRoom,
  BirdDogMailSchema,
} from "@fungi.computer/bird-dog/effect";
import type { SeamReplayStore } from "@fungi.computer/seam";
import {
  agentMailAddressSchema,
  machineAgentOperationSchema,
  machineAnswersOwnWork,
  machineDirectoryOf,
  MachineLinkPostUnavailable,
  machineModesSchema,
  machineModeWithin,
  machineSpokenMeta,
  machineWorkRefusal,
  machineWorkRefusalReceipt,
  type MachineAgentOperation,
} from "@fungi.computer/seam/machine-link-protocol";
import type {
  PostDeliveryResult,
  PostEnvelope,
} from "@fungi.computer/carrier/post";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import {
  machineLinkFenceFactSchema,
  machineLinkIdentitySchema,
  machineLinkName,
  MachineLinkRefused,
  type MachineLinkAuthority,
  type MachineLinkCaller,
  type MachineLinkFenceFact,
  type MachineLinkFenceResult,
  type MachineLinkIdentity,
} from "./authority.js";
import type { MachineAgentHome } from "./home.js";
import { machineLinkDisposition } from "./disposition.js";
import { MachineLinkHost } from "./host.js";

const pinKey = "machine-link:identity";
const modesKey = "machine-link:modes";

function isRetainedRelayFence(
  target: MachineLinkIdentity,
  relay: MachineLinkIdentity,
  fence: MachineLinkFenceFact | null,
): boolean {
  return (
    relay.teamId === target.teamId &&
    relay.deviceId !== target.deviceId &&
    fence !== null &&
    fence.teamId === relay.teamId &&
    fence.deviceId === relay.deviceId
  );
}

/** The Durable Object state a machine link needs from its host class. */
export type MachineLinkState = Pick<
  DurableObjectState,
  "getWebSockets" | "acceptWebSocket" | "setWebSocketAutoResponse" | "waitUntil"
> &
  Readonly<{
    storage: WatchdogSqliteOwner &
      Pick<DurableObjectStorage, "get" | "put" | "setAlarm">;
  }>;

/** The host's own storage erasure, so readback matches its other owners. */
export type MachineLinkStorageErasure<Readback> = Readonly<{
  erased(): Promise<boolean>;
  erase(): Promise<Readback>;
  read(): Promise<Readback>;
}>;

/**
 * One device's link inside its own Durable Object. The host's DO class
 * delegates every entry point here. Identity is pinned on the first live
 * answer and every act rereads the host's authority; nothing is written
 * before the host says the device is live.
 */
export function createMachineLink<Readback>(
  state: MachineLinkState,
  options: Readonly<{
    authority: Omit<MachineLinkAuthority, "deliverControlFact">;
    /** Whether this DO is the canonical owner for the identity. */
    addressed: (identity: MachineLinkIdentity) => boolean;
    erasure: MachineLinkStorageErasure<Readback>;
    report: (operation: string, cause: unknown) => void;
  }>,
) {
  MachineLinkHost.reconnectUnattached(state);
  const { authority } = options;
  let host: MachineLinkHost | undefined;
  let replayStore: Promise<SeamReplayStore> | undefined;

  const openReplayStore = (): Promise<SeamReplayStore> => {
    replayStore ??= import("@fungi.computer/computer").then(
      ({ createLocalBackendReplayStore }) =>
        // One device per machine-link Durable Object, so one backend share.
        createLocalBackendReplayStore(state.storage, "machine-link"),
    );
    return replayStore;
  };

  const match = (identity: MachineLinkIdentity) => {
    if (!options.addressed(identity))
      throw new MachineLinkRefused("actor_not_allowed");
  };

  const savedIdentity = async () => {
    const raw = await state.storage.get(pinKey);
    return raw === undefined ? null : machineLinkIdentitySchema.parse(raw);
  };

  const current = async (input: MachineLinkIdentity) => {
    const proposed = machineLinkIdentitySchema.parse(input);
    const saved = await savedIdentity();
    if (saved !== null && machineLinkName(saved) !== machineLinkName(proposed))
      throw new MachineLinkRefused("actor_not_allowed");
    const identity = saved ?? proposed;
    match(identity);
    if (await options.erasure.erased())
      throw new MachineLinkPostUnavailable({ reason: "closed" });
    // Pinned address only. Neither a forwarding header nor caller-provided key
    // can lend authority to this link.
    const facts = await authority.admitDevice(identity);
    if (!facts.live) throw new MachineLinkPostUnavailable({ reason: "closed" });
    match(facts);
    if (
      facts.teamId !== identity.teamId ||
      facts.deviceId !== identity.deviceId
    )
      throw new MachineLinkRefused("actor_not_allowed");
    // First product write is after the host's independent live decision.
    if (saved === null) await state.storage.put(pinKey, identity);
    return facts;
  };

  const mail = (envelope: PostEnvelope) => {
    const address = Schema.decodeUnknownSync(agentMailAddressSchema, {
      onExcessProperty: "error",
    })(envelope.address);
    const body = Schema.decodeUnknownSync(BirdDogMailSchema, {
      onExcessProperty: "error",
    })(envelope.event);
    return { address, mail: body };
  };

  const deliverUndeliverable = async (
    identity: MachineLinkIdentity,
    rawOriginal: PostEnvelope,
    rawReply: PostEnvelope,
  ): Promise<PostDeliveryResult> => {
    const checked = machineLinkDisposition(identity, rawOriginal, rawReply);
    if (checked === undefined) return "refused";
    return await authority.deliverUndeliverable(
      identity,
      checked.original,
      checked.reply,
    );
  };

  /**
   * The link's own sender check, whatever the host answered: the facts must
   * name the caller and actor it saw, a hosted caller must be hosted, and a
   * device caller must be an Agent homed on that live device, same member.
   */
  const checkedTarget = async (
    identity: MachineLinkIdentity,
    caller: MachineLinkCaller,
    agentId: string,
    requesterAgentId: string | null,
  ) => {
    const facts = await authority.resolveTarget(
      identity,
      caller,
      agentId,
      requesterAgentId,
    );
    if (
      facts.teamId !== identity.teamId ||
      facts.callerAgentId !== caller.agentId ||
      facts.targetAgentId !== agentId ||
      facts.actorAgentId !== (requesterAgentId ?? caller.agentId)
    )
      throw new MachineLinkRefused("actor_not_allowed");
    if (caller.kind === "hosted" || caller.kind === "hub") {
      // The Hub authors a channel letter for an Agent that lives on a machine,
      // so only a hosted caller must live on the Hub.
      if (caller.kind === "hosted" && facts.callerHome.kind !== "hosted")
        throw new MachineLinkRefused("actor_not_allowed");
      return facts;
    }
    const source = await authority.admitDevice({
      teamId: identity.teamId,
      deviceId: caller.deviceId,
    });
    if (
      !source.live ||
      source.teamId !== identity.teamId ||
      source.deviceId !== caller.deviceId ||
      facts.callerHome.kind !== "machine" ||
      facts.callerHome.deviceId !== source.deviceId
    )
      throw new MachineLinkRefused("actor_not_allowed");
    return facts;
  };

  const receive = async (
    identity: MachineLinkIdentity,
    envelope: PostEnvelope,
  ): Promise<PostDeliveryResult> => {
    const { memberId } = await current(identity);
    // The same list this device is sent on connect, read when it asks: an Agent
    // that joined since then is otherwise unknown until mail arrives from it.
    if (envelope.kind === "machineDirectory")
      return {
        status: "accepted",
        receipt: machineDirectoryOf(await authority.directory(identity)),
      };
    if (envelope.kind === "machineModes") {
      // Every field this reader knows stays strict: a mode it does not know is
      // still refused. A word it has never heard of is dropped instead, so a
      // program newer than this Hub is never refused for ever, and only the
      // words read here are written down.
      await state.storage.put(
        modesKey,
        Schema.decodeUnknownSync(machineModesSchema)(envelope.event),
      );
      return "accepted";
    }
    if (envelope.kind !== "agentMail") return "refused";
    const { address, mail: body } = mail(envelope);
    if (body.from.kind !== "agent") return "refused";
    const caller: MachineLinkCaller = {
      kind: "device",
      deviceId: identity.deviceId,
      agentId: body.from.agentId,
    };
    const target = await checkedTarget(
      identity,
      caller,
      address.agentId,
      null,
    ).catch(async (cause: unknown) => {
      // A confirmed refusal is about the sender too. A still-listed recipient
      // cannot make a removed/replaced sender valid on a later retry.
      if (
        cause instanceof MachineLinkRefused &&
        cause.reason === "actor_not_allowed"
      )
        return undefined;
      // A host may call its refusal an outage; its list says which one it was.
      const agents = await authority.directory(identity);
      if (agents.some(({ agentId }) => agentId === address.agentId))
        throw cause;
      return undefined;
    });
    if (target === undefined) {
      options.report(
        "machine-link.mail-refused",
        new MachineLinkRefused("actor_not_allowed"),
      );
      return {
        status: "refused",
        receipt: machineWorkRefusalReceipt("removed"),
      };
    }
    if (
      envelope.key !== body.key ||
      address.scopeId !== target.teamId ||
      address.agentId !== body.to.agentId
    )
      return "refused";
    // Held or admitted, a longer key would break the mail that answers it.
    if (!birdDogKeyLeavesRoom(body))
      return {
        status: "refused",
        receipt: machineWorkRefusalReceipt("unacceptable"),
      };
    // The machine's own software wrote this mail. It may say that its member
    // asked for the work, and speak for nobody else.
    const { meta, ...spoken } = body;
    const own = machineSpokenMeta(meta, memberId);
    return await authority.deliverHome(identity, caller, target, {
      ...envelope,
      event: own === undefined ? spoken : { ...spoken, meta: own },
    });
  };

  /**
   * Whether the machine last said this Agent may do more than a person approved
   * for it. An Agent it said nothing about is left to the machine's own check.
   */
  const widerThanApproved = async (
    agentId: string,
    home: Extract<MachineAgentHome, { kind: "machine" }>,
  ): Promise<boolean> => {
    // A host with one owner approves by its key, whatever the mode.
    if (home.workFrom?.kind === "owner") return false;
    const saved = await state.storage.get(modesKey);
    if (saved === undefined) return false;
    const stated = Schema.decodeUnknownSync(machineModesSchema)(
      saved,
    ).agents.find((agent) => agent.agentId === agentId);
    return (
      stated !== undefined &&
      (home.approvedMode === undefined ||
        !machineModeWithin(stated.mode, home.approvedMode))
    );
  };

  /**
   * What the program on this machine says it understands. A word nobody
   * knows is ignored, and silence is an older program: a host sends it
   * nothing new and asks its person to update Fungi there first.
   */
  const understands = async (): Promise<readonly string[]> => {
    const saved = await state.storage.get(modesKey);
    if (saved === undefined) return [];
    return (
      Schema.decodeUnknownSync(machineModesSchema)(saved).understands ?? []
    );
  };

  /** The same live policy at admission and again at the actual native write. */
  const admitMail = async (
    identity: MachineLinkIdentity,
    caller: MachineLinkCaller,
    agentId: string,
    envelope: PostEnvelope,
  ): Promise<PostDeliveryResult | undefined> => {
    const { address, mail: body } = mail(envelope);
    // Membership is independent of the receiving link's personal/Team setting.
    // Answers remain correlated and authenticated by the recipient's fleet.
    const first = await checkedTarget(identity, caller, agentId, null);
    let refusal = machineWorkRefusal(
      body,
      first.targetHome.kind === "machine"
        ? first.targetHome.workFrom
        : undefined,
    );
    if (refusal !== undefined)
      return {
        status: "refused",
        receipt: machineWorkRefusalReceipt(refusal),
      };
    if (
      !machineAnswersOwnWork(body) &&
      first.targetHome.kind === "machine" &&
      // A channel letter is checked against its Team's members every time,
      // whatever the link says about who may send.
      (body.from.kind === "channel-member" ||
        first.targetHome.workFrom?.kind !== "owner")
    ) {
      const members = Schema.decodeUnknownOption(
        Schema.Struct({
          workMembers: Schema.Array(Schema.String),
        }),
      )(body.meta);
      if (members._tag === "None" || members.value.workMembers.length === 0)
        refusal = "unknown";
      else if (
        !(await authority.membersCurrent(identity, members.value.workMembers))
      )
        refusal = "removed";
    }
    if (refusal !== undefined)
      return {
        status: "refused",
        receipt: machineWorkRefusalReceipt(refusal),
      };
    // Do not lend the pre-membership sender/setting read across that await.
    const facts = await checkedTarget(identity, caller, agentId, null);
    if (
      facts.targetHome.kind !== "machine" ||
      facts.targetHome.deviceId !== identity.deviceId ||
      envelope.key !== body.key ||
      address.scopeId !== facts.teamId ||
      address.agentId !== facts.targetAgentId ||
      body.to.agentId !== facts.targetAgentId ||
      !(
        (body.from.kind === "agent" &&
          body.from.agentId === facts.callerAgentId) ||
        // A member writing in their own channel of this very Team. A machine
        // may never claim it: this sender is stated by the Hub, so only a
        // caller on the Hub can carry it. Whether the link is theirs is
        // machineWorkRefusal's question and the machine's own.
        (body.from.kind === "channel-member" &&
          caller.kind === "hub" &&
          body.from.teamId === facts.teamId &&
          body.replyTo.length === 0 &&
          body.reply === undefined) ||
        (body.from.kind === "system" &&
          body.reply?.outcome === "undeliverable" &&
          body.reply.reason === "recipient_offline")
      )
    )
      return {
        status: "refused",
        receipt: machineWorkRefusalReceipt("removed"),
      };
    refusal =
      machineWorkRefusal(body, facts.targetHome.workFrom) ??
      (!machineAnswersOwnWork(body) &&
      (await widerThanApproved(facts.targetAgentId, facts.targetHome))
        ? "wider_mode"
        : undefined);
    return refusal === undefined
      ? undefined
      : {
          status: "refused",
          receipt: machineWorkRefusalReceipt(refusal),
        };
  };

  const hostFor = (input: MachineLinkIdentity) => {
    const identity = { teamId: input.teamId, deviceId: input.deviceId };
    return (host ??= new MachineLinkHost(state, state.storage, {
      teamId: identity.teamId,
      authorize: async (deviceId) => {
        if (deviceId !== identity.deviceId)
          throw new MachineLinkRefused("actor_not_allowed");
        return await current(identity);
      },
      replay: openReplayStore,
      directory: () => authority.directory(identity),
      receive: (_device, envelope) => receive(identity, envelope),
      release: async (envelope, source) => {
        const { address } = mail(envelope);
        if (source === undefined)
          return {
            status: "refused",
            receipt: machineWorkRefusalReceipt("unknown"),
          };
        if (source === "relay") {
          const home = await authority.agentHome(identity, address.agentId);
          return home?.kind === "machine" && home.deviceId === identity.deviceId
            ? undefined
            : {
                status: "refused",
                receipt: machineWorkRefusalReceipt("removed"),
              };
        }
        try {
          const refusal = await admitMail(
            identity,
            source,
            address.agentId,
            envelope,
          );
          if (refusal !== undefined) return refusal;
          // A member's own letter may have waited here for days. Ask the same
          // door once more before it is handed over: still that member, still
          // that channel, still this computer. If not, it is dropped with a
          // receipt and the member hears it in the channel he wrote in.
          const { mail: body } = mail(envelope);
          if (
            body.from.kind === "channel-member" &&
            !(await authority.channelLetterAdmitted(identity, {
              teamId: body.from.teamId,
              bindingId: body.from.bindingId,
              memberId: body.from.memberId,
              agentId: address.agentId,
            }))
          )
            return {
              status: "refused",
              receipt: machineWorkRefusalReceipt("removed"),
            };
          return undefined;
        } catch (cause) {
          if (
            !(cause instanceof MachineLinkRefused) ||
            cause.reason !== "actor_not_allowed"
          )
            throw cause; // An outage keeps Carrier custody; it is not a departure.
          return {
            status: "refused",
            receipt: machineWorkRefusalReceipt("removed"),
          };
        }
      },
      disposition: (original, reply) =>
        deliverUndeliverable(identity, original, reply),
      scheduleWake: (at) => state.storage.setAlarm(at),
      report: options.report,
    }));
  };

  const routes = new Hono().get(
    "/api/teams/:teamId/local/mesh/:deviceId/connect",
    async (context) => {
      const identity = machineLinkIdentitySchema.parse(context.req.param());
      try {
        await current(identity);
        return await hostFor(identity).fetch(context.req.raw);
      } catch {
        return context.body(null, 403);
      }
    },
  );

  const preflightErasure = async (teamId: string, deviceId: string) => {
    const identity = machineLinkIdentitySchema.parse({ teamId, deviceId });
    match(identity);
    if (await options.erasure.erased()) return;
    if (!(await authority.canErase(identity)))
      throw new MachineLinkRefused("actor_not_allowed");
  };

  return {
    fetch: (request: Request): Promise<Response> =>
      Promise.resolve(routes.fetch(request)),

    /** Mail addressed to this device's Agent, rechecked against its home. */
    async deliver(
      input: MachineLinkIdentity,
      caller: MachineLinkCaller,
      agentId: string,
      envelope: PostEnvelope,
    ): Promise<PostDeliveryResult> {
      const device = await current(input);
      if (envelope.kind !== "agentMail") return "refused";
      const { address } = mail(envelope);
      if (address.agentId !== agentId) return "refused";
      const refusal = await admitMail(device, caller, agentId, envelope);
      if (refusal !== undefined) return refusal;
      return await hostFor(device).deliver(device.deviceId, envelope, {
        source: caller,
      });
    },

    /** A relay's typed terminal reply to an Agent homed on this device. */
    async deliverRelayDisposition(
      input: MachineLinkIdentity,
      relayInput: MachineLinkIdentity,
      original: PostEnvelope,
      reply: PostEnvelope,
    ): Promise<PostDeliveryResult> {
      const device = await current(input);
      const relay = machineLinkIdentitySchema.parse(relayInput);
      const retainedRelay = await authority.currentFence(relay);
      if (!isRetainedRelayFence(device, relay, retainedRelay)) return "refused";
      const checked = machineLinkDisposition(device, original, reply);
      if (checked === undefined) return "refused";
      if (
        !(await authority.verifyRelayDisposition(
          relay,
          checked.original,
          checked.reply,
        ))
      )
        return "refused";
      const home = await authority.agentHome(
        device,
        checked.reply.address.agentId,
      );
      if (home?.kind !== "machine" || home.deviceId !== device.deviceId)
        return "refused";
      return await hostFor(device).deliver(device.deviceId, checked.reply, {
        refuseDuplicate: true,
        source: "relay",
      });
    },

    /** Attest a still-pending disposition in this device's own Post outbox. */
    async hasStagedDisposition(
      input: MachineLinkIdentity,
      original: PostEnvelope,
      reply: PostEnvelope,
    ): Promise<boolean> {
      const device = await current(input);
      return await hostFor(device).hasStagedDisposition(
        device.deviceId,
        original,
        reply,
      );
    },

    /** Read this admitted target's socket state without issuing a Local operation. */
    async connection(
      input: MachineLinkIdentity,
      caller: MachineLinkCaller,
      agentId: string,
    ) {
      const device = await current(input);
      const facts = await checkedTarget(device, caller, agentId, null);
      if (
        facts.targetHome.kind !== "machine" ||
        facts.targetHome.deviceId !== device.deviceId
      )
        throw new MachineLinkRefused("actor_not_allowed");
      return hostFor(device).connection(device.deviceId, device.fenceEpoch);
    },

    /** One finite Agent operation on this device, returning its receipt. */
    async operation(
      input: MachineLinkIdentity,
      caller: MachineLinkCaller,
      agentId: string,
      raw: MachineAgentOperation,
    ) {
      const device = await current(input);
      const operation = Schema.decodeUnknownSync(machineAgentOperationSchema, {
        onExcessProperty: "error",
      })(raw);
      const facts = await checkedTarget(
        device,
        caller,
        agentId,
        operation.type === "settlement" ? operation.requesterAgentId : null,
      );
      if (
        facts.targetHome.kind !== "machine" ||
        facts.targetHome.deviceId !== device.deviceId
      )
        throw new MachineLinkRefused("actor_not_allowed");
      const key = createHash("sha256")
        .update(
          JSON.stringify([facts.callerAgentId, facts.targetAgentId, operation]),
        )
        .digest("hex");
      const result = await hostFor(device).deliver(device.deviceId, {
        key,
        kind: "machineAgent",
        address: { scopeId: facts.teamId, agentId: facts.targetAgentId },
        event: { actorAgentId: facts.actorAgentId, operation },
      });
      if (
        result === "accepted" ||
        result === "duplicate" ||
        result === "refused" ||
        !("receipt" in result) ||
        result.status === "refused"
      )
        throw new MachineLinkRefused("unavailable");
      return result.receipt;
    },

    /**
     * What the program on this machine says it understands, for a host that
     * must not send an older one something it would refuse for ever.
     */
    understands: (identity: MachineLinkIdentity) => {
      match(machineLinkIdentitySchema.parse(identity));
      return understands();
    },

    /**
     * Apply one committed fence fact pushed by the host's producer. The fact
     * is the push; the link does not read authority back here. Sockets at an
     * older epoch close, and a not-live fact closes the current one too. The
     * per-frame live read remains the guarantee.
     */
    applyFence(raw: MachineLinkFenceFact): MachineLinkFenceResult {
      const fact = machineLinkFenceFactSchema.parse(raw);
      match(fact);
      hostFor(fact).fence(fact.fenceEpoch, fact.live);
      return { kind: "confirmed", fenceEpoch: fact.fenceEpoch };
    },

    preflightErasure,

    async eraseForTeam(teamId: string, deviceId: string) {
      await preflightErasure(teamId, deviceId);
      hostFor({ teamId, deviceId }).retireForErasure();
      return await options.erasure.erase();
    },

    readErasure: () => options.erasure.read(),

    /** Carrier terminal rows, including expired custody, remain observable for S9. */
    async deadLetters(input: MachineLinkIdentity, afterKey?: string) {
      const device = await current(input);
      return await hostFor(device).deadLetters(afterKey);
    },

    /** Reconcile durable Carrier custody after a DO alarm or physical restart. */
    async alarm() {
      const identity = await savedIdentity();
      if (identity !== null) await hostFor(identity).alarm();
    },

    async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
      const identity = await savedIdentity();
      if (identity === null) {
        socket.close(4003, "identity unavailable");
        return;
      }
      await hostFor(identity).message(socket, message);
    },

    webSocketClose(socket: WebSocket, code: number, reason: string) {
      host?.close(socket);
      socket.close(
        code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
        reason,
      );
    },

    webSocketError(socket: WebSocket) {
      host?.close(socket);
      socket.close(4000, "machine link error");
    },
  };
}

export type MachineLink = ReturnType<typeof createMachineLink>;
