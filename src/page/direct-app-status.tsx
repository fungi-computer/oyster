import { createRoot } from "react-dom/client";
import type { AppStatusAction, AppStatusItem } from "@fungi.computer/agar";
import {
  AppStatusBar,
  AppStatusControl,
} from "@fungi.computer/caps/blocks/app-status-bar";
import { usePhone } from "./phone.js";

function DirectAppStatus({
  frame,
  items,
  onAction,
  onOverflow,
}: {
  frame: HTMLIFrameElement;
  items: readonly AppStatusItem[];
  onAction: (action: AppStatusAction) => void;
  onOverflow: (container: HTMLElement | null) => void;
}) {
  const phone = usePhone();
  const render = (item: AppStatusItem) => (
    <AppStatusControl
      key={item.id}
      item={item}
      container={document.body}
      onUse={(key, optionId) => {
        let action: AppStatusAction = { itemId: item.id };
        if (optionId !== undefined) action = { ...action, optionId };
        if (key !== null) {
          const { left, width } = key.getBoundingClientRect();
          const start = Math.max(0, left - frame.getBoundingClientRect().left);
          action = { ...action, anchor: { start, width } };
        }
        onAction(action);
      }}
    />
  );
  const end = items.filter((item) => item.end === true);
  // A phone keeps one row: the readouts an App calls low priority give way.
  const start = items.filter(
    (item) =>
      item.end !== true &&
      !(phone && item.kind === "text" && item.priority === "low"),
  );
  return (
    <AppStatusBar
      aria-label={`${frame.title} status`}
      end={end.length === 0 ? undefined : end.map(render)}
    >
      {start.length === 0 ? undefined : start.map(render)}
      <span ref={onOverflow} className="caps-window-secondary" />
    </AppStatusBar>
  );
}

/**
 * The status bar an App opened on its own page gets: the readouts and
 * controls a desktop window draws in its footer, under the App's frame.
 * Header views retain the bar for secondary-control overflow without readouts.
 */
export function createDirectAppStatus(
  frame: HTMLIFrameElement,
  onAction: (action: AppStatusAction) => void,
  onOverflow: (container: HTMLElement | null) => void,
) {
  let element: HTMLElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  const dispose = () => {
    root?.unmount();
    element?.remove();
    root = undefined;
    element = undefined;
  };
  let items: readonly AppStatusItem[] = [];
  let hasViews = false;
  const render = () => {
    if (items.length === 0 && !hasViews) {
      dispose();
      return;
    }
    if (root === undefined) {
      element = document.createElement("div");
      element.style.flexShrink = "0";
      frame.after(element);
      root = createRoot(element);
    }
    root.render(
      <DirectAppStatus
        frame={frame}
        items={items}
        onAction={onAction}
        onOverflow={onOverflow}
      />,
    );
  };
  return {
    publish: (next: readonly AppStatusItem[]) => {
      items = next;
      render();
      return Promise.resolve();
    },
    keepForViews: (present: boolean) => {
      if (hasViews === present) return;
      hasViews = present;
      render();
    },
    dispose,
  };
}
