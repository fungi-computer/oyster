import type { AssetBuildPolicy } from "@fungi.computer/puffball/assets";
import * as Schema from "effect/Schema";
import { appBuildRecipe, readBuildManifest } from "../build/build-manifest.js";
import type { AppPublisherCoreConfigInput } from "../build/effect.js";

/** Package metadata is a bounded input; this is not an App build-output budget. */
const maxPackageJsonBytes = 1_048_576;

/** One commit of a repository, through whichever Git store the host has. */
export type RepositoryCommitFiles = Readonly<{
  /** The commit's root directory, or null when the store has no such tree. */
  readRoot(): Promise<
    readonly Readonly<{ name: string; type: string; hash: string }>[] | null
  >;
  /** A file's text, or null when the store has no such file. */
  readText(
    hash: string,
    maxBytes: number,
  ): Promise<Readonly<{ text: string }> | Readonly<{ tooLarge: true }> | null>;
}>;

export type RepositoryApp = Readonly<{
  /** The identity package.json claims. A host may issue its own instead. */
  appId: string | undefined;
  recipe: AppPublisherCoreConfigInput["recipe"];
}>;

/** Read the App one commit declares in its root package.json. The reason is
 * written for the person who can change that file. */
export async function readRepositoryApp(
  files: RepositoryCommitFiles,
): Promise<
  | Readonly<{ kind: "found"; app: RepositoryApp }>
  | Readonly<{ kind: "invalid_app"; reason: string }>
> {
  const invalid = (reason: string) =>
    Object.freeze({ kind: "invalid_app" as const, reason });
  const entry = (await files.readRoot())?.find(
    (item) => item.name === "package.json" && item.type === "blob",
  );
  if (entry === undefined)
    return invalid(
      "This project has no package.json in its main folder. Add one and push it.",
    );
  const file = await files.readText(entry.hash, maxPackageJsonBytes);
  if (file === null) return invalid("This project's package.json is missing.");
  if ("tooLarge" in file)
    return invalid(
      "This project's package.json is larger than 1 MB. Make it smaller and push it.",
    );
  try {
    const manifest = readBuildManifest(file.text);
    if (manifest.fungi.build === undefined)
      return invalid(
        "This project's package.json does not say how to build an App: it has no fungi.build. Add it and push.",
      );
    return {
      kind: "found",
      app: {
        appId: manifest.fungi.appId,
        recipe: appBuildRecipe(manifest, ""),
      },
    };
  } catch (cause) {
    if (Schema.isSchemaError(cause))
      // The whole sentence has to fit an App method's refusal.
      return invalid(
        `This project's package.json cannot be used to build an App: ${cause.message}`.slice(
          0,
          500,
        ),
      );
    throw cause;
  }
}

/** The host's sizes win over a recipe its customer wrote: a larger number in
 * package.json asks for nothing, a smaller one still counts. */
export function withinHostSizes(
  recipe: AppPublisherCoreConfigInput["recipe"],
  host: AssetBuildPolicy,
): AppPublisherCoreConfigInput["recipe"] {
  const { assets } = recipe;
  const bounded = {
    ...recipe,
    // A bundled page's bound covers all its files, any other covers one file.
    maxOutputBytes: Math.min(
      recipe.maxOutputBytes,
      recipe.kind === undefined ? host.maxObjectBytes : host.maxTotalBytes,
    ),
  };
  if (assets === undefined) return bounded;
  return {
    ...bounded,
    assets: {
      maxManifestBytes: Math.min(
        assets.maxManifestBytes,
        host.maxManifestBytes,
      ),
      maxObjects: Math.min(assets.maxObjects, host.maxObjects),
      maxObjectBytes: Math.min(assets.maxObjectBytes, host.maxObjectBytes),
      maxTotalBytes: Math.min(assets.maxTotalBytes, host.maxTotalBytes),
    },
  };
}
