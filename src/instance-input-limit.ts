import { correlationKey } from "@fungi.computer/cairn";
import { oversizedCallInput, type CallOrigin } from "./apps/gate.js";
import { callInputRefusal } from "./apps/method-input.js";
import type { InstanceHandle } from "./host.js";
import type { OysterJson } from "./host.js";

const overInput = (
  input: OysterJson | Parameters<InstanceHandle["gill"]>[3],
  origin?: CallOrigin,
) =>
  oversizedCallInput(
    new TextEncoder().encode(JSON.stringify(input)).byteLength,
    origin,
  );
const overBody = async (request: Request, origin?: CallOrigin) =>
  oversizedCallInput((await request.clone().arrayBuffer()).byteLength, origin);
const refusedCall = (size: Readonly<{ bytes: number; limit: number }>) =>
  ({
    ok: false,
    code: "failed",
    reason: "request_too_large",
    size,
    ref: correlationKey(),
  }) as const;

/**
 * Every call and request into an Instance is measured here, whatever door it
 * came through. One that names no origin has the small limit.
 */
export function withCallInputLimit<
  Handle extends Pick<InstanceHandle, "call" | "fetch" | "gill" | "testCopies">,
>(handle: Handle): Handle {
  const { testCopies } = handle;
  const limited: Handle = {
    ...handle,
    fetch: async (facts, request, origin) => {
      const over = await overBody(request, origin);
      return over === undefined
        ? handle.fetch(facts, request)
        : callInputRefusal(over);
    },
    call: async (facts, api, name, input, origin) => {
      const over = overInput(input, origin);
      return over === undefined
        ? handle.call(facts, api, name, input)
        : refusedCall(over);
    },
    gill: async (facts, api, source, input) => {
      const over = overInput(input);
      return over === undefined
        ? handle.gill(facts, api, source, input)
        : refusedCall(over);
    },
  };
  if (testCopies === undefined) return limited;
  return {
    ...limited,
    testCopies: {
      ...testCopies,
      fetch: async (authority, copyId, request) => {
        const over = await overBody(request);
        return over === undefined
          ? testCopies.fetch(authority, copyId, request)
          : callInputRefusal(over);
      },
      call: async (authority, copyId, name, input, caller) => {
        const over = overInput(input);
        return over === undefined
          ? testCopies.call(authority, copyId, name, input, caller)
          : refusedCall(over);
      },
    },
  };
}
