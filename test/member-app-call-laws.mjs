import { appCallInputMaxBytes } from "@fungi.computer/agar/apps";
import { readAppFailure, failureCause } from "@fungi.computer/agar/errors";
import assert from "node:assert/strict";

/** An external effect needs a human approval path, even when the pair is approved. */
export const externalMemberMethod = {
  description: "Send a message",
  effect: "external",
  requires: [],
  input: { type: "object" },
  output: { type: "object" },
};

/** The same revocation and selection laws exercise each host's actual HTTP deputy. */
export const memberAppCallLaws = [
  {
    name: "an approved external method requires approval without dispatch",
    fixtureOptions: {
      targetApi: { methods: { context: externalMemberMethod } },
    },
    async run(f) {
      const response = await f.request();
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error, "approval_required");
      assert.equal(f.calls.length, 0);
    },
  },
  {
    name: "an install-approved declared pair invokes only its unique target",
    async run(f) {
      assert.equal((await f.request()).status, 200);
      assert.equal(f.calls.length, 1);
    },
  },
  {
    name: "an undeclared pair is refused without looking up any target",
    async run(f) {
      assert.equal((await f.request("approve")).status, 403);
      assert.equal(f.targetReads(), 0);
      assert.equal(f.calls.length, 0);
    },
  },
  {
    name: "malformed and oversized method bodies never invoke the target",
    async run(f) {
      assert.equal((await f.request("context", "not JSON")).status, 400);
      assert.equal(
        (
          await f.request(
            "context",
            JSON.stringify("x".repeat(appCallInputMaxBytes)),
          )
        ).status,
        413,
      );
      assert.equal(f.calls.length, 0);
    },
  },
  ...[
    ["ungranted pair", (f) => f.revokeGrant(), 403],
    ["revoked member", (f) => f.revokeMember(), 403],
    ["revoked caller", (f) => f.disableCaller(), 404],
    ["missing target", (f) => f.removeTarget(), 409],
    ["ambiguous target", (f) => f.duplicateTarget(), 409],
  ].map(([name, mutate, status]) => ({
    name: `${name} is refused before invocation`,
    async run(f) {
      mutate(f);
      assert.equal((await f.request()).status, status);
      assert.equal(f.calls.length, 0);
    },
  })),
  ...[
    ["missing", (f) => f.removeTarget(), "app_call_target_unavailable"],
    ["ambiguous", (f) => f.duplicateTarget(), "app_call_target_ambiguous"],
  ].map(([name, mutate, reason]) => ({
    name: `a ${name} target carries an owned, non-retryable cause`,
    async run(f) {
      mutate(f);
      const response = await f.request();
      assert.equal(response.status, 409);
      const received = await readAppFailure(response.clone());
      assert.equal(received.reason, reason);
      assert.doesNotMatch(
        failureCause(received),
        /internal error|ref [a-f0-9-]+/u,
      );
      const body = await response.json();
      assert.equal(body.reason, reason);
      assert.equal(body.retryable, false);
      assert.match(
        body.error,
        name === "missing"
          ? /isn.t installed or enabled/u
          : /enabled more than once/u,
      );
      assert.equal(f.calls.length, 0);
    },
  })),
  ...[
    ["caller approval", (f) => f.revokeGrant()],
    ["caller release", (f) => f.changeCallerRelease()],
    ["target release", (f) => f.changeTargetRelease()],
    ["target uniqueness", (f) => f.duplicateTarget()],
    ["target availability", (f) => f.removeTarget()],
    ["member", (f) => f.revokeMember()],
    ["member role", (f) => f.demoteMember()],
    ["member identity", (f) => f.replaceMember()],
  ].map(([name, mutate]) => ({
    name: `a ${name} change while reading the body fences invocation`,
    async run(f) {
      const body = new globalThis.ReadableStream(
        {
          pull(controller) {
            mutate(f);
            controller.enqueue(new globalThis.TextEncoder().encode("{}"));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      assert.equal((await f.request("context", body)).status, 403);
      assert.equal(f.calls.length, 0);
    },
  })),
];

export function memberAppCallMutations(f) {
  const callerId = "inkcap";
  const target = () => f.rows.find((row) => row.installationId !== callerId);
  return {
    ...f,
    revokeGrant() {
      const index = f.rows.findIndex((row) => row.installationId === callerId);
      const row = f.rows[index];
      f.rows[index] = {
        ...row,
        authority: {
          ...row.authority,
          authorityVersion: row.authority.authorityVersion + 1,
          approvedGrants: [],
        },
      };
    },
    revokeMember() {
      f.setResolved(null);
    },
    demoteMember() {
      f.setResolved({
        actor: { kind: "member", memberId: "member-a" },
        role: "member",
      });
    },
    replaceMember() {
      f.setResolved({
        actor: { kind: "member", memberId: "member-b" },
        role: "owner",
      });
    },
    disableCaller() {
      const index = f.rows.findIndex((row) => row.installationId === callerId);
      f.rows[index] = { ...f.rows[index], status: "disabled" };
    },
    removeTarget() {
      const index = f.rows.findIndex((row) => row.installationId !== callerId);
      f.rows.splice(index, 1);
    },
    duplicateTarget() {
      f.rows.push({ ...target(), installationId: "ambiguous-target" });
    },
    changeCallerAuthority() {
      const index = f.rows.findIndex((row) => row.installationId === callerId);
      const row = f.rows[index];
      f.rows[index] = {
        ...row,
        authority: {
          ...row.authority,
          authorityVersion: row.authority.authorityVersion + 1,
        },
      };
    },
    changeCallerRelease() {
      const index = f.rows.findIndex((row) => row.installationId === callerId);
      const row = f.rows[index];
      f.rows[index] = {
        ...row,
        release: { ...row.release, releaseId: "rel_changedcaller" },
      };
    },
    changeTargetRelease() {
      const index = f.rows.findIndex((row) => row.installationId !== callerId);
      const row = f.rows[index];
      f.rows[index] = {
        ...row,
        release: { ...row.release, releaseId: "rel_changedtarget" },
      };
    },
  };
}
