import { afterEach, expect, it, vi } from "vitest";
import {
  signalProcess,
  signalProcessGroup,
} from "../../src/signal-process-group.js";

afterEach(() => {
  vi.restoreAllMocks();
});

it("refuses every id that could signal more than one group, without signalling", () => {
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  for (const id of [
    1,
    0,
    -1,
    -2,
    Number.NaN,
    Infinity,
    1.5,
    2147483648,
    process.pid,
  ])
    expect(() => {
      signalProcessGroup(id, "SIGTERM");
    }).toThrow(RangeError);
  expect(() => {
    signalProcessGroup(Number(""), "SIGTERM");
  }).toThrow(RangeError);
  expect(kill).not.toHaveBeenCalled();
});

it("negates a valid group id once", () => {
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  signalProcessGroup(4242, "SIGKILL");
  expect(kill).toHaveBeenCalledExactlyOnceWith(-4242, "SIGKILL");
});

it("checks a single process before delivery", () => {
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  for (const id of [1, 0, -1, 1.5, NaN, 2147483648])
    expect(() => {
      signalProcess(id, "SIGTERM");
    }).toThrow();
  signalProcess(4242, 0);
  expect(kill).toHaveBeenCalledExactlyOnceWith(4242, 0);
});
