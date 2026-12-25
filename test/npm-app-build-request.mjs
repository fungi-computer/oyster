// The request a host sends the Computer's builder for one npm App.
// argv: the App's package.json text and its Git revision.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import {
  appBuildRecipe,
  normalizeAppPublisherRecipe,
  readBuildManifest,
} from "@fungi.computer/oyster/build";
import { workspaceBuildPolicy } from "@fungi.computer/oyster/build-contract";

const [packageJson, revision] = process.argv.slice(2);
assert.ok(packageJson && revision, "Name the App's package.json and revision");
const appId = "app_npmproof";
const { recipe, buildRecipeDigest } = normalizeAppPublisherRecipe({
  appId,
  recipe: appBuildRecipe(readBuildManifest(packageJson), ""),
});
process.stdout.write(
  Buffer.from(
    JSON.stringify({
      buildPolicy: workspaceBuildPolicy,
      appId,
      sourceRevision: `git:${revision}`,
      recipe,
      buildRecipeDigest,
      uploadGrant: "fixture-upload-grant",
    }),
  ).toString("base64url"),
);
