import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import * as Effect from "effect/Effect";
import type { AppSourceSharing } from "@fungi.computer/puffball/publisher";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import {
  appCapabilityIdSchema,
  ownerApprovedCapabilities,
} from "@fungi.computer/puffball/app";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import {
  installOnOyster,
  installationObservationSignal,
  completedInstallationResponse,
  type InstallationCompletion,
  type InstallationObservationBudget,
} from "./installation-client.js";
import {
  parseArtifactRef,
  parseReleaseId,
  parseSha256Digest,
  parseSourceRevision,
  type ArtifactRef,
  type Release,
  type Sha256Digest,
} from "@fungi.computer/puffball";
import {
  commitPreparedCandidate,
  createAppCandidatePreparer,
  createArtifactsSourceCapture,
  createFirstPartyAppSourceDistribution,
  createLocalArtifactWriter,
  createLocalBuildExecutor,
  createLocalCommitSourceCapture,
  normalizeAppPublisherRecipe,
  type AppPublisherCoreConfigInput,
  type SourceCapture,
  type LocalBuildExecutorOptions,
} from "./build.js";
import {
  templateSeedClaimSchema,
  type TemplateSeedClaim,
} from "./source/template-seed.js";
import { pushTemplateSource } from "./source/template-push.js";
import { sha256 } from "./release.js";
import type { InstallationOperation } from "./installation-operations.js";
export {
  InstallationObservationError,
  type InstallationCompletion,
} from "./installation-client.js";
export {
  installationOperationSchema,
  type InstallationOperation,
} from "./installation-operations.js";

/** One committed repository and its canonical App build recipe. */
export type PackOptions = Readonly<{
  /** The App's ID, `app_<name>`. */
  appId: string;
  /** The Release ID; defaults to `rel_<commit prefix>`. */
  releaseId?: string;
  /** Repository root; all recipe paths are relative to this captured root. */
  sourceDirectory: string;
  /** Exact committed source, `git:<full commit SHA>`; dirty files are not inputs. */
  sourceRevision: string;
  /** The same pinned recipe input accepted by `oyster/build`. */
  recipe: AppPublisherCoreConfigInput["recipe"];
  /** Optional local pnpm content store used by the captured source compiler. */
  packageStoreDirectory?: string;
  /** Host-hydrated metadata for a cache-only frozen install. */
  packageCacheDirectory?: string;
  /** Where to write `release.json` and the immutable `artifacts/` directory. */
  outDirectory: string;
  /** Interrupt local preparation and await its owned scratch/process cleanup. */
  signal?: AbortSignal;
}>;

/** A packed Release on disk. */
export type PackedRelease = Readonly<{
  release: Release;
  /** Every artifact file by reference. */
  artifacts: readonly Readonly<{ artifactRef: ArtifactRef; path: string }>[];
}>;

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

