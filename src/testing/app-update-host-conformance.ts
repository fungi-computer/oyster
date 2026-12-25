import assert from "node:assert/strict";
import type { AppCapabilityId } from "@fungi.computer/puffball/app";
import type { UpdateDecision } from "@fungi.computer/nacre/app-permissions";
import type { AppPermissionsViewData } from "@fungi.computer/nacre/app-permissions";
import type { HostConformanceCase } from "./approval-host-conformance.js";

/** One version of the App under test and everything it declares. */
export type AppUpdateVersion = Readonly<{
  releaseId: string;
  capabilities: readonly AppCapabilityId[];
  /** Methods of another App it may call. */
  calls?: readonly string[];
}>;

/** What a host did with one answer. "unavailable" changed nothing and may be tried again. */
export type AppUpdateOutcome = "done" | "stale" | "refused" | "unavailable";

/** A host's own install, read and answer paths for one App, over its real store. */
export type AppUpdateHostHarness = AsyncDisposable & {
  /** The App's manager chooses a version: the first installs, later ones update. */
  choose: (version: AppUpdateVersion) => Promise<"running" | "waiting">;
  /** What runs, what it may do, and what waits, as the App's manager reads it. */
  read: () => Promise<
    Readonly<{
      releaseId: string;
      approvals: AppPermissionsViewData["permissions"]["authority"];
      update: AppPermissionsViewData["update"];
    }>
  >;
  answer: (decision: UpdateDecision) => Promise<AppUpdateOutcome>;
  /** Everyone who can reach the host but is not a person answering for it. */
  others: Readonly<
    Record<string, (decision: UpdateDecision) => Promise<AppUpdateOutcome>>
  >;
  /** From now on, reading this version's declaration fails, or finds it gone. */
  breakVersion: (
    releaseId: string,
    how: "read fails" | "gone" | "works",
  ) => void;
  /** Run one step while the next accepted update is being prepared, before it commits. */
  duringAnswer: (step: () => Promise<void>) => void;
  /** The App's manager takes one permission away. */
  revoke: (capability: AppCapabilityId) => Promise<void>;
};

const v1: AppUpdateVersion = {
  releaseId: "rel_update1",
  capabilities: ["computer.readFile", "apps.call"],
  calls: ["notes.read"],
};
const same: AppUpdateVersion = { ...v1, releaseId: "rel_update2" };
const more: AppUpdateVersion = {
  ...v1,
  releaseId: "rel_update3",
  capabilities: [...v1.capabilities, "computer.execute"],
};
const evenMore: AppUpdateVersion = {
  ...v1,
  releaseId: "rel_update4",
  capabilities: [...more.capabilities, "git.repository"],
};

const answerTo = (
  update: AppPermissionsViewData["update"],
  decision: UpdateDecision["decision"],
): UpdateDecision => {
  assert.ok(update, "an update waits");
  return {
    decision,
    releaseId: update.releaseId,
    state: update.state,
    declaredOperationsDigest: update.declaredOperationsDigest,
    asksDigest: update.asksDigest,
  };
};
const approved = (
  read: Awaited<ReturnType<AppUpdateHostHarness["read"]>>,
): readonly string[] =>
  read.approvals.approvedGrants.map(({ capability }) => capability).sort();

