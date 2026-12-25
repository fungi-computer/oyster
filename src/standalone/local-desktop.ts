import { createHash } from "node:crypto";
import * as Data from "effect/Data";
import { CleanupError } from "../build/process-group.js";
// Starter Apps for the local Oyster trial. The trial starts a local Computer
// for files and commands. Tourtois uses its prebuilt public Release; other
// starters use the ordinary local packer. Tourtois is the home installation;
// its shell is approved the same way `install-apps` does.
import { runGit } from "../build/local-build.js";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadEntry, x as extract } from "tar";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import * as z from "zod";
import { installRelease, packRelease } from "../pack.js";
import type { UiBootCheckOutcome } from "../boot-gate.js";
import { reportUiCheck } from "../installation-client.js";
import { appBuildRecipe, readBuildManifest } from "../build/build-manifest.js";
import { installationSchema } from "@fungi.computer/nacre/app-permissions";
import { oysterAppUpdatesSchema } from "@fungi.computer/nacre/app-permissions";
import { isWaitingForOwner } from "../instance-refusal.js";
import {
  standaloneAppSet,
  starterName,
  type StarterApp,
} from "../starter-apps.js";

const repositoryUrl = (app: StarterApp) =>
  `https://github.com/fungi-computer/${app.repository}.git`;

const versionManifest = z.object({ version: z.string().min(1) });

/**
 * The release tag the App repositories carry for this Oyster: `v<version>`.
 * An Oyster at X gets the App versions that were released with X, never the
 * repository's newest commit.
 */
export async function starterReleaseTag(): Promise<string> {
  const { version } = versionManifest.parse(
    JSON.parse(
      await readFile(join(import.meta.dirname, "../../package.json"), "utf8"),
    ),
  );
  return `v${version}`;
}

/** Git's own words stay in the cause, for the terminal. */
export class StarterSourceError extends Error {
  override readonly name = "StarterSourceError";
  constructor(app: string, tag: string, options: ErrorOptions) {
    super(
      `${app} has no release ${tag} to install; it is published with each Oyster release.`,
      options,
    );
  }
}

/** The git arguments that fetch one starter App at its release tag. */
export function starterCloneArguments(
  app: StarterApp,
  tag: string,
  destination: string,
): readonly string[] {
  return [
    "clone",
    "--quiet",
    "--depth=1",
    `--branch=${tag}`,
    repositoryUrl(app),
    destination,
  ];
}

/** The Tourtois desktop, which `oyster try` installs before anything else. */
export const desktopApp = requireStarter("tourtois");

function requireStarter(installationId: string): StarterApp {
  const found = standaloneAppSet.find(
    (app) => app.installationId === installationId,
  );
  if (found === undefined)
    throw new Error(`${installationId} is not a starter App`);
  return found;
}

const installationRowsSchema = z.array(installationSchema);
export type DesktopReadiness =
  "ready" | "approval-required" | "disabled" | "deleted" | "unavailable";

const git = async (cwd: string, args: readonly string[], signal: AbortSignal) =>
  new TextDecoder().decode(await runGit(args, cwd, signal, process.env)).trim();

const setupFactsSchema = z.object({ models: z.enum(["ready", "missing"]) });

/** Whether the Oyster has a model its Agents can answer with (`GET /api/setup`). Read-only. */
export async function localModelSetup(
  input: Readonly<{ url: string; key: string; signal?: AbortSignal }>,
): Promise<"ready" | "missing" | "unknown"> {
  const request: RequestInit = {
    headers: { Authorization: `Bearer ${input.key}` },
  };
  if (input.signal !== undefined) request.signal = input.signal;
  let response: Response;
  try {
    response = await fetch(new URL("/api/setup", input.url), request);
  } catch (cause) {
    // A stop is not "unknown"; any other read failure only means no message.
    input.signal?.throwIfAborted();
    console.error("The Oyster's setup could not be read", cause);
    return "unknown";
  }
  if (!response.ok) return "unknown";
  const parsed = setupFactsSchema.safeParse(await response.json());
  return parsed.success ? parsed.data.models : "unknown";
}

/** Whether an installation of this id is saved on the Oyster. Read-only. */
export async function localStarterInstalled(
  input: Readonly<{
    url: string;
    key: string;
    installationId: string;
    signal?: AbortSignal;
  }>,
): Promise<boolean> {
  const request: RequestInit = {
    headers: { Authorization: `Bearer ${input.key}` },
  };
  if (input.signal !== undefined) request.signal = input.signal;
  const response = await fetch(
    new URL("/api/installations", input.url),
    request,
  );
  if (!response.ok)
    throw new Error(
      `Installation read failed (HTTP ${String(response.status)}).`,
    );
  return installationRowsSchema
    .parse(await response.json())
    .some((row) => row.installationId === input.installationId);
}

