import { createPageLifetime } from "./lifetime.js";

/** Called once by an isolated page entry for its document's lifetime. */
export function bootstrapIsolatedPageTheme() {
  const lifetime = createPageLifetime(window);
  const appearance = matchMedia("(prefers-color-scheme: dark)");
  const setTheme = () => {
    document.documentElement.dataset.theme = appearance.matches
      ? "mocha"
      : "latte";
  };
  setTheme();
  appearance.addEventListener("change", setTheme);
  lifetime.own(() => {
    appearance.removeEventListener("change", setTheme);
  });
}
