import { expect, it } from "vitest";
import { installPreviewNotes } from "../src/install-preview.js";
import { builtInAccessOf } from "../src/starter-apps.js";

const host = { homeInstallationId: "tourtois" };

it.each([
  ["tourtois", "app_tourtois", "team.shell"],
  ["settings", "app_terrarium", "team.settings"],
  // Another App in the Settings slot, or Settings elsewhere, asks like any App.
  ["settings", "app_other", null],
  ["elsewhere", "app_terrarium", null],
])("gives %s (%s) the full access %s", (installationId, appId, access) => {
  expect(builtInAccessOf(host, { installationId, appId })).toBe(access);
});

it("tells the owner before installing that Settings gets its access", () => {
  const settings = {
    name: "Settings",
    capabilities: ["team.settings"],
    update: null,
  } as const;
  const titles = (builtInAccess: "team.settings" | null) =>
    installPreviewNotes([{ ...settings, builtInAccess }]).map(
      ({ title }) => title,
    );
  expect(titles("team.settings")).toEqual(["Installing Settings lets them:"]);
  expect(titles(null)).toEqual([
    "Not granted by installing; approve in Settings > App permissions:",
  ]);
});
