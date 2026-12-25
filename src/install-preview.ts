import {
  installConfirmation,
  permissionCatalog,
  type InstallConfirmation,
} from "./apps/index.js";
import type { AppCapabilityId } from "@fungi.computer/puffball/app";

/** What the Oyster reports for one Release it would install. */
export type InstallPreview = Readonly<{
  name: string;
  capabilities: readonly AppCapabilityId[];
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
              "Not granted by installing; approve in Settings > Permissions:",
            lines: lines(confirmation.needsApproval),
          },
        ]),
    ...previews.flatMap(({ name, update }) =>
      update === null
        ? []
        : [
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
