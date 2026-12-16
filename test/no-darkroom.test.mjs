import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

const previewEntry = "@fungi.computer/darkroom/file-preview";

test("Oyster core uses only the catalog-free preview entry; standalone composes Media", async () => {
  const options = {
    bundle: true,
    packages: "external",
    platform: "neutral",
    external: ["cloudflare:*", "node:*"],
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  };
  const core = await build({
    ...options,
    entryPoints: [
      fileURLToPath(new URL("../dist/workers.js", import.meta.url)),
    ],
  });
  const imports = [
    ...new Set(
      Object.values(core.metafile.inputs)
        .flatMap((input) => input.imports)
        .filter(
          (entry) =>
            entry.external && entry.path.startsWith("@fungi.computer/darkroom"),
        )
        .map((entry) => entry.path),
    ),
  ];
  assert.deepEqual(imports, [previewEntry]);
  const preview = await build({
    ...options,
    entryPoints: [fileURLToPath(import.meta.resolve(previewEntry))],
  });
  assert.equal(
    Object.keys(preview.metafile.inputs).some((path) =>
      /\/darkroom\/dist\/(?:model-catalog|index)\.js$/u.test(path),
    ),
    false,
    "The shared preview controller must not load the Media model catalogue",
  );
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.ok(manifest.dependencies["@fungi.computer/darkroom"]);
  for (const dependencies of [
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ])
    assert.equal(dependencies?.["@fungi.computer/darkroom"], undefined);
});
