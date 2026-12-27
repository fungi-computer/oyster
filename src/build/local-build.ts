import { BIRD_DOG_DIAGNOSTIC_MAX_LENGTH } from "@fungi.computer/bird-dog/effect";
import { buildHeapMib, machineMemoryMib } from "./build-memory.js";
import { CleanupError, stopProcessGroup } from "./process-group.js";
import { addAbortListener } from "node:events";
import { Buffer } from "node:buffer";
import {
  appBackendPackageMainFields,
  createDefinitionEmission,
  type DefinitionEmission,
} from "./definition-emission.js";

import {
  frozenSnapshotInstallArguments,
  packageScriptArguments,
} from "./snapshot-package-store.js";
import { fetchedNpm, pathNpm, type NpmCommand } from "./recipe-npm.js";
import { createScratch, removeAbandonedScratch } from "./scratch.js";
import { isInsideSnapshot } from "./snapshot-programs/snapshot-path.js";
import { sharedTypeScriptCompiler } from "./shared-workspace.js";
import {
  writeImmutableArtifact,
  type ImmutableArtifactObjects,
} from "./artifact-writer.js";
import { contentObjectOwner } from "./content-objects.js";
import {
  assetPathSchema,
  type AssetBuildPolicy,
} from "@fungi.computer/puffball/assets";
import { appBuildRecipe, readBuildManifest } from "./build-manifest.js";
import {
  resolveWorkspaceBuild,
  workspaceProjectsArguments,
  type WorkspaceBuild,
} from "./workspace-build.js";
import type { WorkspaceBuildStep } from "./build-step.js";
import type { ReleaseId } from "@fungi.computer/puffball";
import { readBundledHtml } from "./bundled-html.js";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, mkdtempSync, realpathSync, rmSync } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pipeline } from "node:stream/promises";

import {
  parseArtifactRef,
  parseSha256Digest,
  parseSourceRevision,
  type AppDeclaration,
  type AppId,
  type SourceRevision,
} from "@fungi.computer/puffball";
import { appIdSchema } from "@fungi.computer/puffball/effect";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as esbuild from "esbuild";
import { readWantedLockfile, writeWantedLockfile } from "@pnpm/lockfile.fs";
import { pruneSharedLockfile } from "@pnpm/lockfile.pruner";

import {
  AppPublisherError,
  appBackendExportConditions,
  captureConfig,
  createAppPublisher,
  createCapturedCandidatePreparer,
  pinnedRecipeSchema,
  pinsCurrentToolchain,
  type AppPublisher,
  type AppPublisherCoreConfigInput,
  type ArtifactWriter,
  type BuildExecutor,
  type BuildExecutorOutput,
  type BuildOutput,
  type CapturedSource,
  type PinnedRecipe,
  type PreparedCandidate,
  type ReleaseCreator,
  type SourceCapture,
  type StoredArtifact,
} from "./effect.js";
import {
  artifactsGitEnvironment,
  repositoryEnvironment,
} from "./git-environment.js";

const localConfigSchema = Schema.Struct({
  appId: appIdSchema,
  source: Schema.Struct({
    repositoryPath: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  }),
  recipe: pinnedRecipeSchema,
  artifactRoot: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
});

type LocalConfig = Schema.Schema.Type<typeof localConfigSchema>;

const ACCEPTED_BRANCH = "main" as const;

function localRepositoryPath(input: string): string {
  if (isAbsolute(input) && !input.startsWith("//")) return input;
  throw new AppPublisherError("configuration");
}

async function sha256File(
  path: string,
  signal: AbortSignal,
): Promise<ReturnType<typeof parseSha256Digest>> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash, { signal });
  return parseSha256Digest(`sha256:${hash.digest("hex")}`);
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
  ) {
    super(message);
  }
}

export async function runGit(
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  environment: NodeJS.ProcessEnv = repositoryEnvironment(),
): Promise<Buffer> {
  signal.throwIfAborted();
  const child = spawn("git", [...args], {
    cwd,
    env: environment,
    shell: false,
    detached: process.platform !== "win32",
    signal,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= stopProcessGroup(child));
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const completion = new Promise<Buffer>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let spawnError: Error | undefined;
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", (error: Error) => {
      spawnError = error;
    });
    child.once("close", (code, terminationSignal) => {
      if (code === 0 && spawnError === undefined) {
        resolve(Buffer.concat(stdout));
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim();
      reject(
        spawnError ??
          new GitCommandError(
            detail.length > 0
              ? `git exited unsuccessfully: ${detail}`
              : `git exited unsuccessfully (${String(code)} ${String(terminationSignal)})`,
            code,
          ),
      );
    });
    listener = addAbortListener(signal, () => {
      void stop().catch(reject);
    });
  });
  try {
    return await completion;
  } finally {
    listener?.[Symbol.dispose]();
    await stop();
  }
}

function extractTar(
  archivePath: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "tar",
      [
        "--extract",
        "--file",
        archivePath,
        "--directory",
        destination,
        "--no-same-owner",
      ],
      { shell: false, signal, stdio: ["ignore", "ignore", "pipe"] },
    );
    const stderr: Buffer[] = [];
    let spawnError: Error | undefined;
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", (error: Error) => {
      spawnError = error;
    });
    child.once("close", (code, terminationSignal) => {
      if (code === 0 && spawnError === undefined) {
        resolve();
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim();
      reject(
        spawnError ??
          new Error(
            detail.length > 0
              ? `tar exited unsuccessfully: ${detail}`
              : `tar exited unsuccessfully (${String(code)} ${String(terminationSignal)})`,
          ),
      );
    });
  });
}

async function rejectSymbolicLinks(
  snapshotPath: string,
  signal: AbortSignal,
): Promise<void> {
  const directories = [snapshotPath];
  while (directories.length > 0) {
    signal.throwIfAborted();
    const directory = directories.pop();
    if (directory === undefined) continue;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const stats = await lstat(path);
      if (entry.isSymbolicLink() || stats.isSymbolicLink()) {
        throw new Error("Symbolic links are not accepted in source snapshots");
      }
      if (stats.isDirectory()) directories.push(path);
    }
  }
}

async function captureGitSnapshot(
  workdir: string,
  repositoryPath: string,
  reference: string,
  expectedRevision: SourceRevision | undefined,
  signal: AbortSignal,
  fetchEnvironment: NodeJS.ProcessEnv = repositoryEnvironment(),
): Promise<CapturedSource> {
  const snapshotPath = join(workdir, "snapshot");
  const archivePath = join(workdir, "snapshot.tar");
  await mkdir(snapshotPath);
  await runGit(["init", "--quiet"], workdir, signal);
  await runGit(
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      "--",
      repositoryPath,
      reference,
    ],
    workdir,
    signal,
    fetchEnvironment,
  );
  const sourceRevision = parseSourceRevision(
    `git:${Buffer.from(
      await runGit(
        ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
        workdir,
        signal,
      ),
    )
      .toString("utf8")
      .trim()}`,
  );
  if (expectedRevision !== undefined && sourceRevision !== expectedRevision)
    throw new Error(
      "Captured Git commit differs from requested source revision",
    );
  await runGit(
    [
      "archive",
      "--format=tar",
      "--output",
      archivePath,
      // A commit gives Git a fixed archive timestamp. A tree uses wall time;
      // overriding it with --mtime would exclude otherwise supported Git versions.
      "FETCH_HEAD^{commit}",
    ],
    workdir,
    signal,
  );
  const sourceTreeDigest = await sha256File(archivePath, signal);
  await extractTar(archivePath, snapshotPath, signal);
  await rejectSymbolicLinks(snapshotPath, signal);
  return Object.freeze({
    sourceRevision,
    sourceTreeDigest,
    snapshotPath,
  });
}

async function captureCommit(
  workdir: string,
  repositoryPath: string,
  sourceRevision: SourceRevision,
  signal: AbortSignal,
): Promise<CapturedSource> {
  const commit = sourceRevision.slice("git:".length);
  return captureGitSnapshot(
    workdir,
    repositoryPath,
    commit,
    sourceRevision,
    signal,
  );
}