async function packCapturedSource(
  options: Omit<PackOptions, "sourceDirectory">,
  sourceCapture: SourceCapture,
): Promise<PackedRelease> {
  options.signal?.throwIfAborted();
  const revision = parseSourceRevision(options.sourceRevision);
  const out = resolve(options.outDirectory);
  const artifactsDirectory = join(out, "artifacts");
  let buildOptions: LocalBuildExecutorOptions = {};
  if (options.packageStoreDirectory !== undefined)
    buildOptions = {
      ...buildOptions,
      packageStoreDirectory: options.packageStoreDirectory,
    };
  if (options.packageCacheDirectory !== undefined)
    buildOptions = {
      ...buildOptions,
      packageCacheDirectory: options.packageCacheDirectory,
    };
  const preparer = createAppCandidatePreparer({
    config: { appId: options.appId, recipe: options.recipe },
    sourceCapture,
    buildExecutor: createLocalBuildExecutor(buildOptions),
  });
  const packed = await Effect.runPromiseExit(
    Effect.gen(function* () {
      const prepared = yield* Effect.scoped(
        preparer.prepareCandidate(
          parseReleaseId(
            options.releaseId ??
              `rel_${revision.slice("git:".length, "git:".length + 12)}`,
          ),
        ),
      );
      // These are local artifact writes, not host installation admission.
      // Settle them before the caller may remove its output directory.
      return yield* Effect.uninterruptible(
        commitPreparedCandidate(prepared, {
          artifactWriter: createLocalArtifactWriter(
            artifactsDirectory,
            options.recipe.assets,
          ),
          releaseCatalog: { createRelease: (value) => Promise.resolve(value) },
        }),
      );
    }),
    { signal: options.signal },
  );
  if (Exit.isFailure(packed)) {
    // Scope cleanup defects must not disappear behind a simultaneous build failure.
    const defect = packed.cause.reasons.find(Cause.isDieReason);
    if (defect !== undefined) throw defect.defect;
    if (Cause.hasInterruptsOnly(packed.cause)) options.signal?.throwIfAborted();
    throw Cause.squash(packed.cause);
  }
  const release = packed.value;
  options.signal?.throwIfAborted();
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, "release.json"),
    `${Schema.encodeUnknownSync(Schema.fromJsonString(releaseSchema))(release)}\n`,
  );
  options.signal?.throwIfAborted();
  const artifacts = (await filesUnder(artifactsDirectory)).map((path) => ({
    artifactRef: parseArtifactRef(
      `artifact:${relative(artifactsDirectory, path)}`,
    ),
    path,
  }));
  return { release, artifacts };
}

/** Build an exact local Git commit with the canonical compiler and artifact writer. */
export async function packRelease(
  options: PackOptions,
): Promise<PackedRelease> {
  return packCapturedSource(
    options,
    createLocalCommitSourceCapture(
      resolve(options.sourceDirectory),
      parseSourceRevision(options.sourceRevision),
    ),
  );
}

/**
 * Capture an Artifacts Git commit, build its Release, upload it to an Oyster,
 * and install it, or switch an existing installation to it
 * ({@link installRelease}).
 * `waitMs` starts with the upload/observation phase after packing; a supplied
 * caller signal also interrupts packing and retains its original lifetime.
 */
export async function installFromSource(
  input: Readonly<{
    appId: string;
    releaseId?: string;
    recipe: PackOptions["recipe"];
    /** Credential-free trusted Artifacts Git URL and its exact committed source. */
    source: Readonly<{ remote: string; token: string; sourceRevision: string }>;
    packageStoreDirectory?: string;
    /** Destination Oyster origin. */
    url: string;
    /** Destination Oyster owner key; distinct from the source Git credential. */
    key: string;
    installationId: string;
  }> &
    InstallationObservationBudget,
): Promise<Response> {
  const outDirectory = await mkdtemp(join(tmpdir(), "oyster-source-release-"));
  try {
    let options: Omit<PackOptions, "sourceDirectory"> = {
      appId: input.appId,
      recipe: input.recipe,
      sourceRevision: input.source.sourceRevision,
      outDirectory,
    };
    if (input.signal !== undefined)
      options = { ...options, signal: input.signal };
    if (input.releaseId !== undefined)
      options = { ...options, releaseId: input.releaseId };
    if (input.packageStoreDirectory !== undefined)
      options = {
        ...options,
        packageStoreDirectory: input.packageStoreDirectory,
      };
    await packCapturedSource(
      options,
      createArtifactsSourceCapture({
        ...input.source,
        sourceRevision: parseSourceRevision(input.source.sourceRevision),
      }),
    );
    let installation: Parameters<typeof installRelease>[0] = {
      directory: outDirectory,
      url: input.url,
      key: input.key,
      installationId: input.installationId,
    };
    if (input.waitMs !== undefined)
      installation = { ...installation, waitMs: input.waitMs };
    if (input.signal !== undefined)
      installation = { ...installation, signal: input.signal };
    return await installRelease(installation);
  } finally {
    await rm(outDirectory, { recursive: true, force: true });
  }
}

