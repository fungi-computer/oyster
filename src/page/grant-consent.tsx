import { z } from "zod";
import { createRoot } from "react-dom/client";
import { Button } from "@fungi.computer/caps/components/button";
import { appPermissionPageSchema } from "../apps/permissions.js";
import {
  AppPermissionsView,
  type PermissionLeaveState,
} from "./app-permissions.js";
import { createOysterAppPermissionsPort } from "./app-permissions-port.js";
import { bootstrapIsolatedPageTheme } from "./isolated-page-theme.js";

declare const OYSTER_SHELL_STYLES: string;
const element = document.getElementById("oyster-consent-config");
const root = document.getElementById("oyster-consent");
if (element === null || root === null)
  throw new Error("Consent configuration missing");
const config = appPermissionPageSchema.parse(JSON.parse(element.textContent));
const styles = document.createElement("style");
styles.textContent = OYSTER_SHELL_STYLES;
document.head.append(styles);
const framed = window.parent !== window;
// This route permits only same-origin framing. Settings owns its theme.
bootstrapIsolatedPageTheme(
  framed ? window.parent.document.documentElement : undefined,
);
if (framed) {
  // The standalone host composition is not repeated inside Settings.
  document.body.replaceChildren(root);
  // The embedding Settings section owns page padding and scrolling.
  document.documentElement.style.minHeight = "0";
  document.body.style.minHeight = "0";
}
function notify(event: "accepted" | "state", state: PermissionLeaveState) {
  if (framed)
    window.parent.postMessage(
      { type: "oyster.permissions", event, state },
      window.location.origin,
    );
}

const retryRead = () => {
  window.location.reload();
};
let retryUpdate: () => void = retryRead;
const retryMessage = z.strictObject({ type: z.literal("oyster.update-retry") });
if (framed)
  window.addEventListener("message", (event: MessageEvent) => {
    if (
      event.source === window.parent &&
      event.origin === window.location.origin &&
      retryMessage.safeParse(event.data).success
    )
      retryUpdate();
  });
function updateNotice(
  notice: Readonly<{
    kind: "success" | "failure";
    appName: string;
    message: string;
    retry?: () => void;
  }>,
) {
  retryUpdate = notice.retry ?? retryRead;
  window.parent.postMessage(
    {
      type: "oyster.app-update",
      event: notice.kind,
      installationId: config.installationId,
      appName: notice.appName,
      message: notice.message,
    },
    window.location.origin,
  );
}
const editor = (
  <AppPermissionsView
    port={createOysterAppPermissionsPort()}
    appKey={config.installationId}
    {...(framed && { onUpdateNotice: updateNotice })}
    onAccepted={() => {
      notify("accepted", "clean");
      return Promise.resolve();
    }}
    onStateChange={(state) => {
      notify("state", state);
    }}
  />
);

createRoot(root).render(
  framed ? (
    <main style={{ display: "flow-root" }}>{editor}</main>
  ) : (
    <div
      style={{
        display: "grid",
        gap: "1.5rem",
        marginTop: "1.5rem",
        maxWidth: "var(--container-2xl)",
        marginInline: "auto",
      }}
    >
      {editor}
      <Button asChild variant="outline" style={{ justifySelf: "start" }}>
        <a href="/">Back to Apps</a>
      </Button>
    </div>
  ),
);