function scopedSourceCapture(
  capture: (workdir: string, signal: AbortSignal) => Promise<CapturedSource>,
  failureMessage: string,
): SourceCapture {
  return {
    capture: () =>
      Effect.acquireRelease(
        Effect.sync(() => {
          void removeAbandonedScratch();
          const scratch = createScratch();
          try {
            // Canonical paths also work when macOS tmpdir is a symlink.
            return realpathSync(scratch);
          } catch (cause) {
            try {
              rmSync(scratch, { recursive: true, force: true });
            } catch (cleanupCause) {
              throw new CleanupError("Source snapshot cleanup failed", {
                cause: cleanupCause,
              });
            }
            throw cause;
          }
        }),
        (workdir) =>
          Effect.promise(async () => {
            try {
              await rm(workdir, { recursive: true, force: true });
            } catch (cause) {
              throw new CleanupError("Source snapshot cleanup failed", {
                cause,
              });
            }
          }),
      ).pipe(
        Effect.flatMap((workdir) =>
          Effect.callback<CapturedSource, Error>((resume, signal) => {
            const pending = capture(workdir, signal);
            pending.then(
              (source) => {
                resume(Effect.succeed(source));
              },
              (cause: unknown) => {
                resume(
                  cause instanceof CleanupError
                    ? Effect.die(cause)
                    : Effect.fail(new Error(failureMessage, { cause })),
                );
              },
            );
            // Callback interruption aborts signal, then awaits this cleanup.
            // Git/tar must close before the enclosing scope removes scratch.
            return Effect.promise(() =>
              pending.then(
                () => undefined,
                (cause: unknown) => {
                  if (cause instanceof CleanupError) throw cause;
                },
              ),
            );
          }),
        ),
      ),
  };
}

function artifactsFetchEnvironment(token: string): NodeJS.ProcessEnv {
  if (token.length === 0 || /[\r\n]/.test(token))
    throw new AppPublisherError("configuration");
  // Keep credentials in the Git environment, never argv or the remote URL.
  return artifactsGitEnvironment(token);
}

/** Local proving adapter; accepted source policy is intentionally fixed to main. */
export function createLocalSourceCapture(
  repositoryPath: string,
): SourceCapture {
  const localPath = localRepositoryPath(repositoryPath);
  return scopedSourceCapture(
    (workdir, signal) =>
      captureGitSnapshot(
        workdir,
        localPath,
        `refs/heads/${ACCEPTED_BRANCH}`,
        undefined,
        signal,
      ),
    "Local Git source capture failed",
  );
}

/** Capture saved App files for local authoring without modifying the customer's
 * repository. Provenance names the exact temporary Git snapshot, not an existing
 * customer commit. Dependencies and local credentials are not source inputs.
 */
export function createLocalDirectorySourceCapture(
  directory: string,
): SourceCapture {
  const sourceDirectory = resolve(directory);
  const excluded = new Set([
    ".git",
    "node_modules",
    ".botanical",
    ".wrangler",
    "dist",
    ".npmrc",
  ]);
  return scopedSourceCapture(async (workdir, signal) => {
    const repository = join(workdir, "working");
    await cp(sourceDirectory, repository, {
      recursive: true,
      filter: (path) => {
        const parts = relative(sourceDirectory, path).split(sep);
        return !parts.some(
          (part) =>
            excluded.has(part) ||
            part.startsWith(".env") ||
            part.startsWith(".dev.vars"),
        );
      },
    });
    await rejectSymbolicLinks(repository, signal);
    const environment = {
      ...repositoryEnvironment(),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
    };
    await runGit(["init", "--quiet"], repository, signal, environment);
    await runGit(["add", "."], repository, signal, environment);
    await runGit(
      [
        "-c",
        "user.name=Fungi App builder",
        "-c",
        "user.email=app-builder@localhost",
        "commit",
        "--quiet",
        "-m",
        "Capture local App source",
      ],
      repository,
      signal,
      environment,
    );
    return captureGitSnapshot(
      workdir,
      repository,
      "HEAD",
      undefined,
      signal,
      environment,
    );
  }, "Local App source capture failed");
}

/** Capture an exact Artifacts commit through a trusted host's credential-free Git URL. */
export function createArtifactsSourceCapture(options: {
  readonly remote: string;
  readonly token: string;
  readonly sourceRevision: SourceRevision;
}): SourceCapture {
  let remote: URL;
  let revision: SourceRevision;
  let fetchEnvironment: NodeJS.ProcessEnv;
  try {
    remote = new URL(options.remote);
    const localHttp =
      remote.protocol === "http:" &&
      (remote.hostname === "localhost" || remote.hostname === "127.0.0.1");
    if (
      (remote.protocol !== "https:" && !localHttp) ||
      remote.username ||
      remote.password ||
      remote.search ||
      remote.hash
    )
      throw new Error("Invalid Artifacts remote");
    revision = parseSourceRevision(options.sourceRevision);
    fetchEnvironment = artifactsFetchEnvironment(options.token);
  } catch {
    throw new AppPublisherError("configuration");
  }
  return scopedSourceCapture(
    (workdir, signal) =>
      captureGitSnapshot(
        workdir,
        remote.toString(),
        revision.slice("git:".length),
        revision,
        signal,
        fetchEnvironment,
      ),
    "Artifacts Git source capture failed",
  );
}

/** Capture one explicit committed revision without manufacturing a branch. */
export function createLocalCommitSourceCapture(
  repositoryPath: string,
  sourceRevision: SourceRevision,
): SourceCapture {
  const localPath = localRepositoryPath(repositoryPath);
  const revision = parseSourceRevision(sourceRevision);
  return scopedSourceCapture(
    (workdir, signal) => captureCommit(workdir, localPath, revision, signal),
    "Local Git source capture failed",
  );
}

const workspacePackageSchema = Schema.Struct({
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  path: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  private: Schema.optional(Schema.Boolean),
});

const publishedFilesSchema = Schema.Struct({
  files: Schema.optional(Schema.Array(Schema.String)),
});

/** Whether a captured path is inside what its own package publishes. */
async function publishedPaths(
  snapshot: string,
  packages: ReadonlySet<string>,
): Promise<(path: string) => boolean> {
  const published: string[] = [];
  for (const directory of packages) {
    const { files = [] } = Schema.decodeUnknownSync(
      Schema.fromJsonString(publishedFilesSchema),
    )(await readFile(join(snapshot, directory, "package.json"), "utf8"));
    published.push(...files.map((entry) => join(directory, entry)));
  }
  return (path) =>
    published.some((entry) => path === entry || path.startsWith(entry + sep));
}

/** A Worker deployment's own settings: its account, names and addresses. */
function isDeploymentConfig(
  entry: Readonly<{ name: string; isDirectory(): boolean }>,
): boolean {
  return entry.isDirectory()
    ? entry.name === "deploy"
    : /^wrangler(\.[\w-]+)*\.(json|jsonc|toml)$/u.test(entry.name);
}

/** Hydrate the App workspace and its runtime workspace dependency closure. */
function productionWorkspaceSelectors(
  build: WorkspaceBuild,
): readonly string[] {
  return ["--filter-prod", `${build.packageName}...`];
}

/** Derive the App's page build from the captured tree's own manifests. */
function capturedWorkspaceBuild(
  snapshot: string,
  entry: string,
  run: (args: readonly string[]) => Effect.Effect<string, unknown>,
  backendEntry?: string | null,
): Effect.Effect<WorkspaceBuild, unknown> {
  return Effect.flatMap(run(workspaceProjectsArguments), (projects) =>
    Effect.tryPromise({
      try: () =>
        resolveWorkspaceBuild({
          root: snapshot,
          entry,
          projects,
          backendEntry,
        }),
      catch: (error) => error,
    }),
  );
}

const sourceDistributionRootFiles = [
  ".npmrc",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "tsconfig.build.json",
] as const;

