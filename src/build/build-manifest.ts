import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { appIdSchema } from "@fungi.computer/puffball/effect";
import {
  appViteVersions,
  pinnedRecipeSchema,
  type AppPublisherCoreConfigInput,
} from "./effect.js";

// The Worker reads manifests too, so this module must not load the build
// itself: its Node-only imports stop the Worker from starting on celld.

const manifestPathSchema = pinnedRecipeSchema.fields.entry;

// An App chooses its Vite in devDependencies, never in its build policy.
const declaredRecipeFields = Struct.omit(pinnedRecipeSchema.fields, ["vite"]);

/**
 * `package.json#fungi.build`. An App manifest (the manifest nearest the
 * entry) declares its recipe beside the page policy: `react`, `shellEntry`,
 * `startupChunk` (the code a page needs at once ships as one file), the workspace
 * packages whose declared stylesheets compile first (`packageStylesheets`)
 * and its own `stylesheets`, compiled in place, in order. A workspace
 * package declares its build products: extra TypeScript configs compiled
 * after its `tsconfig.build.json`, and its stylesheet input and output; or,
 * instead of TypeScript configs, the one `package.json` script that builds
 * it (`script`), which only an admitted Computer build runs. Every path is
 * relative to the manifest that declares it. Dependency-only metadata needs
 * no App recipe; App callers require one through appBuildRecipe. Unknown fields are
 * refused, so a builder never silently ignores a policy it does not know.
 */
export const workspaceBuildPolicySchema = Schema.Struct({
  ...declaredRecipeFields,
  entry: Schema.optional(pinnedRecipeSchema.fields.entry),
  backend: Schema.optional(pinnedRecipeSchema.fields.backend),
  maxOutputBytes: Schema.optional(pinnedRecipeSchema.fields.maxOutputBytes),
  react: Schema.optional(Schema.Boolean),
  shellEntry: Schema.optional(manifestPathSchema),
  startupChunk: Schema.optional(Schema.Boolean),
  packageStylesheets: Schema.optional(Schema.Array(Schema.String)),
  stylesheets: Schema.optional(Schema.Array(manifestPathSchema)),
  typescript: Schema.optional(Schema.Array(manifestPathSchema)),
  /** A script name in this manifest's own `scripts`. */
  script: Schema.optional(Schema.NonEmptyString),
  stylesheet: Schema.optional(
    Schema.Struct({ input: manifestPathSchema, output: manifestPathSchema }),
  ),
});

/** The build policy one manifest declares. */
export type WorkspaceBuildPolicy = Schema.Schema.Type<
  typeof workspaceBuildPolicySchema
>;

const manifestSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optional(Schema.String),
    dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    devDependencies: Schema.optional(
      Schema.Record(Schema.String, Schema.String),
    ),
    scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    fungi: Schema.optional(
      Schema.Struct({
        appId: Schema.optional(appIdSchema),
        build: Schema.optional(Schema.Unknown),
      }),
    ),
  }),
);

/** Read package metadata once; only fungi.build rejects unknown fields. */
export function readBuildManifest(packageJson: string) {
  const manifest = Schema.decodeUnknownSync(manifestSchema)(packageJson);
  const build = manifest.fungi?.build;
  return {
    ...manifest,
    fungi: {
      ...manifest.fungi,
      build:
        build === undefined
          ? undefined
          : Schema.decodeUnknownSync(workspaceBuildPolicySchema, {
              onExcessProperty: "error",
            })(build),
    },
  };
}

/** Manifest metadata with the App-owned build policy decoded. */
export type BuildManifest = ReturnType<typeof readBuildManifest>;

/** Select an App recipe and root its paths in the captured source tree. */
export function appBuildRecipe(
  manifest: BuildManifest,
  directory: string,
): AppPublisherCoreConfigInput["recipe"] {
  const declared = Schema.decodeUnknownSync(pinnedRecipeSchema)(
    manifest.fungi.build,
  );
  const vite = appViteVersions.find(
    (version) => version === manifest.devDependencies?.vite,
  );
  const recipe =
    declared.kind === "source-html" && vite !== undefined
      ? { ...declared, vite }
      : declared;
  if (directory === "") return Schema.encodeSync(pinnedRecipeSchema)(recipe);
  const root = Schema.decodeUnknownSync(manifestPathSchema)(directory);
  const backend = recipe.backend;
  return Schema.encodeSync(pinnedRecipeSchema)({
    ...recipe,
    entry: root + "/" + recipe.entry,
    backend:
      backend?.entry === undefined
        ? backend
        : { ...backend, entry: root + "/" + backend.entry },
  });
}
