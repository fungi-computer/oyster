import { channelsActions } from "@fungi.computer/agar/settings/channels";
import { connectionsActions } from "@fungi.computer/agar/settings/connections";
import { keysActions } from "@fungi.computer/agar/settings/keys";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import { appPermissionActions } from "@fungi.computer/nacre/app-permissions/settings-actions";
import type { OysterAnswer } from "./answer.js";
import { appsAnswers } from "./apps.js";
import { connectionsAnswers } from "./connections.js";
import { channelsAnswers } from "./channels.js";
import { computersAnswers } from "./computers.js";
import { keysAnswers } from "./keys.js";
import { vaultAnswers } from "./vault.js";

/**
 * Everything an App with Settings access can do here, and nothing else. An
 * action that is not listed does not exist for the App.
 */
export const answers: ReadonlyMap<string, OysterAnswer> = new Map(
  [
    ...appsAnswers,
    ...computersAnswers,
    ...channelsAnswers,
    ...vaultAnswers,
    ...keysAnswers,
    ...connectionsAnswers,
  ].map((entry) => [entry.action.name, entry]),
);

/** What the page asks the owner in its own window; it drops what it can't draw. */
export const questions: readonly string[] = [
  appPermissionActions.confirmPermissions.name,
  appPermissionActions.confirmUpdate.name,
  appPermissionActions.remove.name,
  appPermissionActions.addBack.name,
  channelsActions.addDiscordApplication.name,
  channelsActions.outsideAccess.name,
  connectionsActions.addService.name,
  vaultActions.addModelKey.name,
  vaultActions.addSecret.name,
  vaultActions.replaceCredential.name,
  vaultActions.changeSites.name,
  keysActions.create.name,
];