/**
 * Keep only the pinned dependency graph the editable template's included
 * workspaces actually resolve. pnpm-lock.yaml tracks every workspace member
 * in the repository; copying it whole makes every captured App's upload grow
 * with dependency churn anywhere in the monorepo, including unrelated Apps,
 * packages and docs tooling outside this App's build. `isIncludedPath`
 * reports whether a workspace importer path (its `package.json` directory)
 * is among the files already selected for this distribution.
 *
 * The read, the importer-closure graph walk and the write are pnpm's own
 * maintained lockfile packages (`@pnpm/lockfile.fs`, `@pnpm/lockfile.pruner`),
 * not a hand-rolled parse of pnpm's lockfile grammar. Only the choice of
 * which importers to keep is this distribution's own decision.
 */
async function prunePnpmLockfile(
  snapshotPath: string,
  isIncludedPath: (importerPath: string) => boolean,
): Promise<Uint8Array> {
  const lockfile = await readWantedLockfile(snapshotPath, {
    ignoreIncompatible: false,
  });
  if (lockfile === null)
    throw new Error("Source distribution is missing its pnpm-lock.yaml");
  const importers = Object.fromEntries(
    Object.entries(lockfile.importers).filter(
      ([path]) => path === "." || isIncludedPath(path),
    ),
  );
  const pruned = pruneSharedLockfile(
    { ...lockfile, importers },
    {
      warn: (message) => {
        throw new Error(
          `pnpm-lock.yaml pruning hit an unresolved dependency: ${message}`,
        );
      },
    },
  );
  const scratch = mkdtempSync(join(tmpdir(), "oyster-lockfile-prune-"));
  try {
    await writeWantedLockfile(scratch, pruned);
    return await readFile(join(scratch, "pnpm-lock.yaml"));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** A first-party editable source tree ready to seed into an Artifacts template. */
export type FirstPartyAppSourceDistribution = Readonly<{
  readonly appId: AppId;
  readonly sourceRevision: SourceRevision;
  readonly sourceTreeDigest: ReturnType<typeof parseSha256Digest>;
  readonly appDirectory: string;
  readonly files: readonly Readonly<{
    readonly path: string;
    readonly contents: Uint8Array;
  }>[];
}>;

/** The provenance file every distribution records beside the App source. */
function provenanceFile(appId: AppId, source: CapturedSource) {
  return {
    path: "botanical-app-source.json",
    contents: new TextEncoder().encode(
      JSON.stringify(
        {
          appId,
          sourceRevision: source.sourceRevision,
          sourceTreeDigest: source.sourceTreeDigest,
        },
        null,
        2,
      ) + "\n",
    ),
  };
}

/** Builder state a source listing writes into the snapshot, never source. */
const snapshotScratch = new Set([".publisher-source-home", "node_modules"]);

/**
 * An App repository's distribution: every captured file, unchanged, plus its
 * provenance. The repository's own pnpm lockfile pins its registry packages.
 */
function repositoryAppSourceDistribution(
  appId: AppId,
  source: CapturedSource,
): Effect.Effect<FirstPartyAppSourceDistribution, unknown> {
  return Effect.tryPromise({
    try: async () => {
      const snapshot = realpathSync(resolve(source.snapshotPath));
      const collected = new Map<string, Uint8Array>();
      const collect = async (relativePath: string): Promise<void> => {
        const sourcePath = join(snapshot, relativePath);
        const stats = await lstat(sourcePath);
        if (stats.isSymbolicLink())
          throw new Error("Source distribution cannot contain symbolic links");
        if (stats.isFile()) {
          collected.set(relativePath, await readFile(sourcePath));
          return;
        }
        if (!stats.isDirectory())
          throw new Error("Source distribution contains a non-file entry");
        const entries = await readdir(sourcePath, { withFileTypes: true });
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries)
          if (relativePath !== "" || !snapshotScratch.has(entry.name))
            await collect(join(relativePath, entry.name));
      };
      await collect("");
      const provenance = provenanceFile(appId, source);
      if (collected.has(provenance.path))
        throw new Error("Source distribution reserves its provenance path");
      collected.set(provenance.path, provenance.contents);
      return Object.freeze({
        appId,
        sourceRevision: source.sourceRevision,
        sourceTreeDigest: source.sourceTreeDigest,
        appDirectory: "",
        files: [...collected]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([path, contents]) => Object.freeze({ path, contents })),
      });
    },
    catch: (error) => error,
  });
}

/**
 * Project one pinned first-party App and its pnpm workspace dependency graph
 * without changing upstream files or manufacturing Git history. The caller
 * records the returned provenance on the Artifacts template seed commit.
 */
export function createFirstPartyAppSourceDistribution(options: {
  readonly appId: string;
  readonly source: CapturedSource;
  readonly entry: string;
}): Effect.Effect<FirstPartyAppSourceDistribution, unknown> {
  const appId = Schema.decodeUnknownSync(appIdSchema)(options.appId);
  if (!options.entry.endsWith(".html"))
    return Effect.fail(new AppPublisherError("configuration"));

  const snapshot = realpathSync(resolve(options.source.snapshotPath));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(snapshot, ".publisher-source-home"),
    NODE_ENV: "production",
    npm_config_userconfig: "/dev/null",
    npm_config_globalconfig: "/dev/null",
  };

  return Effect.gen(function* () {
    const recipe = yield* capturedWorkspaceBuild(
      snapshot,
      options.entry,
      (args) => runHtmlCommand(args, snapshot, env),
    );
    const appDirectory = recipe.directory;
    // An App's own repository is the App at its root: its editable template
    // is that repository's whole captured tree, as forking it would copy.
    if (appDirectory === "")
      return yield* repositoryAppSourceDistribution(appId, options.source);
    const listed = yield* runHtmlCommand(
      [
        ...productionWorkspaceSelectors(recipe),
        "list",
        "--depth",
        "-1",
        "--prod",
        "--json",
      ],
      snapshot,
      env,
    );
    const workspaces = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Array(workspacePackageSchema)),
    )(listed);
    const selectedApp = workspaces.filter(
      (workspace) => workspace.name === recipe.packageName,
    );
    const selectedAppWorkspace = selectedApp[0];
    if (
      selectedApp.length !== 1 ||
      !selectedAppWorkspace ||
      realpathSync(selectedAppWorkspace.path) !==
        realpathSync(resolve(snapshot, recipe.directory))
    )
      return yield* Effect.fail(new AppPublisherError("source"));

    // A copy is handed out under the MIT licence, so it may only carry code
    // that is already public. Every workspace package without `private` is
    // published to npm by the release; a private one never is.
    const privatePackages = workspaces
      .filter(
        (workspace) =>
          workspace !== selectedAppWorkspace && workspace.private === true,
      )
      .map((workspace) => workspace.name)
      .sort();
    if (privatePackages.length > 0)
      return yield* Effect.fail(
        new Error(
          `${appId} cannot be copied: ${selectedAppWorkspace.name} builds on private code that is not published to npm (${privatePackages.join(", ")})`,
        ),
      );

    const selectedPaths = new Set<string>();
    const packageNames = new Set<string>();
    for (const workspace of workspaces) {
      if (packageNames.has(workspace.name))
        return yield* Effect.fail(new AppPublisherError("source"));
      packageNames.add(workspace.name);
      const path = resolve(workspace.path);
      const relativePath = relative(snapshot, path);
      if (
        relativePath === "" ||
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath) ||
        (!relativePath.startsWith("apps/") &&
          !relativePath.startsWith("forks/") &&
          !relativePath.startsWith("packages/") &&
          !relativePath.startsWith("runtimes/"))
      )
        return yield* Effect.fail(new AppPublisherError("source"));
      selectedPaths.add(relativePath);
    }

    const files = yield* Effect.tryPromise({
      try: async () => {
        const collected = new Map<string, Uint8Array>();
        const published = await publishedPaths(snapshot, selectedPaths);
        const collect = async (relativePath: string): Promise<void> => {
          const sourcePath = join(snapshot, relativePath);
          const stats = await lstat(sourcePath);
          if (stats.isSymbolicLink())
            throw new Error(
              "Source distribution cannot contain symbolic links",
            );
          if (stats.isFile()) {
            collected.set(relativePath, await readFile(sourcePath));
            return;
          }
          if (!stats.isDirectory())
            throw new Error("Source distribution contains a non-file entry");
          const entries = await readdir(sourcePath, { withFileTypes: true });
          entries.sort((left, right) => left.name.localeCompare(right.name));
          for (const entry of entries) {
            // Whoever wrote the package deploys it with their own account:
            // that configuration travels only when the package publishes it.
            const path = join(relativePath, entry.name);
            if (isDeploymentConfig(entry) && !published(path)) continue;
            // Design workbenches are outside the editable production build.
            if (
              selectedPaths.has(relativePath) &&
              entry.name === "workbench" &&
              entry.isDirectory()
            )
              continue;
            // A dependency's own tests are not App build inputs; the App keeps its tests.
            if (
              selectedPaths.has(relativePath) &&
              relativePath !== appDirectory &&
              entry.name === "test" &&
              entry.isDirectory()
            )
              continue;
            // Generated API docs and documentation media are not App build inputs.
            if (
              relativePath.startsWith("packages/") &&
              basename(relativePath) === "docs" &&
              selectedPaths.has(dirname(relativePath)) &&
              (entry.name === "media" || entry.name === "api") &&
              entry.isDirectory()
            )
              continue;
            await collect(path);
          }
        };
        for (const relativePath of [...selectedPaths].sort())
          await collect(relativePath);
        for (const relativePath of sourceDistributionRootFiles)
          await collect(relativePath);
        if ((await readdir(snapshot)).includes("LICENSE"))
          await collect("LICENSE");
        // The projected repository is one App, even though its source keeps
        // workspace-relative paths. Preserve npm metadata and publish that
        // App's current identity/recipe at the root registration reads.
        const jsonObject = Schema.Record(Schema.String, Schema.Json);
        const rootPackage = Schema.decodeUnknownSync(
          Schema.fromJsonString(jsonObject),
        )(await readFile(join(snapshot, "package.json"), "utf8"));
        const rootFungi =
          rootPackage.fungi === undefined
            ? {}
            : Schema.decodeUnknownSync(jsonObject)(rootPackage.fungi);
        const manifest = readBuildManifest(
          await readFile(join(snapshot, appDirectory, "package.json"), "utf8"),
        );
        collected.set(
          "package.json",
          Buffer.from(
            JSON.stringify(
              {
                ...rootPackage,
                fungi: {
                  ...rootFungi,
                  appId,
                  build: appBuildRecipe(manifest, appDirectory),
                },
              },
              null,
              2,
            ),
          ),
        );
        await collect("patches");
        if (collected.has("pnpm-lock.yaml"))
          collected.set(
            "pnpm-lock.yaml",
            await prunePnpmLockfile(snapshot, (importerPath) =>
              collected.has(join(importerPath, "package.json")),
            ),
          );
        const provenance = provenanceFile(appId, options.source);
        if (collected.has(provenance.path))
          throw new Error("Source distribution reserves its provenance path");
        collected.set(provenance.path, provenance.contents);
        return [...collected]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([path, contents]) => Object.freeze({ path, contents }));
      },
      catch: (error) => error,
    });
    return Object.freeze({
      appId,
      sourceRevision: options.source.sourceRevision,
      sourceTreeDigest: options.source.sourceTreeDigest,
      appDirectory,
      files,
    });
  });
}

