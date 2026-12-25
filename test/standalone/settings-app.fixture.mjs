// Settings as a person opens it on a self-hosted Oyster: the installed App, in
// its own window on the desktop.
import assert from "node:assert/strict";
import { installRelease } from "@fungi.computer/oyster/pack";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";

/** Install the Settings App packed from this checkout's HEAD. */
export async function installSettingsApp({ repository, url, key }) {
  const directory = await starterRelease({
    repository,
    installationId: "settings",
    revision: headRevision(repository),
  });
  const installed = await installRelease({
    url,
    key,
    installationId: "settings",
    directory,
  });
  assert.equal(installed.status, 201, await installed.text());
}

/** Open Settings from the desktop's menu at one page; returns the App. */
export async function openSettingsPage(page, label) {
  await page.getByRole("button", { name: "Team and account menu" }).click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();
  const app = page.frameLocator('iframe[title="Settings"]');
  const picker = app.getByRole("combobox", { name: "Settings category" });
  const sections = app.getByRole("navigation", { name: "Settings categories" });
  await sections.or(picker).first().waitFor({ timeout: 30_000 });
  // A narrow window shows its sections as a picker.
  if (await picker.isVisible()) await picker.selectOption({ label });
  else await sections.getByRole("button", { name: label, exact: true }).click();
  return app;
}
