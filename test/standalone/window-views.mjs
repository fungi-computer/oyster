// The App window bar as these proofs drive it. Sibling views are tabs or a
// "View:" menu, whichever fits the window's width.
import { expect } from "playwright/test";

export async function selectRepositoryView(page, label) {
  const views = page.locator(".caps-window-views");
  const tab = views.getByRole("tab", { name: label, exact: true });
  const menu = views.getByRole("button", { name: /^View:/ });
  // The bar is published after the destination renders; wait for either form.
  await tab.or(menu).first().waitFor();
  const item = page.getByRole("menuitemradio", {
    name: new RegExp(`^${label}(?: |$)`),
  });
  // The header measures itself again as commands arrive, and can swap the tabs
  // for the menu between the look and the click. Look again each time.
  await expect(async () => {
    if (await tab.isVisible()) await tab.click({ timeout: 2_000 });
    else {
      if (!(await item.isVisible())) await menu.click({ timeout: 2_000 });
      await item.click({ timeout: 2_000 });
    }
  }).toPass({ timeout: 30_000 });
  await assertRepositoryView(page, label);
}

export async function assertRepositoryView(page, label) {
  await page.waitForFunction((label) => {
    const root = globalThis.document.querySelector(".caps-window-views");
    return (
      root
        ?.querySelector('[aria-selected="true"]')
        ?.getAttribute("aria-label") === label ||
      Boolean(root?.querySelector(`button[aria-label="View: ${label}"]`))
    );
  }, label);
}
