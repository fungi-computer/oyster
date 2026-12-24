/** Node-only App source capture, compilation and artifact writing. */
import { dependencyBuildProgram as bundledDependencyBuildProgram } from "#snapshot-program-scripts";
export * from "./build/effect.js";
export {
  createLocalSourceCapture,
  createLocalDirectorySourceCapture,
  createArtifactsSourceCapture,
  createLocalCommitSourceCapture,
  createFirstPartyAppSourceDistribution,
  localSnapshotBuildOptions,
  createLocalBuildExecutor,
  createLocalCandidatesPreparer,
  createLocalArtifactWriter,
  createLocalAppPublisher,
  type FirstPartyAppSourceDistribution,
  type LocalBuildExecutorOptions,
  type LocalAppPublisherOptions,
} from "./build/local-build.js";
export {
  createDefinitionEmission,
  type AppBackendOutput,
  type DefinitionEmission,
} from "./build/definition-emission.js";
export { readBundledHtml } from "./build/bundled-html.js";
export { bundledHtmlRecipe, boundedBundlePolicy } from "./build/html-recipe.js";
export {
  readBuildManifest,
  appBuildRecipe,
  type BuildManifest,
  workspaceBuildPolicySchema,
  type WorkspaceBuildPolicy,
} from "./build/build-manifest.js";
export {
  resolveWorkspaceBuild,
  WorkspaceBuildError,
  workspaceProjectsArguments,
  type WorkspaceBuild,
} from "./build/workspace-build.js";
export {
  workspaceBuildStepSchema,
  type WorkspaceBuildStep,
} from "./build/build-step.js";
export { frozenSnapshotInstallArguments } from "./build/snapshot-package-store.js";
export {
  repositoryEnvironment,
  artifactsGitEnvironment,
  hostedArtifactsGitRemote,
} from "./build/git-environment.js";

/** Captured-dependency build program with guarded filesystem access. */
export const dependencyBuildProgram: string = bundledDependencyBuildProgram;

export {
  stageBuildOutput,
  writeArtifactRoot,
  type ImmutableArtifactObjects,
  type StagedArtifactObject,
  type StagedCandidateObject,
  type StagedBuildOutput,
} from "./build/artifact-writer.js";
