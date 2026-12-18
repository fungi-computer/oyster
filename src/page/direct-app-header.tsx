import { createRoot } from "react-dom/client";
import type {
  AppNavigationActivation,
  AppNavigationState,
} from "@fungi.computer/agar";
import { WindowHeader } from "@fungi.computer/caps/components/window";
import { usePhone } from "./phone.js";

/** What the header may ask of the connected App. */
export type DirectAppActions = Readonly<{
  back: () => void;
  forward: () => void;
  activate: (activation: AppNavigationActivation) => void;
}>;

function DirectAppHeader({
  name,
  navigation,
  actions,
}: {
  name: string;
  navigation: AppNavigationState;
  actions: DirectAppActions;
}) {
  const phone = usePhone();
  const { title, crumbs, primary = [], menu = [], status } = navigation;
  // A phone keeps one row: the first command stays a button, the rest fold.
  const shown = phone ? 1 : primary.length;
  return (
    <WindowHeader
      title={name}
      data-phone-compact={phone || undefined}
      popover={document.body}
      primary={primary.slice(0, shown)}
      menu={[...primary.slice(shown), ...menu]}
      {...(title === undefined ? {} : { subtitle: title })}
      {...(crumbs === undefined ? {} : { crumbs })}
      {...(status === undefined ? {} : { status })}
      back={{
        label: `Back in ${name}`,
        disabled: !navigation.canGoBack,
        onBack: actions.back,
      }}
      forward={{
        label: `Forward in ${name}`,
        disabled: !navigation.canGoForward,
        onForward: actions.forward,
      }}
      onCrumb={(crumbId, siblingId) => {
        actions.activate(
          siblingId === undefined
            ? { kind: "crumb", crumbId }
            : { kind: "crumb", crumbId, siblingId },
        );
      }}
      onAction={(actionId) => {
        actions.activate({ kind: "action", actionId });
      }}
    />
  );
}

/**
 * The header an App opened on its own page gets. A desktop window draws the
 * path, commands and state an App publishes; this page has no window, so it
 * draws them above the App's frame. An App that publishes none gets no header.
 */
export function createDirectAppHeader(
  frame: HTMLIFrameElement,
  actions: DirectAppActions,
) {
  let element: HTMLElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  return {
    publish: (navigation: AppNavigationState) => {
      if (root === undefined) {
        element = document.createElement("div");
        element.style.flexShrink = "0";
        frame.before(element);
        root = createRoot(element);
      }
      root.render(
        <DirectAppHeader
          name={frame.title}
          navigation={navigation}
          actions={actions}
        />,
      );
      return Promise.resolve();
    },
    dispose: () => {
      root?.unmount();
      element?.remove();
    },
  };
}
