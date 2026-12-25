import type { Installation } from "@fungi.computer/nacre/app-permissions";
import type { OwnerState } from "../index.js";

/** Only the committed installation may activate this exact owner selection. */
export function isCommittedInstallation(
  current: Installation | null,
  state: OwnerState,
  release: Installation["release"],
): boolean {
  return (
    current !== null &&
    state.owner.kind === "installation" &&
    current.installationId === state.owner.id &&
    current.instanceId === state.instanceId &&
    current.appId === state.appId &&
    current.authority.authorityVersion === state.authorityVersion &&
    current.status === state.status &&
    current.release.releaseId === state.releaseId &&
    release.releaseId === state.releaseId &&
    release.appId === state.appId &&
    current.release.artifact.artifactDigest === release.artifact.artifactDigest
  );
}
