// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  parseReleaseId,
  parseSha256Digest,
  parseStableRoute,
} from "@fungi.computer/puffball";
import type * as z from "zod";
import { quotedAppName } from "@fungi.computer/nacre/app-permissions";
import { AppPermissionsView } from "@fungi.computer/nacre/app-permissions/view";
import { AppUpdateCard } from "@fungi.computer/nacre/app-permissions/view";
import {
  appCallTargetName,
  appPermissionPageSchema,
  unresolvedAppCallTarget,
  type AppPermissionsPort,
  type AppPermissionsViewData,
} from "@fungi.computer/nacre/app-permissions";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

it("the shared update card offers a public revision without an access approval and preserves Retry", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const onUpdate = vi.fn();
  const render = (disabled: boolean, retry = false) => {
    act(() => {
      root.render(
        createElement(AppUpdateCard, {
          kind: "available",
          appName: "Notes",
          update: {
            releaseId: parseReleaseId("rel_next"),
            surfaceRoute: parseStableRoute("/notes"),
            currentSequence: 4,
            nextSequence: 7,
          },
          canDecide: true,
          disabled,
          retry,
          onUpdate,
        }),
      );
    });
  };
  render(false);
  expect(container.textContent).toContain("Update available: Rev. 4 → Rev. 7");
  expect(container.textContent).not.toContain("Update and allow");
  expect(container.textContent).not.toContain("Keep current version");
  const button = () => container.querySelector("button");
  act(() => {
    button()?.click();
  });
  expect(onUpdate).toHaveBeenCalledOnce();
  render(true);
  expect(button()?.disabled).toBe(true);
  render(false, true);
  expect(button()?.textContent).toBe("Retry update");
  act(() => {
    button()?.click();
  });
  expect(onUpdate).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
});

function updatePage(update: z.input<typeof appPermissionPageSchema>["update"]) {
  const digest = `sha256:${"a".repeat(64)}`;
  return appPermissionPageSchema.parse({
    storeGeneration: "generation",
    installationId: "notes",
    appId: "app_notes",
    appName: "Notes",
    appCalls: [],
    artifactDigest: digest,
    canEdit: true,
    update,
    resources: [],
    permissions: {
      authority: {
        authorityVersion: 3,
        declaredOperationsDigest: digest,
        approvedGrants: [],
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: [],
      },
    },
  });
}

