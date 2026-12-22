import { expect, it } from "vitest";
import {
  createFrameFailureSlot,
  createFrameRefusalSlot,
  recordedFrameFailure,
  type FrameFailure,
} from "../src/frame-failure.js";

const readOnly = {
  reason: "read_only",
  binding: "APP_STORAGE",
  method: "write",
} as const;
const approval = {
  reason: "approval_required",
  approval: { appName: "Notes", capability: "app.storage" },
} as const;
const slots = () => ({
  failure: createFrameFailureSlot(),
  refusal: createFrameRefusalSlot(),
});

it("reports the escaping call, including an earlier refusal rethrown after a later catch", () => {
  const frame = slots();
  frame.failure.record(readOnly);
  frame.failure.record(approval);
  const write = frame.refusal.record(readOnly);
  const read = frame.refusal.record(approval);
  expect(recordedFrameFailure(frame, new Error(read))).toEqual(approval);
  expect(recordedFrameFailure(frame, new Error(write))).toEqual(readOnly);
});

it("keeps references private to their invocation and retains diagnostic fallback", () => {
  const first = slots();
  const second = slots();
  const ref = first.refusal.record(approval);
  expect(recordedFrameFailure(second, new Error(ref))).toBeUndefined();
  expect(recordedFrameFailure(first, undefined)).toBeUndefined();
  first.failure.record(readOnly);
  expect(recordedFrameFailure(first, undefined)).toEqual(readOnly);
  expect(recordedFrameFailure(first, new Error("App's own failure"))).toEqual(
    readOnly,
  );
});

it("preserves unreadable-reply diagnostics when no private refusal escapes", () => {
  const frame = slots();
  const diagnostic: FrameFailure = {
    reason: "binding_reply_invalid",
    binding: "APPS",
    method: "catalog",
    path: "apps",
  };
  frame.failure.record(diagnostic);
  frame.refusal.record(approval);
  expect(recordedFrameFailure(frame, undefined)).toEqual(diagnostic);
  expect(recordedFrameFailure(frame, new Error("guest bug"))).toEqual(
    diagnostic,
  );
});
