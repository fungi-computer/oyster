// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { bootstrapIsolatedPageTheme } from "../../src/page/isolated-page-theme.js";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

it("keeps framed permissions in their shell's theme, including later changes", async () => {
  const shell = document.createElement("div");
  shell.dataset.theme = "mocha";
  const appearance = new EventTarget();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(appearance, { matches: false }),
  );
  bootstrapIsolatedPageTheme(shell);
  expect(document.documentElement.dataset.theme).toBe("mocha");
  appearance.dispatchEvent(new Event("change"));
  expect(document.documentElement.dataset.theme).toBe("mocha");
  shell.dataset.theme = "latte";
  await vi.waitFor(() => {
    expect(document.documentElement.dataset.theme).toBe("latte");
  });
  window.dispatchEvent(new Event("pagehide"));
  shell.dataset.theme = "mocha";
  await Promise.resolve();
  expect(document.documentElement.dataset.theme).toBe("latte");
});

it("follows the OS for a standalone page and stops listening on pagehide", () => {
  const appearance = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => appearance);
  bootstrapIsolatedPageTheme();
  expect(document.documentElement.dataset.theme).toBe("latte");
  appearance.matches = true;
  appearance.dispatchEvent(new Event("change"));
  expect(document.documentElement.dataset.theme).toBe("mocha");
  window.dispatchEvent(new Event("pagehide"));
  appearance.matches = false;
  appearance.dispatchEvent(new Event("change"));
  expect(document.documentElement.dataset.theme).toBe("mocha");
});