/** The commit each `v<version>` tag of one starter repository points at. */
export function starterTagCommits(
  listing: string,
): ReadonlyMap<string, string> {
  const commits = new Map<string, string>();
  for (const line of listing.split("\n")) {
    const [commit, ref] = line.split("\t");
    const match = /^refs\/tags\/(v[^^]+)(\^\{\})?$/u.exec(ref ?? "");
    // An annotated tag lists its own object first and its commit as `^{}`.
    if (
      commit &&
      match?.[1] &&
      (match[2] !== undefined || !commits.has(match[1]))
    )
      commits.set(match[1], commit);
  }
  return commits;
}

/**
 * Whether a saved starter is an untouched release from an older Oyster: built
 * from another `v<version>` tag's commit, not this Oyster's. A revision that
 * is in no tag is the owner's own edit, and stays theirs.
 */
export function isOlderStarterRelease(
  sourceRevision: string,
  tag: string,
  commits: ReadonlyMap<string, string>,
): boolean {
  const current = commits.get(tag);
  if (current === undefined || sourceRevision === `git:${current}`)
    return false;
  return [...commits.values()].some(
    (commit) => sourceRevision === `git:${commit}`,
  );
}

/** How long the release tags may take to list before the saved App is kept. */
const tagCheckTimeoutMilliseconds = 10_000;

/**
 * Whether this machine's saved copy of a starter App was released by an older
 * Oyster than this one, so it would run against a host it was not built for.
 * When the release tags cannot be listed (offline, GitHub down, too slow) the
 * saved App is kept and `warn` names the App and why, once. Read-only.
 */
export async function savedStarterIsOlder(
  app: StarterApp,
  input: Readonly<{
    url: string;
    key: string;
    signal?: AbortSignal;
    warn: (check: { app: string; reason: string }) => void;
  }>,
  repository: string = repositoryUrl(app),
  timeoutMilliseconds: number = tagCheckTimeoutMilliseconds,
): Promise<boolean> {
  const signal = input.signal ?? new AbortController().signal;
  const response = await fetch(new URL("/api/installations", input.url), {
    headers: { Authorization: `Bearer ${input.key}` },
    signal,
  });
  if (!response.ok)
    throw new Error(
      `Installation read failed (HTTP ${String(response.status)}).`,
    );
  const saved = installationRowsSchema
    .parse(await response.json())
    .find((row) => row.installationId === app.installationId);
  if (saved?.status !== "enabled") return false;
  const timeout = AbortSignal.timeout(timeoutMilliseconds);
  let listing: string;
  try {
    listing = await git(
      tmpdir(),
      ["ls-remote", "--tags", repository, "refs/tags/v*"],
      AbortSignal.any([signal, timeout]),
    );
  } catch (cause) {
    // A stop of the trial is not a failed check.
    signal.throwIfAborted();
    const reason = timeout.aborted
      ? `timed out after ${String(timeoutMilliseconds / 1000)}s`
      : cause instanceof Error
        ? cause.message.replaceAll(/\s+/gu, " ").trim()
        : String(cause);
    input.warn({ app: app.displayName, reason });
    return false;
  }
  const tag = await starterReleaseTag();
  const commits = starterTagCommits(listing);
  if (
    !isOlderStarterRelease(
      saved.release.artifact.provenance.sourceRevision,
      tag,
      commits,
    )
  )
    return false;
  // This Oyster's own release may already be waiting for the owner, or have
  // been declined: building and offering it again would change nothing.
  const updates = await fetch(new URL("/api/app-updates", input.url), {
    headers: { Authorization: `Bearer ${input.key}` },
    signal,
  });
  if (!updates.ok)
    throw new Error(`App update read failed (HTTP ${String(updates.status)}).`);
  return !oysterAppUpdatesSchema
    .parse(await updates.json())
    .updates.some(
      (held) =>
        held.installationId === app.installationId &&
        held.sourceRevision === `git:${String(commits.get(tag))}`,
    );
}