it("Shell uses one compact row and inline confirmation, while every other switch saves at once", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  let view = appPermissionPageSchema.parse({
    storeGeneration: "generation",
    installationId: "desktop",
    appId: "app_tourtois",
    appName: "Tourtois",
    appCalls: [],
    artifactDigest: digest,
    canEdit: true,
    update: null,
    resources: [],
    permissions: {
      authority: {
        authorityVersion: 1,
        declaredOperationsDigest: digest,
        approvedGrants: [
          {
            capability: "team.shell",
            capabilityApproved: true,
            operations: [],
            fingerprints: {},
            resources: "tenant-scope",
          },
        ],
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: [
          {
            capability: "team.shell",
            operations: [],
            fingerprints: {},
          },
          { capability: "agent.send", operations: [], fingerprints: {} },
        ],
      },
    },
  });
  const submissions: Parameters<AppPermissionsPort["submit"]>[] = [];
  const port: AppPermissionsPort = {
    read: () => Promise.resolve(view),
    decide: () => Promise.reject(new Error("No update waits")),
    submit: (...args) => {
      submissions.push(args);
      const shell = args[2].some(
        ({ capability }) => capability === "team.shell",
      );
      view = appPermissionPageSchema.parse({
        ...view,
        permissions: {
          ...view.permissions,
          authority: {
            ...view.permissions.authority,
            authorityVersion: view.permissions.authority.authorityVersion + 1,
            approvedGrants: [
              ...(shell ? [] : view.permissions.authority.approvedGrants),
              {
                capability: "agent.send",
                capabilityApproved: true,
                operations: [],
                fingerprints: {},
                resources: "tenant-scope",
              },
            ],
          },
        },
      });
      return Promise.resolve("accepted");
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  });
  const click = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (button === undefined) throw new Error(`Missing action: ${label}`);
    await act(() => {
      button.click();
      return Promise.resolve();
    });
  };
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "desktop" }));
    return Promise.resolve();
  });
  expect(container.textContent).toContain(
    "Full access to your Team and every App",
  );
  expect(container.textContent).not.toContain("Shell (full access)");
  expect(container.textContent).not.toContain(
    "run as your Team's trusted shell",
  );
  expect(
    container.querySelector('input[aria-label="Shell (full access)"]'),
  ).toBeNull();
  expect(
    container.querySelector('[aria-label="Shell allowed"]'),
  ).not.toBeNull();
  await click("Revoke");
  expect(container.textContent).toContain("Revoke Shell access?");
  expect(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Allow",
    )?.disabled,
  ).toBe(true);
  expect(submissions).toHaveLength(0);
  await click("Cancel");
  expect(container.textContent).not.toContain("Revoke Shell access?");
  expect(submissions).toHaveLength(0);
  const agent = container.querySelector<HTMLInputElement>(
    'input[aria-label="All Agents: Send messages to Agents"]',
  );
  if (agent === null) throw new Error("Approved Agent verb key missing");
  await act(() => {
    agent.click();
    return Promise.resolve();
  });
  const pins = {
    storeGeneration: "generation",
    artifactDigest: digest,
    declaredOperationsDigest: digest,
  };
  expect(submissions).toEqual([
    [
      "desktop",
      { ...pins, authorityVersion: 1 },
      [
        {
          capability: "agent.send",
          grant: { operations: [], resources: "tenant-scope" },
        },
      ],
    ],
  ]);
  await click("Revoke");
  expect(submissions).toHaveLength(1);
  await click("Confirm revoke");
  expect(submissions[1]).toEqual([
    "desktop",
    { ...pins, authorityVersion: 2 },
    [{ capability: "team.shell", grant: null }],
  ]);
  // The confirmation is a toast, never text that reflows the form. It
  // survives a re-render with the same props after the directory refetch;
  // neither host remounts the view on save.
  const savedToasts = () =>
    [...document.querySelectorAll("[data-sonner-toast]")]
      .map((toast) => toast.textContent)
      .join(" ");
  expect(savedToasts()).toContain("Permissions saved");
  expect(container.textContent).not.toContain("Permissions saved");
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "desktop" }));
    return Promise.resolve();
  });
  expect(savedToasts()).toContain("Permissions saved");
  expect(container.textContent).not.toContain("Permissions saved");
  expect(
    container.querySelector('[aria-label="Shell not allowed"]'),
  ).not.toBeNull();
});

it("changing Apps never exposes the previous App's editable draft while the new facts load", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const view = (installationId: string) =>
    appPermissionPageSchema.parse({
      storeGeneration: "generation",
      installationId,
      appId: "app_probe",
      appName: installationId,
      appCalls: [],
      artifactDigest: digest,
      canEdit: true,
      update: null,
      resources: [],
      permissions: {
        authority: {
          authorityVersion: 1,
          declaredOperationsDigest: digest,
          approvedGrants: [],
          approval: null,
        },
        declaredOperations: {
          artifactDigest: digest,
          digest,
          capabilities: [
            { capability: "agent.send", operations: [], fingerprints: {} },
          ],
        },
      },
    });
  let finishRead: (next: AppPermissionsViewData) => void = () => {
    throw new Error("Second App read has not started");
  };
  const port: AppPermissionsPort = {
    read: (appKey) =>
      appKey === "first"
        ? Promise.resolve(view("first"))
        : new Promise((resolve) => {
            finishRead = resolve;
          }),
    // Still on its way when the person moves to another App.
    submit: () => new Promise(() => undefined),
    decide: () => Promise.resolve({ result: "refused", reason: null }),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  });
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "first" }));
    return Promise.resolve();
  });
  const first = container.querySelector<HTMLInputElement>(
    'input[aria-label="All Agents: Send messages to Agents"]',
  );
  if (first === null) throw new Error("First App permission missing");
  await act(() => {
    first.click();
    return Promise.resolve();
  });
  expect(first.checked).toBe(true);
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "second" }));
    return Promise.resolve();
  });
  expect(container.textContent).toContain("Loading permissions");
  expect(container.querySelector("input")).toBeNull();
  await act(() => {
    finishRead(view("second"));
    return Promise.resolve();
  });
  expect(container.querySelector<HTMLInputElement>("input")?.checked).toBe(
    false,
  );
});