/** A build command that failed; `code` is npm's own error code, when npm did. */
class BuildCommandError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

// Keep the exception above Node's stack and version footer. For plain
// compiler output, include preceding context only if the last line still fits.
function htmlCommandFailure(code: number, stderr: string): BuildCommandError {
  const status = `HTML command exited ${String(code)}`;
  const lines = stripVTControlCharacters(stderr)
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== "" &&
        line !== "npm error" &&
        // The log it names is deleted with the build's private home.
        !line.startsWith("npm error A complete log of this run"),
    );
  const error = lines.findLast((line) =>
    /^\w*Error(?: \[[^\]]+\])?:/iu.test(line),
  );
  if (error) return new BuildCommandError(`${status}: ${error}`);
  // npm names its reason first and ends with usage or a log path.
  const npm = lines.findIndex((line) => line.startsWith("npm error code "));
  if (npm !== -1)
    return new BuildCommandError(
      `${status}: ${[
        lines[npm],
        // npm names a package its lockfile lacks after a long general sentence,
        // which alone can fill a diagnostic, so the names go first.
        ...new Set(
          lines.filter((line) =>
            /^npm error (?:Missing|Invalid): /u.test(line),
          ),
        ),
      ]
        .slice(0, 4)
        .concat(lines.slice(npm + 1, npm + 2))
        .join("\n")}`,
      lines[npm]?.slice("npm error code ".length),
    );
  // The bundler prints its reason, then "╭─[ file:line:column ]" above the code.
  const bundler = lines.findIndex((line) =>
    /^Build failed with \d+ errors?:$/u.test(line),
  );
  const reason = lines[bundler + 1];
  if (bundler !== -1 && reason !== undefined) {
    const place = /^╭─\[ (.+) \]$/u.exec(lines[bundler + 2] ?? "")?.[1];
    const summary = reason.replace(/^\[[\w:-]+\] /u, "");
    return new BuildCommandError(
      `${status}: ${summary}${place === undefined ? "" : ` (${place})`}`,
    );
  }
  let tail: string = lines.pop() ?? "";
  if (!tail) return new BuildCommandError(status);
  for (const line of lines.slice(-2).reverse()) {
    const context = `${line}\n${tail}`;
    if (status.length + 2 + context.length > BIRD_DOG_DIAGNOSTIC_MAX_LENGTH)
      break;
    tail = context;
  }
  return new BuildCommandError(`${status}: ${tail}`);
}

export function runHtmlCommand(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  command = "pnpm",
  onOutput?: (stream: "stdout" | "stderr", bytes: Uint8Array) => void,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      if (process.platform === "win32")
        throw new Error("HTML builds require POSIX process groups");
      const child = spawn(command, [...args], {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const completion = new Promise<string>((resolveResult, reject) => {
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          onOutput?.("stdout", chunk);
          stdout += chunk.toString();
          if (Buffer.byteLength(stdout) > 1024 * 1024)
            reject(new Error("HTML command output exceeded its bound"));
        });
        child.stderr.on("data", (chunk: Buffer) => {
          onOutput?.("stderr", chunk);
          stderr += chunk.toString();
          if (Buffer.byteLength(stderr) > 1024 * 1024)
            reject(new Error("HTML command diagnostics exceeded their bound"));
        });
        child.once("error", reject);
        child.once("close", (code, signal) => {
          if (code === 0) resolveResult(stdout);
          else if (signal !== null)
            reject(new Error(`HTML command was killed by ${signal}`));
          else if (code !== null) reject(htmlCommandFailure(code, stderr));
          else reject(new Error("HTML command ended without an exit status"));
        });
      });
      return { child, completion };
    }),
    ({ completion }) =>
      Effect.tryPromise({ try: () => completion, catch: (error) => error }),
    ({ child }) => Effect.promise(() => stopProcessGroup(child)),
  );
}

/** Load the bundled snapshot programs only when a snapshot build writes them,
 * so source-level importers of this module do not need the package build. */
function snapshotPrograms() {
  return import("#snapshot-program-scripts");
}

function snapshotBuildEnvironment(
  sourceSnapshotPath: string,
): NodeJS.ProcessEnv {
  // PATH locates pinned executables; the Computer's CA files authenticate
  // its egress gateway. Credentials and package-manager settings stay out.
  // V8 sizes its default heap from the machine, about 3 GB in a 12 GiB
  // Computer, where compiling Bonsai runs out; the build owns its ceiling
  // instead, 4 GiB or two thirds of a smaller Computer (see build-memory.ts).
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(sourceSnapshotPath, ".publisher-home"),
    NODE_ENV: "production",
    NODE_OPTIONS: `--max-old-space-size=${String(buildHeapMib(machineMemoryMib()))}`,
    NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE,
    npm_config_userconfig: "/dev/null",
    npm_config_globalconfig: "/dev/null",
  };
  return env;
}

/**
 * How one build executor is composed; never part of a recipe or request.
 * Build-log stdout/stderr are interleaved in arrival order and unlabelled.
 * The job log is credential-bearing by design; it must never flow to
 * diagnostics, Releases, agent surfaces, or support bundles without a
 * recorded decision.
 */
