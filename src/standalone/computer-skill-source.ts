import type { FilesPort } from "@fungi.computer/knapsack";
import {
  admitSkill,
  maximumDirectoryEntries,
  maximumFileBytes,
  newSkillAdmission,
  parseSkill,
  skillCatalogOf,
  skillDiagnostic,
  skillExplanation,
  skillFileSchema,
  SkillSourceError,
} from "@fungi.computer/shiitake-extensions/skills/discovery";
import type {
  SkillCatalog,
  SkillCatalogRequest,
  SkillSource,
} from "@fungi.computer/shiitake-extensions/skills/source";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { platformSkillFiles } from "../platform-skills.generated.js";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { z } from "zod";
import type { ComputerWork } from "../computer-work.js";

/** Each Files call this source makes is its own invocation. */
const skillIds = defineIdFamily({
  family: "computer-skills",
  version: 1,
  kinds: { execution: { prefix: "skill_exec" } },
});

/**
 * Skills on an Agent's own Computer. Discovery follows the same rules Local
 * applies on a disk (frontmatter, naming, bounds, first name wins): this
 * module only walks and reads folders through the Computer's Files port, and
 * the port, not this code, confines every path to the Computer's workspace.
 */

/** One attached Computer, as the Agent reaches it. */
export type SkillComputer = Readonly<{
  /** Its attachment: another attachment is another place to search. */
  id: string;
  name: string;
  port: FilesPort;
}>;

/** The built-in skills this build bundles, by folder name. */
export type PlatformSkillName =
  (typeof platformSkillFiles)[number]["path"] extends infer Path
    ? Path extends `${infer Name}/${string}`
      ? Name
      : never
    : never;

/**
 * The built-in skills a self-hosted Oyster lists: those whose tools it has. The
 * cloud browser exists only where the Oyster binds one.
 */
export const standalonePlatformSkills = (
  host: Readonly<{ cloudBrowser: boolean }>,
): readonly PlatformSkillName[] => [
  "debug-fungi",
  "fungible-computing",
  "make-media",
  "setup-fungi",
  ...(host.cloudBrowser ? (["use-cloud-browser"] as const) : []),
  "use-execute",
  "use-fungi-apps",
];

/** Built-in skills have no Computer path; this prefix says so. */
const builtInDirectory = (name: string) => `built-in: ${name}`;

/** Where the Computer keeps skills, searched in this order; the first name wins. */
const skillRoots = [".fungi/skills", ".agents/skills"] as const;
/** What a person is told when no skill is installed on the Computer. */
export const computerSkillsEmpty =
  "No skills are installed; put one at .agents/skills/<name>/SKILL.md on the Computer.";

const nameLength = z.string().min(1);
const segments = (path: string) => path.split("/").filter(Boolean);
const fileName = (path: string) => segments(path).at(-1) ?? "";
const directoryOf = (path: string) =>
  `/${segments(path).slice(0, -1).join("/")}`;

/** The model's view of a skill file: bare when one Computer, else a computer:// locator. */
function located(computer: string, path: string, several: boolean): string {
  return several
    ? `computer://${encodeURIComponent(computer)}${path.startsWith("/") ? path : `/${path}`}`
    : path;
}

/** Read one whole file or refuse it plainly: oversized, not text, or unreadable. */
async function readWhole(
  port: FilesPort,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  let page;
  try {
    page = await port.read(
      { path, offset: 0, limit: maximumFileBytes },
      invocation(signal),
    );
  } catch (cause) {
    signal.throwIfAborted();
    throw new SkillSourceError("Skill file cannot be read", { cause });
  }
  if (!("content" in page))
    throw new SkillSourceError("Skill file is not text");
  if (page.truncated)
    throw new SkillSourceError("Skill file exceeds the 128 KiB bound");
  return page.content;
}

function invocation(signal: AbortSignal) {
  return {
    executionId: skillIds.execution.generate(),
    deadlineAt: null,
    signal,
  };
}

type Diagnostics = ReturnType<typeof newSkillAdmission>["diagnostics"];

/** A path that is not there, as every Files host reports it. */
const missingPath = z.object({ code: z.literal("ENOENT") });

