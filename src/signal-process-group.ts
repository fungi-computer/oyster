import process from "node:process";

/**
 * The one place this package signals a whole process group. `kill(-1)` reaches
 * every process the user owns and `kill(0)` the caller's own group, so only an
 * integer group id above 1, other than this process's own, is ever negated
 * into `process.kill`.
 */
export function signalProcessGroup(
  groupId: number,
  signal: NodeJS.Signals,
): void {
  if (!Number.isInteger(groupId) || groupId <= 1 || groupId === process.pid)
    throw new RangeError(`Refusing to signal process group ${String(groupId)}`);
  process.kill(-groupId, signal);
}
