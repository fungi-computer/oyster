import { z } from "zod";

/** An installation's absolute execution budget, including retries and queue time. */
export const installationDeadlineMs = 120_000;
/** Work the installation owner is doing, never a browser's guessed percentage. */
export const installationPhaseSchema = z.enum([
  "queued",
  "downloading",
  "checking",
  "preparing",
  "activating",
  "done",
]);
/** The current installation step. */
export type InstallationPhase = z.output<typeof installationPhaseSchema>;

/** The same step names and explanations on the framed page and the desktop. */
export const installationSteps = [
  {
    phase: "downloading",
    label: "Downloading",
    detail: "Reading the new App's files from Oyster storage.",
  },
  {
    phase: "checking",
    label: "Checking",
    detail: "Checking the files and the access this version asks for.",
  },
  {
    phase: "preparing",
    label: "Starting",
    detail:
      "Preparing the new version while your current version stays selected.",
  },
  {
    phase: "activating",
    label: "Switching over",
    detail: "Selecting the checked version and starting its backend.",
  },
  { phase: "done", label: "Done", detail: "The new version is ready." },
] as const;

/** The named step whose deadline expired; queued work also has a finite bound. */
export const installationTimeoutCode = (phase: InstallationPhase) =>
  `installation_${phase}_timed_out`;

const timedOutPhase = (code: string) =>
  installationPhaseSchema.options.find(
    (item) => installationTimeoutCode(item) === code,
  );

/** The owner step named by a failure, even when an observer missed its last transition. */
export function installationFailurePhase(
  code: string,
): InstallationPhase | undefined {
  if (code === "installation_not_applied") return "preparing";
  if (code === "installation_not_activated") return "activating";
  return timedOutPhase(code);
}

/** Host-authored timeout copy; activation may already have selected the version. */
export function installationTimeoutMessage(code: string): string | null {
  const phase = timedOutPhase(code);
  if (phase === undefined) return null;
  const step = installationSteps.find((item) => item.phase === phase);
  return phase === "activating"
    ? "Switching over timed out after two minutes. The new version may be selected, but Oyster could not confirm its backend started. Retry to check its state."
    : `${step?.label ?? "Waiting to start"} timed out after two minutes. The previous version is still selected and the waiting update is kept. Retry when Oyster is ready.`;
}
