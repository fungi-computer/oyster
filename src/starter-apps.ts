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
];

/** The Apps `oyster try` installs after the desktop, in the order it reports them. */
export const trialStarterOrder = [
  "grove",
  "prints",
  "inkcap",
  "trellis",
  "bonsai",
  "shed",
] as const;
