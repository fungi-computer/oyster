import { computersUnavailable } from "@fungi.computer/computer";
import { CapabilityFailed } from "@fungi.computer/mycelium/sandbox-failure";

/** A Computer this host cannot run is said in its own words, not as unknown. */
export async function withComputerRefusal<T>(
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (computersUnavailable(cause))
      throw new CapabilityFailed({
        namespace: "computer",
        operation,
        cause: { kind: "OperationFailed", message: cause.message },
      });
    throw cause;
  }
}