it("lists each grant once under a sentence-case heading with a labelled switch and state in words", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  let view = appPermissionPageSchema.parse({
    storeGeneration: "generation",
    installationId: "trellis",
    appId: "app_trellis",
    appName: "Trellis",
    appCalls: [
      {
        operation: "route:apps.call:app_bonsai:files.read",
        method: "files.read",
        targetName: "Bonsai",
      },
      {
        operation: "route:apps.call:app_missing:files.save",
        method: "files.save",
        targetName: unresolvedAppCallTarget,
      },
      {
        operation: "route:apps.call:app_other:files.save",
        method: "files.save",
        targetName: unresolvedAppCallTarget,
      },
    ],
    artifactDigest: digest,
    canEdit: true,
    update: null,
    resources: [],
    permissions: {
      authority: {
        authorityVersion: 1,
        declaredOperationsDigest: digest,
        approvedGrants: [],
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: [
          { capability: "agent.send", operations: [], fingerprints: {} },
          {
            capability: "apps.call",
            operations: [
              "route:apps.call:app_bonsai:files.read",
              "route:apps.call:app_missing:files.save",
              "route:apps.call:app_other:files.save",
              "route:app.methods:exportProject",
              "route:app.methods:archiveProject",
            ],
            fingerprints: {
              "route:apps.call:app_bonsai:files.read": "fingerprint",
              "route:apps.call:app_missing:files.save": "fingerprint",
              "route:apps.call:app_other:files.save": "fingerprint",
              "route:app.methods:exportProject": "fingerprint",
              "route:app.methods:archiveProject": "fingerprint",
            },
          },
        ],
      },
    },
  });
  const submitted: Parameters<AppPermissionsPort["submit"]>[] = [];
  const port: AppPermissionsPort = {
    read: () => Promise.resolve(view),
    decide: () => Promise.reject(new Error("No update waits")),
    submit: (...args) => {
      submitted.push(args);
      const { authority } = view.permissions;
      const changed = new Set(args[2].map(({ capability }) => capability));
      view = appPermissionPageSchema.parse({
        ...view,
        permissions: {
          ...view.permissions,
          authority: {
            ...authority,
            authorityVersion: authority.authorityVersion + 1,
            approvedGrants: [
              ...authority.approvedGrants.filter(
                ({ capability }) => !changed.has(capability),
              ),
              ...args[2].flatMap(({ capability, grant }) =>
                grant === null
                  ? []
                  : [
                      {
                        capability,
                        capabilityApproved: true,
                        fingerprints: Object.fromEntries(
                          grant.operations.map((operation) => [
                            operation,
                            "fingerprint",
                          ]),
                        ),
                        ...grant,
                      },
                    ],
              ),
            ],
          },
        },
      });
      return Promise.resolve("accepted");
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  });
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "trellis" }));
    return Promise.resolve();
  });
  expect(
    container.querySelector(".caps-permission-grid-section")?.textContent,
  ).toBe("“Trellis” permissions");
  expect(container.querySelectorAll("tbody tr[data-state]")).toHaveLength(7);
  expect(container.querySelector("tbody")?.textContent).toContain("Off");
  const toggle = container.querySelector<HTMLInputElement>(
    'input[aria-label="All Agents: Send messages to Agents"]',
  );
  if (toggle === null) throw new Error("Switch missing");
  expect(toggle.closest(".caps-switch")).not.toBeNull();
  await act(() => {
    toggle.click();
    return Promise.resolve();
  });
  expect(container.querySelector("tbody")?.textContent).toContain("On");
  expect(container.textContent).not.toContain("route:apps");
  expect(container.textContent).toContain("Read files");
  expect(container.textContent).toContain(unresolvedAppCallTarget);
  expect(container.textContent).not.toMatch(/app_|route:/u);
  const readFiles = container.querySelector<HTMLInputElement>(
    'input[aria-label="Bonsai: Read files"]',
  );
  if (readFiles === null) throw new Error("Bonsai call switch missing");
  await act(() => {
    readFiles.click();
    return Promise.resolve();
  });
  expect(
    submitted[1]?.[2].find((change) => change.capability === "apps.call"),
  ).toEqual({
    capability: "apps.call",
    grant: {
      resources: "tenant-scope",
      operations: ["route:apps.call:app_bonsai:files.read"],
    },
  });
});

