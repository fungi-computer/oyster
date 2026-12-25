import {
  parseAppId,
  parseSourceRevision,
  type AppId,
  type Release,
} from "@fungi.computer/puffball";
import type {
  TeamAppPublisherRegistry,
  TeamAppPublisherRegistration,
} from "@fungi.computer/puffball/publisher";
import type { Artifacts } from "@fungi.computer/burrow";
import type { TemplateNaming } from "./template-repository.js";
import type { PublisherTemplateSeedReceipts } from "./seed-receipt.js";

import {
  appSourceForkRefusals,
  type AppSourceForkRefusal,
  type AppSourceForkResult,
} from "@fungi.computer/puffball/publisher";
export {
  appSourceForkRefusals,
  type AppSourceForkRefusal,
  type AppSourceForkResult,
} from "@fungi.computer/puffball/publisher";

/** Native I/O failures retain their cause without exposing provider credentials. */
export class AppSourceForkError extends Error {
  constructor(
    readonly code: AppSourceForkRefusal,
    options?: ErrorOptions,
  ) {
    super(appSourceForkRefusals[code].message, options);
    this.name = "AppSourceForkError";
  }
}
export const refuseAppSourceFork = (
  code: AppSourceForkRefusal,
): Extract<AppSourceForkResult, { kind: "refused" }> => ({
  kind: "refused",
  code,
  message: appSourceForkRefusals[code].message,
});

function sharingOf(source: TeamAppPublisherRegistration, teamId: string) {
  if (
    source.sourceSharing?.kind !== "forkable" &&
    source.teamId === teamId &&
    source.forkedFrom !== undefined
  )
    return { kind: "forkable", license: source.forkedFrom.license } as const;
  if (source.sourceSharing?.kind === "private")
    return { kind: "refused", code: "source_private" } as const;
  if (source.sourceSharing?.kind !== "forkable")
    return { kind: "refused", code: "source_not_shared" } as const;
  return source.sourceSharing;
}

/** Which of a Team's installed Apps `forkAppSource` would accept by its sharing
 * rule: their maker shares the source, or they are the Team's own copies. */
export async function forkableAppIds(
  input: Readonly<{ teamId: string; appIds: readonly string[] }>,
  registry: Pick<TeamAppPublisherRegistry, "read">,
): Promise<string[]> {
  const read = await Promise.all(
    [...new Set(input.appIds)].map(async (appId) => {
      const found = await registry.read(parseAppId(appId));
      return found.kind === "found" &&
        found.registration.source.provider === "artifacts" &&
        sharingOf(found.registration, input.teamId).kind === "forkable"
        ? [appId]
        : [];
    }),
  );
  return read.flat();
}

/** Copy one installed App's licensed source into a distinct Team-owned App.
 * Builder provenance and immediate fork provenance are separate; neither grants App permissions.
 * Artifacts owns native Git copying, recovery, readiness and token cleanup. */
