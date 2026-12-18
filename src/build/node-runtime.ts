import semver from "semver";
import { z } from "zod";

const manifestSchema = z.object({ engines: z.object({ node: z.string() }) });

/** The installed package owns the supported runtime range. */
export function supportedNodeRange(manifest: unknown): string {
  return manifestSchema.parse(manifest).engines.node;
}

export class UnsupportedNodeRuntime extends Error {
  readonly code = "unsupported_node_version";

  constructor(
    readonly actualVersion: string,
    readonly requiredRange: string,
  ) {
    super(
      `Oyster needs Node ${semver.minVersion(requiredRange)?.version ?? requiredRange} or newer; this is Node ${actualVersion}.`,
    );
    this.name = "UnsupportedNodeRuntime";
  }
}

/**
 * Refuse an unsupported runtime before starting customer work. Prerelease
 * builds of a supported release (26.0.0-rc.1) count as supported.
 */
export function requireSupportedNode(
  actualVersion: string,
  range: string,
): void {
  if (
    !semver.satisfies(actualVersion, range, {
      includePrerelease: true,
    })
  )
    throw new UnsupportedNodeRuntime(actualVersion, range);
}