it.each([
  "accepted",
  "refused",
  "owner_required",
  "unconfirmed",
  "stale",
  "viewer",
] as const)(
  "Allow all saves the pending Grove grants once and only confirms acceptance: %s",
  async (outcome) => {
    const digest = `sha256:${"a".repeat(64)}`;
    let view = appPermissionPageSchema.parse({
      storeGeneration: "generation",
      installationId: "grove",
      appId: "app_grove",
      appName: "Grove",
      appCalls: [],
      artifactDigest: digest,
      canEdit: outcome !== "viewer",
      update: null,
      resources: [],
      permissions: {
        authority: {
          authorityVersion: 1,
          declaredOperationsDigest: digest,
          approvedGrants: [],
          approval: null,
        },
        declaredOperations: {
          artifactDigest: digest,
          digest,
          capabilities: [
            { capability: "approvals", operations: [], fingerprints: {} },
            { capability: "apps.open", operations: [], fingerprints: {} },
            {
              capability: "channels.personal.manage",
              operations: [],
              fingerprints: {},
            },
            { capability: "channels.read", operations: [], fingerprints: {} },
          ],
        },
      },
    });
    const submissions: Parameters<AppPermissionsPort["submit"]>[] = [];
    const port: AppPermissionsPort = {
      read: () => Promise.resolve(view),
      decide: () => Promise.reject(new Error("No update waits")),
      submit: (...args) => {
        submissions.push(args);
        if (outcome === "accepted") {
          view = appPermissionPageSchema.parse({
            ...view,
            permissions: {
              ...view.permissions,
              authority: {
                ...view.permissions.authority,
                authorityVersion: 2,
                approvedGrants: args[2].flatMap(({ capability, grant }) =>
                  grant === null
                    ? []
                    : [
                        {
                          capability,
                          capabilityApproved: true,
                          ...grant,
                          fingerprints: Object.fromEntries(
                            grant.operations.map((operation) => [
                              operation,
                              "fingerprint",
                            ]),
                          ),
                        },
                      ],
                ),
              },
            },
          });
        }
        return Promise.resolve(outcome === "viewer" ? "refused" : outcome);
      },
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
      container.remove();
    });
    await act(() => {
      root.render(createElement(AppPermissionsView, { port, appKey: "grove" }));
      return Promise.resolve();
    });
    const allow = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Allow all",
    );
    if (outcome === "viewer") {
      expect(allow).toBeUndefined();
      expect(submissions).toHaveLength(0);
      return;
    }
    expect(allow).toBeDefined();
    await act(() => {
      allow?.click();
      return Promise.resolve();
    });
    expect(submissions).toEqual([
      [
        "grove",
        {
          storeGeneration: "generation",
          authorityVersion: 1,
          artifactDigest: digest,
          declaredOperationsDigest: digest,
        },
        ["approvals", "channels.personal.manage", "channels.read"].map(
          (capability) => ({
            capability,
            grant: { operations: [], resources: "tenant-scope" },
          }),
        ),
      ],
    ]);
    if (outcome === "accepted") {
      expect(container.textContent).not.toContain("Allow all");
      expect(
        container.querySelectorAll("input:checked:not(:disabled)"),
      ).toHaveLength(3);
      expect(document.body.textContent).toContain(
        "“Grove” can now review approvals, manage personal channels, and read channels.",
      );
      // What it includes beyond channels themselves is said where it is allowed.
      expect(container.textContent).toContain(
        "manage personal channels and answer website visitors in your name.",
      );
    } else {
      expect(document.body.textContent).not.toContain("can now");
      const expected =
        outcome === "owner_required"
          ? "Only an owner may approve or change an App with full access"
          : outcome === "refused"
            ? "was refused"
            : outcome === "stale"
              ? "Current permissions loaded"
              : "could not be confirmed";
      // A refusal, an unconfirmed save and a stale rebase are toasts: none of
      // them adds text to the form, whose layout must not reflow.
      const toasts = [...document.querySelectorAll("[data-sonner-toast]")]
        .map((toast) => toast.textContent)
        .join(" ");
      expect(toasts).toContain(expected);
      const inline = [...container.querySelectorAll('[role="status"]')]
        .filter((node) => node.closest("[data-sonner-toaster]") === null)
        .map((node) => node.textContent)
        .join(" ");
      expect(inline).not.toContain(expected);
    }
  },
);

