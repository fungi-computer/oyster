import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Toaster, toast } from "@fungi.computer/caps/components/toaster";
import { quotedAppName } from "../apps/held-updates.js";
import { oysterAppUpdatesSchema } from "../apps/permissions.js";

const toasterId = "oyster-app-updates";

/**
 * Tell the owner about App updates waiting for them. The host draws this, not
 * the Desktop App, so it also works when the Desktop itself is what waits.
 * Declined updates stay quiet; the App's permissions still offer them.
 */
export async function announceAppUpdates(
  review?: (installationId: string) => void,
): Promise<void> {
  const response = await fetch("/api/app-updates", {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(`App updates answered ${String(response.status)}`);
  const waiting = oysterAppUpdatesSchema
    .parse(await response.json())
    .updates.filter(({ update }) => update.state === "waiting");
  if (waiting.length === 0) return;
  const root = document.createElement("div");
  document.body.append(root);
  createRoot(root).render(createElement(Toaster, { id: toasterId }));
  for (const { installationId, appName } of waiting)
    toast.info(`An update to ${quotedAppName(appName)} asks for more access.`, {
      toasterId,
      closeButton: true,
      duration: Infinity,
      action: {
        label: "Review",
        onClick: () => {
          if (review !== undefined) {
            review(installationId);
            return;
          }
          window.open(
            `/api/installations/${encodeURIComponent(installationId)}/grants`,
            "_blank",
            "noopener",
          );
        },
      },
    });
}

/** Offer an installed shell Release without interrupting Apps or unsaved work. */
export function announceShellRelease(): () => void {
  const root = document.createElement("div");
  document.body.append(root);
  const react = createRoot(root);
  const id = "oyster-shell-release";
  react.render(createElement(Toaster, { id }));
  const notice = toast.info("New version available", {
    toasterId: id,
    duration: Infinity,
    action: {
      label: "Reload",
      onClick: () => {
        window.location.reload();
      },
    },
  });
  return () => {
    toast.dismiss(notice);
    react.unmount();
    root.remove();
  };
}
