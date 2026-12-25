import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { failureMessage } from "@fungi.computer/agar/errors";
import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import { Toaster, toast } from "@fungi.computer/caps/components/toaster";
import type {
  AppPermissionOutcome,
  AppPermissionRequest,
} from "@fungi.computer/agar";
import {
  AppAccessRefused,
  type RequestShellAppAccess,
} from "@fungi.computer/nacre/shell-module";
import type { WorkbenchDirectory } from "@fungi.computer/nacre/workbench-directory";
import {
  grantRequestFor,
  appPermissionPageSchema,
} from "@fungi.computer/nacre/app-permissions";

/** The families beyond Agents and Computers, which the sheet lists in words. */
function otherFamilies(input: AppPermissionRequest): AppPermissionRequest {
  return {
    git: input.git ?? [],
    workflows: input.workflows ?? [],
    events: input.events ?? [],
    generation: input.generation ?? [],
  };
}

function asksForAnything(input: AppPermissionRequest): boolean {
  return [
    input.agents,
    input.computers,
    input.git,
    input.workflows,
    input.events,
    input.generation,
  ].some((list) => list !== undefined && list.length > 0);
}

/** Why Oyster's grant route turned a save down. */
function refusedSave(status: number): Error {
  switch (status) {
    case 401:
      return new AppAccessRefused("signed-out");
    case 403:
      return new AppAccessRefused("not-owner");
    case 404:
      return new AppAccessRefused("gone");
    case 409:
      return new AppAccessRefused("changed");
    default:
      return status < 500
        ? new AppAccessRefused("refused")
        : new Error(`Oyster answered with error ${String(status)}`);
  }
}

const toasterId = "oyster-app-access-notices";
let mounted = false;

/** Why an ask was declined; asking again for the same App replaces it. */
function sayDeclined(installationId: string, message: string): void {
  if (!mounted) {
    mounted = true;
    const root = document.createElement("div");
    document.body.append(root);
    createRoot(root).render(createElement(Toaster, { id: toasterId }));
  }
  toast.error(message, {
    id: `app-access:${installationId}`,
    toasterId,
    closeButton: true,
  });
}

/** The installation's permissions as Oyster holds them now. */
async function loadPermissions(path: string) {
  const response = await fetch(path, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (response.ok) return appPermissionPageSchema.parse(await response.json());
  throw [401, 403, 404].includes(response.status)
    ? refusedSave(response.status)
    : new Error(
        `Oyster answered with error ${String(response.status)}. Try again in a moment`,
      );
}

export type AppAccessDialog = Parameters<RequestShellAppAccess>[2];

/**
 * Keep standalone consent in the Oyster host: the page draws the prompt, while
 * Oyster bounds the request and commits through its owner CAS. Desktop windows
 * and an App's own page both answer here.
 */
export async function requestAppAccess(
  target: Readonly<{
    installationId: string | null;
    computerId: string | null;
  }>,
  input: AppPermissionRequest,
  dialog: AppAccessDialog,
): Promise<AppPermissionOutcome> {
  const { installationId, computerId } = target;
  const customize = () => dialog.customize(installationId);
  // An empty request is the App asking to open its permissions.
  if (installationId === null || !asksForAnything(input)) return customize();
  const path = `/api/installations/${encodeURIComponent(installationId)}/grants`;
  let view;
  try {
    view = await loadPermissions(path);
  } catch (cause) {
    reportCatchFailure("app-access.load", cause);
    sayDeclined(
      installationId,
      failureMessage("This App's permissions couldn't be loaded", cause),
    );
    return "declined";
  }
  const { permissions } = view;
  const decision = grantRequestFor(
    permissions.authority,
    {
      declaration: {
        capabilities: permissions.declaredOperations.capabilities.map(
          (row) => row.capability,
        ),
      },
      declaredOperations: permissions.declaredOperations,
    },
    input,
    { computerId },
  );
  if (decision.kind === "covered") return "granted";
  if (decision.kind === "refused") {
    // No Approve can give what the App never declared, and no App may open
    // its permissions by asking for it.
    sayDeclined(
      installationId,
      `${view.appName} asked for something it never said it needs, so it was declined.`,
    );
    return "declined";
  }
  // Whatever one Approve can't give, the editor answers.
  if (decision.kind !== "ask") return customize();
  const outcome = await dialog.ask({
    appName: view.appName,
    agents: input.agents ?? [],
    computers: input.computers ?? [],
    others: otherFamilies(input),
    allow: async () => {
      const saved = await fetch(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify({
          storeGeneration: view.storeGeneration,
          authorityVersion: permissions.authority.authorityVersion,
          artifactDigest: view.artifactDigest,
          declaredOperationsDigest: permissions.declaredOperations.digest,
          command: decision.command,
        }),
      });
      if (!saved.ok) throw refusedSave(saved.status);
      return true;
    },
  });
  return outcome === "customize" ? customize() : outcome;
}

/** The picked shell names a window's surface; its installation answers. */
export function createShellAppAccess(
  directory: () => Promise<WorkbenchDirectory>,
): RequestShellAppAccess {
  return async ({ surfaceId, computerId }, input, dialog) => {
    const current = await directory();
    const app = current.apps.find((row) => row.surfaceId === surfaceId);
    return requestAppAccess(
      { installationId: app?.installationId ?? null, computerId },
      input,
      dialog,
    );
  };
}
