import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { shellChunkGroups } from "../../src/build/snapshot-programs/shell-chunks.js";

const files = {
  // Two lazy imports, as Tourtois has: the desktop and its Settings chrome.
  "shell.js": `export const mountShell = async () => (await import("./desktop.js")).mount();
export const mountPlatformControls = async () => (await import("./controls.js")).mount();`,
  "desktop.js": `import { shared } from "./shared.js";
import { deep } from "./deep.js";
import "./desktop.css";
export const mount = () => [shared, deep, () => import("./later.js")];`,
  "controls.js": `import { shared } from "./shared.js";
export const mount = () => ["controls-only", shared];`,
  "shared.js": `import { deep } from "./deep.js";
export const shared = ["shared-part", deep];`,
  "deep.js": `export const deep = ["deep-part", Math.random()];`,
  "later.js": `import { deep } from "./deep.js";
export const later = ["later-view", deep];`,
  "desktop.css": `.desktop { color: red; }`,
};

it("puts everything the desktop needs at once into one file and leaves the rest apart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-shell-chunks-"));
  try {
    for (const [name, text] of Object.entries(files))
      await writeFile(join(directory, name), text);
    const entry = join(directory, "shell.js");
    const result = await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      base: "./",
      build: {
        write: false,
        rolldownOptions: {
          input: { shell: entry },
          preserveEntrySignatures: "exports-only",
          output: {
            codeSplitting: { groups: shellChunkGroups(entry) },
            entryFileNames: "shell.js",
            chunkFileNames: "[name].js",
          },
        },
      },
    });
    if (Array.isArray(result) || !("output" in result))
      throw new Error("Expected one build");
    const chunks = new Map(
      result.output.flatMap((file) =>
        file.type === "chunk" ? [[file.fileName, file] as const] : [],
      ),
    );
    const holding = (text: string) =>
      [...chunks.values()]
        .filter(({ code }) => code.includes(text))
        .map(({ fileName }) => fileName);
    expect(holding("shared-part")).toEqual(["desktop.js"]);
    expect(holding("deep-part")).toEqual(["desktop.js"]);
    expect(holding("controls-only")).not.toContain("desktop.js");
    expect(holding("later-view")).not.toContain("desktop.js");
    // Importing shell.js must not run the desktop: only a lazy import names it.
    const shell = chunks.get("shell.js");
    expect(shell?.exports).toEqual(["mountPlatformControls", "mountShell"]);
    expect(shell?.imports).not.toContain("desktop.js");
    expect(shell?.dynamicImports).toContain("desktop.js");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
