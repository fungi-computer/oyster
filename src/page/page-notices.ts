import { createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  Toaster,
  showNotice,
  toast,
} from "@fungi.computer/caps/components/toaster";

type Notice = Parameters<typeof showNotice>[0];

const toasterId = "oyster-app-notices";
/** The most App notices kept back while a question is open; the newest win. */
const heldLimit = 3;

/**
 * The toasts of an App's own page. An App's words never show while the host is
 * asking the owner something: they could cover the question or answer it for
 * them. The host's own errors always show.
 */
export function createPageNotices() {
  let element: HTMLElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let holding = false;
  const shown = new Map<ReturnType<typeof showNotice>, Notice>();
  let held: Notice[] = [];
  const show = (notice: Notice) => {
    if (root === undefined) {
      element = document.createElement("div");
      document.body.append(element);
      root = createRoot(element);
      root.render(createElement(Toaster, { id: toasterId }));
    }
    return showNotice(notice, toasterId);
  };
  const showApp = (notice: Notice) => {
    const current = new Set(toast.getToasts().map(({ id }) => id));
    for (const id of shown.keys()) if (!current.has(id)) shown.delete(id);
    shown.set(show(notice), notice);
  };
  return {
    /** The host's own words, such as why a save failed. */
    host: (notice: Notice) => {
      show(notice);
    },
    /** Anything an App wrote, including an error text it chose. */
    app: (notice: Notice) => {
      if (holding) held = [...held, notice].slice(-heldLimit);
      else showApp(notice);
    },
    /** Keep App notices off the screen while the host asks a question. */
    hold: (open: boolean) => {
      if (open === holding) return;
      holding = open;
      if (open) {
        for (const { id } of toast.getToasts()) {
          const notice = shown.get(id);
          if (notice === undefined) continue;
          held.push(notice);
          toast.dismiss(id);
        }
        shown.clear();
        return;
      }
      const waiting = held;
      held = [];
      for (const notice of waiting) showApp(notice);
    },
    dispose: () => {
      root?.unmount();
      element?.remove();
    },
  };
}
