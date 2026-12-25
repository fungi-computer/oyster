import { emptyAppDeclaration } from "@fungi.computer/puffball/app";
import type { Release } from "@fungi.computer/puffball";
import type { AnsweredUpdate } from "@fungi.computer/nacre/app-permissions";
import type {
  DeclaredOperations,
  Installation,
} from "@fungi.computer/nacre/app-permissions";
import { deriveDeclaredOperations } from "./apps/operations.js";
import { describeUpdate, type DescribedUpdate } from "./apps/update-asks.js";
import { failureDiagnostic } from "./cause-class.js";
import type { OysterHost } from "./host.js";
import { readAppBuild, ReleaseError } from "./release.js";

/** The running version could not be read now, so what an update adds is unknown. */
export class RunningReleaseUnavailableError extends Error {
  override readonly name = "RunningReleaseUnavailableError";
}

/** What one stored Release declares on this host. */
export async function declaredOperationsOf(
  host: Pick<OysterHost, "artifacts" | "capabilities">,
  release: Release,
): Promise<DeclaredOperations> {
  const { declaration } = await readAppBuild(host.artifacts, release);
  return deriveDeclaredOperations(
    release,
    declaration ?? emptyAppDeclaration,
    host.capabilities ?? [],
  );
}

/**
 * What replacing a running installation's Release would newly ask for. The
 * install preview, the executor and the owner's update card all read this, so
 * the card shows exactly what was held and exactly what accepting approves.
 *
 * A running Release whose bytes are gone or damaged declares nothing, so all
 * access that does not carry is asked again, on the card. A read that merely
 * failed says nothing about the Release and fails the whole description.
 */
export async function releaseUpdate(
  host: Pick<OysterHost, "artifacts" | "capabilities">,
  current: Installation,
  held: AnsweredUpdate,
  next: DeclaredOperations,
): Promise<DescribedUpdate> {
  let running: DeclaredOperations | null;
  try {
    running = await declaredOperationsOf(host, current.release);
  } catch (cause) {
    console.error("Running Release declaration unavailable", {
      installationId: current.installationId,
      ...failureDiagnostic(cause),
    });
    if (!(cause instanceof ReleaseError))
      throw new RunningReleaseUnavailableError(
        "Running Release could not be read",
        { cause },
      );
    running = null;
  }
  return describeUpdate(
    held,
    current.authority.approvedGrants,
    running,
    next,
    current.authority.byHand,
  );
}