export type LocalBuildExecutorOptions = Readonly<{
  packageStoreDirectory?: string;
  /** Host-hydrated metadata; supplied only for a cache-only pnpm install. */
  packageCacheDirectory?: string;
  /**
   * `run` executes a dependency's declared `fungi.build.script`. Only the
   * admitted Computer build sets it; every other composition refuses a source
   * that declares one, before installing anything.
   */
  packageScripts?: "run";
  /** Hears how long the dependency install and the compile each took. */
  onPhase?: (phase: "install" | "build", milliseconds: number) => void;
  /** Forward raw install/build output to the admitted Computer's job log. */
  onOutput?: (stream: "stdout" | "stderr", bytes: Uint8Array) => void;
}>;

/**
 * One capture's dependency phase, shared by every App a pass builds from it:
 * the one frozen install over all their selectors, and each TypeScript config
 * already compiled in this tree.
 */
type SharedWorkspace = Readonly<{
  snapshotPath: string;
  selectors: ReadonlySet<string>;
  compiled: Set<string>;
}>;

function rebuildViteSnapshot(
  sourceSnapshotPath: string,
  recipe: import("./effect.js").PinnedRecipe,
  options: LocalBuildExecutorOptions,
  shared: SharedWorkspace | null,
): Effect.Effect<BuildExecutorOutput, unknown> {
  if (recipe.kind === "source-html")
    return rebuildNpmSnapshot(sourceSnapshotPath, recipe, options);
  return Effect.gen(function* () {
    const env = snapshotBuildEnvironment(sourceSnapshotPath);
    const run = (args: readonly string[], cwd = sourceSnapshotPath) =>
      runHtmlCommand(args, cwd, env, "pnpm", options.onOutput);
    if ((yield* run(["--version"])).trim() !== "11.24.0") {
      return yield* Effect.fail(new Error("Publisher requires pnpm 11.24.0"));
    }
    const html = yield* capturedWorkspaceBuild(
      sourceSnapshotPath,
      recipe.entry,
      run,
      recipe.backend?.entry ?? null,
    );
    yield* Effect.tryPromise({
      try: () =>
        checkPinnedWorkspaceToolchain(sourceSnapshotPath, html, recipe),
      catch: (error) => error,
    });
    if (
      options.packageScripts !== "run" &&
      html.steps.some((step) => step.kind === "script")
    )
      return yield* Effect.fail(
        new Error(
          "This source builds a dependency with its package script, which only a Computer build runs",
        ),
      );
    const installStarted = performance.now();
    if (shared === null)
      yield* run([
        ...productionWorkspaceSelectors(html),
        ...frozenSnapshotInstallArguments(
          options.packageStoreDirectory,
          options.packageCacheDirectory,
        ),
      ]);
    else if (
      shared.snapshotPath !== sourceSnapshotPath ||
      !productionWorkspaceSelectors(html).every((selector) =>
        shared.selectors.has(selector),
      )
    )
      return yield* Effect.fail(
        new Error("The shared install did not hydrate this App's workspace"),
      );
    const buildStarted = performance.now();
    if (shared === null)
      options.onPhase?.("install", buildStarted - installStarted);
    const appDirectory = join(sourceSnapshotPath, html.directory);
    const dependencies = join(appDirectory, ".publisher-dependencies.mjs");
    const program = join(appDirectory, ".publisher-build.mjs");
    yield* Effect.uninterruptible(
      Effect.tryPromise({
        try: async () => {
          const { dependencyBuildProgram, htmlBuildProgram } =
            await snapshotPrograms();
          await writeFile(dependencies, dependencyBuildProgram, { flag: "wx" });
          await writeFile(program, htmlBuildProgram, { flag: "wx" });
        },
        catch: (error) => error,
      }),
    );
    // The fixed programs already sit beside the App's frozen dependencies.
    // Node resolves imports there without another package manager startup.
    const compile = (args: readonly string[]) =>
      runHtmlCommand(
        args,
        appDirectory,
        env,
        process.execPath,
        options.onOutput,
      );
    // Keep the derived order and every diagnostic/emit check. Consecutive
    // projects share one warmed compiler; stylesheet steps stay separate.
    // A shared pass compiles each TypeScript config once: an earlier App
    // emitted it from this same tree with the same pinned compiler.
    const steps = html.steps.filter(
      (step) =>
        step.kind !== "typescript" || !shared?.compiled.has(step.config),
    );
    const groups: WorkspaceBuildStep[][] = [];
    for (const step of steps) {
      const last = groups.at(-1);
      if (
        step.kind === "typescript" &&
        last?.every((member) => member.kind === "typescript")
      )
        last.push(step);
      else groups.push([step]);
    }
    for (const group of groups) {
      const [step] = group;
      if (step?.kind === "script") {
        // Exactly the named script, in its own package: no pre/post hooks or
        // implicit install, whatever the captured repository's pnpm settings
        // ask for. The script is arbitrary package code: its isolation is the
        // admitted Computer, not this builder's compiler path checks.
        const directory = resolve(sourceSnapshotPath, step.directory);
        if (!isInsideSnapshot(sourceSnapshotPath, directory))
          return yield* Effect.fail(
            new Error("Package script directory escapes the captured source"),
          );
        yield* run([...packageScriptArguments, step.script], directory);
        continue;
      }
      yield* compile([
        dependencies,
        sourceSnapshotPath,
        html.directory,
        recipe.format,
        JSON.stringify(group),
        tailwindToolchainDirectory(html),
      ]);
      for (const compiled of group)
        if (compiled.kind === "typescript")
          shared?.compiled.add(compiled.config);
    }
    yield* compile([
      program,
      ...htmlProgramArguments(sourceSnapshotPath, recipe, {
        directory: html.directory,
        assetBase: recipe.assetBase ?? "/",
        react: html.react,
        shellEntry: html.shellEntry ?? "",
        startupChunk: html.startupChunk === true,
      }),
    ]);
    options.onPhase?.("build", performance.now() - buildStarted);
    return yield* readHtmlBuildOutput(sourceSnapshotPath, recipe);
  });
}

/**
 * Where the captured Tailwind compiler lives: Caps, when the App builds Caps
 * from its workspace, or else the App itself, which then pins the compiler
 * and installs Caps' built stylesheet from a registry.
 */
function tailwindToolchainDirectory(html: WorkspaceBuild): string {
  return html.dependencies.includes("packages/caps")
    ? "packages/caps"
    : html.directory;
}

const pinnedVersionsSchema = Schema.Record(Schema.String, Schema.String);
const pinnedManifestSchema = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Schema.optional(pinnedVersionsSchema),
    devDependencies: Schema.optional(pinnedVersionsSchema),
  }),
);

/**
 * Refuse a captured tree whose declared toolchain differs from the pinned
 * one before any of its dependencies hydrate.
 */
