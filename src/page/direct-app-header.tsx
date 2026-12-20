import { createRoot } from "react-dom/client";
import { useMemo, type ComponentProps } from "react";
import { Sigil } from "@fungi.computer/sigils";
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
  overflowContainer,
}: {
  name: string;
  navigation: AppNavigationState;
  actions: DirectAppActions;
  overflowContainer: HTMLElement | null;
}) {
  const phone = usePhone();
  const { title, crumbs, primary = [], menu = [], status } = navigation;
  const views = useMemo(
    () =>
      (navigation.views ?? []).map((item) => ({
        ...item,
        icon: item.icon ? <Sigil name={item.icon} size={14} /> : undefined,
      })),
    [navigation.views],
  );
  // Views use the shared measured policy; a path-only phone keeps one command.
  const shown = phone && views.length === 0 ? 1 : primary.length;
  const content: Partial<ComponentProps<typeof WindowHeader>> = {};
  if (title !== undefined) content.subtitle = title;
  if (crumbs !== undefined) content.crumbs = crumbs;
  if (status !== undefined) content.status = status;
  return (
    <WindowHeader
      {...content}
      title={name}
      views={views}
      view={navigation.view ?? ""}
      overflowContainer={overflowContainer}
      onView={(viewId) => {
        actions.activate({ kind: "view", viewId });
      }}
      data-phone-compact={phone || undefined}
      popover={document.body}
      primary={primary.slice(0, shown)}
      menu={[...primary.slice(shown), ...menu]}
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
 * views, path, commands and state an App publishes; a direct page
 * draws them above the App's frame. An App that publishes none gets no header.
 */
export function createDirectAppHeader(
  frame: HTMLIFrameElement,
  actions: DirectAppActions,
) {
  let element: HTMLElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let navigation: AppNavigationState | undefined;
  let overflowContainer: HTMLElement | null = null;
  const render = () => {
    if (navigation === undefined) return;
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
        overflowContainer={overflowContainer}
      />,
    );
  };
  return {
    publish: (next: AppNavigationState) => {
      navigation = next;
      render();
      return Promise.resolve();
    },
    setOverflowContainer: (container: HTMLElement | null) => {
      overflowContainer = container;
      render();
    },
    dispose: () => {
      root?.unmount();
      element?.remove();
      root = undefined;
      element = undefined;
      navigation = undefined;
      overflowContainer = null;
    },
  };
}