/** The host-owned entry decides whether the saved desktop may run. Read-only. */
export async function localDesktopState(
  input: Readonly<{ url: string; key: string; signal?: AbortSignal }>,
): Promise<DesktopReadiness | "missing"> {
  const request: RequestInit = {
    headers: { Authorization: `Bearer ${input.key}` },
  };
  if (input.signal !== undefined) request.signal = input.signal;
  const response = await fetch(
    new URL("/api/installations", input.url),
    request,
  );
  if (!response.ok)
    throw new Error(
      `Desktop installation read failed (HTTP ${String(response.status)}).`,
    );
  const rows = installationRowsSchema.parse(await response.json());
  const installed = rows.find((row) => row.installationId === "tourtois");
  if (installed === undefined) return "missing";
  if (installed.status === "disabled") return "disabled";
  if (installed.status === "deleted") return "deleted";
  const entry = await fetch(
    new URL(
      `/ui-entry/tourtois/${encodeURIComponent(installed.release.releaseId)}/shell.js`,
      input.url,
    ),
    input.signal === undefined ? undefined : { signal: input.signal },
  );
  if (entry.ok) return "ready";
  return entry.status === 403 ? "approval-required" : "unavailable";
}

/** A prebuilt desktop refused before any bytes are uploaded to Oyster. */
export class PrebuiltDesktopError extends Data.TaggedError(
  "PrebuiltDesktopError",
)<{
  readonly reason:
    | "not_found"
    | "http"
    | "rate_limited"
    | "network"
    | "metadata"
    | "integrity"
    | "revision"
    | "archive";
  readonly message: string;
  readonly cause?: unknown;
}> {}

const githubReleaseSchema = z.object({
  assets: z.array(z.object({ name: z.string(), digest: z.string().nullish() })),
});
const githubCommitSchema = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const githubDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const desktopGithubApi = "https://api.github.com/repos/fungi-computer/tourtois";

async function desktopBytes(
  url: string,
  tag: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  try {
    const response = await fetch(url, { signal });
    if (response.status === 403)
      throw new PrebuiltDesktopError({
        reason: "rate_limited",
        message: "GitHub is rate-limiting downloads; try again in an hour.",
      });
    if (response.status === 422)
      throw new PrebuiltDesktopError({
        reason: "not_found",
        message: `This Oyster version has no Tourtois release tag (${tag}).`,
      });
    if (!response.ok)
      throw new PrebuiltDesktopError({
        reason: response.status === 404 ? "not_found" : "http",
        message:
          response.status === 404
            ? `Tourtois has no prebuilt release ${tag} to install.`
            : `Tourtois ${tag} could not be downloaded: GitHub answered HTTP ${String(response.status)}. Try again when GitHub is available.`,
      });
    return new Uint8Array(await response.arrayBuffer());
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof PrebuiltDesktopError) throw cause;
    throw new PrebuiltDesktopError({
      reason: "network",
      message: `Tourtois ${tag} could not be downloaded. Check your connection and try again.`,
      cause,
    });
  }
}

