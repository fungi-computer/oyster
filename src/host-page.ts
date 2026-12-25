import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TradingCard } from "@fungi.computer/caps/components/trading-card";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Status } from "@fungi.computer/caps/components/status";
import { Button } from "@fungi.computer/caps/components/button";
import { Input } from "@fungi.computer/caps/components/input";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@fungi.computer/caps/components/card";
import { loadPageAssets } from "./page-assets.js";
import { fungiFaviconHref } from "@fungi.computer/sigils/favicon";
import {
  permissionScreen,
  type AppPermissionsViewData,
} from "@fungi.computer/nacre/app-permissions";
import {
  permissionCatalog,
  permissionsIntro,
} from "@fungi.computer/nacre/app-permissions";
import { quotedAppName } from "@fungi.computer/nacre/app-permissions";
import {
  portPreviewReferrerPolicy,
  portPreviewRefusalMessage,
  type PortPreviewEntry,
} from "./port-preview-entry.js";

const docs = "https://docs.fungi.computer";

/** Human-facing states only. API refusals keep their original wire format. */
export type HostPageState =
  | "preview"
  | "permissions"
  | "root"
  | "empty"
  | "login"
  | "login-invalid"
  | "key-help"
  | "signing-in"
  | "open-preview"
  | "not-found"
  | "server-error"
  | "access-denied"
  | "desktop-missing";

/** The states that are an absence in a pane, not a help card. */
type PaneState = "empty" | "not-found" | "desktop-missing";

const copy = {
  preview: ["Preview", "Oyster · Preview", "Opening preview…"],
  permissions: [
    "Choose what this App can do.",
    "Oyster · App permissions",
    permissionsIntro({}),
  ],
  root: [
    "Your Apps, all together.",
    "Oyster · App directory",
    "Open an installed App, or return to your desktop. These Apps belong to this Oyster.",
  ],
  empty: [
    "No Apps installed",
    "Oyster · App directory",
    "Install an App and it opens from here.",
  ],
  login: [
    "Welcome.",
    "Your Oyster · sign in",
    "Use the owner key saved with this Oyster. It stays private; it never belongs in a shared link.",
  ],
  "login-invalid": [
    "That key didn’t open it.",
    "Sign-in needs another try",
    "Check that this is the key for this Oyster. Your saved Apps are unchanged.",
  ],
  "key-help": [
    "Let’s find your key.",
    "Owner access",
    "For a local trial, the key is saved in .oyster-owner inside your Oyster project. Open that file privately and paste the key into sign-in.",
  ],
  "signing-in": [
    "Opening your Oyster…",
    "One-time sign-in",
    "This private link signs you in on this computer. It works once. Continue to your Oyster below if it does not open automatically.",
  ],
  "open-preview": [
    "Open this preview?",
    "Private port preview",
    "An App asked to open a port on your Computer, signed in as you. Nothing opens until you choose Open preview.",
  ],
  "not-found": [
    "Page not found",
    "404",
    "This address doesn’t point to an available page.",
  ],
  "server-error": [
    "That didn’t go through.",
    "Oyster · request failed",
    "Oyster couldn’t finish this request. Check its status before retrying a change; the result may still be unknown.",
  ],
  "access-denied": [
    "This App is out of reach.",
    "403 · access unavailable",
    "The current sign-in cannot open this App. Ask its owner for access, or return to your desktop.",
  ],
  "desktop-missing": [
    "Your desktop can’t open",
    "Desktop · unavailable",
    "It is missing, disabled or awaiting approval. The terminal shows the build error if local setup failed.",
  ],
} satisfies Record<HostPageState, readonly [string, string, string]>;

