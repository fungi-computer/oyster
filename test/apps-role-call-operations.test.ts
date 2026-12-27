import { expect, it } from "vitest";
import {
  appCallOperation,
  appCallOperationParts,
} from "../src/apps/operations.js";

it("reads a job call's approval back as the job and its method", () => {
  expect(
    appCallOperationParts(appCallOperation("role:repositories", "files.read")),
  ).toEqual({ appId: "role:repositories", method: "files.read" });
});