async function desktopMetadata<T>(
  url: string,
  schema: z.ZodType<T>,
  tag: string,
  signal: AbortSignal,
): Promise<T> {
  const bytes = await desktopBytes(url, tag, signal);
  try {
    return schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (cause) {
    throw new PrebuiltDesktopError({
      reason: "metadata",
      message: `GitHub returned invalid verification metadata for Tourtois ${tag}. No App was installed.`,
      cause,
    });
  }
}

/** Verify GitHub's upload-time digest and the tag's commit before installing. */
async function fetchDesktopRelease(
  directory: string,
  tag: string,
  signal: AbortSignal,
): Promise<void> {
  // Establish that a release exists before asking GitHub to resolve its tag.
  // Otherwise a fast commits-API 422 can hide the release lookup's 404.
  const metadata = await desktopMetadata(
    `${desktopGithubApi}/releases/tags/${encodeURIComponent(tag)}`,
    githubReleaseSchema,
    tag,
    signal,
  );
  // The commits API peels annotated tags as well as lightweight tags.
  const commit = await desktopMetadata(
    `${desktopGithubApi}/commits/${encodeURIComponent(`tags/${tag}`)}`,
    githubCommitSchema,
    tag,
    signal,
  );
  const published = githubDigestSchema.safeParse(
    metadata.assets.find((asset) => asset.name === "tourtois.release.tgz")
      ?.digest,
  );
  if (!published.success)
    throw new PrebuiltDesktopError({
      reason: "metadata",
      message: `Tourtois ${tag} has no published SHA-256 for its prebuilt archive. No App was installed.`,
    });
  const bytes = await desktopBytes(
    `https://github.com/fungi-computer/tourtois/releases/download/${encodeURIComponent(tag)}/tourtois.release.tgz`,
    tag,
    signal,
  );
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (digest !== published.data)
    throw new PrebuiltDesktopError({
      reason: "integrity",
      message: `The downloaded Tourtois ${tag} archive does not match its published SHA-256. No App was installed.`,
    });
  try {
    await mkdir(directory, { recursive: true });
    await pipeline(
      Readable.from([bytes]),
      extract({
        cwd: directory,
        strict: true,
        filter: (path, entry) =>
          entry instanceof ReadEntry &&
          (entry.type === "File" || entry.type === "Directory") &&
          (path === "release.json" ||
            path === "artifacts" ||
            path.startsWith("artifacts/")),
      }),
      { signal },
    );
    const release = Schema.decodeUnknownSync(
      Schema.fromJsonString(releaseSchema),
    )(await readFile(join(directory, "release.json"), "utf8"));
    if (release.appId !== desktopApp.appId)
      throw new PrebuiltDesktopError({
        reason: "archive",
        message: "The prebuilt Tourtois release belongs to another App.",
      });
    if (release.artifact.provenance.sourceRevision !== `git:${commit.sha}`)
      throw new PrebuiltDesktopError({
        reason: "revision",
        message: `The prebuilt Tourtois ${tag} release was built from a different commit than its version tag. No App was installed.`,
      });
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof PrebuiltDesktopError) throw cause;
    throw new PrebuiltDesktopError({
      reason: "archive",
      message: `The prebuilt Tourtois ${tag} archive could not be read. No App was installed.`,
      cause,
    });
  }
}

/** Install Tourtois's prebuilt Release, or build another starter from source. */
export async function installLocalStarter(
  app: StarterApp,
  input: Readonly<{
    /** Explicit trial first-run intent; ignored for an existing installation. */
    firstRunUiCheck?: boolean;
    url: string;
    key: string;
    packageStoreDirectory: string;
    signal?: AbortSignal;
    beforeInstall?: () => Promise<void>;
    onProgress?: (step: string) => void;
    /** The installed Release's recorded UI check, once the install settles. */
    onUiCheck?: (outcome: UiBootCheckOutcome) => void;
  }>,
): Promise<"installed" | "waiting"> {
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const scratch = await mkdtemp(join(tmpdir(), `oyster-${app.repository}-`));
  try {
    const canonical = await realpath(scratch);
    signal.throwIfAborted();
    const source = join(canonical, app.repository);
    const tag = await starterReleaseTag();
    input.onProgress?.(`fetching ${app.displayName} ${tag}`);
    const release = join(scratch, "release");
    if (app.installationId === desktopApp.installationId) {
      await fetchDesktopRelease(release, tag, signal);
    } else {
      await git(
        canonical,
        starterCloneArguments(app, tag, source),
        signal,
      ).catch((cause: unknown) => {
        throw new StarterSourceError(starterName(app), tag, { cause });
      });
      const commit = await git(source, ["rev-parse", "HEAD"], signal);
      input.onProgress?.(`building ${app.displayName}`);
      await packRelease({
        appId: app.appId,
        sourceDirectory: source,
        sourceRevision: `git:${commit}`,
        packageStoreDirectory: input.packageStoreDirectory,
        recipe: appBuildRecipe(
          readBuildManifest(
            await git(source, ["show", `${commit}:package.json`], signal),
          ),
          "",
        ),
        outDirectory: release,
        signal,
      });
    }
    input.onProgress?.("waiting for Oyster");
    await input.beforeInstall?.();
    signal.throwIfAborted();
    input.onProgress?.(`uploading and installing ${app.displayName}`);
    const response = await installRelease({
      directory: release,
      url: input.url,
      key: input.key,
      installationId: app.installationId,
      signal,
      defaultApp: true,
      ...(input.firstRunUiCheck === true && { firstRunUiCheck: true }),
      onCompleted: reportUiCheck(input.onUiCheck),
    });
    // The saved App keeps running; its owner answers on the Oyster's own page.
    if (await isWaitingForOwner(response)) return "waiting";
    if (!response.ok)
      throw new Error(
        `${app.installationId} install failed (${String(response.status)})`,
      );
    return "installed";
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(
      (cause: unknown) => {
        throw new CleanupError("App scratch cleanup failed", { cause });
      },
    );
  }
}