/** The Release `release.json` names, as read and uploaded. */
export type UploadedRelease = Schema.Schema.Type<typeof releaseSchema>;

/** Read a built Release directory and upload its artifacts; uploads are idempotent. */
async function uploadRelease(
  input: Readonly<{
    directory: string;
    url: string;
    key: string;
    signal: AbortSignal;
  }>,
) {
  const directory = resolve(input.directory);
  const release = Schema.decodeUnknownSync(
    Schema.fromJsonString(releaseSchema),
  )(await readFile(join(directory, "release.json"), "utf8"));
  const authorization = { Authorization: `Bearer ${input.key}` };
  for (const file of await filesUnder(join(directory, "artifacts"))) {
    const bytes = new Uint8Array(await readFile(file));
    const artifactRef = `artifact:${relative(join(directory, "artifacts"), file)}`;
    const digest: Sha256Digest = parseSha256Digest(await sha256(bytes));
    const response = await fetch(
      new URL(
        `/api/artifacts/${encodeURIComponent(artifactRef)}?digest=${digest}`,
        input.url,
      ),
      {
        method: "PUT",
        headers: authorization,
        body: bytes,
        signal: input.signal,
      },
    );
    if (!response.ok)
      throw new Error(
        `Artifact upload failed (${String(response.status)}): ${artifactRef}`,
      );
  }
  return release;
}

const releasePreviewSchema = Schema.Struct({
  name: Schema.String,
  /** What installing it as a starter grants besides what installing grants. */
  defaults: Schema.optional(Schema.Array(appCapabilityIdSchema)),
  capabilities: Schema.Array(appCapabilityIdSchema),
  /** Full access a built-in App comes with; older Oysters do not say. */
  builtInAccess: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(ownerApprovedCapabilities)),
  ),
  /** Set when this Release would update an existing installation. */
  update: Schema.NullOr(
    Schema.Struct({
      installationId: Schema.String,
      needsApproval: Schema.Array(appCapabilityIdSchema),
    }),
  ),
});

/**
 * Ask the Oyster what installing a Release it already holds would request,
 * and whether it would update an existing installation.
 */
export async function previewBuiltRelease(
  input: Readonly<{
    url: string;
    key: string;
    release: UploadedRelease;
    installationId?: string | undefined;
    /** Setup installs one of its starter Apps. */
    defaultApp?: boolean;
    signal?: AbortSignal | undefined;
  }>,
) {
  const init: RequestInit = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      release: input.release,
      installationId: input.installationId,
      ...(input.defaultApp === true && { defaultApp: true }),
    }),
  };
  if (input.signal !== undefined) init.signal = input.signal;
  const response = await fetch(
    new URL("/api/installations/preview", input.url),
    init,
  );
  if (!response.ok)
    throw new Error(
      `Install preview failed (${String(response.status)}): ${await response.text()}`,
    );
  return Schema.decodeUnknownSync(releasePreviewSchema)(await response.json());
}

/**
 * Upload one built Release and preview it, so an owner can confirm several
 * Releases once before any install.
 */
export async function previewRelease(
  input: Readonly<{
    directory: string;
    url: string;
    key: string;
    installationId?: string | undefined;
  }>,
) {
  const signal = installationObservationSignal({});
  const release = await uploadRelease({ ...input, signal });
  return {
    ...(await previewBuiltRelease({ ...input, release, signal })),
    release,
  };
}

/**
 * Upload a packed Release to an Oyster and install it. The host installs a
 * new installation (201) or switches an existing one to this Release (200),
 * keeping its state. Uploads precede admission; this helper then waits for the
 * correlated terminal owner receipt, not merely the HTTP acknowledgement.
 * Uploads and observation share the caller signal or explicit `waitMs`; absent
 * either, the installer owns a twenty-minute default. Expiry does not cancel
 * admitted work and is reported as an unconfirmed observation, not refusal.
 */
