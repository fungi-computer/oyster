import {
  createSettingsClient,
  describeSettings,
} from "@fungi.computer/agar/settings";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import type { WorkbenchHostControls } from "@fungi.computer/nacre/workbench";
import { desktopActions } from "@fungi.computer/nacre/workbench-settings-actions";
import { expect, it, vi } from "vitest";
import * as z from "zod";
import { OysterSettingsHandle } from "../../src/page/settings-handle.js";
import { createSettingsWindowHost } from "../../src/page/settings-window-host.js";

const widget = { surfaceId: "surface_notes", gillId: "today" };
const described = {
  identity: { name: "Oyster", scope: "oyster", role: null },
  actions: [vaultActions.removeModelKey.name],
  questions: [],
};

/** One App window over this page, with an Oyster that answers or refuses. */
function setup(admitted = true) {
  const never = () => () => undefined;
  const shell: WorkbenchHostControls = {
    parseSettings: () => null,
    openSettings: () => undefined,
    subscribeSettingsClosed: never,
    subscribeChanges: never,
    attachDesktopSettings: never,
    requestAppAccess: () => Promise.resolve("declined"),
    setup: {
      read: () => Promise.reject(new Error("not read here")),
      subscribe: never,
      open: () => Promise.resolve("unavailable"),
    },
  };
  const { host, controls } = createSettingsWindowHost(shell);
  const ask = vi.spyOn(host.questions, "ask");
  const call = vi.fn((_method: string, raw?: unknown) => {
    const { action } = z.object({ action: z.string() }).parse(raw);
    return admitted
      ? Promise.resolve({
          ok: true,
          output: action === "settings.describe" ? described : {},
          changed: action !== "settings.describe",
        })
      : Promise.reject(new Error("not allowed"));
  });
  const handle = new OysterSettingsHandle(
    call,
    new AbortController().signal,
    host,
  );
  return { controls, call, ask, client: createSettingsClient(() => handle) };
}

it("tells the desktop and its setup list when Settings changed something", async () => {
  const { controls, client } = setup();
  const desktop = vi.fn();
  const ready = vi.fn();
  controls.subscribeChanges(desktop);
  const stop = controls.setup?.subscribe(ready);
  await client.run(describeSettings, {});
  expect(desktop).not.toHaveBeenCalled();
  await client.run(vaultActions.removeModelKey, { keyId: "key_1" });
  expect(desktop).toHaveBeenCalledTimes(1);
  expect(ready).toHaveBeenCalledTimes(1);
  stop?.();
  await client.run(vaultActions.removeModelKey, { keyId: "key_1" });
  expect(ready).toHaveBeenCalledTimes(1);
});

it("connects a model over the chat, and tells its setup list only then", async () => {
  const { controls, client, ask } = setup();
  const ready = vi.fn();
  controls.setup?.subscribe(ready);
  await client.run(describeSettings, {});
  ask.mockResolvedValueOnce({ outcome: "cancelled" });
  await expect(controls.setup?.open("model")).resolves.toBe("opened");
  expect(ready).not.toHaveBeenCalled();
  ask.mockResolvedValueOnce({ outcome: "done" });
  await expect(controls.setup?.open("model")).resolves.toBe("opened");
  expect(ready).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith(
    { question: vaultActions.connectModel.name, input: {} },
    expect.anything(),
  );
  // Every other need still opens where this Oyster keeps it.
  await expect(controls.setup?.open("media")).resolves.toBe("unavailable");
  expect(ask).toHaveBeenCalledTimes(2);
});

it("changes a widget on the open desktop, and says when there is none", async () => {
  const { controls, client } = setup();
  const add = client.run(desktopActions.addWidget, { ...widget, size: "M" });
  await expect(add).rejects.toThrow(
    "Your desktop is still loading. Try again.",
  );
  const desktop = {
    readGill: vi.fn(() => Promise.resolve(["S" as const])),
    addGill: vi.fn(() => Promise.resolve()),
    removeGill: vi.fn(() => Promise.resolve()),
  };
  controls.attachDesktopSettings(desktop);
  await expect(client.run(desktopActions.readWidget, widget)).resolves.toEqual({
    sizes: ["S"],
  });
  await client.run(desktopActions.removeWidget, widget);
  expect(desktop.removeGill).toHaveBeenCalledWith(widget);
});

it("leaves the desktop alone for an App that lost its permission", async () => {
  const { controls, client } = setup(false);
  const removeGill = vi.fn(() => Promise.resolve());
  controls.attachDesktopSettings({
    readGill: () => Promise.resolve([]),
    addGill: () => Promise.resolve(),
    removeGill,
  });
  await expect(
    client.run(desktopActions.removeWidget, widget),
  ).rejects.toThrow();
  expect(removeGill).not.toHaveBeenCalled();
});