/** Skill folders under one root of one Computer, found by their SKILL.md. */
async function findSkillFiles(
  port: FilesPort,
  root: string,
  signal: AbortSignal,
): Promise<
  Readonly<{
    files: readonly string[];
    diagnostics: Diagnostics;
    answered: boolean;
  }>
> {
  signal.throwIfAborted();
  const diagnostics: Diagnostics = [];
  let found;
  try {
    found = await port.glob(
      { path: root, pattern: "**/SKILL.md", limit: 256 },
      invocation(signal),
    );
  } catch (cause) {
    // A Computer without the folder, or one the Agent may not search, has no skills here.
    signal.throwIfAborted();
    const answered = missingPath.safeParse(cause).success;
    return { files: [], diagnostics, answered };
  }
  if (found.truncated !== null)
    diagnostics.push(
      skillDiagnostic(
        root,
        "bound",
        "Skill discovery exceeds its 256-skill search bound",
      ),
    );
  const files: string[] = [];
  for (const row of found.results) {
    if (row.type === "directory") continue;
    const inside = row.path.startsWith("/") ? row.path : `/${row.path}`;
    const relative = segments(inside).slice(segments(root).length);
    // Like Local: dot folders and node_modules are not searched.
    if (
      relative
        .slice(0, -1)
        .some((part) => part.startsWith(".") || part === "node_modules")
    ) {
      diagnostics.push(
        skillDiagnostic(
          inside,
          "skipped",
          "Dot directories and node_modules are not searched",
        ),
      );
      continue;
    }
    files.push(inside);
  }
  return { files: files.sort(), diagnostics, answered: true };
}

/** How many skill files one search reads at the same time. */
const readsAtOnce = 8;

/** One skill file: its frontmatter, or why it does not count. */
type SearchedSkill = Readonly<{
  /** Not its port: that ends when the Computer is attached again. */
  computerId: string;
  path: string;
  parsed: Exit.Exit<ReturnType<typeof parseSkill>["metadata"], unknown>;
}>;
type Search = Readonly<{
  /** False when a Computer could not answer, so the next request asks again. */
  complete: boolean;
  diagnostics: Diagnostics;
  /** In search order: the first of a name wins. */
  skills: readonly SearchedSkill[];
}>;

/** All folders side by side, then their files; the answer keeps the search order. */
async function searchComputers(
  computers: readonly SkillComputer[],
  signal: AbortSignal,
): Promise<Search> {
  const roots = await Promise.all(
    computers.flatMap((computer) =>
      skillRoots.map(async (root) => ({
        computer,
        ...(await findSkillFiles(computer.port, root, signal)),
      })),
    ),
  );
  const read = ({
    computer,
    path,
  }: {
    computer: SkillComputer;
    path: string;
  }) =>
    Effect.tryPromise({
      try: async () =>
        parseSkill(
          await readWhole(computer.port, path, signal),
          fileName(directoryOf(path)),
        ).metadata,
      catch: (cause) => cause,
    }).pipe(
      Effect.exit,
      Effect.map((parsed): SearchedSkill => ({
        computerId: computer.id,
        path,
        parsed,
      })),
    );
  const skills = await Effect.runPromise(
    Effect.forEach(
      roots.flatMap(({ computer, files }) =>
        files.map((path) => ({ computer, path })),
      ),
      read,
      { concurrency: readsAtOnce },
    ),
  );
  signal.throwIfAborted();
  return {
    complete:
      roots.every((root) => root.answered) &&
      skills.every(({ parsed }) => !unanswered(parsed)),
    diagnostics: roots.flatMap((root) => root.diagnostics),
    skills,
  };
}

/** The Computer did not answer; text it did answer with stays wrong until edited. */
function unanswered(parsed: SearchedSkill["parsed"]): boolean {
  if (Exit.isSuccess(parsed)) return false;
  const error = Cause.squash(parsed.cause);
  return (
    error instanceof SkillSourceError &&
    error.cause !== undefined &&
    !missingPath.safeParse(error.cause).success
  );
}

/** One run's search, good until the Agent works on a Computer again. */
type RunSearch = Readonly<{
  commandId: string;
  revision: string;
  found: Search;
}>;
/** Sessions whose last search is kept; an older one just searches again. */
const keptSearches = 32;

/** One bundled file's text, or a plain refusal. */
function bundled(path: string): string {
  const file = platformSkillFiles.find((candidate) => candidate.path === path);
  if (file === undefined)
    throw new SkillSourceError("Built-in skill file does not exist");
  return file.content;
}