async function checkPinnedWorkspaceToolchain(
  sourceSnapshotPath: string,
  html: WorkspaceBuild,
  recipe: PinnedRecipe,
): Promise<void> {
  const manifest = async (directory: string) =>
    Schema.decodeUnknownSync(pinnedManifestSchema)(
      await readFile(
        join(sourceSnapshotPath, directory, "package.json"),
        "utf8",
      ),
    );
  const pinned = (
    directory: string,
    versions: Readonly<Record<string, string>> | undefined,
    name: string,
    version: string | undefined,
  ) => {
    if (version === undefined || versions?.[name] !== version)
      throw new Error(
        `${directory} must pin ${name} ${version ?? "to a version this Oyster builds with"}`,
      );
  };
  const root = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        packageManager: Schema.Literal("pnpm@11.24.0"),
        devDependencies: Schema.Struct({
          typescript: Schema.Literal("5.9.3"),
        }),
      }),
    ),
  );
  root(await readFile(join(sourceSnapshotPath, "package.json"), "utf8"));
  const app = await manifest(html.directory);
  pinned(html.directory, app.devDependencies, "vite", recipe.toolchain.vite);
  if (html.react) {
    pinned(html.directory, app.dependencies, "react-dom", "18.3.1");
    pinned(
      html.directory,
      app.devDependencies,
      "@vitejs/plugin-react",
      "6.1.1",
    );
    pinned(
      html.directory,
      app.dependencies?.react === undefined
        ? app.devDependencies
        : app.dependencies,
      "react",
      "18.3.1",
    );
  }
  if (recipe.format === "html")
    pinned(
      html.directory,
      app.devDependencies,
      "vite-plugin-singlefile",
      "2.3.3",
    );
  const stylesheets = html.steps.filter((step) => step.kind === "tailwind");
  if (stylesheets.length === 0) return;
  // The captured Tailwind compiler and its typography plugin come from Caps.
  // An App that installs Caps from a registry pins the compiler itself, and
  // Caps' own dependencies bring the typography plugin its stylesheet uses.
  const toolchain = tailwindToolchainDirectory(html);
  const compiler = await manifest(toolchain);
  pinned(toolchain, compiler.devDependencies, "@tailwindcss/cli", "4.2.1");
  if (toolchain === "packages/caps")
    pinned(
      toolchain,
      compiler.dependencies,
      "@tailwindcss/typography",
      "0.5.19",
    );
  for (const directory of html.dependencies) {
    if (!stylesheets.some((step) => step.input.startsWith(`${directory}/`)))
      continue;
    const owner = await manifest(directory);
    for (const versions of [owner.dependencies, owner.devDependencies])
      if (versions?.["@tailwindcss/typography"] !== undefined)
        pinned(directory, versions, "@tailwindcss/typography", "0.5.19");
  }
}

function readHtmlBuildOutput(
  sourceSnapshotPath: string,
  recipe: PinnedRecipe,
): Effect.Effect<BuildExecutorOutput, unknown> {
  return Effect.gen(function* () {
    if (recipe.assets) {
      const policy = recipe.assets;
      const base = recipe.assetBase;
      if (base === undefined)
        return yield* Effect.fail(
          new Error("Asset recipe requires its captured base"),
        );
      return yield* Effect.tryPromise(async () => {
        const root = join(sourceSnapshotPath, ".publisher-output");
        const files = await readdir(root, {
          recursive: true,
          withFileTypes: true,
        });
        const assets: { path: string; bytes: Uint8Array }[] = [];
        let total = 0;
        for (const file of files) {
          if (file.isDirectory()) continue;
          if (!file.isFile() || assets.length >= policy.maxObjects)
            throw new Error("Invalid or excessive build outputs");
          const filename = join(file.parentPath, file.name);
          const path = Schema.decodeUnknownSync(assetPathSchema)(
            "/" + relative(root, filename).split(sep).join("/"),
          );
          const stat = await lstat(filename);
          total += stat.size;
          if (
            stat.size > policy.maxObjectBytes ||
            !Number.isSafeInteger(total) ||
            total > policy.maxTotalBytes
          )
            throw new Error("Split output exceeds asset policy");
          const bytes = await readFile(filename);
          if (bytes.byteLength !== stat.size)
            throw new Error("Build output changed during capture");
          assets.push({ path, bytes });
        }
        return { kind: "assets" as const, base, assets };
      });
    }
    const bytes = yield* Effect.tryPromise({
      try: (signal) =>
        readFile(join(sourceSnapshotPath, ".publisher.html"), { signal }),
      catch: (error) => error,
    });
    return Object.freeze({ kind: "bytes" as const, bytes });
  });
}

/** What `html-build.ts` reads from its command line, in its order. */
function htmlProgramArguments(
  snapshot: string,
  recipe: Pick<
    import("./effect.js").PinnedRecipe,
    "maxOutputBytes" | "format" | "entry" | "toolchain"
  >,
  page: Readonly<{
    directory: string;
    assetBase: string;
    react: boolean;
    shellEntry: string;
    startupChunk: boolean;
  }>,
): readonly string[] {
  return [
    snapshot,
    String(recipe.maxOutputBytes),
    page.directory,
    recipe.format,
    page.assetBase,
    dirname(recipe.entry),
    String(page.react),
    page.shellEntry,
    String(page.startupChunk),
    recipe.toolchain.vite ?? "",
  ];
}

function rebuildNpmSnapshot(
  sourceSnapshotPath: string,
  recipe: PinnedRecipe,
  options: LocalBuildExecutorOptions,
): Effect.Effect<BuildExecutorOutput, unknown> {
  return Effect.gen(function* () {
    const env = snapshotBuildEnvironment(sourceSnapshotPath);
    const home = join(sourceSnapshotPath, ".publisher-home");
    const userConfig = join(home, "user.npmrc");
    const globalConfig = join(home, "global.npmrc");
    env.npm_config_userconfig = userConfig;
    env.npm_config_globalconfig = globalConfig;
    yield* Effect.uninterruptible(
      Effect.tryPromise(async () => {
        await mkdir(home, { recursive: true });
        await writeFile(userConfig, "", { flag: "wx" });
        await writeFile(globalConfig, "", { flag: "wx" });
      }),
    );
    const requiredNpm = recipe.toolchain.npm;
    if (requiredNpm === undefined)
      return yield* Effect.fail(
        new Error("The App recipe is missing its npm version."),
      );
    const versionOf = (npm: NpmCommand) =>
      runHtmlCommand(
        [...npm.args, "--version"],
        sourceSnapshotPath,
        env,
        npm.command,
        options.onOutput,
      ).pipe(Effect.map((version) => version.trim()));
    const onPath = yield* Effect.option(versionOf(pathNpm));
    const npm =
      Option.isSome(onPath) && onPath.value === requiredNpm
        ? pathNpm
        : yield* Effect.tryPromise({
            try: () => fetchedNpm(requiredNpm),
            catch: (error) => error,
          });
    yield* runHtmlCommand(
      [
        ...npm.args,
        "ci",
        "--include=dev",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
      ],
      sourceSnapshotPath,
      env,
      npm.command,
      options.onOutput,
    );
    const program = join(sourceSnapshotPath, ".publisher-build.mjs");
    yield* Effect.uninterruptible(
      Effect.tryPromise(async () => {
        const { htmlBuildProgram } = await snapshotPrograms();
        await writeFile(program, htmlBuildProgram, { flag: "wx" });
      }),
    );
    yield* runHtmlCommand(
      [
        program,
        ...htmlProgramArguments(sourceSnapshotPath, recipe, {
          directory: ".",
          assetBase: recipe.assetBase ?? "./",
          react: true,
          shellEntry: "",
          startupChunk: false,
        }),
      ],
      sourceSnapshotPath,
      env,
      "node",
      options.onOutput,
    );
    return yield* readHtmlBuildOutput(sourceSnapshotPath, recipe);
  });
}

