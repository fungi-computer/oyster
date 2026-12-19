import { expect, it } from "vitest";
import type { ComputerFileChangesHandle } from "@fungi.computer/agar/computer";
import {
  ComputerListHandle,
  type ComputerRequest,
} from "../../src/computer-handles.js";

const request: ComputerRequest = () =>
  Promise.reject(new Error("unexpected request"));

it("opens the host's file change stream for an App", async () => {
  const stream: ComputerFileChangesHandle = {
    fetch: () => Promise.reject(new Error("unexpected fetch")),
    close: () => Promise.resolve(),
    [Symbol.dispose]: () => undefined,
  };
  const handle = new ComputerListHandle(request, () => stream);
  await expect(handle.changes()).resolves.toBe(stream);
});

it("refuses the change stream, typed, where the host has none", () => {
  const handle = new ComputerListHandle(request);
  expect(() => handle.changes()).toThrow(
    expect.objectContaining({ code: "CAPABILITY_DENIED", retryable: false }),
  );
});
