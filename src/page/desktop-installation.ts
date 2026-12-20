import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import { workbenchDirectorySchema } from "@fungi.computer/nacre/workbench-directory";

/** Follow bounded installation facts; the next entry re-admits the shell. */
export function watchDesktopInstallation(
  installationId: string,
  enter: () => void,
  failed: (message: string) => void,
): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reads = 0;
  const read = async () => {
    reads += 1;
    let message = "We couldn't check your desktop. Please try again.";
    try {
      const response = await fetch("/api/workbench/directory", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(10_000),
        ]),
      });
      if (response.ok) {
        const directory = workbenchDirectorySchema.parse(await response.json());
        if (controller.signal.aborted) return;
        const pending = directory.installing?.find(
          (app) => app.installationId === installationId,
        );
        if (pending === undefined) {
          enter();
          return;
        }
        if (pending.state !== "installing") {
          failed("Your desktop could not be prepared. Please try again.");
          return;
        }
        message =
          "Your desktop is taking longer than expected. Please try again.";
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        reportCatchFailure("desktop.installation.observe", cause);
    }
    if (controller.signal.aborted) return;
    if (reads >= 20) {
      failed(message);
      return;
    }
    timer = setTimeout(
      () => void read(),
      Math.min(1000 * 2 ** (reads - 1), 15_000),
    );
  };
  void read();
  return () => {
    controller.abort();
    if (timer !== undefined) clearTimeout(timer);
  };
}
