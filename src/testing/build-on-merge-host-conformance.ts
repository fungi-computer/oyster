import assert from "node:assert/strict";
import { replacedByNewerVersion } from "@fungi.computer/agar/build-on-merge";
import type { HostConformanceCase } from "./approval-host-conformance.js";

/** How one pushed commit ended on a host, or that it has not ended. */
export type BuildOnMergeOutcome = Readonly<{
  kind:
    | "none"
    | "building"
    | "installed"
    | "needs-permission"
    | "failed"
    | "replaced";
  reason: string | null;
}>;

/** A host's own push, build and install paths for one App, over its real store. */
export type BuildOnMergeHostHarness = AsyncDisposable & {
  /** Main moves to a commit; the host has not been told yet. */
  moveMain: (commit: string) => void;
  /** The host is told, now or late, that main moved to this commit. */
  deliverPush: (commit: string) => Promise<void>;
  /** The builder ends this commit's build. */
  finishBuild: (
    commit: string,
    how: "works" | "asks for more" | Readonly<{ breaks: string }>,
  ) => Promise<void>;
  /** The host does everything it can do now. */
  settle: () => Promise<void>;
  /** The commit of the version that runs; null while the first one does. */
  running: () => Promise<string | null>;
  outcome: (commit: string) => Promise<BuildOnMergeOutcome>;
};

const first = "a".repeat(40);
const second = "b".repeat(40);
const merge = async (host: BuildOnMergeHostHarness, commit: string) => {
  host.moveMain(commit);
  await host.deliverPush(commit);
  await host.settle();
};
const finish = async (
  host: BuildOnMergeHostHarness,
  commit: string,
  how: Parameters<BuildOnMergeHostHarness["finishBuild"]>[1] = "works",
) => {
  await host.finishBuild(commit, how);
  await host.settle();
};

/** Which merged commit gets installed: one rule, proven against each host's store. */
export const buildOnMergeHostConformance: readonly HostConformanceCase<BuildOnMergeHostHarness>[] =
  [
    {
      name: "a commit that reaches main is built and installed",
      async run(host) {
        await merge(host, first);
        assert.equal((await host.outcome(first)).kind, "building");
        assert.equal(await host.running(), null);
        await finish(host, first);
        assert.equal(await host.running(), first);
        assert.equal((await host.outcome(first)).kind, "installed");
      },
    },
    {
      name: "a build whose commit main has left is never installed",
      async run(host) {
        await merge(host, first);
        host.moveMain(second);
        await finish(host, first);
        assert.equal(await host.running(), null);
        assert.deepEqual(await host.outcome(first), {
          kind: "replaced",
          reason: replacedByNewerVersion,
        });
      },
    },
    {
      name: "the newer commit is installed whichever build ends first",
      async run(host) {
        await merge(host, first);
        await merge(host, second);
        await finish(host, first);
        assert.equal(await host.running(), null);
        await finish(host, second);
        assert.equal(await host.running(), second);
        assert.equal((await host.outcome(first)).kind, "replaced");
      },
    },
    {
      name: "a push delivered after main moved on starts no build",
      async run(host) {
        host.moveMain(second);
        await host.deliverPush(first);
        await host.settle();
        assert.notEqual((await host.outcome(first)).kind, "building");
        assert.equal(await host.running(), null);
      },
    },
    {
      name: "a build that breaks leaves the running version and gives the builder's reason",
      async run(host) {
        await merge(host, first);
        await finish(host, first);
        await merge(host, second);
        await finish(host, second, { breaks: "src/app.ts: missing bracket" });
        assert.equal(await host.running(), first);
        const outcome = await host.outcome(second);
        assert.equal(outcome.kind, "failed");
        assert.match(outcome.reason ?? "", /missing bracket/u);
      },
    },
    {
      name: "a version that asks for more permissions waits and the running one stays",
      async run(host) {
        await merge(host, first);
        await finish(host, first);
        await merge(host, second);
        await finish(host, second, "asks for more");
        assert.equal(await host.running(), first);
        assert.equal((await host.outcome(second)).kind, "needs-permission");
      },
    },
  ];
