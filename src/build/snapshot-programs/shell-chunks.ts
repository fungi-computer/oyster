import type { Rolldown } from "vite";

/**
 * How a shell App's files are cut. Its host fetches `shell.js`, then follows
 * the imports one level at a time, so every extra file and level is a wait
 * before the desktop's first paint. Everything the first lazy import of
 * `entry` needs at once becomes one file, `desktop`; later views stay separate
 * files. What `entry` itself imports stays apart in `shell-loader`, so
 * importing `shell.js` runs nothing of the desktop.
 */
export function shellChunkGroups(entry: string) {
  let desktop: ReadonlySet<string> | undefined;
  const desktopModules = (context: Rolldown.ChunkingContext) => {
    const modules = new Set(
      context.getModuleInfo(entry)?.dynamicallyImportedIds.slice(0, 1),
    );
    // A Set also visits what is added while it is walked.
    for (const id of modules)
      for (const imported of context.getModuleInfo(id)?.importedIds ?? [])
        modules.add(imported);
    return modules;
  };
  return [
    {
      debugName: "shell-loader",
      priority: 1,
      name: (id: string, context: Rolldown.ChunkingContext) =>
        context.getModuleInfo(entry)?.importedIds.includes(id) === true
          ? "shell-loader"
          : null,
    },
    {
      debugName: "desktop",
      name: (id: string, context: Rolldown.ChunkingContext) =>
        (desktop ??= desktopModules(context)).has(id) ? "desktop" : null,
    },
  ];
}
