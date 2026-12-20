import { getTheme, subscribeTheme } from "@fungi.computer/stipe/theme";
import { createPageLifetime } from "./lifetime.js";

/** Called once by an isolated page entry for its document's lifetime. */
export function bootstrapIsolatedPageTheme(shellRoot?: HTMLElement) {
  const lifetime = createPageLifetime(window);
  const appearance = matchMedia("(prefers-color-scheme: dark)");
  const setTheme = () => {
    document.documentElement.dataset.theme =
      (shellRoot && getTheme(shellRoot)) ??
      (appearance.matches ? "mocha" : "latte");
  };
  setTheme();
  if (shellRoot) lifetime.own(subscribeTheme(setTheme, shellRoot));
  appearance.addEventListener("change", setTheme);
  lifetime.own(() => {
    appearance.removeEventListener("change", setTheme);
  });
}
