import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import type { AskToSave } from "@fungi.computer/nacre";

/**
 * Ask the browser to show the focus ring, which it otherwise hides when a mouse
 * press led here. Supported by current browsers, not yet in TypeScript's DOM
 * types; a browser without it just focuses.
 */
const showFocus: FocusOptions & { focusVisible: boolean } = {
  focusVisible: true,
};

/** A click already on its way to the App must not land on the host's yes. */
const approveDelay = 500;

/**
 * True once the owner has had the page in front of them for the delay. Time in
 * a hidden or covered page does not count, and coming back starts it again.
 */
export function useApproveReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const inFront =
        document.visibilityState === "visible" && document.hasFocus();
      if (!inFront) {
        clearTimeout(timer);
        timer = undefined;
        setReady(false);
      } else
        timer ??= setTimeout(() => {
          setReady(true);
        }, approveDelay);
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
    };
  }, []);
  return ready;
}

/**
 * Asked only when the browser cannot say whose press started a save, such as a
 * Download pressed right after a click on the host's own header.
 */
export function SaveQuestion({
  appName,
  fileName,
  container = null,
  onAnswer,
}: {
  appName: string;
  fileName: string;
  /** The shell's dialog layer; the page itself when there is no shell. */
  container?: HTMLElement | null;
  onAnswer: (save: boolean) => void;
}) {
  const ready = useApproveReady();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onAnswer(false);
      }}
    >
      <DialogContent
        // Show the ring on Cancel even though a click opened the question: a
        // browser otherwise hides it after a mouse press, as the desktop did.
        initialFocus={() => {
          if (cancel.current === null) return true;
          cancel.current.focus(showFocus);
          return false;
        }}
        {...(container !== null && { container })}
      >
        <DialogTitle className="break-words">{`Save “${fileName}” from ${appName}?`}</DialogTitle>
        <DialogDescription>
          The file goes to your browser's downloads.
        </DialogDescription>
        <DialogFooter>
          <Button
            ref={cancel}
            variant="ghost"
            onClick={() => {
              onAnswer(false);
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              onAnswer(true);
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Where a shell draws its dialogs: above its windows, below its own toasts. */
export const shellDialogLayer = () =>
  document.querySelector<HTMLElement>(
    '[data-maosaico-layer="dialog"], [data-layer="dialog"]',
  );

/** Ask in the shell that holds the App's window. */
export const askToSaveInShell: AskToSave = ({ appName, fileName, signal }) =>
  new Promise((resolve) => {
    const layer = shellDialogLayer();
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const answer = (save: boolean) => {
      signal.removeEventListener("abort", close);
      root.unmount();
      element.remove();
      resolve(save);
    };
    const close = () => {
      answer(false);
    };
    if (signal.aborted) {
      close();
      return;
    }
    signal.addEventListener("abort", close, { once: true });
    root.render(
      <SaveQuestion
        appName={appName}
        fileName={fileName}
        container={layer}
        onAnswer={answer}
      />,
    );
  });
