import { installConfirmation, type InstallConfirmation } from "./apps/index.js";
import { permissionCatalog } from "@fungi.computer/nacre/app-permissions";
import type {
  AppCapabilityId,
  OwnerApprovedCapability,
} from "@fungi.computer/puffball/app";

/** What the Oyster reports for one Release it would install. */
export type InstallPreview = Readonly<{
  name: string;
  capabilities: readonly AppCapabilityId[];
  /** Full access a built-in App comes with; older Oysters do not say. */
  builtInAccess?: OwnerApprovedCapability | null | undefined;
  /** What setup's install of one of our starter Apps grants besides. */
  defaults?: readonly AppCapabilityId[] | undefined;
  /** Set when installing would update an existing installation. */
  update: Readonly<{
    installationId: string;
    needsApproval: readonly AppCapabilityId[];
  }> | null;
}>;

const lines = (rows: InstallConfirmation["granted"]) =>
  rows.map(
    (row) =>
      `${row.label}: ${row.description}${row.warning === null ? "" : ` ${row.warning}`} (${row.apps.join(", ")})`,
  );

/** The question under that list. It names permissions only when there are any. */
export function installQuestion(
  previews: readonly InstallPreview[],
  detail = "",
): string {
  const [only] = previews;
  const one = previews.length === 1 && only !== undefined;
  const what = one ? only.name : `${String(previews.length)} Apps`;
  const asksNothing = previews.every(
    ({ capabilities, update }) => update === null && capabilities.length === 0,
  );
  return asksNothing
    ? `Install ${what}${detail}? ${one ? "It asks" : "They ask"} for no permissions.`
    : `Install ${what} with these permissions${detail}?`;
}

/**
 * The one list an owner confirms: a fresh install grants by the shared rule;
 * an update that asks for more waits, and lists what the owner would approve.
 */
export function installPreviewNotes(
  previews: readonly InstallPreview[],
): readonly Readonly<{ title: string; lines: readonly string[] }>[] {
  const fresh = previews.filter(({ update }) => update === null);
  const confirmation = installConfirmation("owner", fresh);
  return [
    ...(confirmation.granted.length === 0
      ? []
      : [
          {
            title: `Installing ${fresh.map(({ name }) => name).join(", ")} lets them:`,
            lines: lines(confirmation.granted),
          },
        ]),
    ...(confirmation.needsApproval.length === 0
      ? []
      : [
          {
            title:
              "Not granted by installing; approve in Settings > App permissions:",
            lines: lines(confirmation.needsApproval),
          },
        ]),
    ...previews.flatMap(({ name, update, defaults = [] }) =>
      update === null
        ? []
        : [
            ...(defaults.length === 0
              ? []
              : [
                  {
                    title: `Updating ${update.installationId} (${name}) also grants what you have not decided:`,
                    lines: defaults.map(
                      (capability) => permissionCatalog[capability].label,
                    ),
                  },
                ]),
            {
              title: `Updating ${update.installationId} (${name}) keeps its current permissions:`,
              lines:
                update.needsApproval.length === 0
                  ? ["Nothing new is requested."]
                  : [
                      "It asks for more access, so the current version keeps running until you approve the update in Oyster:",
                      ...update.needsApproval.map(
                        (capability) => permissionCatalog[capability].label,
                      ),
                    ],
            },
          ],
    ),
  ];
}
