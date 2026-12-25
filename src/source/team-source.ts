import { parseAppId, parseSourceRevision } from "@fungi.computer/puffball";
import type {
  TeamAppPublisherRegistration,
  TeamAppPublisherRegistry,
} from "@fungi.computer/puffball/publisher";
import type { AssetBuildPolicy } from "@fungi.computer/puffball/assets";
import {
  AppPublisherError,
  digestPinnedRecipe,
  normalizeAppPublisherRecipe,
} from "../build-contract.js";
import {
  readRepositoryApp,
  withinHostSizes,
  type RepositoryCommitFiles,
} from "./repository-app.js";
import type { TemplateNaming } from "./template-repository.js";
import type { PublisherTemplateSeedReceipt } from "./seed-receipt.js";

export class TeamAppSourceError extends Error {
  constructor(readonly code: "denied" | "unavailable") {
    super(`Team App source ${code}`);
    this.name = "TeamAppSourceError";
  }
}

/** The source commit has no usable App; the message says what to change. */
export class RepositoryAppInvalidError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "RepositoryAppInvalidError";
  }
}

/** What a Team build runs: the App's source repository and the recipe that
 * builds it, from a seed receipt or, without one, from the commit itself. */
export type TeamAppBuildSource = Readonly<{
  appId: string;
  repository: string;
  templateSeed?: Readonly<{ appId: string; revision: string }>;
  recipe: PublisherTemplateSeedReceipt["recipe"];
  buildRecipeDigest: PublisherTemplateSeedReceipt["buildRecipeDigest"];
}>;

/**
 * A first-party template App builds its own template, so each seeded commit
 * carries its own recipe. A fork builds its own repository with the recipe of
 * the seed it was forked from.
 */
function seedKind(
  registration: TeamAppPublisherRegistration,
  templateSeed: NonNullable<TeamAppPublisherRegistration["templateSeed"]>,
  naming: TemplateNaming,
): "template" | "fork" {
  return templateSeed.appId === registration.appId &&
    registration.source.provider !== "captured-output" &&
    registration.source.repository ===
      naming.repositoryForApp(registration.appId)
    ? "template"
    : "fork";
}

/** Each setting is valid alone; only here are they checked together. */
function repositoryRecipe(
  appId: string,
  recipe: Parameters<typeof normalizeAppPublisherRecipe>[0]["recipe"],
) {
  try {
    return normalizeAppPublisherRecipe({ appId, recipe });
  } catch (cause) {
    if (cause instanceof AppPublisherError && cause.stage === "configuration")
      throw new RepositoryAppInvalidError(
        "This project's package.json has settings in fungi.build that do not work together.",
      );
    throw cause;
  }
}

/**
 * Read the source revision a Team build runs and the recipe that builds it. A
 * template App uses the receipt of the exact commit it builds, failing closed
 * when that commit was never seeded; a fork uses its pinned seed. An App made
 * from an installation's project has no seed: its commit carries the recipe.
 */
export async function readTeamAppBuildSource(options: {
  appId: string;
  teamId: string;
  registry: TeamAppPublisherRegistry;
  /** How this host names a first-party App's template repository. */
  naming: TemplateNaming;
  readSeedReceipt(
    appId: PublisherTemplateSeedReceipt["appId"],
    seedRevision: PublisherTemplateSeedReceipt["seedRevision"],
  ): Promise<PublisherTemplateSeedReceipt | null>;
  readDefaultBranchHead(repository: string): Promise<string | null>;
  commitFiles(repository: string, commit: string): RepositoryCommitFiles;
  /** This host's sizes, which a project's own recipe cannot raise. */
  hostSizes: AssetBuildPolicy;
}): Promise<
  Readonly<{
    source: TeamAppBuildSource;
    sourceRevision: PublisherTemplateSeedReceipt["seedRevision"];
  }>
> {
  const appId = parseAppId(options.appId);
  const authorization = await options.registry.authorize(appId, options.teamId);
  if (authorization.kind !== "authorized")
    throw new TeamAppSourceError("denied");
  const registration = authorization.registration;
  if (registration.source.provider === "installation") {
    const { repository } = registration.source;
    const commit = await options.readDefaultBranchHead(repository);
    if (commit === null)
      throw new RepositoryAppInvalidError(
        "This project has no commit on main yet.",
      );
    const read = await readRepositoryApp(
      options.commitFiles(repository, commit),
    );
    if (read.kind === "invalid_app")
      throw new RepositoryAppInvalidError(read.reason);
    return Object.freeze({
      source: Object.freeze({
        appId,
        repository,
        ...repositoryRecipe(
          appId,
          withinHostSizes(read.app.recipe, options.hostSizes),
        ),
      }),
      sourceRevision: parseSourceRevision(`git:${commit}`),
    });
  }
  const pinned = registration.templateSeed;
  if (registration.source.provider !== "artifacts" || pinned === undefined)
    throw new TeamAppSourceError("unavailable");
  const head = await options.readDefaultBranchHead(
    registration.source.repository,
  );
  if (head === null) throw new TeamAppSourceError("unavailable");
  const sourceRevision = parseSourceRevision(`git:${head}`);
  const templateSeed = {
    appId: pinned.appId,
    revision:
      seedKind(registration, pinned, options.naming) === "template"
        ? sourceRevision
        : pinned.revision,
  };
  const receipt = await options.readSeedReceipt(
    parseAppId(templateSeed.appId),
    templateSeed.revision,
  );
  if (
    receipt?.appId !== templateSeed.appId ||
    receipt.seedRevision !== templateSeed.revision ||
    receipt.repository !==
      options.naming.repositoryForApp(templateSeed.appId) ||
    digestPinnedRecipe(receipt.recipe) !== receipt.buildRecipeDigest
  )
    throw new TeamAppSourceError("unavailable");
  return Object.freeze({
    source: Object.freeze({
      appId,
      repository: registration.source.repository,
      templateSeed: Object.freeze(templateSeed),
      recipe: receipt.recipe,
      buildRecipeDigest: receipt.buildRecipeDigest,
    }),
    sourceRevision,
  });
}

/** A Team build keeps its recipe's exact builder; private UI assets use Vite's relative base. */
export function privateTeamBuildSource(
  source: TeamAppBuildSource,
): TeamAppBuildSource {
  if (source.recipe.format !== "assets") return source;
  const recipe = { ...source.recipe, assetBase: "./" };
  return { ...source, recipe, buildRecipeDigest: digestPinnedRecipe(recipe) };
}
