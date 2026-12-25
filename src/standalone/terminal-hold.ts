import {
  ComputerTerminalFence,
  leaseRenewRetryMs,
} from "@fungi.computer/computer/terminal-fence";
import {
  terminalRefusalReasons,
  type TerminalRefusal,
} from "../terminal-access.js";

/** An open terminal outlives its last successful access check by this long. */
const terminalAccessLeaseMs = 60_000;

/**
 * Relay an accepted terminal upgrade for as long as its caller keeps access.
 * Access is read again every 15 seconds. A refusal closes the socket with its
 * cause; a read that fails is retried until the lease from the last good read
 * ends the socket. The shell itself stays for the owner to reattach.
 */
export function holdTerminal(
  response: Response,
  accessRefusal: () => Promise<TerminalRefusal | null>,
): Response {
  let expiresAt = Date.now() + terminalAccessLeaseMs;
  let refusal: TerminalRefusal | null = null;
  const fence = new ComputerTerminalFence((cause) => {
    console.warn(
      `Terminal access check failed; retrying in ${String(leaseRenewRetryMs / 1000)}s`,
      cause,
    );
  });
  return fence.hold(response, {
    recheck: () => undefined,
    expiresAt: () => (expiresAt > Date.now() ? expiresAt : null),
    renew: async () => {
      refusal = await accessRefusal();
      if (refusal !== null) return "refused";
      expiresAt = Date.now() + terminalAccessLeaseMs;
      fence.recheck();
      return "delivered";
    },
    endedReason: () =>
      refusal === null ? undefined : terminalRefusalReasons[refusal],
  });
}
