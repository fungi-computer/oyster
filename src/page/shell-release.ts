import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import type { OysterAppConfig } from "../page-config.js";

/** A running trusted shell stays in place until its owner chooses the new Release. */
export function watchShellRelease(
  current: Pick<OysterAppConfig, "installationId" | "appId" | "releaseId">,
  read: (signal: AbortSignal) => Promise<OysterAppConfig>,
  available: () => void,
  signal: AbortSignal,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async () => {
    try {
      const next = await read(signal);
      if (signal.aborted) return;
      if (
        next.installationId === current.installationId &&
        next.appId === current.appId &&
        next.releaseId !== current.releaseId &&
        next.shellModuleUrl !== null
      ) {
        available();
        return;
      }
    } catch (cause) {
      if (!signal.aborted) reportCatchFailure("desktop.release.observe", cause);
    }
    if (!signal.aborted) timer = setTimeout(() => void check(), 15_000);
  };
  if (signal.aborted) return;
  timer = setTimeout(() => void check(), 15_000);
  signal.addEventListener(
    "abort",
    () => {
      if (timer !== undefined) clearTimeout(timer);
    },
    { once: true },
  );
}