async function rebuildSnapshot(
  context: esbuild.BuildContext,
  recipe: import("./effect.js").PinnedRecipe,
  signal: AbortSignal,
  sourceSnapshotPath: string,
  emission: DefinitionEmission,
): Promise<BuildExecutorOutput> {
  signal.throwIfAborted();
  const result = await new Promise<esbuild.BuildResult>((resolve, reject) => {
    let settled = false;
    const finish = (operation: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      operation();
    };
    const rejectWithError = (): void => {
      reject(new Error("Local snapshot build was interrupted"));
    };
    const onAbort = (): void => {
      void context.cancel().then(
        () => {
          finish(() => {
            rejectWithError();
          });
        },
        () => {
          finish(() => {
            reject(new Error("Local snapshot build cancellation failed"));
          });
        },
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    context.rebuild().then(
      (value) => {
        finish(() => {
          resolve(value);
        });
      },
      (cause: unknown) => {
        finish(() => {
          reject(
            cause instanceof Error
              ? cause
              : new Error("Local snapshot rebuild failed", { cause }),
          );
        });
      },
    );
    if (signal.aborted) onAbort();
  });
  if (result.metafile === undefined) {
    throw new Error(
      "Local snapshot build did not return its requested metafile",
    );
  }
  const escapedInput = Object.keys(result.metafile.inputs).find((input) => {
    const path = resolve(sourceSnapshotPath, input);
    const fromSnapshot = relative(sourceSnapshotPath, path);
    return (
      fromSnapshot === ".." ||
      fromSnapshot.startsWith(`..${sep}`) ||
      isAbsolute(fromSnapshot)
    );
  });
  if (escapedInput !== undefined) {
    throw new Error(
      "Local snapshot build resolved an input outside the captured snapshot",
    );
  }
  const output = emission.worker(result).file;
  if (output.contents.byteLength > recipe.maxOutputBytes) {
    throw new Error("Local build output exceeded its pinned bound");
  }
  return Object.freeze({
    kind: "bytes" as const,
    bytes: output.contents.slice(),
  });
}

/** Exact pinned esbuild options shared by local builds and artifact-budget proofs. */
export function localSnapshotBuildOptions(
  source: CapturedSource,
  recipe: PinnedRecipe,
  emission: DefinitionEmission,
): esbuild.BuildOptions {
  const options: esbuild.BuildOptions = {
    absWorkingDir: source.snapshotPath,
    bundle: true,
    minify: recipe.backend !== null,
    entryPoints: emission.entryPoints(`./${recipe.entry}`),
    outdir: emission.outdir,
    format: "esm",
    platform: recipe.platform,
    external: recipe.backend === null ? [] : ["cloudflare:workers"],
    target: ["es2022"],
    write: false,
    metafile: true,
    plugins: [...emission.plugins],
  };
  if (recipe.backend !== null) {
    const mainFields = appBackendPackageMainFields(recipe);
    if (mainFields !== undefined) options.mainFields = mainFields;
    options.conditions = [...appBackendExportConditions];
    options.tsconfigRaw = {};
  }
  return options;
}

/** Local proving adapter; it builds only the captured extracted snapshot. */
export function createLocalBuildExecutor(
  options: LocalBuildExecutorOptions = {},
): BuildExecutor {
  return createWorkspaceBuildExecutor(options, null);
}

function createWorkspaceBuildExecutor(
  options: LocalBuildExecutorOptions,
  shared: SharedWorkspace | null,
): BuildExecutor {
  const emissions = new WeakMap<
    CapturedSource,
    Awaited<ReturnType<typeof createDefinitionEmission>>
  >();
  const compiler: BuildExecutor = {
    build: (source, recipe) => {
      if (recipe.kind === "bundled-html" && recipe.backend === null)
        return Effect.tryPromise({
          try: () => readBundledHtml(source.snapshotPath, recipe),
          catch: () => new Error("Captured HTML bundle failed validation"),
        });
      if (recipe.format !== "esm" && recipe.backend !== null) {
        const backend = recipe.backend;
        const entry = backend.entry;
        if (entry === undefined)
          return Effect.fail(new Error("Joined App requires a backend entry"));
        return Effect.gen(function* () {
          // Build both facets from the same captured tree. The UI build hydrates
          // that tree's pinned dependencies before the backend resolves them.
          if (recipe.kind === "bundled-html") {
            const hasLockfile = yield* Effect.tryPromise(() =>
              access(join(source.snapshotPath, "pnpm-lock.yaml")).then(
                () => true,
                (error: unknown) => {
                  if (
                    error instanceof Error &&
                    "code" in error &&
                    error.code === "ENOENT"
                  )
                    return false;
                  throw error;
                },
              ),
            );
            if (hasLockfile) {
              yield* Effect.tryPromise(async () => {
                Schema.decodeUnknownSync(
                  Schema.fromJsonString(
                    Schema.Struct({
                      packageManager: Schema.Literal("pnpm@11.24.0"),
                    }),
                  ),
                )(
                  await readFile(
                    join(source.snapshotPath, "package.json"),
                    "utf8",
                  ),
                );
              });
              const environment = snapshotBuildEnvironment(source.snapshotPath);
              if (
                (yield* runHtmlCommand(
                  ["--version"],
                  source.snapshotPath,
                  environment,
                  "pnpm",
                  options.onOutput,
                )).trim() !== "11.24.0"
              )
                return yield* Effect.fail(
                  new Error("Publisher requires pnpm 11.24.0"),
                );
              yield* runHtmlCommand(
                frozenSnapshotInstallArguments(
                  options.packageStoreDirectory,
                  options.packageCacheDirectory,
                ),
                source.snapshotPath,
                environment,
                "pnpm",
                options.onOutput,
              );
            }
          }
          const ui = yield* recipe.kind === "bundled-html"
            ? Effect.tryPromise({
                try: () => readBundledHtml(source.snapshotPath, recipe),
                catch: () =>
                  new Error("Captured HTML bundle failed validation"),
              })
            : rebuildViteSnapshot(source.snapshotPath, recipe, options, shared);
          const code = yield* compiler.build(source, {
            bundle: true,
            entry,
            format: "esm",
            platform: "neutral",
            toolchain: { ...recipe.toolchain, esbuild: "0.28.2" },
            target: ["es2022"],
            maxOutputBytes: recipe.maxOutputBytes,
            backend,
          });
          if (code.kind !== "bytes" || ui.kind === "app")
            return yield* Effect.fail(new Error("Invalid joined App output"));
          return {
            kind: "app" as const,
            ui:
              ui.kind === "bytes"
                ? {
                    content: { kind: "html" as const, bytes: ui.bytes },
                    mediaType: "text/html; charset=utf-8" as const,
                  }
                : {
                    content: ui,
                    mediaType: "application/vnd.fungi.app-assets+json" as const,
                  },
            backend: code.bytes,
          };
        });
      }
      return recipe.format !== "esm"
        ? rebuildViteSnapshot(source.snapshotPath, recipe, options, shared)
        : Effect.acquireUseRelease(
            Effect.tryPromise({
              try: () => {
                const emission = emissions.get(source);
                if (emission === undefined)
                  throw new Error(
                    "App backend build requires its definition emission",
                  );
                return esbuild
                  .context(localSnapshotBuildOptions(source, recipe, emission))
                  .then((context) => ({ context, emission }));
              },
              catch: (error) =>
                error instanceof Error
                  ? error
                  : new Error("Local snapshot build failed"),
            }),
            ({ context, emission }) =>
              Effect.tryPromise({
                try: (signal) =>
                  rebuildSnapshot(
                    context,
                    recipe,
                    signal,
                    source.snapshotPath,
                    emission,
                  ),
                catch: (error) =>
                  error instanceof Error
                    ? error
                    : new Error("Local snapshot build failed"),
              }),
            ({ context }) =>
              Effect.promise(async () => {
                try {
                  await context.dispose();
                } catch (cause) {
                  throw new CleanupError("Local compiler cleanup failed", {
                    cause,
                  });
                }
              }),
          );
    },
  };
  const declarations = new WeakMap<CapturedSource, AppDeclaration>();
  return {
    build: (source, recipe) =>
      Effect.gen(function* () {
        if (!pinsCurrentToolchain(recipe))
          return yield* Effect.fail(
            new Error("Recipe pins another build toolchain or policy"),
          );
        const emission = yield* Effect.tryPromise({
          try: () => createDefinitionEmission(source, recipe),
          catch: (cause: unknown) =>
            cause instanceof Error
              ? cause
              : new Error("App declaration emission failed", { cause }),
        });
        emissions.set(source, emission);
        const output = yield* compiler.build(source, recipe);
        const declaration = yield* Effect.callback<AppDeclaration, Error>(
          (resume, signal) => {
            const pending = emission.declare(signal);
            pending.then(
              (value) => {
                resume(Effect.succeed(value));
              },
              (cause: unknown) => {
                resume(
                  Effect.fail(
                    cause instanceof Error
                      ? cause
                      : new Error("App declaration emission failed", { cause }),
                  ),
                );
              },
            );
            return Effect.promise(() =>
              pending.then(
                () => undefined,
                () => undefined,
              ),
            );
          },
        );
        declarations.set(source, declaration);
        return output;
      }),
    declaration: (source) => {
      const declaration = declarations.get(source);
      return declaration === undefined
        ? Effect.fail(
            new Error("App declaration must be read after the captured build"),
          )
        : Effect.succeed(declaration);
    },
  };
}

/**
 * The root scratch files one App's build writes once (`wx`) and reads back:
 * its Vite output, single-file page and emitted definition. A shared pass
 * removes them after each App so the next App writes the same paths.
 */
const appScratchFiles = [
  ".publisher-output",
  ".publisher.html",
  ".fungi-built-definition.mjs",
] as const;

/**
 * The shared dependency phase for every App a pass builds from one capture:
 * each App's workspace build is derived and checked as its own build checks
 * it, then one frozen install hydrates all of them. The dependency compiler
 * loads TypeScript from each App's own `node_modules`, so every App must
 * resolve the same compiler before one App's emit may stand for another's.
 */
function prepareSharedWorkspace(
  snapshotPath: string,
  recipes: readonly PinnedRecipe[],
  options: LocalBuildExecutorOptions,
): Effect.Effect<SharedWorkspace, unknown> {
  return Effect.gen(function* () {
    const env = snapshotBuildEnvironment(snapshotPath);
    const run = (args: readonly string[]) =>
      runHtmlCommand(args, snapshotPath, env, "pnpm", options.onOutput);
    if ((yield* run(["--version"])).trim() !== "11.24.0")
      return yield* Effect.fail(new Error("Publisher requires pnpm 11.24.0"));
    const builds: WorkspaceBuild[] = [];
    for (const recipe of recipes) {
      if (
        recipe.kind === "source-html" ||
        recipe.kind === "bundled-html" ||
        recipe.format === "esm" ||
        !pinsCurrentToolchain(recipe)
      )
        return yield* Effect.fail(
          new Error("A shared pass builds only workspace Vite Apps"),
        );
      const html = yield* capturedWorkspaceBuild(
        snapshotPath,
        recipe.entry,
        run,
        recipe.backend?.entry ?? null,
      );
      yield* Effect.tryPromise({
        try: () => checkPinnedWorkspaceToolchain(snapshotPath, html, recipe),
        catch: (error) => error,
      });
      if (html.steps.some((step) => step.kind === "script"))
        return yield* Effect.fail(
          new Error(
            "This source builds a dependency with its package script, which only a Computer build runs",
          ),
        );
      builds.push(html);
    }
    const selectors = builds.flatMap(productionWorkspaceSelectors);
    const started = performance.now();
    yield* run([
      ...selectors,
      ...frozenSnapshotInstallArguments(
        options.packageStoreDirectory,
        options.packageCacheDirectory,
      ),
    ]);
    options.onPhase?.("install", performance.now() - started);
    yield* Effect.try(() =>
      sharedTypeScriptCompiler(
        snapshotPath,
        builds.map((html) => html.directory),
      ),
    );
    return { snapshotPath, selectors: new Set(selectors), compiled: new Set() };
  });
}

/**
 * Prepare several first-party Apps from one capture of one commit: one source
 * snapshot, one frozen install and each workspace TypeScript config compiled
 * once, then each App's stylesheets, page, declaration and backend in order.
 * Every App keeps its own recipe digest and the capture's provenance; the
 * first failure stops the pass.
 */
export function createLocalCandidatesPreparer(
  options: Readonly<{
    configs: readonly AppPublisherCoreConfigInput[];
    sourceCapture: SourceCapture;
    executor: Omit<LocalBuildExecutorOptions, "packageScripts">;
  }>,
): Readonly<{
  /** Prepare each configured App, in order, under its Release ID. */
  prepareCandidates: (
    releaseIds: readonly ReleaseId[],
  ) => Effect.Effect<readonly PreparedCandidate[], AppPublisherError>;
}> {
  const configs = options.configs.map(captureConfig);
  const prepareCandidates = (releaseIds: readonly ReleaseId[]) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (releaseIds.length !== configs.length)
          return yield* Effect.fail(new AppPublisherError("configuration"));
        const source = yield* options.sourceCapture
          .capture()
          .pipe(Effect.mapError(() => new AppPublisherError("source")));
        const shared = yield* prepareSharedWorkspace(
          source.snapshotPath,
          configs.map(({ recipe }) => recipe),
          options.executor,
        ).pipe(
          Effect.mapError((cause) => new AppPublisherError("build", { cause })),
        );
        const prepared: PreparedCandidate[] = [];
        for (const [index, config] of configs.entries()) {
          const releaseId = releaseIds[index];
          if (releaseId === undefined)
            return yield* Effect.fail(new AppPublisherError("configuration"));
          prepared.push(
            yield* createCapturedCandidatePreparer(config, {
              sourceCapture: { capture: () => Effect.succeed(source) },
              buildExecutor: createWorkspaceBuildExecutor(
                options.executor,
                shared,
              ),
            }).prepareCandidate(releaseId),
          );
          yield* Effect.tryPromise({
            try: () =>
              Promise.all(
                appScratchFiles.map((file) =>
                  rm(join(source.snapshotPath, file), {
                    recursive: true,
                    force: true,
                  }),
                ),
              ),
            catch: (cause) => new AppPublisherError("build", { cause }),
          });
        }
        return prepared;
      }),
    );
  return Object.freeze({ prepareCandidates });
}

