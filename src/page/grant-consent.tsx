import { createRoot } from "react-dom/client";
import { Button } from "@fungi.computer/caps/components/button";
import { CopyField } from "@fungi.computer/caps/components/copy-field";
import { appPermissionPageSchema } from "@fungi.computer/nacre/app-permissions";
import { AppPermissionsView } from "@fungi.computer/nacre/app-permissions/view";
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
bootstrapIsolatedPageTheme();

/**
 * A desktop from before Settings became an App shows this page in a frame of
 * its own Settings. It can't be used there any more, so say what to do.
 */
function OlderDesktop({ page }: { page: string }) {
  return (
    <div className="grid gap-sm p-sm text-sm">
      <p>
        This desktop is older than your Oyster, so App permissions can&apos;t be
        changed here. Update your desktop and its Settings App:
      </p>
      <CopyField
        label="Copy command"
        value={`OYSTER_URL=${window.location.origin} npx @fungi.computer/oyster install-apps --only tourtois,terrarium`}
      />
      <p>
        Until then, you can{" "}
        <a className="link" href={page} target="_blank" rel="noreferrer">
          change them on their own page
        </a>
        .
      </p>
    </div>
  );
}

// The page's own intro, above these controls, follows what they show.
const intro = document.querySelector("#page-heading + .description");
const showIntro = (text: string) => {
  if (intro !== null) intro.textContent = text;
};

const framed = window.parent !== window;
if (framed) {
  // The frame grows with this body, so it must not fill the frame itself.
  document.body.replaceChildren(root);
  document.documentElement.style.minHeight = "0";
  document.body.style.minHeight = "0";
}

createRoot(root).render(
  framed ? (
    <OlderDesktop page={window.location.pathname} />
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
      <AppPermissionsView
        port={createOysterAppPermissionsPort()}
        appKey={config.installationId}
        onIntro={showIntro}
      />
      <Button asChild variant="outline" style={{ justifySelf: "start" }}>
        <a href="/">Back to Apps</a>
      </Button>
    </div>
  ),
);
