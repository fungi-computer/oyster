import { boundedDiagnostic } from "@fungi.computer/bird-dog/effect";

/**
 * Why a build failed, safe for a build record: the real reason first, then in
 * brackets the steps that passed it on. Those are what a short limit cuts off.
 */
export function candidateFailureDiagnostic(cause: unknown): string {
  const messages: string[] = [];
  let current: unknown = cause;
  // An error may name itself as its cause; no real chain is this long.
  while (messages.length < 16 && current instanceof Error) {
    messages.unshift(current.message || current.name);
    current = current.cause;
  }
  const [first = "Non-error thrown", ...steps] = messages.slice(0, 3);
  const command = /^(HTML command exited \d+): (.+)$/su.exec(first);
  const reason = command?.[2] ?? first;
  if (command?.[1] !== undefined) steps.unshift(command[1]);
  return (
    boundedDiagnostic(
      steps.length === 0 ? reason : `${reason} (${steps.join("; ")})`,
    ) ?? "Build failed"
  );
}