/** A built-in skill's body or one supporting file, read from the bundle. */
function readPlatform(
  name: string,
  folder: PlatformSkillName,
  file: string | undefined,
) {
  const selected = file ?? "SKILL.md";
  const content = bundled(`${folder}/${selected}`);
  const prefix = `${folder}/`;
  const supportingFiles =
    selected === "SKILL.md"
      ? platformSkillFiles
          .map((candidate) => candidate.path)
          .filter(
            (path) => path.startsWith(prefix) && path !== `${prefix}SKILL.md`,
          )
          .map((path) => path.slice(prefix.length))
          .sort()
      : [];
  if (selected === "SKILL.md") {
    const parsed = parseSkill(content, folder);
    if (parsed.metadata["disable-model-invocation"])
      throw new Error(`Hidden skill: ${name}`);
    return {
      name,
      file: selected,
      content: parsed.body,
      baseDirectory: builtInDirectory(folder),
      supportingFiles,
    };
  }
  return {
    name,
    file: selected,
    content,
    baseDirectory: builtInDirectory(folder),
    supportingFiles,
  };
}

/** Discover and load the skills on the Agent's attached Computers. */
export function createComputerSkillSource(
  options: Readonly<{
    /**
     * The Computers this Session's run may use now; read at each discovery. A
     * host that refuses a Session its Computers answers with none.
     */
    computers: (sessionId: string) => Promise<readonly SkillComputer[]>;
    /**
     * Counts the Agent's own work on its Computers. A run searches once and
     * again after this moved, so a skill it has just written works at once.
     */
    work: Pick<ComputerWork, "count">;
    /**
     * Built-in skills this host offers, after the Computers' own: a Computer
     * skill of the same name wins and discovery records the collision.
     */
    platform: readonly PlatformSkillName[];
    /** Whether this Session is offered the built-in skills; absent means yes. */
    builtIns?: ((sessionId: string) => boolean | Promise<boolean>) | undefined;
    /** Resolve this accepted work's current host-owned guidance audience. */
    memberGuidance: (sessionId: string, commandId: string) => Promise<boolean>;
  }>,
): SkillSource {
  type Found =
    | Readonly<{ kind: "computer"; computer: SkillComputer; location: string }>
    | Readonly<{ kind: "platform"; folder: PlatformSkillName }>;
  const setupAllowed = async (request: SkillCatalogRequest): Promise<boolean> =>
    request.requester?.kind === "person" ||
    (request.requester?.kind === "work" &&
      request.requester.commandId !== null &&
      (await options.memberGuidance(
        request.sessionId,
        request.requester.commandId,
      )));
  const searches = new Map<string, RunSearch>();
  /** Only a run's own requests share a search; a person's always looks again. */
  const search = async (
    request: SkillCatalogRequest,
    computers: readonly SkillComputer[],
    again: boolean,
  ): Promise<Search> => {
    const { sessionId, signal, requester } = request;
    if (requester?.kind !== "work" || requester.commandId === null)
      return searchComputers(computers, signal);
    const { commandId } = requester;
    const revision = JSON.stringify([
      options.work.count(),
      computers.map(({ id }) => id),
    ]);
    const kept = searches.get(sessionId);
    if (!again && kept?.commandId === commandId && kept.revision === revision)
      return kept.found;
    const found = await searchComputers(computers, signal);
    searches.delete(sessionId);
    if (!found.complete) return found;
    searches.set(sessionId, { commandId, revision, found });
    for (const oldest of searches.keys()) {
      if (searches.size <= keptSearches) break;
      searches.delete(oldest);
    }
    return found;
  };
  const scan = async (request: SkillCatalogRequest, again = false) => {
    const { sessionId, signal } = request;
    const computers = await options.computers(sessionId);
    const several = computers.length > 1;
    const state = newSkillAdmission();
    signal.throwIfAborted();
    const searched = await search(request, computers, again);
    const attached = new Map(computers.map((each) => [each.id, each]));
    const homes = new Map<string, Found>();
    state.diagnostics.push(...searched.diagnostics);
    for (const { computerId, path, parsed } of searched.skills) {
      const computer = attached.get(computerId);
      if (computer === undefined) continue;
      const skillPath = located(computer.name, path, several);
      if (Exit.isFailure(parsed)) {
        const cause = Cause.squash(parsed.cause);
        state.diagnostics.push({
          path: skillPath,
          reason: "invalid",
          message: skillExplanation(cause, "Skill metadata or file is invalid"),
          cause,
        });
        continue;
      }
      const metadata = parsed.value;
      const before = state.skills.length;
      admitSkill(state, {
        metadata,
        directoryName: fileName(directoryOf(path)),
        skillPath,
        location: skillPath,
        displayLocation: skillPath,
        origin: { kind: "project" },
      });
      if (state.skills.length > before)
        homes.set(metadata.name, {
          kind: "computer",
          computer,
          location: path,
        });
    }
    const builtIns = (await options.builtIns?.(sessionId)) ?? true;
    const platform = builtIns ? options.platform : [];
    const setup =
      !platform.includes("setup-fungi") || (await setupAllowed(request));
    for (const name of platform) {
      if (name === "setup-fungi" && !setup) continue;
      const path = `${name}/SKILL.md`;
      const skillPath = `${builtInDirectory(name)}/SKILL.md`;
      try {
        const { metadata } = parseSkill(bundled(path), name);
        const before = state.skills.length;
        admitSkill(state, {
          metadata,
          directoryName: name,
          skillPath,
          location: skillPath,
          displayLocation: skillPath,
          origin: { kind: "platform" },
        });
        if (state.skills.length > before)
          homes.set(metadata.name, { kind: "platform", folder: name });
      } catch (cause) {
        state.diagnostics.push({
          path: skillPath,
          reason: "invalid",
          message: skillExplanation(cause, "Skill metadata or file is invalid"),
          cause,
        });
      }
    }
    if (state.skills.length === 0 && state.diagnostics.length === 0)
      state.diagnostics.push(
        skillDiagnostic(
          ".agents/skills",
          "empty",
          "No skill folders on the Computer",
        ),
      );
    return { catalog: skillCatalogOf(state), homes } as const;
  };
  return {
    catalog: async (request): Promise<SkillCatalog> =>
      (await scan(request)).catalog,
    read: async (request) => {
      const { name, file, signal } = request;
      nameLength.parse(name);
      let { catalog, homes } = await scan(request);
      // A person or another Agent may have added it since this run's search.
      if (!homes.has(name)) ({ catalog, homes } = await scan(request, true));
      const home = homes.get(name);
      const found = catalog.skills.find((skill) => skill.name === name);
      if (home === undefined || found === undefined)
        throw new Error(`Unknown or hidden skill: ${name}`);
      if (home.kind === "platform") {
        if (home.folder === "setup-fungi" && !(await setupAllowed(request)))
          throw new Error(`Unknown or hidden skill: ${name}`);
        return readPlatform(
          name,
          home.folder,
          file === undefined ? undefined : skillFileSchema.parse(file),
        );
      }
      const baseDirectory = directoryOf(home.location);
      const selected =
        file === undefined ? "SKILL.md" : skillFileSchema.parse(file);
      const content = await readWhole(
        home.computer.port,
        `${baseDirectory}/${selected}`,
        signal,
      );
      if (selected !== "SKILL.md")
        return {
          name,
          file: selected,
          content,
          baseDirectory,
          supportingFiles: [],
        };
      const parsed = parseSkill(content, fileName(baseDirectory));
      if (parsed.metadata["disable-model-invocation"])
        throw new Error(`Hidden skill: ${name}`);
      const listed = await home.computer.port.glob(
        { path: baseDirectory, pattern: "**/*", limit: 256 },
        invocation(signal),
      );
      if (
        listed.truncated !== null ||
        listed.results.length > maximumDirectoryEntries
      )
        throw new SkillSourceError(
          "Skill supporting files exceed the entry bound",
        );
      const prefix = `${baseDirectory}/`;
      const supportingFiles = listed.results
        .filter((row) => row.type !== "directory")
        .map((row) => (row.path.startsWith("/") ? row.path : `/${row.path}`))
        .filter((path) => path.startsWith(prefix) && path !== home.location)
        .map((path) => path.slice(prefix.length))
        .sort();
      return {
        name,
        file: selected,
        content: parsed.body,
        baseDirectory,
        supportingFiles,
      };
    },
  };
}