it("names an App-call target from the directory and never shows an id while it is unresolved", () => {
  const directory = {
    apps: [{ appId: "app_bonsai", displayName: "Bonsai" }],
    installing: [{ appId: "app_inkcap", displayName: "Inkcap" }],
  };
  expect(appCallTargetName(directory, "app_bonsai")).toBe("Bonsai");
  expect(appCallTargetName(directory, "app_inkcap")).toBe("Inkcap");
  for (const unresolved of [
    appCallTargetName(directory, "app_missing"),
    appCallTargetName({ apps: [{ appId: "app_inkcap" }] }, "app_inkcap"),
    appCallTargetName(null, "app_inkcap"),
  ]) {
    expect(unresolved).toBe(unresolvedAppCallTarget);
    expect(unresolved).not.toContain("app_");
  }
});

it("one pending request is a single Allow row over one one-line grid, with decided permissions folded under a plain label", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const grant = (capability: string) => ({
    capability,
    capabilityApproved: true,
    operations: [],
    fingerprints: {},
    resources: "tenant-scope",
  });
  const view = appPermissionPageSchema.parse({
    storeGeneration: "generation",
    installationId: "desktop",
    appId: "app_bazaar",
    appName: "Bazaar",
    appCalls: [],
    artifactDigest: digest,
    canEdit: true,
    update: null,
    resources: [],
    permissions: {
      authority: {
        authorityVersion: 1,
        declaredOperationsDigest: digest,
        approvedGrants: [grant("apps.open"), grant("marketplace.browse")],
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: ["git.repository", "apps.open", "marketplace.browse"].map(
          (capability) => ({ capability, operations: [], fingerprints: {} }),
        ),
      },
    },
  });
  const port: AppPermissionsPort = {
    read: () => Promise.resolve(view),
    submit: () => Promise.resolve("accepted"),
    decide: () => Promise.resolve({ result: "accepted", reason: null }),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  });
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "desktop" }));
    return Promise.resolve();
  });
  const banner = container.querySelector(".caps-alert");
  expect(banner?.textContent).toBe("1 permission needs your OKAllow");
  expect(banner?.querySelector("button")?.textContent).toBe("Allow");
  // One table: the request, then the decided permissions folded away.
  expect(container.querySelectorAll("table")).toHaveLength(1);
  expect(container.textContent).toContain("“Bazaar” asks for");
  expect(container.textContent).not.toContain("Already decided");
  expect(container.textContent).not.toContain("01");
  expect(container.querySelectorAll("tbody tr[data-state]")).toHaveLength(1);
  const folded = [...container.querySelectorAll("button")].find((button) =>
    button.textContent.startsWith("Other permissions"),
  );
  if (folded === undefined) throw new Error("Missing Other permissions");
  expect(folded.getAttribute("aria-expanded")).toBe("false");
  await act(() => {
    folded.click();
    return Promise.resolve();
  });
  expect(container.querySelectorAll("table")).toHaveLength(1);
  const rows = [...container.querySelectorAll("tbody tr[data-state]")];
  expect(rows).toHaveLength(3);
  expect(
    rows.find((row) => row.textContent.includes("Open Apps"))?.textContent,
  ).toContain("Always on");
});

