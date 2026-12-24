import { describe, expect, it, vi } from "vitest";
import {
  reportBootPage,
  type BootCapabilityGrant,
  type BootCapabilityStore,
  type BootPageReportInput,
} from "../../src/boot-capability.js";
import { bootUiSchema } from "../../src/boot-gate.js";
import type {
  BootPageResult,
  BootPageTarget,
  BootPageTicket,
} from "../../src/browser/boot.js";

/**
 * One UI page check for a Release, for every host: issue a short-lived
 * capability, open the pinned boot page, revoke, and report the outcome in
 * the boot gate's vocabulary. Inconclusive runs are not_checked with their
 * code; a mount failure carries diagnostics sanitized by the gate's schema.
 */

const ui = bootUiSchema.parse({
  identity: {
    appId: "app_report",
    releaseId: "rel_report01",
    surfaceId: "host-boot",
  },
  base: "./",
  assets: [
    {
      path: "/index.html",
      contentType: "text/html; charset=utf-8",
      artifactRef: "artifact:report.ui-1",
      digest: `sha256:${"d".repeat(64)}`,
    },
  ],
});

function input(overrides: Partial<BootPageReportInput> = {}) {
  const grants: BootCapabilityGrant[] = [];
  const revoked: string[] = [];
  const capabilities: BootCapabilityStore = {
    issue: (grant) => {
      grants.push(grant);
      return Promise.resolve();
    },
    resolve: () => Promise.resolve(null),
    revoke: (id) => {
      revoked.push(id);
      return Promise.resolve();
    },
  };
  const tickets: BootPageTicket[] = [];
  const check = vi.fn<(target: BootPageTarget) => Promise<BootPageResult>>(
    async (target) => {
      tickets.push(await target.begin());
      return { kind: "mounted" };
    },
  );
  const all: BootPageReportInput = {
    origin: "https://apps.example.test",
    readUi: () => Promise.resolve(ui),
    bucket: { head: () => Promise.resolve({ size: 12 }) },
    capabilities,
    check,
    now: () => 1_000,
    ...overrides,
  };
  return { all, grants, revoked, check, tickets };
}

describe("reportBootPage", () => {
  it("is not checked without a browser or an origin, and issues nothing", async () => {
    for (const missing of [{ check: null }, { origin: null }]) {
      const { all, grants } = input(missing);
      await expect(reportBootPage(all)).resolves.toEqual({
        kind: "not_checked",
        code: "boot_browser_binding_missing",
      });
      expect(grants).toEqual([]);
    }
  });

  it("passes a Release without a UI without opening a page", async () => {
    const { all, check, grants } = input({
      readUi: () => Promise.resolve(null),
    });
    await expect(reportBootPage(all)).resolves.toEqual({ kind: "passed" });
    expect(check).not.toHaveBeenCalled();
    expect(grants).toEqual([]);
  });

  it("passes a Release without a UI on a host without a browser", async () => {
    const { all } = input({ readUi: () => Promise.resolve(null), check: null });
    await expect(reportBootPage(all)).resolves.toEqual({ kind: "passed" });
  });

  it("opens the pinned page with the issued token, then revokes its lease", async () => {
    const { all, check, grants, revoked, tickets } = input();
    await expect(reportBootPage(all)).resolves.toEqual({ kind: "passed" });
    const [grant] = grants;
    // now() is 1_000: the deadline is 10 s on, the lease 2 s past it.
    expect(grant?.lease.expiresAt).toBe(13_000);
    const [target] = check.mock.calls[0] ?? [];
    expect(target).toMatchObject({
      origin: "https://apps.example.test",
      releaseId: "rel_report01",
      openWithinMs: 10_000,
    });
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      capability: { header: "x-oyster-boot-token" },
      deadlineAt: 11_000,
    });
    expect(tickets[0]?.capability.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(revoked).toEqual([grant?.lease.id]);
  });

  it("starts the ten-second deadline after slow asset metadata loads", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const { all, grants, tickets } = input({
        now: Date.now,
        bucket: {
          head: async () => {
            await vi.advanceTimersByTimeAsync(11_000);
            return { size: 12 };
          },
        },
      });
      await expect(reportBootPage(all)).resolves.toEqual({ kind: "passed" });
      expect(tickets[0]?.deadlineAt).toBe(1_021_000);
      expect(grants[0]?.lease.expiresAt).toBe(1_023_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the deadline and the lease only when the browser is open", async () => {
    let clock = 1_000;
    const { all, grants, revoked } = input({
      now: () => clock,
      openWithinMs: 240_000,
      check: async (target) => {
        expect(target.openWithinMs).toBe(240_000);
        // The browser downloads for two minutes.
        clock += 120_000;
        expect(grants).toEqual([]);
        expect((await target.begin()).deadlineAt).toBe(131_000);
        return { kind: "mounted" };
      },
    });
    await expect(reportBootPage(all)).resolves.toEqual({ kind: "passed" });
    expect(grants[0]?.lease.expiresAt).toBe(133_000);
    expect(revoked).toEqual([grants[0]?.lease.id]);
  });

  it("fails a page that did not mount, with sanitized diagnostics", async () => {
    const { all, revoked } = input({
      check: async (target): Promise<BootPageResult> => {
        await target.begin();
        return {
          kind: "refused",
          code: "ui_mount_failed",
          diagnostics: {
            failedPredicate: "page_error",
            finalUrlPath: "/_boot/rel_report01/index.html",
            consoleErrors: ["\u001b[31mCandidate token=secret-value\u001b[0m"],
            pageErrors: [],
            failedRequests: [],
            droppedCount: 0,
          },
        };
      },
    });
    const outcome = await reportBootPage(all);
    expect(outcome).toMatchObject({
      kind: "failed",
      code: "ui_mount_failed",
      diagnostics: { failedPredicate: "page_error" },
    });
    expect(JSON.stringify(outcome)).not.toContain("secret-value");
    expect(JSON.stringify(outcome)).not.toContain("\u001b");
    expect(revoked).toHaveLength(1);
  });

  it.each([
    "boot_timeout",
    "boot_cleanup_failed",
    "boot_runner_unavailable",
  ] as const)(
    "reports an inconclusive %s run as not checked, and still revokes",
    async (code) => {
      const { all, revoked } = input({
        check: async (target): Promise<BootPageResult> => {
          await target.begin();
          return { kind: "refused", code };
        },
      });
      await expect(reportBootPage(all)).resolves.toEqual({
        kind: "not_checked",
        code,
      });
      expect(revoked).toHaveLength(1);
    },
  );

  it("fails a UI whose assets the bucket cannot vouch for, without a page", async () => {
    const { all, check } = input({
      bucket: { head: () => Promise.resolve(null) },
    });
    await expect(reportBootPage(all)).resolves.toEqual({
      kind: "failed",
      code: "ui_mount_failed",
    });
    expect(check).not.toHaveBeenCalled();
  });
});