const abilities = {
  preview: [
    "Preview a change",
    "Open the page.",
    "Check the change.",
    "Merge in Bonsai when ready.",
  ],
  permissions: [
    "You choose the access",
    "Check the App’s name; id and Release are in Details.",
    "Review each permission.",
    "Leave unchanged if unsure.",
  ],
  root: [
    "Choose your next App",
    "Open an installed App.",
    "Review access if needed.",
    "Read the quickstart to install.",
  ],
  login: [
    "Unlock this Oyster",
    "Open your project’s .oyster-owner.",
    "Paste the key into sign-in.",
    "Keep the key out of shared links.",
  ],
  "login-invalid": [
    "Check the owner key",
    "Use this Oyster’s owner key.",
    "Copy the whole key.",
    "Try again or find your key.",
  ],
  "key-help": [
    "Recover owner access",
    "Open your project’s .oyster-owner.",
    "Paste its key into sign-in.",
    "Key gone? Read recovery steps.",
  ],
  "signing-in": [
    "Finish signing in",
    "Let this single-use link finish.",
    "Continue below if it does not.",
    "Use your saved key if needed.",
  ],
  "open-preview": [
    "You choose what opens",
    "Check the Computer and port.",
    "Choose Open preview.",
    "Unexpected? Close this tab.",
  ],
  "server-error": [
    "Check before retrying",
    "Check that Oyster is running.",
    "Read the terminal’s diagnostic.",
    "Confirm the result, then retry.",
  ],
  "access-denied": [
    "Find the right access",
    "Check your current sign-in.",
    "Ask the owner for App access.",
    "Switch sign-in or return home.",
  ],
} satisfies Record<
  Exclude<HostPageState, PaneState>,
  readonly [string, string, string, string]
>;

export type HostPageOptions = Readonly<{
  state: HostPageState;
  preview?: Readonly<{ appName?: string; action: string; preparing: boolean }>;
  inlineStyles?: string;
  title?: string;
  status?: number;
  stylesheets?: readonly string[];
  /** The one-time helper obtains all decorative assets from the live Oyster. */
  oysterUrl?: string;
  /** Reachable installations only; no forbidden App metadata enters the view. */
  apps?: readonly Readonly<{
    id: string;
    name: string;
    accessHref?: string;
    /** An update asks for more access and waits for the owner. */
    updateWaiting?: boolean;
  }>[];
  reset?: boolean;
  /** The trial is still preparing this desktop installation. */
  desktopInstalling?: string;
  /** Owner recovery only: the configured shell is blocked by its missing approval. */
  desktopApprovalHref?: string;
  /** Login only: this browser has signed in to this Oyster before. */
  returning?: boolean;
  /** Login only: the visitor arrived through a one-time link that was already used. */
  usedLink?: boolean;
  /** This host can revoke all of the current owner's browser sessions. */
  canSignOutEverywhere?: boolean;
  /** Open preview only: the port and Computer it opens, and where the owner's own click posts. */
  previewEntry?: PortPreviewEntry;
  /** Only the single-use helper passes a key, in a POST field, never a URL. */
  signIn?: Readonly<{ action: string; key: string }>;
  permissions?: Readonly<{
    config: AppPermissionsViewData;
    script: string;
  }>;
}>;

function link(label: string, href: string, secondary = false): ReactNode {
  return h(
    Button,
    { asChild: true, variant: secondary ? "outline" : "primary" },
    h("a", { href }, label),
  );
}

/** The optional, content-addressed illustration/layout assets. */
async function pageAssets() {
  return (await import("#host-page-assets")).hostPageAssets;
}