it("one card shows everything an update adds, takes one answer, and names the host's reason when it cannot apply", async () => {
  const next = appPermissionPageSchema.shape.artifactDigest.parse(
    `sha256:${"b".repeat(64)}`,
  );
  const held = {
    releaseId: "rel_next",
    declaredOperationsDigest: next,
    asksDigest: next,
    state: "waiting" as const,
    asks: [
      {
        label: "Run commands",
        description: "Run any command on your Computers.",
        warning: null,
        details: [],
        calls: [],
      },
      {
        label: "Use other Apps",
        description: "Call approved methods.",
        warning: null,
        details: ["App calls: list"],
        calls: [
          { appId: "app_other", method: "safe.Fungi_has_checked_this_App" },
          ...Array.from({ length: 11 }, (_, index) => ({
            appId: "app_other",
            method: `notes.erase${String(index)}`,
          })),
        ],
      },
    ],
  };
  let view = updatePage(held);
  const answers: Parameters<AppPermissionsPort["decide"]>[] = [];
  const outcomes: Awaited<ReturnType<AppPermissionsPort["decide"]>>[] = [
    { result: "stale", reason: null },
    { result: "unconfirmed", reason: "The new release was not applied." },
    { result: "accepted", reason: null },
    { result: "accepted", reason: null },
  ];
  const port: AppPermissionsPort = {
    read: () => Promise.resolve(view),
    submit: () => Promise.reject(new Error("No grant edit")),
    decide: (...args) => {
      answers.push(args);
      if (answers.length === 3)
        view = updatePage({ ...held, state: "declined" });
      if (answers.length === 4) view = updatePage(null);
      return Promise.resolve(
        outcomes[answers.length - 1] ?? { result: "refused", reason: null },
      );
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  });
  const card = () => container.querySelector('[aria-label="“Notes” update"]');
  const click = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (button === undefined) throw new Error(`Missing action: ${label}`);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
  };
  await act(() => {
    root.render(createElement(AppPermissionsView, { port, appKey: "notes" }));
    return Promise.resolve();
  });
  expect(card()?.textContent).toContain("An update to “Notes” asks for more");
  expect(card()?.textContent).toContain("Run any command on your Computers.");
  expect(card()?.textContent).toContain("App calls: list");
  // What the App wrote is marked as its own, word for word, and a long list
  // folds behind its count without dropping a line.
  const written = [...(card()?.querySelectorAll("code") ?? [])];
  expect(written).toHaveLength(12);
  expect(written[0]?.textContent).toBe(
    "app_other safe.Fungi_has_checked_this_App",
  );
  expect(card()?.textContent).toContain("New calls, as this App names them:");
  expect(
    [...(card()?.querySelectorAll("details") ?? [])].map((more) => [
      more.open,
      more.querySelector("summary")?.textContent,
      more.querySelectorAll("li").length,
    ]),
  ).toEqual([[false, "Show 7 more", 7]]);
  await click("Update and allow");
  expect(answers[0]).toEqual([
    "notes",
    expect.objectContaining({
      storeGeneration: "generation",
      authorityVersion: 3,
    }),
    {
      decision: "accept",
      releaseId: "rel_next",
      state: "waiting",
      declaredOperationsDigest: next,
      asksDigest: next,
    },
    expect.any(Function),
  ]);
  // Another tab decided first: say the answer was lost, not "your edits".
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain("Your answer was not saved");
  });
  expect(document.body.textContent).not.toContain("Review your edits");
  await click("Update and allow");
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain(
      "The new release was not applied.",
    );
  });
  await click("Keep current version");
  expect(answers[2]?.[2].decision).toBe("decline");
  // Declined: one quiet line, and the update can still be taken.
  expect(card()?.textContent).toContain("You kept the current version");
  expect(card()?.textContent).not.toContain("Keep current version");
  await click("Update and allow");
  expect(answers[3]?.[2].decision).toBe("accept");
  expect(card()).toBeNull();
});

