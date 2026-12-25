import type { OwnerApprovedCapability } from "@fungi.computer/puffball/app";

/** One starter App's identity and source; its manifest owns the build recipe. */
export type StarterApp = Readonly<{
  /** Selecting this configured dashboard approves its declared shell authority only. */
  dashboard?: true;
  installationId: string;
  /** The name the desktop shows for it while it is being set up. */
  displayName: string;
  appId: string;
  /** The App's directory in a Botanical checkout; its recipe is rooted there. */
  directory: string;
  /** Its own public source repository's name, the App at that repository's root. */
  repository: string;
  /**
   * What `oyster try` can do with it: `local` runs on a laptop; `needs-runtime`
   * also needs the trial Computer runtime to have started successfully.
   */
  trial: "local" | "needs-runtime";
}>;

/** What a person calls it in a command: its public repository's name. */
export const starterName = ({ repository }: StarterApp) => repository;

/** The slot the Settings App is installed in; Terrarium is its repository and package. */
const settingsApp = { installationId: "settings", appId: "app_terrarium" };

export const standaloneAppSet: readonly StarterApp[] = [
  {
    installationId: "tourtois",
    displayName: "Tourtois",
    dashboard: true,
    directory: "apps/tourtois",
    repository: "tourtois",
    appId: "app_tourtois",
    trial: "local",
  },
  {
    installationId: "bonsai",
    displayName: "Bonsai",
    directory: "apps/bonsai",
    repository: "bonsai",
    appId: "app_bonsai",
    trial: "local",
  },
  {
    installationId: "shed",
    displayName: "Shed",
    directory: "apps/shed",
    repository: "shed",
    appId: "app_shed",
    trial: "needs-runtime",
  },
  {
    installationId: "inkcap",
    displayName: "Inkcap",
    directory: "apps/inkcap",
    repository: "inkcap",
    appId: "app_inkcap",
    trial: "local",
  },
  {
    installationId: "trellis",
    displayName: "Trellis",
    directory: "apps/trellis",
    repository: "trellis",
    appId: "app_trellis",
    trial: "local",
  },
  {
    installationId: "prints",
    displayName: "Prints",
    directory: "apps/prints",
    repository: "prints",
    appId: "app_prints",
    trial: "local",
  },
  {
    installationId: "grove",
    displayName: "Grove",
    directory: "apps/grove",
    repository: "grove",
    appId: "app_grove",
    trial: "local",
  },
  {
    ...settingsApp,
    displayName: "Settings",
    directory: "apps/settings",
    repository: "terrarium",
    trial: "local",
  },
];

/** Whether this installation is one of our starter Apps in its own slot. */
export function isStarterInstallation(
  installationId: string,
  appId: string,
): boolean {
  return standaloneAppSet.some(
    (app) => app.installationId === installationId && app.appId === appId,
  );
}

/**
 * The full access an App in a built-in slot comes with, once its owner installs
 * it there: the home shell, and Settings. Null for every other App.
 */
export function builtInAccessOf(
  host: Readonly<{ homeInstallationId?: string | undefined }>,
  app: Readonly<{ installationId: string; appId: string }>,
): OwnerApprovedCapability | null {
  if (app.installationId === host.homeInstallationId) return "team.shell";
  return app.installationId === settingsApp.installationId &&
    app.appId === settingsApp.appId
    ? "team.settings"
    : null;
}

/**
 * The Apps `oyster try` installs after the desktop, in this order. Settings is
 * first and alone: Agents answer only once a model key is added there.
 */
export const trialStarterOrder = [
  "settings",
  "grove",
  "prints",
  "inkcap",
  "trellis",
  "bonsai",
  "shed",
] as const;
