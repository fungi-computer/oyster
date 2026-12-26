import assert from "node:assert/strict";
import { AppError, type CapabilityDirectory } from "@fungi.computer/agar";
import {
  appsOpen,
  openApp,
  type AppOpenInput,
  type AttributedAppOpen,
} from "@fungi.computer/agar/apps";
import type { HostConformanceCase } from "./approval-host-conformance.js";

/** Both actual page factories expose their App-facing RPC contract to these laws. */
export type AppOpenHostHarness = Disposable & {
  capabilities: CapabilityDirectory;
  mount: AbortController;
  opened: AttributedAppOpen[];
  roles: string[];
};

/** The embedding window is a fixture port; SDK, RPC and page registration stay real. */
export const appOpenHostConformance: readonly HostConformanceCase<AppOpenHostHarness>[] =
  [
    {
      name: "apps.open hands bounded intents and role queries to the embedding shell",
      async run(host) {
        const input: AppOpenInput = {
          role: "inbox",
          intent: { kind: "compose", text: "Make me a game about gardens" },
        };
        await openApp(host.capabilities, input);
        const navigation: AppOpenInput = {
          appId: "app_games",
          intent: {
            kind: "navigate",
            params: [{ key: "view", value: "library" }],
          },
        };
        await openApp(host.capabilities, navigation);
        // An App's own open reaches the shell as the person's.
        assert.deepEqual(host.opened, [
          { ...input, askedBy: "person" },
          { ...navigation, askedBy: "person" },
        ]);
        const page = host.capabilities.require(appsOpen);
        assert.deepEqual(await page.role("files"), { displayName: "Inkcap" });
        assert.equal(await page.role("unfilled"), null);
        assert.deepEqual(host.roles, ["files", "unfilled"]);
      },
    },
    {
      name: "apps.open rejects invalid intents before handoff with the typed schema cause",
      async run(host) {
        const page = host.capabilities.require(appsOpen);
        for (const input of [
          { role: "", intent: { kind: "compose" as const, text: "hello" } },
          {
            role: "inbox",
            intent: { kind: "compose" as const, text: "x".repeat(2001) },
          },
          {
            role: "inbox",
            intent: { kind: "navigate" as const, params: [] },
            actor: "owner",
          },
        ])
          await assert.rejects(page.open(input), (cause: unknown) => {
            assert.ok(cause instanceof AppError);
            assert.equal(cause.code, "INVALID_ARGUMENT");
            assert.ok(cause.cause instanceof Error);
            return true;
          });
        assert.deepEqual(host.opened, []);
      },
    },
    {
      name: "apps.open refuses caller-supplied Agent origin before handoff",
      async run(host) {
        const page = host.capabilities.require(appsOpen);
        for (const target of [{ appId: "inkcap" }, { role: "files" }]) {
          const forged = {
            ...target,
            intent: { kind: "navigate" as const, params: [] },
            origin: "agent" as const,
          };
          await assert.rejects(page.open(forged), (cause: unknown) => {
            assert.ok(cause instanceof AppError);
            assert.equal(cause.code, "INVALID_ARGUMENT");
            assert.ok(cause.cause instanceof Error);
            return true;
          });
        }
        assert.deepEqual(host.opened, []);
      },
    },
    {
      name: "apps.open rejects invalid roles with the typed schema cause",
      async run(host) {
        for (const role of ["", "x".repeat(81)])
          await assert.rejects(
            host.capabilities.require(appsOpen).role(role),
            (cause: unknown) => {
              assert.ok(cause instanceof AppError);
              assert.equal(cause.code, "INVALID_ARGUMENT");
              assert.ok(cause.cause instanceof Error);
              return true;
            },
          );
        assert.deepEqual(host.roles, []);
      },
    },
    {
      name: "apps.open stops retained handles after mount cancellation",
      async run(host) {
        const reason = new AppError("This App window has closed", {
          code: "CANCELLED",
          retryable: false,
        });
        host.mount.abort(reason);
        await assert.rejects(
          openApp(host.capabilities, {
            role: "inbox",
            intent: { kind: "compose", text: "hello" },
          }),
          reason,
        );
        await assert.rejects(
          host.capabilities.require(appsOpen).role("files"),
          reason,
        );
        assert.deepEqual(host.opened, []);
        assert.deepEqual(host.roles, []);
      },
    },
    {
      name: "apps.open cancels an admission race before shell handoff",
      async run(host) {
        const pending = openApp(host.capabilities, {
          role: "inbox",
          intent: { kind: "compose", text: "hello" },
        });
        const reason = new AppError("This App window has closed", {
          code: "CANCELLED",
          retryable: false,
        });
        host.mount.abort(reason);
        await assert.rejects(pending, reason);
        assert.deepEqual(host.opened, []);
      },
    },
  ];
