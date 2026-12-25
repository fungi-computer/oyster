import { AppError } from "@fungi.computer/agar";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import type {
  WorkbenchDesktopSettings,
  WorkbenchHostControls,
} from "@fungi.computer/nacre/workbench";
import type { SettingsWindowHost } from "./settings-handle.js";
import { createSettingsQuestions } from "./settings-questions.js";

/** The page's own part of Settings, and the shell's controls that feed it. */
export type OysterSettingsWindow = Readonly<{
  host: SettingsWindowHost;
  controls: WorkbenchHostControls;
}>;

/**
 * What the page around the App windows does for Settings itself: ask the
 * owner, change the desktop, and tell the desktop when a setting changed.
 * Returns the shell's controls with those two ears added.
 */
export function createSettingsWindowHost(
  controls: WorkbenchHostControls,
): OysterSettingsWindow {
  let desktop: WorkbenchDesktopSettings | undefined;
  const open = () => {
    if (desktop === undefined)
      throw new AppError("Your desktop is still loading. Try again.", {
        code: "HOST_FAILURE",
        retryable: true,
      });
    return desktop;
  };
  const { setup } = controls;
  const listeners = new Set<() => void>();
  /** The shell's own signal, and a change made through the Settings App. */
  const alsoHere =
    (subscribe: (listener: () => void) => () => void) =>
    (listener: () => void) => {
      const stop = subscribe(listener);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    };
  const questions = createSettingsQuestions();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    host: {
      questions,
      desktop: {
        readGill: async (input) => open().readGill(input),
        addGill: async (input) => open().addGill(input),
        removeGill: async (input) => open().removeGill(input),
      },
      changed,
    },
    controls: {
      ...controls,
      attachDesktopSettings: (handler) => {
        desktop = handler;
        const detach = controls.attachDesktopSettings(handler);
        return () => {
          if (desktop === handler) desktop = undefined;
          detach();
        };
      },
      subscribeChanges: alsoHere(controls.subscribeChanges),
      // A key added in Settings can be what an App was waiting for.
      ...(setup !== undefined && {
        setup: {
          ...setup,
          subscribe: alsoHere(setup.subscribe),
          open: async (need) => {
            if (need !== "model") return setup.open(need);
            // Over the chat that needs it; it settles once the window closes.
            const answer = await questions.ask(
              { question: vaultActions.connectModel.name, input: {} },
              new AbortController().signal,
            );
            if (answer.outcome === "done" || answer.outcome === "unconfirmed")
              changed();
            return "opened";
          },
        },
      }),
    },
  };
}