/** The configured artifact directory as write-once immutable objects. */
function directoryArtifactObjects(
  artifactRoot: string,
  signal: AbortSignal,
): ImmutableArtifactObjects {
  const pathOf = (artifactRef: string) =>
    join(artifactRoot, artifactRef.slice("artifact:".length));
  return {
    async create(artifactRef, bytes) {
      try {
        await writeFile(pathOf(artifactRef), bytes, { flag: "wx", signal });
        return "created";
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "EEXIST"
        )
          return "exists";
        throw error;
      } finally {
        signal.throwIfAborted();
      }
    },
    async read(artifactRef) {
      return new Uint8Array(await readFile(pathOf(artifactRef)));
    },
  };
}

async function writeArtifact(
  output: BuildOutput,
  artifactRoot: string,
  signal: AbortSignal,
  assetPolicy: AssetBuildPolicy | undefined,
): Promise<StoredArtifact> {
  signal.throwIfAborted();
  await mkdir(artifactRoot, { recursive: true });
  return writeImmutableArtifact(
    output,
    directoryArtifactObjects(artifactRoot, signal),
    {
      // A local pack is one owner's private directory.
      owner: contentObjectOwner("local"),
      rootArtifactRef: parseArtifactRef(
        `artifact:${Buffer.from(randomBytes(16)).toString("hex")}`,
      ),
      assetPolicy,
    },
  );
}

/** Local proving adapter; the configured root is private and write-once. */
export function createLocalArtifactWriter(
  artifactRoot: string,
  assetPolicy?: AssetBuildPolicy,
): ArtifactWriter {
  return {
    write: (output) =>
      Effect.tryPromise({
        try: (signal) =>
          writeArtifact(output, artifactRoot, signal, assetPolicy),
        catch: () => new Error("Local immutable artifact write failed"),
      }),
  };
}

/** Local Git, recipe and artifact directory configuration with a Release catalog. */
export type LocalAppPublisherOptions = Readonly<{
  readonly config: unknown;
  readonly releaseCatalog: ReleaseCreator;
}>;

/** Construct the complete local proving adapter around the provider-neutral core. */
export function createLocalAppPublisher(
  options: LocalAppPublisherOptions,
): AppPublisher {
  let decoded: LocalConfig;
  try {
    decoded = Schema.decodeUnknownSync(localConfigSchema)(options.config);
  } catch {
    throw new AppPublisherError("configuration");
  }
  if (decoded.recipe.assets)
    throw new AppPublisherError("configuration", {
      cause: new Error(
        "Asset publication requires the native immutable object writer",
      ),
    });
  const repositoryPath = localRepositoryPath(decoded.source.repositoryPath);
  const artifactRoot = decoded.artifactRoot;
  const recipe = {
    entry: decoded.recipe.entry,
    backend: decoded.recipe.backend,
    maxOutputBytes: decoded.recipe.maxOutputBytes,
  };
  return createAppPublisher({
    config: { appId: decoded.appId, recipe },
    releaseCatalog: options.releaseCatalog,
    sourceCapture: createLocalSourceCapture(repositoryPath),
    buildExecutor: createLocalBuildExecutor(),
    artifactWriter: createLocalArtifactWriter(artifactRoot),
  });
}