export async function installRelease(
  input: Readonly<{
    directory: string;
    url: string;
    /** The Oyster owner key. */
    key: string;
    /** The trial CLI requests this only for its first-run Hello and Tourtois. */
    firstRunUiCheck?: boolean;
    /** Setup installs one of its starter Apps; the Oyster checks which. */
    defaultApp?: boolean;
    installationId?: string;
    /** The owner asked for this App by name: switch it on again if they had
     * removed it. Without it a removed App takes the Release and stays off. */
    addBack?: true;
    /** The Release `previewRelease` already read and uploaded; skips both. */
    uploaded?: UploadedRelease;
    /** Report owner-correlated admission without shortening the completion wait. */
    onAdmitted?: (operation: InstallationOperation) => void;
    /** Runs once with the completed operation, before the response is made. */
    onCompleted?: (operation: InstallationCompletion) => Promise<void>;
  }> &
    InstallationObservationBudget,
): Promise<Response> {
  // One installer budget for uploads + observation, not an App authority grant.
  const signal = installationObservationSignal(input);
  signal.throwIfAborted();
  const release = input.uploaded ?? (await uploadRelease({ ...input, signal }));
  let installation: Parameters<typeof installOnOyster>[0] = {
    url: input.url,
    key: input.key,
    release,
    installationId: input.installationId ?? release.appId.replaceAll("_", "-"),
    signal,
  };
  if (input.addBack === true) installation = { ...installation, addBack: true };
  if (input.firstRunUiCheck === true)
    installation = { ...installation, firstRunUiCheck: true };
  if (input.defaultApp === true)
    installation = { ...installation, defaultApp: true };
  if (input.onAdmitted !== undefined)
    installation = { ...installation, onAdmitted: input.onAdmitted };
  const operation = await installOnOyster(installation);
  await input.onCompleted?.(operation);
  return completedInstallationResponse(operation);
}

/** Project one exact first-party commit's editable source, `git push` it to
 * an Oyster's own template for that App, and claim the pushed head, so
 * `APPS.fork` and Computer builds can later read it. The operator owner key
 * authenticates both; it reaches Git only through its config environment and
 * no provider credential ever leaves the Oyster. Answers the claim response:
 * `{ kind: "recorded" | "existing", receipt }` on success. */
export async function publishSource(
  input: Readonly<{
    appId: string;
    sourceSharing?: AppSourceSharing;
    entry: string;
    repositoryPath: string;
    sourceRevision: string;
    recipe: PackOptions["recipe"];
    url: string;
    key: string;
  }>,
): Promise<Response> {
  const revision = parseSourceRevision(input.sourceRevision);
  const distribution = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const source = yield* createLocalCommitSourceCapture(
          resolve(input.repositoryPath),
          revision,
        ).capture();
        return yield* createFirstPartyAppSourceDistribution({
          appId: input.appId,
          entry: input.entry,
          source,
        });
      }),
    ),
  );
  const app = encodeURIComponent(input.appId);
  const authorization = `Bearer ${input.key}`;
  const { seedRevision } = await pushTemplateSource({
    appId: input.appId,
    sourceRevision: revision,
    files: distribution.files,
    remote: new URL(`/api/apps/${app}/source.git`, input.url).href,
    headers: { Authorization: authorization },
  });
  const claim: TemplateSeedClaim = {
    appId: distribution.appId,
    sourceRevision: revision,
    sourceTreeDigest: distribution.sourceTreeDigest,
    seedRevision,
    // The template pins the same captured recipe its forks build with.
    recipe: normalizeAppPublisherRecipe({
      appId: input.appId,
      recipe: input.recipe,
    }).recipe,
  };
  if (input.sourceSharing !== undefined)
    Object.assign(claim, { sourceSharing: input.sourceSharing });
  return fetch(new URL(`/api/apps/${app}/source`, input.url), {
    method: "PUT",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(
      Schema.encodeUnknownSync(templateSeedClaimSchema)(claim),
    ),
  });
}
