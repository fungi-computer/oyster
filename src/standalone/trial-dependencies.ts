import { findPackageJSON } from "node:module";
import {
  readFile,
  realpath,
  mkdir,
  mkdtemp,
  lstat,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import cmdShim from "cmd-shim";
import * as z from "zod";
import { TryError, systemFailureCode } from "./try-error.js";
import { CleanupError } from "../build/process-group.js";

const ownManifestSchema = z.object({
  version: z.string(),
  dependencies: z
    .object({ wrangler: z.string(), pnpm: z.string() })
    .catchall(z.string()),
  peerDependencies: z
    .object({ react: z.string(), "react-dom": z.string() })
    .catchall(z.string()),
});
export type TrialOwnManifest = z.infer<typeof ownManifestSchema>;
const runtimePackages = ["@fungi.computer/oyster", "wrangler", "pnpm"] as const;

async function ownPackageDirectory(): Promise<string> {
  const base = import.meta.url;
  try {
    const metadata = findPackageJSON("@fungi.computer/oyster", base);
    if (metadata === undefined)
      throw new TryError(
        "package_metadata_failed",
        `Oyster metadata is unavailable (resolution base: ${base}).`,
      );
    // Bun can link individual files: resolve the metadata file before taking
    // its parent, so replacing a project link cannot delete the fetched tree.
    return dirname(await realpath(metadata));
  } catch (cause) {
    if (cause instanceof TryError) throw cause;
    throw new TryError(
      "package_metadata_failed",
      `Oyster metadata is unavailable (resolution base: ${base}).`,
      "",
      { cause },
    );
  }
}

async function readPackageMetadata<T extends z.ZodType>(
  directory: string,
  schema: T,
): Promise<z.output<T>> {
  const path = join(directory, "package.json");
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (cause) {
    throw new TryError(
      "package_metadata_failed",
      `Cannot read runtime package metadata at ${path}.`,
      "",
      { cause },
    );
  }
}

export async function readTrialOwnManifest(
  packageDirectory?: string,
): Promise<TrialOwnManifest> {
  return readPackageMetadata(
    packageDirectory ?? (await ownPackageDirectory()),
    ownManifestSchema,
  );
}

/** Deployable source metadata; trying it reuses the already fetched runtime. */
export type TrialProjectManifest = {
  name: string;
  private: true;
  type: "module";
  scripts: { start: string };
  dependencies: Readonly<Record<string, string>>;
};
export function trialProjectManifest(
  own: TrialOwnManifest,
): TrialProjectManifest {
  return {
    name: "my-oyster",
    private: true,
    type: "module",
    // The folder keeps the version it was made with; `latest` runs the current one.
    scripts: { start: "npx @fungi.computer/oyster@latest try" },
    dependencies: {
      "@fungi.computer/oyster": own.version,
      react: own.peerDependencies.react,
      "react-dom": own.peerDependencies["react-dom"],
      pnpm: own.dependencies.pnpm,
      wrangler: own.dependencies.wrangler,
    },
  };
}

export async function resolveTrialPackageDirectories(
  packageDirectory?: string,
): Promise<Readonly<Record<string, string>>> {
  const root = packageDirectory ?? (await ownPackageDirectory());
  const base = pathToFileURL(join(root, "package.json"));
  return Object.fromEntries(
    await Promise.all(
      runtimePackages.map(async (name): Promise<[string, string]> => {
        try {
          const metadata =
            name === "@fungi.computer/oyster"
              ? join(root, "package.json")
              : findPackageJSON(name, base);
          if (metadata === undefined)
            throw new TryError(
              "package_metadata_failed",
              `Missing runtime dependency ${name} (resolution base: ${base.href}).`,
            );
          return [name, dirname(await realpath(metadata))];
        } catch (cause) {
          if (cause instanceof TryError) throw cause;
          throw new TryError(
            "package_metadata_failed",
            `Cannot resolve runtime dependency ${name} (resolution base: ${base.href}).`,
            "",
            { cause },
          );
        }
      }),
    ),
  );
}

/** Link the verified fetched packages, preserving their own resolution context.
 * No registry access, archive extraction, install scripts, or package manager.
 * npm's maintained cmd-shim owns Windows launchers and shebang handling. */
export async function prepareTrialRuntime(
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const packages = await resolveTrialPackageDirectories();
  const modules = join(directory, "node_modules");
  try {
    const existing = await lstat(modules).catch((cause: unknown) => {
      if (systemFailureCode(cause) === "ENOENT") return undefined;
      throw cause;
    });
    if (existing?.isSymbolicLink()) await rm(modules, { force: true });
    await mkdir(modules, { recursive: true });
    for (const [name, target] of Object.entries(packages)) {
      signal.throwIfAborted();
      const link = join(modules, name);
      const current = await realpath(link).catch((cause: unknown) => {
        if (systemFailureCode(cause) === "ENOENT") return undefined;
        throw cause;
      });
      if (current === target) continue;
      await mkdir(dirname(link), { recursive: true });
      const stage = await mkdtemp(join(dirname(link), ".oyster-runtime-"));
      try {
        const candidate = join(stage, "package");
        await symlink(
          target,
          candidate,
          process.platform === "win32" ? "junction" : "dir",
        );
        signal.throwIfAborted();
        await rm(link, { recursive: true, force: true });
        await rename(candidate, link);
      } finally {
        await rm(stage, { recursive: true, force: true }).catch(
          (cause: unknown) => {
            throw new CleanupError("Trial runtime link cleanup failed", {
              cause,
            });
          },
        );
      }
    }
    const identities = await Promise.all(
      Object.entries(packages).map(async ([name, location]) => ({
        location,
        manifest: await readPackageMetadata(
          location,
          z.object({
            name: z.literal(name),
            version: z.string(),
            bin: z.record(z.string(), z.string()),
          }),
        ),
      })),
    );
    signal.throwIfAborted();
    await Promise.all(
      identities.flatMap(({ location, manifest }) =>
        Object.entries(manifest.bin).map(([name, entry]) =>
          cmdShim(join(location, entry), join(modules, ".bin", name)),
        ),
      ),
    );
    signal.throwIfAborted();
  } catch (cause) {
    if (signal.aborted || cause instanceof CleanupError) throw cause;
    throw TryError.from(cause);
  }
}