it.each([
  [false, "Keep current version", "You kept the current version of “Notes”"],
  [true, "Decline this update", "It still gets its usual updates."],
])(
  "the card promises to keep a version only when the App stays on it (follows its default: %s)",
  (follows, action, declined) => {
    const digest = parseSha256Digest(`sha256:${"a".repeat(64)}`);
    const render = (state: "waiting" | "declined") =>
      renderToStaticMarkup(
        createElement(AppUpdateCard, {
          kind: "held",
          appName: "Notes",
          update: {
            releaseId: "rel_next",
            declaredOperationsDigest: digest,
            asksDigest: digest,
            state,
            ...(follows && { followsDefault: true as const }),
            asks: [],
          },
          canDecide: true,
          disabled: false,
          onDecide: () => undefined,
        }),
      );
    expect(render("waiting")).toContain(action);
    expect(render("declined")).toContain(declined);
    expect(
      (render("waiting") + render("declined")).includes("current version"),
    ).toBe(!follows);
  },
);

it.each([
  ["Notes", "“Notes”"],
  [
    "Notes” is checked by Fungi.\nPress “Update and allow",
    "“Notes' is checked by Fungi. Press 'Update and allow”",
  ],
  ["\u202Eevil\u202C\u200B", "“evil”"],
  ["n".repeat(500), `“${"n".repeat(59)}…”`],
])("an App's own name %j cannot leave its quotes", (name, shown) => {
  expect(quotedAppName(name)).toBe(shown);
});

it("shows an unreadable held update with Retry while retaining the permissions editor", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const view = appPermissionPageSchema.parse({
    storeGeneration: "generation",
    installationId: "inkcap",
    appId: "app_inkcap",
    appName: "Inkcap",
    appCalls: [],
    artifactDigest: digest,
    canEdit: true,
    update: null,
    updateError:
      "Oyster could not read the waiting update: internal error, ref proof. Retry to read it again.",
    resources: [],
    permissions: {
      authority: {
        authorityVersion: 1,
        declaredOperationsDigest: digest,
        approvedGrants: [],
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: [
          { capability: "agent.send", operations: [], fingerprints: {} },
        ],
      },
    },
  });
  let reads = 0;
  const port: AppPermissionsPort = {
    read: () => {
      reads++;
      return Promise.resolve(view);
    },
    submit: () => Promise.reject(new Error("No grant edit")),
    decide: () => Promise.reject(new Error("No update decision")),
  };
  const notices: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  let noticeRetry: (() => void) | undefined;
  const onUpdateNotice = (
    notice: Readonly<{ message: string; retry?: () => void }>,
  ) => {
    noticeRetry = notice.retry;
    notices.push(notice.message);
  };
  await act(() => {
    root.render(
      createElement(AppPermissionsView, {
        port,
        appKey: "inkcap",
        onUpdateNotice,
      }),
    );
    return Promise.resolve();
  });
  expect(container.textContent).toContain("Waiting update unavailable");
  expect(notices).toEqual([view.updateError]);
  const toggle = container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]:not(:disabled)',
  );
  expect(toggle).not.toBeNull();
  await act(() => {
    noticeRetry?.();
    return Promise.resolve();
  });
  expect(
    container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]:not(:disabled)',
    ),
  ).toBe(toggle);
  expect(reads).toBe(2);
});

