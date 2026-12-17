import { ThemeState, useLadleContext, type StoryDefault } from "@ladle/react";
import { useCallback, useEffect, useRef } from "react";

export default { title: "Oyster / Host pages" } satisfies StoryDefault;

/** Actual server-rendered host documents; the sandbox preserves each read-only server-rendered state. */
function HostDocument({ state }: { state: string }) {
  const { globalState } = useLadleContext();
  const frame = useRef<HTMLIFrameElement>(null);
  const applyTheme = useCallback(() => {
    const html = frame.current?.contentDocument?.documentElement;
    if (!html) return;
    if (globalState.theme === ThemeState.Auto) delete html.dataset.theme;
    else
      html.dataset.theme =
        globalState.theme === ThemeState.Dark ? "mocha" : "latte";
  }, [globalState.theme]);
  useEffect(applyTheme, [applyTheme]);
  return (
    <iframe
      ref={frame}
      title={`Oyster ${state}`}
      src={`/oyster-host-pages/${state}.html`}
      sandbox="allow-same-origin"
      onLoad={applyTheme}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        border: 0,
      }}
    />
  );
}

export const Permissions = () => <HostDocument state="permissions" />;
export const Login = () => <HostDocument state="login" />;
export const LoginInvalid = () => <HostDocument state="login-invalid" />;
export const KeyHelp = () => <HostDocument state="key-help" />;
export const SigningIn = () => <HostDocument state="signing-in" />;
export const OpenPreview = () => <HostDocument state="open-preview" />;
export const AccessDenied = () => <HostDocument state="access-denied" />;
export const NotFound = () => <HostDocument state="not-found" />;
export const DesktopBuild = () => <HostDocument state="desktop-missing" />;
export const AppDirectory = () => <HostDocument state="root" />;
export const Empty = () => <HostDocument state="empty" />;
export const ServerError = () => <HostDocument state="server-error" />;