export async function forkAppSource(
  input: Readonly<{
    teamId: string;
    platformAppId: AppId;
    appId: AppId;
    repository: string;
    /** The reservation predates recorded fork provenance (Hub's earlier fork
     * table); its registration may already exist without `forkedFrom`. */
    reservedBeforeProvenance?: boolean;
  }>,
  ports: Readonly<{
    registry: Pick<TeamAppPublisherRegistry, "read" | "register">;
    artifacts: Pick<
      Artifacts,
      "recoverForkRepository" | "readDefaultBranchHead" | "forkRepository"
    >;
    receipts: Pick<PublisherTemplateSeedReceipts, "read">;
    naming: TemplateNaming;
    recordFailure(failure: AppSourceForkError): void;
    /** Host-selected installed Release, never a guest's declaration of provenance. */
    releaseForApp(appId: AppId): Promise<Release | null>;
  }>,
): Promise<AppSourceForkResult> {
  let stage: "provider_unavailable" | "source_metadata_unavailable" =
    "source_metadata_unavailable";
  try {
    const { teamId, platformAppId, appId, repository } = input;
    if (appId === platformAppId) return refuseAppSourceFork("fork_conflict");
    // The earlier fork path registered this reservation's own repository for
    // this Team, without provenance, and may have stopped before the Hub
    // recorded completion. That registration is the completed fork; its
    // provenance stays immutable, so registering again could only conflict.
    if (input.reservedBeforeProvenance === true) {
      const earlier = await ports.registry.read(appId);
      if (
        earlier.kind === "found" &&
        earlier.registration.teamId === teamId &&
        earlier.registration.forkedFrom === undefined &&
        earlier.registration.source.provider === "artifacts" &&
        earlier.registration.source.repository === repository
      )
        return { kind: "forked", appId, repository };
    }
    const current = await ports.registry.read(platformAppId);
    if (current.kind !== "found")
      return refuseAppSourceFork("source_unavailable");
    const source = current.registration;
    let sharing = sharingOf(source, teamId);
    if (sharing.kind === "refused") return refuseAppSourceFork(sharing.code);
    if (source.source.provider !== "artifacts")
      return refuseAppSourceFork("source_unavailable");
    const release = await ports.releaseForApp(platformAppId);
    if (release?.appId !== platformAppId)
      return refuseAppSourceFork("release_unavailable");
    const releasedRevision = release.artifact.provenance.sourceRevision;
    if (!releasedRevision.startsWith("git:"))
      return refuseAppSourceFork("source_unavailable");
    const template = source.source.repository;
    const pinned = source.templateSeed ?? {
      appId: platformAppId,
      revision: releasedRevision,
    };
    const isTemplate =
      source.appId === pinned.appId &&
      template === ports.naming.repositoryForApp(source.appId);
    stage = "provider_unavailable";
    let fork = await ports.artifacts.recoverForkRepository({
      template,
      repository,
    });
    const head =
      fork?.mainHead ?? (await ports.artifacts.readDefaultBranchHead(template));
    if (head === null) return refuseAppSourceFork("provider_unavailable");
    const copiedRevision = parseSourceRevision(`git:${head}`);
    const seed = isTemplate
      ? { appId: source.appId, revision: copiedRevision }
      : pinned;
    stage = "source_metadata_unavailable";
    const receipt = await ports.receipts.read(
      parseAppId(seed.appId),
      seed.revision,
    );
    if (receipt === null && isTemplate && copiedRevision !== releasedRevision)
      return refuseAppSourceFork(
        fork === null ? "source_changed" : "fork_conflict",
      );
    if (
      receipt?.repository !== ports.naming.repositoryForApp(seed.appId) ||
      receipt.appId !== seed.appId
    )
      return refuseAppSourceFork("build_recipe_unavailable");
    // Hub publishes from the upstream checkout; Oyster builds the projected
    // seed. The append-only receipt binds those two representations. A fork
    // already names its own repository commit and must match it exactly.
    const upstreamMatches =
      isTemplate &&
      receipt.sourceRevision === releasedRevision &&
      receipt.sourceTreeDigest === release.artifact.provenance.sourceTreeDigest;
    if (copiedRevision !== releasedRevision && !upstreamMatches)
      return refuseAppSourceFork(
        fork === null ? "source_changed" : "fork_conflict",
      );
    if (fork === null) {
      const latest = await ports.registry.read(platformAppId);
      if (latest.kind !== "found")
        return refuseAppSourceFork("source_unavailable");
      sharing = sharingOf(latest.registration, teamId);
      if (sharing.kind === "refused") return refuseAppSourceFork(sharing.code);
      stage = "provider_unavailable";
      fork = await ports.artifacts.forkRepository({
        template,
        repository,
        expectedMainHead: head,
      });
    }
    if (
      fork.repository.name !== repository ||
      parseSourceRevision(`git:${fork.mainHead}`) !== copiedRevision
    )
      return refuseAppSourceFork("fork_conflict");
    stage = "source_metadata_unavailable";
    const finalSource = await ports.registry.read(platformAppId);
    if (finalSource.kind !== "found")
      return refuseAppSourceFork("source_unavailable");
    sharing = sharingOf(finalSource.registration, teamId);
    if (sharing.kind === "refused") return refuseAppSourceFork(sharing.code);
    const registered = await ports.registry.register({
      appId,
      teamId,
      source: { provider: "artifacts", repository, branch: "main" },
      sourceSharing: { kind: "private" },
      forkedFrom: {
        appId: platformAppId,
        releaseId: release.releaseId,
        license: sharing.license,
      },
      templateSeed: seed,
    });
    return registered.kind === "conflict"
      ? refuseAppSourceFork("fork_conflict")
      : { kind: "forked", appId, repository };
  } catch (cause) {
    const failure = new AppSourceForkError(stage, { cause });
    ports.recordFailure(failure);
    return refuseAppSourceFork(failure.code);
  }
}
