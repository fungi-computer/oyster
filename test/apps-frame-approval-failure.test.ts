import { expect, it } from "vitest";
import { AppInstanceError } from "../src/index.js";
import { bindingApprovalFailure } from "../src/frame-failure.js";
import type { AppDeclaration } from "@fungi.computer/puffball/app";

const declaration: AppDeclaration = {
  capabilities: ["team.shell"],
  handlers: [],
  roles: ["shell"],
  backend: { bindings: [{ name: "APPS", operations: ["catalog"] }] },
};
const call = {
  appName: "Tourtois",
  binding: "APPS",
  method: "catalog",
  methodEffect: undefined,
  input: [],
  descriptor: undefined,
  grantedOperations: [],
  declaration,
} as const;
it("names the approval absent when a declared operation was never admitted", () => {
  expect(
    bindingApprovalFailure(new AppInstanceError("binding_not_granted"), call),
  ).toEqual({
    reason: "approval_required",
    approval: { appName: "Tourtois", capability: "team.shell" },
  });
});
it("keeps access revoked after frame admission as permission_changed", () => {
  expect(
    bindingApprovalFailure(new AppInstanceError("binding_not_granted"), {
      ...call,
      grantedOperations: ["catalog"],
    }),
  ).toEqual({
    reason: "permission_changed",
    binding: "APPS",
    method: "catalog",
  });
});
it("does not ask for approval of an operation absent from the declaration", () => {
  expect(
    bindingApprovalFailure(new AppInstanceError("binding_not_granted"), {
      ...call,
      declaration: { ...declaration, backend: { bindings: [] } },
    }),
  ).toEqual({
    reason: "permission_changed",
    binding: "APPS",
    method: "catalog",
  });
});
it("does not turn a guest-authored reported code into a host approval request", () => {
  expect(
    bindingApprovalFailure(
      Object.assign(new Error("guest"), { code: "binding_not_granted" }),
      call,
    ),
  ).toBeUndefined();
});

const storageCall = {
  appName: "Storage proof",
  binding: "APP_STORAGE",
  method: "write",
  input: [],
  descriptor: undefined,
  grantedOperations: ["read"],
  declaration: {
    capabilities: ["app.storage"],
    handlers: [],
    roles: [],
    backend: {
      bindings: [
        { name: "APP_STORAGE", operations: ["read", "write", "reset"] },
      ],
    },
  },
} as const;

it("names the read-method fence instead of asking for already approved storage", () => {
  const readonlyCall = { ...storageCall, methodEffect: "read" as const };
  expect(
    bindingApprovalFailure(
      new AppInstanceError("binding_not_granted"),
      readonlyCall,
    ),
  ).toEqual({ reason: "read_only", binding: "APP_STORAGE", method: "write" });
});

it.each(["read", "write"] as const)(
  "still asks for genuinely missing storage approval for a %s method",
  (effect) => {
    const unapprovedCall = {
      ...storageCall,
      method: effect,
      methodEffect: effect,
      grantedOperations: [],
    };
    expect(
      bindingApprovalFailure(
        new AppInstanceError("binding_not_granted"),
        unapprovedCall,
      ),
    ).toEqual({
      reason: "approval_required",
      approval: { appName: "Storage proof", capability: "app.storage" },
    });
  },
);