/** The one rule for App updates, proven against each host's real store. */
export const appUpdateHostConformance: readonly HostConformanceCase<AppUpdateHostHarness>[] =
  [
    {
      name: "an update that asks for nothing new goes through at once",
      async run(host) {
        assert.equal(await host.choose(v1), "running");
        const before = await host.read();
        assert.equal(await host.choose(same), "running");
        const after = await host.read();
        assert.equal(after.releaseId, same.releaseId);
        assert.deepEqual(approved(after), approved(before));
        assert.equal(after.update, null);
      },
    },
    {
      name: "an update that asks for more waits, and accepting it once updates and allows exactly what was shown",
      async run(host) {
        await host.choose(v1);
        const before = await host.read();
        assert.equal(await host.choose(more), "waiting");
        const waiting = await host.read();
        // The running version and its approvals did not move at all.
        assert.equal(waiting.releaseId, v1.releaseId);
        assert.deepEqual(waiting.approvals, before.approvals);
        assert.equal(waiting.update?.state, "waiting");
        assert.equal(waiting.update.releaseId, more.releaseId);
        assert.equal(waiting.update.asks.length, 1);
        assert.equal(
          await host.answer(answerTo(waiting.update, "accept")),
          "done",
        );
        const after = await host.read();
        assert.equal(after.releaseId, more.releaseId);
        assert.deepEqual(approved(after), [
          "apps.call",
          "computer.execute",
          "computer.readFile",
        ]);
        assert.equal(after.update, null);
        // Answered once: the same access is not asked about again.
        assert.equal(
          await host.choose({ ...more, releaseId: "rel_update5" }),
          "running",
        );
      },
    },
    {
      name: "a new method inside an approved permission is more access too",
      async run(host) {
        await host.choose(v1);
        const next = {
          ...v1,
          releaseId: "rel_update6",
          calls: ["notes.read", "notes.erase"],
        };
        assert.equal(await host.choose(next), "waiting");
        const { update, releaseId } = await host.read();
        assert.equal(releaseId, v1.releaseId);
        // The method's name is the App's own writing, so it stays apart from
        // the host's words.
        assert.deepEqual(
          update?.asks[0]?.calls.map(({ method }) => method),
          ["notes.erase"],
        );
        assert.deepEqual(update.asks[0].details, []);
      },
    },
    {
      name: "a declined update keeps the running version, does not ask again and can still be taken",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const before = await host.read();
        assert.equal(
          await host.answer(answerTo(before.update, "decline")),
          "done",
        );
        const declined = await host.read();
        assert.equal(declined.releaseId, v1.releaseId);
        assert.deepEqual(declined.approvals, before.approvals);
        assert.equal(declined.update?.state, "declined");
        // Offered again, it stays declined.
        assert.equal(await host.choose(more), "waiting");
        assert.equal((await host.read()).update?.state, "declined");
        assert.equal(
          await host.answer(answerTo(declined.update, "accept")),
          "done",
        );
        assert.equal((await host.read()).releaseId, more.releaseId);
      },
    },
    {
      name: "a newer update replaces the one waiting, and an answer to the older one changes nothing",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const older = answerTo((await host.read()).update, "accept");
        assert.equal(await host.choose(evenMore), "waiting");
        assert.equal(await host.answer(older), "stale");
        assert.equal(
          await host.answer({ ...older, decision: "decline" }),
          "stale",
        );
        // The older digest cannot accept the newer update either.
        assert.equal(
          await host.answer({ ...older, releaseId: evenMore.releaseId }),
          "stale",
        );
        const current = await host.read();
        assert.equal(current.releaseId, v1.releaseId);
        assert.equal(current.update?.state, "waiting");
        assert.equal(current.update.releaseId, evenMore.releaseId);
        assert.equal(current.update.asks.length, 2);
        await host.answer(answerTo(current.update, "accept"));
        assert.equal((await host.read()).releaseId, evenMore.releaseId);
      },
    },
    {
      name: "choosing a version that asks for nothing settles the one that waited",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const waited = answerTo((await host.read()).update, "accept");
        assert.equal(await host.choose(same), "running");
        assert.equal((await host.read()).update, null);
        assert.equal(await host.answer(waited), "stale");
        assert.equal((await host.read()).releaseId, same.releaseId);
      },
    },
    {
      name: "only a person answers: an App, an Agent or a key changes nothing",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const before = await host.read();
        assert.ok(Object.keys(host.others).length > 0);
        for (const [caller, answer] of Object.entries(host.others))
          for (const decision of ["accept", "decline"] as const) {
            assert.equal(
              await answer(answerTo(before.update, decision)),
              "refused",
              `${caller} may not ${decision}`,
            );
            assert.deepEqual(await host.read(), before);
          }
      },
    },
    {
      name: "a permission taken away is neither returned nor asked for again, until a version drops it and another brings it back",
      async run(host) {
        await host.choose(v1);
        await host.revoke("computer.readFile");
        assert.equal(await host.choose(same), "running");
        assert.deepEqual(approved(await host.read()), ["apps.call"]);
        const dropped = {
          ...v1,
          releaseId: "rel_update7",
          capabilities: ["apps.call"] as const,
        };
        assert.equal(await host.choose(dropped), "running");
        assert.equal(
          await host.choose({ ...v1, releaseId: "rel_update8" }),
          "waiting",
        );
        const back = await host.read();
        assert.equal(back.releaseId, dropped.releaseId);
        assert.deepEqual(approved(back), ["apps.call"]);
      },
    },
    {
      name: "accepting allows only what the card listed: a running version that cannot be read changes nothing, and one that is gone voids the card",
      async run(host) {
        await host.choose(v1);
        await host.revoke("computer.readFile");
        await host.choose(more);
        const shown = await host.read();
        assert.equal(shown.update?.asks.length, 1);
        const accept = answerTo(shown.update, "accept");
        for (const [how, outcome] of [
          ["read fails", "unavailable"],
          ["gone", "stale"],
        ] as const) {
          host.breakVersion(v1.releaseId, how);
          assert.equal(await host.answer(accept), outcome, how);
          host.breakVersion(v1.releaseId, "works");
          assert.deepEqual(await host.read(), shown);
        }
        assert.equal(await host.answer(accept), "done");
        // What the owner had taken away was not on the card and stays away.
        assert.deepEqual(approved(await host.read()), [
          "apps.call",
          "computer.execute",
        ]);
      },
    },
    {
      name: "an answer to another list of access is refused",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const before = await host.read();
        const accept = answerTo(before.update, "accept");
        assert.equal(
          await host.answer({
            ...accept,
            asksDigest: accept.declaredOperationsDigest,
          }),
          "stale",
        );
        assert.deepEqual(await host.read(), before);
      },
    },
    {
      name: "a declined version never asks again, whatever was offered since, and never hides one that waits",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        await host.answer(answerTo((await host.read()).update, "decline"));
        const other = {
          ...v1,
          releaseId: "rel_update9",
          capabilities: [...v1.capabilities, "git.repository"] as const,
        };
        await host.choose(other);
        assert.equal((await host.read()).update?.state, "waiting");
        assert.equal(await host.choose(more), "waiting");
        const still = await host.read();
        assert.equal(still.update?.releaseId, other.releaseId);
        assert.equal(still.update.state, "waiting");
        await host.answer(answerTo(still.update, "decline"));
        assert.equal(await host.choose(more), "waiting");
        const again = await host.read();
        assert.equal(again.update?.releaseId, more.releaseId);
        assert.equal(again.update.state, "declined");
        assert.equal(
          await host.answer(answerTo(again.update, "accept")),
          "done",
        );
      },
    },
    {
      name: "a decline from another tab wins over an accept that read the update as waiting, before or while it runs",
      async run(host) {
        await host.choose(v1);
        await host.choose(more);
        const waiting = await host.read();
        const accept = answerTo(waiting.update, "accept");
        const decline = answerTo(waiting.update, "decline");
        host.duringAnswer(async () => {
          assert.equal(await host.answer(decline), "done");
        });
        assert.equal(await host.answer(accept), "stale");
        assert.equal(await host.answer(accept), "stale");
        const after = await host.read();
        assert.equal(after.releaseId, v1.releaseId);
        assert.deepEqual(after.approvals, waiting.approvals);
        assert.equal(after.update?.state, "declined");
      },
    },
  ];
