import {
  appFailureWireSchema,
  type AppFailureWire,
} from "@fungi.computer/agar/failure";

// Hosts only. Agar's App-reachable envelope refuses the reasons this one carries.
const prefix = "host-failure:";
const maxBytes = 2048;

/**
 * A failure the host itself stated, including the reasons an App may not
 * (an access decision, or our own bug with its log reference). Its message is
 * the bounded envelope Workers RPC keeps when it drops the Error's class.
 */
export class HostFailure extends Error {
  readonly failure: AppFailureWire;
  constructor(failure: AppFailureWire) {
    const stated = appFailureWireSchema.parse(failure);
    const message = prefix + JSON.stringify(stated);
    if (new TextEncoder().encode(message).byteLength > maxBytes)
      throw new RangeError("Failure envelope exceeds 2 KiB");
    super(message);
    this.failure = stated;
    this.name = "HostFailure";
  }
}
