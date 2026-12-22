// The App window bar as these proofs drive it. Sibling views are tabs or a
// "View:" menu, whichever fits the window's width.

export async function selectRepositoryView(page, label) {
  const views = page.locator(".caps-window-views");
  const tab = views.getByRole("tab", { name: label, exact: true });
  const menu = views.getByRole("button", { name: /^View:/ });
  // The bar is published after the destination renders; wait for either form.
  await tab.or(menu).first().waitFor();
  if (await tab.isVisible()) await tab.click();
  else {
    await menu.click();
    await page
      .getByRole("menuitemradio", { name: new RegExp(`^${label}(?: |$)`) })
      .click();
  }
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
