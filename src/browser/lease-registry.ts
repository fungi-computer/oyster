import {
  CloudBrowserLeaseNotFound,
  CloudBrowserLeasePaused,
  type CloudBrowserFailure,
} from "./errors.js";

/**
 * The one place that binds a cloud-browser lease to the (teamId, agentId,
 * sessionId) that opened it and a handoff to the one member who may use it,
 * times idle leases out, and remembers why the host closed one so its owner is
 * told. The provider (`sessions.ts`) only knows CDP connections; it has no idea
 * which Team or Session owns one.
 * This registry is in-process (one Hub instance): see the report for why a
 * durable, cross-instance counter (the `TeamDO`-backed shape Computer
 * admission uses) is the better home for this long-term.
 */

/** A member of the lease's Team who is not the one this handoff is for. */
export class HandoffDenied extends Error {
  constructor() {
    super("This browser handoff is for another member.");
  }
}

/** The Agent Session that opened a lease. */
export type LeaseOwner = Readonly<{
  teamId: string;
  agentId: string;
  sessionId: string;
}>;

export type LeaseRecord = LeaseOwner & {
  leaseId: string;
  lastActiveAt: number;
  /**
   * Who a paused lease waits for; `null` while the Agent drives. Set by
   * `cloudBrowser.handoff`, cleared by that person's "Done". A standalone
   * Oyster's sole owner has no member id.
   */
  recipient: Readonly<{ memberId: string | null }> | null;
};

export type LeaseRegistryConfig = Readonly<{
  /** A lease idle this long is reaped. */
  idleTimeoutMs: number;
  now?: () => number;
}>;

export type LeaseRegistry = Readonly<{
  register: (leaseId: string, owner: LeaseOwner) => void;
  /**
   * Throws `CloudBrowserLeaseNotFound` for a wrong owner, unknown, or expired
   * lease. Expired records remain until the browser owner releases them for
   * provider cleanup and settlement.
   */
  touch: (leaseId: string, owner: LeaseOwner) => void;
  release: (leaseId: string) => void;
  /** Release a lease the host closed; its owner and Team are told `reason`. */
  refuse: (leaseId: string, reason: CloudBrowserFailure) => void;
  /** Why the host closed this lease, while that is remembered. */
  refusal: (leaseId: string) => CloudBrowserFailure | undefined;
  /** Leases past their idle timeout, for a reap sweep. */
  expired: () => readonly string[];
  /** When a lease becomes idle unless it is used before. */
  idleAt: (leaseId: string) => number | undefined;
  /** Read-only lookup of a held lease. */
  get: (leaseId: string) => Readonly<LeaseRecord> | undefined;
  /** `cloudBrowser.handoff`: the Agent cannot drive the lease until `resume`. */
  pause: (leaseId: string, memberId: string | null) => void;
  /** The member's "Done": the Agent may drive the lease again. */
  resume: (leaseId: string, teamId: string) => void;
  /**
   * The live view's own admission: the handoff's recipient, not Agent identity.
   * Throws `CloudBrowserLeaseNotFound` for a lease outside this Team or not
   * handed off, and `HandoffDenied` for another member of the Team.
   */
  touchAsMember: (
    leaseId: string,
    teamId: string,
    memberId: string | null,
  ) => void;
}>;

export function createLeaseRegistry(
  config: LeaseRegistryConfig,
): LeaseRegistry {
  const now = config.now ?? Date.now;
  const leases = new Map<string, LeaseRecord>();
  const refused = new Map<
    string,
    LeaseOwner & { reason: CloudBrowserFailure; at: number }
  >();
  function isExpired(lease: LeaseRecord, at: number): boolean {
    return at - lease.lastActiveAt > config.idleTimeoutMs;
  }

  function ownedBy(lease: LeaseOwner, owner: LeaseOwner): boolean {
    return (
      lease.teamId === owner.teamId &&
      lease.agentId === owner.agentId &&
      lease.sessionId === owner.sessionId
    );
  }

  return {
    register: (leaseId, owner) => {
      leases.set(leaseId, {
        ...owner,
        leaseId,
        lastActiveAt: now(),
        recipient: null,
      });
    },
    touch: (leaseId, owner) => {
      const closed = refused.get(leaseId);
      if (closed !== undefined && ownedBy(closed, owner)) throw closed.reason;
      const lease = leases.get(leaseId);
      if (lease === undefined) throw new CloudBrowserLeaseNotFound({ leaseId });
      const at = now();
      if (isExpired(lease, at))
        throw new CloudBrowserLeaseNotFound({ leaseId });
      if (!ownedBy(lease, owner))
        throw new CloudBrowserLeaseNotFound({ leaseId });
      if (lease.recipient !== null)
        throw new CloudBrowserLeasePaused({ leaseId });
      lease.lastActiveAt = at;
    },
    touchAsMember: (leaseId, teamId, memberId) => {
      const closed = refused.get(leaseId);
      if (closed?.teamId === teamId) throw closed.reason;
      const lease = leases.get(leaseId);
      if (lease === undefined) throw new CloudBrowserLeaseNotFound({ leaseId });
      const at = now();
      if (isExpired(lease, at))
        throw new CloudBrowserLeaseNotFound({ leaseId });
      if (lease.teamId !== teamId || lease.recipient === null)
        throw new CloudBrowserLeaseNotFound({ leaseId });
      if (lease.recipient.memberId !== memberId) throw new HandoffDenied();
      lease.lastActiveAt = at;
    },
    release: (leaseId) => {
      leases.delete(leaseId);
    },
    refuse: (leaseId, reason) => {
      const lease = leases.get(leaseId);
      if (lease === undefined) return;
      const { teamId, agentId, sessionId } = lease;
      leases.delete(leaseId);
      refused.set(leaseId, { teamId, agentId, sessionId, reason, at: now() });
    },
    refusal: (leaseId) => refused.get(leaseId)?.reason,
    idleAt: (leaseId) => {
      const lease = leases.get(leaseId);
      return lease && lease.lastActiveAt + config.idleTimeoutMs;
    },
    expired: () => {
      const at = now();
      // A reason is kept as long as an unused lease would have been.
      for (const [leaseId, closed] of refused)
        if (at - closed.at > config.idleTimeoutMs) refused.delete(leaseId);
      const ids: string[] = [];
      for (const lease of leases.values())
        if (isExpired(lease, at)) ids.push(lease.leaseId);
      return ids;
    },
    get: (leaseId) => leases.get(leaseId),
    pause: (leaseId, memberId) => {
      const lease = leases.get(leaseId);
      if (lease !== undefined) lease.recipient = { memberId };
    },
    resume: (leaseId, teamId) => {
      const lease = leases.get(leaseId);
      if (lease?.teamId !== teamId) return;
      lease.recipient = null;
      lease.lastActiveAt = now();
    },
  };
}