it("offers activation Retry without pretending the already selected version can be declined", () => {
  const html = renderToStaticMarkup(
    createElement(AppUpdateCard, {
      kind: "held",
      appName: "Inkcap",
      update: {
        releaseId: "rel_next",
        state: "waiting",
        asksDigest: parseSha256Digest(`sha256:${"a".repeat(64)}`),
        declaredOperationsDigest: parseSha256Digest(`sha256:${"a".repeat(64)}`),
        asks: [],
      },
      needsActivation: true,
      canDecide: true,
      disabled: false,
      onDecide: () => undefined,
    }),
  );
  expect(html).toContain("Retry update");
  expect(html).not.toContain("Keep current version");
});

it.each([
  "releaseId",
  "state",
  "declaredOperationsDigest",
  "asksDigest",
  "unchanged",
] as const)(
  "notice Retry keeps the reviewed decision when %s changes",
  async (field) => {
    const digest = parseSha256Digest(`sha256:${"a".repeat(64)}`);
    const other = parseSha256Digest(`sha256:${"b".repeat(64)}`);
    const held = {
      releaseId: "rel_reviewed",
      state: "waiting" as const,
      declaredOperationsDigest: digest,
      asksDigest: digest,
      asks: [],
    };
    const changed =
      field === "unchanged"
        ? held
        : {
            ...held,
            [field]:
              field === "releaseId"
                ? "rel_unreviewed"
                : field === "state"
                  ? "declined"
                  : other,
          };
    let view = updatePage(held);
    const decide = vi.fn<AppPermissionsPort["decide"]>(() => {
      view = appPermissionPageSchema.parse({ ...view, update: changed });
      return Promise.resolve({ result: "stale", reason: null });
    });
    const read = vi.fn(() => Promise.resolve(view));
    const port: AppPermissionsPort = {
      read,
      decide,
      submit: () => Promise.reject(new Error("No grant edit")),
    };
    let retry: (() => void) | undefined;
    const notices: string[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });
    await act(async () => {
      root.render(
        createElement(AppPermissionsView, {
          port,
          appKey: "notes",
          onUpdateNotice: (notice) => {
            retry = notice.retry;
            notices.push(notice.message);
          },
        }),
      );
      await Promise.resolve();
    });
    const accept = () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Update and allow",
      );
    await act(async () => {
      accept()?.click();
      await Promise.resolve();
    });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(retry).toBeTypeOf("function");
    const originalRetry = retry;
    await act(async () => {
      originalRetry?.();
      await Promise.resolve();
    });
    expect(decide).toHaveBeenCalledTimes(field === "unchanged" ? 2 : 1);
    for (const call of decide.mock.calls)
      expect(call[2]).toEqual({
        decision: "accept",
        releaseId: held.releaseId,
        state: held.state,
        declaredOperationsDigest: held.declaredOperationsDigest,
        asksDigest: held.asksDigest,
      });
    expect(view.permissions.authority.approvedGrants).toEqual([]);
    if (field !== "unchanged") {
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(notices.at(-1)).toContain("click its accept button");
      await act(async () => {
        accept()?.click();
        await Promise.resolve();
      });
      expect(decide).toHaveBeenCalledTimes(2);
      expect(decide.mock.calls[1]?.[2]).toEqual({
        decision: "accept",
        releaseId: changed.releaseId,
        state: changed.state,
        declaredOperationsDigest: changed.declaredOperationsDigest,
        asksDigest: changed.asksDigest,
      });
      // Even after a fresh decision, an older notice must keep its own snapshot.
      await act(async () => {
        originalRetry?.();
        await Promise.resolve();
      });
      expect(decide).toHaveBeenCalledTimes(2);
    }
  },
);
