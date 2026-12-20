// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createDirectAppHeader } from "../../src/page/direct-app-header.js";
import { createDirectAppStatus } from "../../src/page/direct-app-status.js";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps phone billing visible and sends views through the header, with secondary overflow in the footer", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        /* Geometry is supplied below. */
      }
      disconnect() {
        /* No asynchronous observations in this fixture. */
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-view-measure") ? 600 : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return new DOMRect(
        0,
        0,
        this.classList.contains("caps-window-secondary") ? 100 : 24,
        24,
      );
    },
  );
  const parent = document.createElement("main");
  const frame = document.createElement("iframe");
  frame.title = "Shed";
  parent.append(frame);
  document.body.append(parent);
  const activate = vi.fn();
  const header = createDirectAppHeader(frame, {
    back: () => undefined,
    forward: () => undefined,
    activate,
  });
  const status = createDirectAppStatus(
    frame,
    () => undefined,
    header.setOverflowContainer,
  );
  try {
    await act(async () => {
      status.keepForViews(true);
      await header.publish({
        canGoBack: false,
        canGoForward: false,
        views: [
          "Preview",
          "Terminal",
          "Processes",
          "Ports",
          "Usage",
          "Files",
        ].map((label) => ({
          id: label.toLowerCase(),
          label,
          icon: "computer",
        })),
        view: "preview",
        status: [{ id: "runtime", label: "Running", presentation: "bead" }],
        menu: [{ id: "details", label: "Details" }],
      });
      await status.publish([
        { id: "cost", kind: "text", text: "not billed by Fungi" },
        { id: "uptime", kind: "text", text: "up 2m", priority: "low" },
      ]);
    });
    const footer = parent.querySelector(".caps-app-status-bar");
    expect(footer?.textContent).toContain("not billed by Fungi");
    expect(footer?.textContent).not.toContain("up 2m");
    expect(footer?.querySelector(".caps-window-statuses")).not.toBeNull();
    const ports = parent.querySelector<HTMLButtonElement>(
      '.caps-window-header [role="tab"][aria-label="Ports"]',
    );
    if (!ports) throw new Error("Missing host Ports view");
    act(() => {
      ports.click();
    });
    expect(activate).toHaveBeenCalledWith({ kind: "view", viewId: "ports" });
    await act(async () => {
      await status.publish([]);
    });
    expect(
      parent.querySelector(".caps-app-status-bar .caps-window-statuses"),
    ).not.toBeNull();
  } finally {
    act(() => {
      header.dispose();
      status.dispose();
    });
    expect(parent.childElementCount).toBe(1);
    parent.remove();
  }
});
