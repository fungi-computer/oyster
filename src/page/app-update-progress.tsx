import {
  Status,
  type StatusTone,
} from "@fungi.computer/caps/components/status";
import {
  installationSteps,
  type InstallationPhase,
} from "../installation-progress.js";

const rowStates = {
  failed: { label: "Failed", tone: "error" },
  done: { label: "Done", tone: "success" },
  active: { label: "In progress", tone: "info" },
  waiting: { label: "Waiting", tone: "neutral" },
} as const satisfies Record<string, { label: string; tone: StatusTone }>;
function rowState(
  index: number,
  active: number,
  phase: InstallationPhase,
  failed: boolean,
) {
  if (index === active && failed) return rowStates.failed;
  if (phase === "done" || index < active) return rowStates.done;
  return index === active ? rowStates.active : rowStates.waiting;
}

/** Real owner steps for any Settings host, independent of frame or dialog layout. */
export function AppUpdateProgress({
  phase,
  failed = false,
}: Readonly<{ phase: InstallationPhase; failed?: boolean }>) {
  const active = installationSteps.findIndex((step) => step.phase === phase);
  return (
    <section aria-label="App update progress" aria-live="polite">
      <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {installationSteps.map((step, index) => {
          const current = index === active;
          const state = rowState(index, active, phase, failed);
          return (
            <li
              key={step.phase}
              aria-current={current ? "step" : undefined}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                height: 28,
                fontSize: "0.75rem",
              }}
            >
              <Status size="compact" glyph="dot" tone={state.tone} />
              <span style={{ flex: 1 }}>{step.label}</span>
              <span>{state.label}</span>
            </li>
          );
        })}
      </ol>
      <p style={{ fontSize: "0.75rem", margin: "0.25rem 0" }}>
        {phase === "queued"
          ? "Waiting for Oyster to start. Your current version keeps running."
          : installationSteps[active]?.detail}
      </p>
    </section>
  );
}
