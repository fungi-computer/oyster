import { describe, expect, it } from "vitest";
import { createLeaseRegistry } from "../../src/browser/lease-registry.js";
import {
  CloudBrowserCreditDenied,
  CloudBrowserLeaseNotFound,
  CloudBrowserLeasePaused,
} from "../../src/browser/errors.js";

const owner = Object.freeze({
  teamId: "team-1",
  agentId: "agent-1",
  sessionId: "session-1",
});
const otherSession = Object.freeze({ ...owner, sessionId: "session-2" });

function registry(now = () => 0) {
  return createLeaseRegistry({
    idleTimeoutMs: 5 * 60_000,
    now,
  });
}

describe("cloud browser lease registry", () => {
  it("refuses a call from a different Session", () => {
    const leases = registry();
    leases.register("lease-1", owner);
    expect(() => {
      leases.touch("lease-1", otherSession);
    }).toThrow(CloudBrowserLeaseNotFound);
  });

  it("refuses an unknown lease", () => {
    const leases = registry();
    expect(() => {
      leases.touch("missing", owner);
    }).toThrow(CloudBrowserLeaseNotFound);
  });

  it.each(["agent", "member"] as const)(
    "refuses expired %s access but retains the lease for cleanup",
    (door) => {
      let clock = 0;
      const leases = registry(() => clock);
      leases.register("lease-1", owner);
      clock = 6 * 60_000;
      expect(leases.expired()).toEqual(["lease-1"]);
      expect(() => {
        if (door === "agent") leases.touch("lease-1", owner);
        else leases.touchAsMember("lease-1", owner.teamId, "alice");
      }).toThrow(CloudBrowserLeaseNotFound);
      expect(leases.expired()).toEqual(["lease-1"]);
      expect(leases.get("lease-1")).toBeDefined();
      leases.release("lease-1");
      expect(leases.expired()).toEqual([]);
      expect(leases.get("lease-1")).toBeUndefined();
    },
  );

  it("never expires a lease that stays in use", () => {
    let clock = 0;
    const leases = registry(() => clock);
    leases.register("lease-1", owner);
    for (; clock <= 24 * 60 * 60_000; clock += 4 * 60_000)
      leases.touch("lease-1", owner);
    expect(leases.expired()).toEqual([]);
  });

  it("tells only the owner and its Team why the host closed a lease, for a while", () => {
    let clock = 0;
    const leases = registry(() => clock);
    const reason = new CloudBrowserCreditDenied({
      teamId: owner.teamId,
      closed: true,
    });
    leases.register("lease-1", owner);
    leases.refuse("lease-1", reason);
    expect(() => {
      leases.touch("lease-1", owner);
    }).toThrow(reason);
    expect(() => {
      leases.touchAsMember("lease-1", owner.teamId, "alice");
    }).toThrow(reason);
    expect(() => {
      leases.touch("lease-1", otherSession);
    }).toThrow(CloudBrowserLeaseNotFound);
    expect(() => {
      leases.touchAsMember("lease-1", "other-team", "alice");
    }).toThrow(CloudBrowserLeaseNotFound);
    clock = 6 * 60_000;
    leases.expired();
    expect(leases.refusal("lease-1")).toBeUndefined();
  });

  it("pauses a lease for handoff and blocks the Agent until resume", () => {
    const leases = registry();
    leases.register("lease-1", owner);
    leases.pause("lease-1", "alice");
    expect(() => {
      leases.touch("lease-1", owner);
    }).toThrow(CloudBrowserLeasePaused);
    leases.resume("lease-1", owner.teamId);
    expect(() => {
      leases.touch("lease-1", owner);
    }).not.toThrow();
  });

  it("only lets the named member touch a paused lease", () => {
    const leases = registry();
    leases.register("lease-1", owner);
    leases.pause("lease-1", "alice");
    expect(() => {
      leases.touchAsMember("lease-1", owner.teamId, "alice");
    }).not.toThrow();
    expect(() => {
      leases.touchAsMember("lease-1", owner.teamId, "bob");
    }).toThrow("another member");
    expect(() => {
      leases.touchAsMember("lease-1", "other-team", "alice");
    }).toThrow(CloudBrowserLeaseNotFound);
  });

  it("releases a lease so it is no longer available", () => {
    const leases = registry();
    leases.register("lease-1", owner);
    leases.release("lease-1");
    expect(leases.get("lease-1")).toBeUndefined();
    expect(() => {
      leases.touch("lease-1", owner);
    }).toThrow(CloudBrowserLeaseNotFound);
  });
});
