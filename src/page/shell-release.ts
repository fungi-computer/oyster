import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import type { OysterAppConfig } from "../page-config.js";

const checkEveryMs = 60_000;

/** What a watch needs from the tab: whether a person can see it, and when that changes. */
export type ReleaseWatchTab = Pick<
  Document,
  "visibilityState" | "addEventListener"
>;

/**
 * A running trusted shell stays in place until its owner chooses the new
 * Release. Each check wakes the Oyster, and its owner pays for that, so a
 * hidden tab asks nothing; coming back into view asks once, right away.
 */
export function watchShellRelease(
  current: Pick<OysterAppConfig, "installationId" | "appId" | "releaseId">,
  read: (signal: AbortSignal) => Promise<OysterAppConfig>,
  available: () => void,
  signal: AbortSignal,
  tab: ReleaseWatchTab = document,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  const watched = new AbortController();
  const stop = AbortSignal.any([signal, watched.signal]);
  const wait = () => {
    clearTimeout(timer);
    if (!stop.aborted && tab.visibilityState === "visible")
      timer = setTimeout(() => void check(), checkEveryMs);
  };
  const check = async () => {
    if (checking) return;
    checking = true;
    try {
      const next = await read(signal);
      if (signal.aborted) return;
      if (
        next.installationId === current.installationId &&
        next.appId === current.appId &&
        next.releaseId !== current.releaseId &&
        next.shellModuleUrl !== null
      ) {
        watched.abort();
        available();
      }
    } catch (cause) {
      if (!signal.aborted) reportCatchFailure("desktop.release.observe", cause);
    } finally {
      checking = false;
      wait();
    }
  };
  if (signal.aborted) return;
  tab.addEventListener(
    "visibilitychange",
    () => {
      clearTimeout(timer);
      if (tab.visibilityState === "visible") void check();
    },
    { signal: stop },
  );
  stop.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
    },
    { once: true },
  );
  wait();
}
