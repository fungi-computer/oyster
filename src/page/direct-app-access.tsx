import { useRef, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type {
  AppPermissionOutcome,
  AppPermissionRequest,
} from "@fungi.computer/agar";
import { failureMessage } from "@fungi.computer/agar/errors";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import type { AskToSave } from "@fungi.computer/nacre";
import { endsAppAccessRequest } from "@fungi.computer/nacre/shell-module";
import { permissionCatalog } from "../apps/catalog.js";
import { requestAppAccess, type AppAccessDialog } from "./app-access.js";
import {
  AppPermissionsView,
  type PermissionLeaveState,
} from "./app-permissions.js";
import { createOysterAppPermissionsPort } from "./app-permissions-port.js";
import { SaveQuestion, useApproveReady } from "./save-question.js";

type AppAccessAsk = Parameters<AppAccessDialog["ask"]>[0];

/** Questions in a row that grant nothing before this page stops asking. */
const promptLimit = 5;
/** Each right the App asks for now, in the grant owner's own words. */
function AppAccessSheet({
  request,
  onSettle,
  onFailure,
}: {
  request: AppAccessAsk;
  onSettle: (outcome: AppPermissionOutcome) => void;
  onFailure: (message: string) => void;
}) {
  const ready = useApproveReady();
  const [saving, setSaving] = useState(false);
  const decline = useRef<HTMLButtonElement>(null);
  const rights = [
    ...request.agents,
    ...request.computers,
    ...(request.others?.git ?? []),
    ...(request.others?.workflows ?? []),
    ...(request.others?.events ?? []),
    ...(request.others?.generation ?? []),
  ];
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) onSettle("declined");
      }}
    >
      <DialogContent initialFocus={decline}>
        <DialogTitle>{`Approve ${request.appName}'s permissions?`}</DialogTitle>
        <DialogDescription>{`${request.appName} would like to:`}</DialogDescription>
        <ul className="list-disc ps-lg text-sm">
          {[...new Set(rights)].map((right) => (
            <li key={right}>{permissionCatalog[right].description}</li>
          ))}
        </ul>
        {request.refusal === undefined ? null : (
          <p role="alert">{request.refusal.message}</p>
        )}
        <DialogFooter className="mt-md">
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() => {
              onSettle("customize");
            }}
          >
            Customize…
          </Button>
          <Button
            ref={decline}
            variant="ghost"
            disabled={saving}
            onClick={() => {
              onSettle("declined");
            }}
          >
            Not now
          </Button>
          <Button
            disabled={!ready || saving || request.refusal !== undefined}
            onClick={() => {
              setSaving(true);
              request.allow().then(
                (saved) => {
                  onSettle(saved ? "granted" : "declined");
                },
                (cause: unknown) => {
                  if (endsAppAccessRequest(cause)) onSettle("declined");
                  else setSaving(false);
                  onFailure(failureMessage("Access could not be saved", cause));
                },
              );
            }}
          >
            {saving ? "Approving…" : "Approve"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The editor desktop Settings shows, for the one App on this page. */
function AppPermissionsDialog({
  name,
  installationId,
  onAccepted,
  onClose,
}: {
  name: string;
  installationId: string;
  onAccepted: () => Promise<void>;
  onClose: () => void;
}) {
  const [port] = useState(createOysterAppPermissionsPort);
  const leave = useRef<PermissionLeaveState>("clean");
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // A save on its way must be seen to settle.
        if (!next && leave.current !== "pending") onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>{`${name} permissions`}</DialogTitle>
        <AppPermissionsView
          port={port}
          appKey={installationId}
          onAccepted={onAccepted}
          onStateChange={(state) => {
            leave.current = state;
          }}
        />
        <DialogFooter className="mt-md">
          <DialogClose>Done</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Answer an App's permission request on its own page. This page has no shell
 * to draw the desktop's sheet, so the host draws it here, outside the App's
 * frame. Oyster's one owner flow decides, names the App and saves.
 */
export function createDirectAppAccess({
  frame,
  installationId,
  computerId,
  onFailure,
  onOpenChange,
}: Readonly<{
  frame: HTMLIFrameElement;
  installationId: string;
  computerId: string | null;
  onFailure: (message: string) => void;
  /** A question or the permission editor opened or closed. */
  onOpenChange: (open: boolean) => void;
}>) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let settle: ((outcome: AppPermissionOutcome) => void) | undefined;
  let asking = false;
  let showing = false;
  /** Questions put to the owner, and the latest run of them that granted nothing. */
  let questions = 0;
  let fruitless = 0;
  let toldExhausted = false;
  const forgive = () => {
    fruitless = 0;
    toldExhausted = false;
  };
  /** An App that keeps hearing no stops being able to ask; the owner hears it once. */
  const exhausted = () => {
    if (fruitless < promptLimit) return false;
    if (toldExhausted) return true;
    toldExhausted = true;
    onFailure(
      `${frame.title} can't ask for access again until you reload this page.`,
    );
    return true;
  };
  const open = (view: ReactElement) => {
    showing = true;
    onOpenChange(true);
    root.render(view);
  };
  const show = (view: ReactElement) => {
    questions += 1;
    open(view);
  };
  const close = () => {
    showing = false;
    root.render(null);
    onOpenChange(false);
  };
  const dialog: AppAccessDialog = {
    ask: (request) =>
      new Promise((resolve) => {
        if (exhausted()) {
          resolve("declined");
          return;
        }
        settle = (outcome) => {
          settle = undefined;
          // Only the owner's own Approve earns the App more questions; being
          // told that it already holds a right does not.
          if (outcome === "granted") forgive();
          // Customize puts the editor in this question's place.
          if (outcome !== "customize") close();
          resolve(outcome);
        };
        show(
          <AppAccessSheet
            request={request}
            onSettle={(outcome) => settle?.(outcome)}
            onFailure={onFailure}
          />,
        );
      }),
    customize: () => {
      if (exhausted()) return "declined";
      show(
        <AppPermissionsDialog
          name={frame.title}
          installationId={installationId}
          onAccepted={() => {
            forgive();
            return Promise.resolve();
          }}
          onClose={close}
        />,
      );
      return "customize";
    },
  };
  const askToSave: AskToSave = ({ appName, fileName }) => {
    if (asking || showing) return Promise.resolve(false);
    return new Promise((resolve) => {
      open(
        <SaveQuestion
          appName={appName}
          fileName={fileName}
          onAnswer={(save) => {
            close();
            resolve(save);
          }}
        />,
      );
    });
  };
  return {
    askToSave,
    request: async (
      input: AppPermissionRequest,
    ): Promise<AppPermissionOutcome> => {
      // One question at a time.
      if (asking || showing) return "declined";
      asking = true;
      const before = questions;
      try {
        const outcome = await requestAppAccess(
          { installationId, computerId },
          input,
          dialog,
        );
        if (questions > before && outcome !== "granted") fruitless += 1;
        return outcome;
      } finally {
        asking = false;
      }
    },
    dispose: () => {
      settle?.("declined");
      root.unmount();
      element.remove();
    },
  };
}