/** Serve only qualified build outputs; no filesystem or runtime image tools. */
export async function hostPageAsset(path: string): Promise<Response> {
  const found = Object.values(await pageAssets()).find(
    (asset) => asset.path === path,
  );
  if (!found) return new Response("Not found", { status: 404 });
  const body =
    found.encoding === "base64"
      ? Uint8Array.from(atob(found.source), (character) =>
          character.charCodeAt(0),
        )
      : found.source;
  return new Response(body, {
    headers: {
      "Content-Type": found.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function pageContent(options: HostPageOptions, url: (path: string) => string) {
  const { state, signIn } = options;
  const content: ReactNode[] = [];
  const actions: ReactNode[] = [];
  if (state === "preview" && options.preview) {
    content.push(
      h(
        "form",
        { method: "post", action: options.preview.action },
        options.preview.preparing
          ? h("input", { type: "hidden", name: "intent", value: "prepare" })
          : null,
        h(
          Button,
          { type: "submit", size: "sm" },
          options.preview.preparing ? "Continue" : "Open preview",
        ),
      ),
    );
    return { content, actions };
  }
  if (state === "permissions" && options.permissions) {
    const { config } = options.permissions;
    const screen = permissionScreen({
      ...config.permissions,
      resources: config.resources,
      canEdit: config.canEdit,
    });
    content.push(
      h("h2", null, `${quotedAppName(config.appName)} permissions`),
      h(
        "div",
        { id: "oyster-consent" },
        h(
          "p",
          { role: "status" },
          "Changes apply only after you save or confirm.",
        ),
        h(
          "ul",
          { className: "form-stack" },
          ...config.permissions.declaredOperations.capabilities.map(
            ({ capability }) =>
              h(
                "li",
                { key: capability },
                h(
                  "strong",
                  null,
                  permissionCatalog[capability].label,
                  permissionCatalog[capability].consent === "affordance"
                    ? " · No approval required"
                    : screen.pending.includes(capability)
                      ? " · Needs review"
                      : " · Approved",
                ),
                h("p", null, permissionCatalog[capability].description),
                permissionCatalog[capability].warning
                  ? h("p", null, permissionCatalog[capability].warning)
                  : null,
              ),
          ),
        ),
        h(
          "noscript",
          null,
          h(
            "p",
            null,
            "JavaScript is needed to review and change permissions. No permissions have changed.",
          ),
        ),
        h(
          "div",
          { className: "actions" },
          link("Back to Apps", url("/"), true),
        ),
      ),
      h(
        "details",
        { className: "detail" },
        h("summary", null, "Details"),
        h(
          "p",
          null,
          "App: ",
          config.appId,
          h("br"),
          "Installation: ",
          config.installationId,
          h("br"),
          "Release: ",
          h("code", null, config.artifactDigest),
        ),
      ),
    );
    return { content, actions };
  }
  if (state === "login" || state === "login-invalid") {
    content.push(
      h(
        "form",
        { method: "post", action: url("/login"), className: "form-stack" },
        state === "login-invalid"
          ? h(
              "p",
              { className: "error-copy", role: "alert" },
              "The key wasn’t accepted. Please check it and try again.",
            )
          : null,
        state === "login" && options.usedLink === true
          ? h(
              Alert,
              { tone: "warning", role: "status" },
              h(
                "div",
                { className: "notice" },
                h(Status, {
                  glyph: "dot",
                  tone: "warning",
                  "aria-hidden": true,
                }),
                h(
                  "span",
                  null,
                  "This link was already used. Paste the key from ",
                  h("code", null, ".oyster-owner"),
                  " in your Oyster project.",
                ),
              ),
            )
          : null,
        h("label", { htmlFor: "owner-key" }, "Owner key"),
        h(Input, {
          id: "owner-key",
          name: "key",
          type: "password",
          required: true,
          autoComplete: "current-password",
          placeholder: "Paste your owner key",
          "aria-invalid": state === "login-invalid" ? true : undefined,
        }),
        options.usedLink === true
          ? null
          : h(
              "p",
              { className: "helper field-hint" },
              "For a local trial: ",
              h("code", null, ".oyster-owner"),
              " in your Oyster project.",
            ),
        h(
          "div",
          { className: "actions" },
          h(
            Button,
            { type: "submit" },
            state === "login" ? "Sign in" : "Try again",
          ),
          link("Find my key", url("/login/key-help"), true),
        ),
      ),
    );
  } else if (state === "signing-in" && signIn) {
    content.push(
      h(
        "form",
        { method: "post", action: signIn.action, "data-auto-sign-in": true },
        h("input", { type: "hidden", name: "key", value: signIn.key }),
        h(
          "div",
          { className: "actions" },
          h(Button, { type: "submit" }, "Continue to Oyster"),
          link("Having trouble?", url("/login/key-help"), true),
        ),
      ),
    );
  } else if (state === "open-preview" && options.previewEntry) {
    content.push(
      h(
        "div",
        {
          "data-port-preview-entry": true,
          "data-action": options.previewEntry.action,
          "data-port": options.previewEntry.port,
          "data-computer-id": options.previewEntry.computerId,
          "data-computer-name": options.previewEntry.computerName,
          "data-refusal": options.previewEntry.refusal,
        },
        h(
          "form",
          { method: "post", action: options.previewEntry.action },
          h(
            "div",
            { className: "actions" },
            h(Button, { type: "submit", disabled: true }, "Open preview"),
            h(
              "noscript",
              null,
              "Enable JavaScript to confirm a private preview.",
            ),
            link("Back to your Oyster", url("/"), true),
          ),
        ),
        options.previewEntry.refusal === undefined
          ? null
          : h(
              "noscript",
              null,
              portPreviewRefusalMessage(options.previewEntry.refusal),
            ),
      ),
    );
  } else if (state === "key-help") {
    content.push(
      h(
        "p",
        { className: "detail" },
        "If the original key is gone, follow the owner recovery instructions. Oyster cannot reveal or reconstruct it. No key reset happens from this page.",
      ),
    );
    actions.push(
      link("Back to sign-in", url("/login")),
      link("Read recovery steps", `${docs}/guides/run-your-own-oyster`, true),
    );
  } else if (state === "root" || state === "empty") {
    if (options.reset)
      content.push(
        h(
          "p",
          { className: "detail" },
          "This update reset your installed Apps. Reinstall them with npx @fungi.computer/oyster install-apps.",
        ),
      );
    if ((options.apps?.length ?? 0) > 0)
      content.push(
        h(
          "div",
          { className: "app-grid" },
          ...(options.apps ?? []).map((app) =>
            h(
              Card,
              { key: app.id, variant: "interactive" },
              h(
                CardHeader,
                null,
                h(
                  CardTitle,
                  null,
                  h(
                    "a",
                    { href: url(`/apps/${encodeURIComponent(app.id)}/`) },
                    app.name,
                  ),
                ),
              ),
              app.accessHref
                ? h(
                    CardContent,
                    null,
                    h(
                      "a",
                      { href: url(app.accessHref) },
                      app.updateWaiting === true
                        ? "Review update: it asks for more access"
                        : "App access",
                    ),
                  )
                : null,
            ),
          ),
        ),
      );
    actions.push(
      link("Read the quickstart", `${docs}/oyster-quickstart`),
      link("Install an App", `${docs}/agents/build-an-app.md`, true),
      // Ends this browser's session on the server, then returns to sign-in.
      h(
        "form",
        { method: "post", action: url("/logout") },
        h(
          Button,
          { type: "submit", variant: "outline", size: "sm" },
          "Sign out",
        ),
      ),
    );
    if (options.canSignOutEverywhere)
      actions.push(
        h(
          "form",
          {
            method: "post",
            action: url("/logout/everywhere"),
            "data-sign-out-everywhere": "",
          },
          h(
            Button,
            { type: "submit", variant: "outline", size: "sm" },
            "Sign out everywhere",
          ),
        ),
      );
  } else {
    if (state === "server-error")
      content.push(
        h(
          "details",
          { className: "detail" },
          h("summary", null, "Show details"),
          h(
            "p",
            null,
            "Diagnostic: REQUEST_FAILED. Check the terminal or host logs for the original error. No credentials are shown here.",
          ),
        ),
      );
    actions.push(
      link(
        state === "server-error" ? "Check Oyster" : "Back to desktop",
        url("/"),
      ),
      link(
        state === "access-denied" ? "Switch sign-in" : "Open the docs",
        state === "access-denied" ? url("/login") : docs,
        true,
      ),
    );
  }
  return { content, actions };
}

function isPaneState(state: HostPageState): state is PaneState {
  return (
    state === "empty" || state === "not-found" || state === "desktop-missing"
  );
}

type PaneRow = Readonly<
  | {
      kind: "link";
      label: string;
      href: string;
      meta?: string;
      icon: readonly string[];
    }
  | {
      kind: "post";
      label: string;
      action: string;
      icon: readonly string[];
      everywhere?: boolean;
    }
>;

/** 16px line glyphs, drawn inline: the page ships no icon font and no script. */
const glyph = {
  book: [
    "M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z",
    "M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z",
  ],
  back: ["m12 19-7-7 7-7", "M19 12H5"],
  install: [
    "M12 15V3",
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "m7 10 5 5 5-5",
  ],
  out: [
    "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4",
    "m16 17 5-5-5-5",
    "M21 12H9",
  ],
} as const;

function glyphIcon(paths: readonly string[]): ReactNode {
  return h(
    "svg",
    {
      className: "pane-icon",
      viewBox: "0 0 24 24",
      width: 16,
      height: 16,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.75,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
    },
    ...paths.map((d) => h("path", { key: d, d })),
  );
}

/**
 * The same pane form as Caps' list EmptyState, for the server-rendered host
 * pages: a fact, one line on how, then ghost rows that are real links or
 * forms. The tokens live in host-page/styles.css (`.pane-*`).
 */
function paneRows(
  options: HostPageOptions,
  url: (path: string) => string,
): readonly PaneRow[] {
  if (options.state === "desktop-missing") return [];
  const signOut: PaneRow = {
    kind: "post",
    label: "Sign out",
    action: url("/logout"),
    icon: glyph.out,
  };
  const everywhere: readonly PaneRow[] = options.canSignOutEverywhere
    ? [
        {
          kind: "post",
          label: "Sign out everywhere",
          action: url("/logout/everywhere"),
          icon: glyph.out,
          everywhere: true,
        },
      ]
    : [];
  if (options.state === "not-found")
    return [
      {
        kind: "link",
        label: "Back to desktop",
        href: url("/"),
        icon: glyph.back,
      },
      {
        kind: "link",
        label: "Open the docs",
        href: docs,
        meta: "docs",
        icon: glyph.book,
      },
    ];
  return [
    {
      kind: "link",
      label: "Read the quickstart",
      href: `${docs}/oyster-quickstart`,
      meta: "docs",
      icon: glyph.book,
    },
    ...(options.state === "empty"
      ? ([
          {
            kind: "link",
            label: "Install an App",
            href: `${docs}/agents/build-an-app.md`,
            meta: "docs",
            icon: glyph.install,
          },
        ] as const)
      : []),
    signOut,
    ...everywhere,
  ];
}

function paneMain(
  options: HostPageOptions,
  url: (path: string) => string,
  heading: string,
  description: string,
): ReactNode {
  const { state } = options;
  const appCards = pageContent(options, url).content;
  const rows = paneRows(options, url);
  return h(
    "main",
    { className: "stage pane" },
    h(
      "section",
      {
        className: "pane-block",
        "aria-labelledby": "page-heading",
        "data-desktop-installing": options.desktopInstalling,
      },
      h("h1", { className: "pane-title", id: "page-heading" }, heading),
      h(
        "p",
        {
          className: "pane-how",
          role: options.desktopInstalling ? "status" : undefined,
        },
        description,
      ),
      options.desktopInstalling
        ? h(
            "div",
            { "data-desktop-retry": "", hidden: true },
            h(
              Button,
              { type: "button", variant: "outline", size: "sm" },
              "Retry",
            ),
          )
        : null,
      state === "desktop-missing" && options.desktopInstalling === undefined
        ? h("a", { className: "pane-row", href: url("/") }, "Retry")
        : null,
      options.desktopApprovalHref
        ? h(
            "a",
            { className: "pane-row", href: url(options.desktopApprovalHref) },
            "Review desktop access",
          )
        : null,
      state === "empty"
        ? h(
            "p",
            { className: "pane-how" },
            "Run ",
            h("code", null, "npx @fungi.computer/oyster install-apps"),
            ".",
          )
        : null,
      h(
        "ul",
        { className: "pane-rows" },
        ...rows.map((row) =>
          h(
            "li",
            { key: row.label },
            row.kind === "link"
              ? h(
                  "a",
                  { className: "pane-row", href: row.href },
                  glyphIcon(row.icon),
                  h("span", { className: "pane-label" }, row.label),
                  row.meta
                    ? h("span", { className: "pane-meta" }, row.meta)
                    : null,
                )
              : h(
                  "form",
                  {
                    method: "post",
                    action: row.action,
                    "data-sign-out-everywhere": row.everywhere ? "" : undefined,
                  },
                  h(
                    "button",
                    { className: "pane-row", type: "submit" },
                    glyphIcon(row.icon),
                    h("span", { className: "pane-label" }, row.label),
                  ),
                ),
          ),
        ),
      ),
      ...appCards,
    ),
  );
}

function illustration(
  state: Exclude<HostPageState, PaneState>,
  assetUrl: (name: string) => string | undefined,
): ReactNode {
  const eyebrow = copy[state][1];
  const [ability, ...steps] = abilities[state];
  const keyArt = [
    "permissions",
    "login",
    "login-invalid",
    "key-help",
    "signing-in",
    "open-preview",
    "access-denied",
  ].includes(state);
  const art = keyArt ? "key" : "desktop-build";
  return h(TradingCard, {
    name: keyArt ? "A little help" : "Room to grow",
    stage: "OYSTER",
    stat: "✦",
    finish: "holo",
    art: h(
      "div",
      {
        className: "ink-art",
        "data-ink": assetUrl(`${art}.json`),
        "aria-hidden": true,
      },
      h(
        "picture",
        null,
        h("source", {
          "data-light-plate": assetUrl(`${art}-light.avif`),
          "data-dark-plate": assetUrl(`${art}-dark.avif`),
          media: "(prefers-color-scheme: light)",
          srcSet: assetUrl(`${art}-light.avif`),
        }),
        h("img", {
          className: "ink-fallback",
          src: assetUrl(`${art}-dark.avif`),
          alt: "",
        }),
      ),
      h("div", { className: "ink-live" }),
    ),
    typeLine: eyebrow,
    move: {
      name: ability,
      children: h(
        "ol",
        { className: "ability-steps" },
        ...steps.map((step) => h("li", { key: step }, step)),
      ),
    },
    setNumber: "Oyster",
    rarity: "✦ Companion",
  });
}

/** One server-rendered Caps composition, usable without styles, art or JS. */
export async function hostPage(options: HostPageOptions): Promise<Response> {
  const { state, title = "Oyster" } = options;
  // Native owner forms need a same-origin Origin; previews keep their own policy.
  const referrerPolicy =
    state === "open-preview"
      ? portPreviewReferrerPolicy
      : state === "root" || state === "empty" || state === "desktop-missing"
        ? "same-origin"
        : "no-referrer";
  const [baseHeading, eyebrow, baseDescription] = copy[state];
  const description =
    state === "open-preview" && options.previewEntry
      ? `An App asked to open port ${String(options.previewEntry.port)} on Computer ${options.previewEntry.computerId}, signed in as you. Nothing opens until you choose Open preview.`
      : options.desktopApprovalHref !== undefined
        ? "Your desktop needs approval before it can open."
        : options.desktopInstalling !== undefined
          ? "Your desktop is being installed. It will open here when it is ready."
          : state === "permissions" && options.permissions
            ? permissionsIntro(options.permissions.config)
            : baseDescription;
  const heading =
    state === "preview"
      ? (options.preview?.appName ?? "Opening preview…")
      : state === "login" && options.returning === true
        ? "Welcome back."
        : options.desktopInstalling !== undefined
          ? "Preparing your desktop…"
          : baseHeading;
  const url = (path: string) =>
    options.oysterUrl ? new URL(path, options.oysterUrl).href : path;
  // A failed decorative module must still leave the form and recovery readable.
  let assets: Awaited<ReturnType<typeof pageAssets>>;
  try {
    assets = await pageAssets();
  } catch (cause) {
    console.error("Host page decoration unavailable", cause);
    assets = {};
  }
  const assetUrl = (name: string) => {
    const asset = assets[name];
    return asset ? url(asset.path) : undefined;
  };
  const { content, actions } = pageContent(options, url);
  const script = state === "open-preview" ? "port-preview.js" : "host-page.js";
  const body = renderToStaticMarkup(
    h(
      "html",
      { lang: "en" },
      h(
        "head",
        null,
        h("meta", { charSet: "utf-8" }),
        h("meta", {
          name: "viewport",
          content: "width=device-width,initial-scale=1",
        }),
        h("meta", { name: "referrer", content: referrerPolicy }),
        h("title", null, `${heading} · ${title}`),
        h("link", {
          rel: "icon",
          type: "image/svg+xml",
          href: fungiFaviconHref,
        }),
        ...(options.stylesheets ?? []).map((href) =>
          h("link", { key: href, rel: "stylesheet", href: url(href) }),
        ),
        options.inlineStyles
          ? h("style", {
              dangerouslySetInnerHTML: { __html: options.inlineStyles },
            })
          : null,
        !options.inlineStyles && assetUrl("layout.css")
          ? h("link", { rel: "stylesheet", href: assetUrl("layout.css") })
          : null,
      ),
      h(
        "body",
        { className: state === "preview" ? "preview-entry" : undefined },
        h(
          "header",
          { className: "page-header" },
          h(
            "div",
            { className: "brand" },
            "oyster",
            h("small", null, "by fungi.computer"),
          ),
          h(
            "nav",
            { className: "page-nav", "aria-label": "Oyster" },
            h("a", { href: url("/") }, "Your Oyster"),
            h("a", { href: docs }, "Help & docs"),
          ),
        ),
        isPaneState(state)
          ? paneMain(options, url, heading, description)
          : h(
              "main",
              { className: "stage" },
              state === "preview"
                ? null
                : h(
                    "div",
                    { className: "card-holder" },
                    illustration(state, assetUrl),
                  ),
              h(
                "section",
                { className: "copy", "aria-labelledby": "page-heading" },
                h("p", { className: "eyebrow" }, eyebrow),
                h("h1", { className: "heading", id: "page-heading" }, heading),
                h(
                  "p",
                  { className: "description" },
                  state === "preview"
                    ? options.preview?.appName
                      ? `Preview this change to ${options.preview.appName} before you merge it.`
                      : "Opening preview…"
                    : description,
                ),
                ...content,
                actions.length
                  ? h("div", { className: "actions" }, ...actions)
                  : null,
                h(
                  "p",
                  { className: "helper" },
                  state === "login" || state === "login-invalid"
                    ? "Your key is sent only to this Oyster."
                    : state === "open-preview" || state === "preview"
                      ? null
                      : h(
                          "a",
                          { href: `${docs}/agents/index.md` },
                          "Hand your LLM the setup guide →",
                        ),
                ),
              ),
            ),
        h(
          "footer",
          { className: "page-footer" },
          h("span", null, "Oyster · A home for your Apps"),
        ),
        state !== "preview" && assetUrl(script)
          ? h("script", { type: "module", src: assetUrl(script) })
          : null,
        options.preview?.preparing
          ? h("script", {
              dangerouslySetInnerHTML: {
                __html: "document.forms[0].requestSubmit()",
              },
            })
          : null,
        options.permissions
          ? h("script", {
              type: "application/json",
              id: "oyster-consent-config",
              dangerouslySetInnerHTML: {
                __html: JSON.stringify(options.permissions.config).replaceAll(
                  "<",
                  "\\u003c",
                ),
              },
            })
          : null,
        options.permissions
          ? h("script", { type: "module", src: options.permissions.script })
          : null,
      ),
    ),
  );
  return new Response(`<!doctype html>${body}`, {
    status: options.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": referrerPolicy,
      "X-Robots-Tag": "noindex, nofollow",
      Vary: "Accept",
    },
  });
}

/** Maintained Caps and Oyster page tokens, embedded for the private preview. */
export async function previewStyles(): Promise<string> {
  const [assets, sources] = await Promise.all([pageAssets(), loadPageAssets()]);
  const layout = assets["layout.css"];
  if (layout === undefined) throw new Error("Oyster page styles unavailable");
  return sources.shellStyles + sources.loginFontStyles + layout.source;
}

export type PreviewNotice = Readonly<{
  appName: string;
  revision: string;
  status: string;
  explanation: string;
  expiresAt: number;
  entry: string;
}>;

/** Trusted preview chrome; the candidate cannot supply HTML or host authority. */
export async function previewChrome(notice: PreviewNotice): Promise<string> {
  return (
    `<style>${await previewStyles()}</style>` +
    renderToStaticMarkup(
      h(
        "header",
        { className: "preview-bar", "data-preview-bar": "" },
        h("span", null, "Preview"),
        h("span", { "aria-hidden": true }, "·"),
        h(
          "span",
          { className: "preview-app", title: notice.appName },
          notice.appName,
        ),
        h("span", { className: "preview-build" }, `build ${notice.revision}`),
        h("span", { "aria-hidden": true }, "·"),
        h("span", { id: "preview-state" }, notice.status),
        h(
          "details",
          { className: "preview-details" },
          h(
            Button,
            { asChild: true, size: "xs", variant: "ghost" },
            h("summary", null, "Details"),
          ),
          h(
            Card,
            { className: "preview-explanation" },
            h(
              CardContent,
              null,
              h("p", null, notice.explanation),
              h(
                "p",
                null,
                "This preview only shows the page. It cannot use your files or run commands.",
              ),
              h(
                "p",
                null,
                "Merge in Bonsai to build and install the change. Reload this page to open the preview again.",
              ),
            ),
          ),
        ),
      ),
    ) +
    renderToStaticMarkup(
      h(
        "section",
        { id: "preview-expired", hidden: true, role: "status" },
        h("p", null, "This preview expired. Reload to open it again."),
        h(
          Button,
          { asChild: true, size: "sm" },
          h("a", { href: notice.entry }, "Reload"),
        ),
      ),
    )
  );
}
