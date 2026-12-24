import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAppPublisherRecipe } from "../src/build/effect.ts";
import * as Effect from "effect/Effect";
import * as build from "../src/build/local-build.ts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";

test("an external npm App uses the canonical HTML and backend builder without a monorepo entry", () => {
  const captured = normalizeAppPublisherRecipe({
    appId: "app_starter",
    recipe: {
      kind: "source-html",
      entry: "index.html",
      assetBase: "./",
      assets: {
        maxManifestBytes: 1048576,
        maxObjects: 1024,
        maxObjectBytes: 16777216,
        maxTotalBytes: 67108864,
      },
      maxOutputBytes: 67108864,
      backend: {
        entry: "src/backend/index.ts",
        exportName: "MyApp",
        compatibilityDate: "2026-09-04",
        runtime: { kind: "durable-facet", stateSchema: 1 },
      },
    },
  });
  assert.equal(captured.recipe.kind, "source-html");
  assert.equal(captured.recipe.entry, "index.html");
  assert.equal(captured.recipe.backend.entry, "src/backend/index.ts");
  assert.equal(captured.recipe.toolchain.vite, "8.2.2");
});

test("local App authoring captures saved files without changing customer Git history or capturing secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-authoring-"));
  try {
    await mkdir(join(directory, "src"));
    await writeFile(
      join(directory, "src/main.ts"),
      'export const message = "Saved edit";',
    );
    await writeFile(join(directory, ".dev.vars"), "TEST_LOCAL_VALUE=private");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const source = yield* build
            .createLocalDirectorySourceCapture(directory)
            .capture();
          yield* Effect.tryPromise(async () => {
            assert.equal(
              await readFile(join(source.snapshotPath, "src/main.ts"), "utf8"),
              'export const message = "Saved edit";',
            );
            await assert.rejects(
              readFile(join(source.snapshotPath, ".dev.vars")),
              { code: "ENOENT" },
            );
            await assert.rejects(readFile(join(directory, ".git/HEAD")), {
              code: "ENOENT",
            });
          });
        }),
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an npm App builds with Oyster's own npm, whatever npm the person has", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oyster-own-npm-"));
  const path = process.env.PATH;
  try {
    const bin = join(directory, "bin");
    const app = join(directory, "app");
    await mkdir(bin);
    await mkdir(app);
    // The npm that Node 24.24 brings; it must never be asked.
    await writeFile(join(bin, "npm"), "#!/bin/sh\necho 11.21.3\n", {
      mode: 0o755,
    });
    await writeFile(
      join(app, "package.json"),
      JSON.stringify({ name: "my-app", version: "1.0.0" }),
    );
    await writeFile(join(app, "index.html"), "<!doctype html>");
    process.env.PATH = `${bin}:${path}`;
    const { recipe } = normalizeAppPublisherRecipe({
      appId: "app_starter",
      recipe: {
        kind: "source-html",
        entry: "index.html",
        assetBase: "./",
        assets: {
          maxManifestBytes: 1024,
          maxObjects: 2,
          maxObjectBytes: 1024,
          maxTotalBytes: 1048576,
        },
        maxOutputBytes: 1048576,
        backend: null,
      },
    });
    const failure = await Effect.runPromise(
      Effect.flip(
        Effect.scoped(
          Effect.gen(function* () {
            const source = yield* build
              .createLocalDirectorySourceCapture(app)
              .capture();
            return yield* build
              .createLocalBuildExecutor()
              .build(source, recipe);
          }),
        ),
      ),
    );
    // The install ran and names npm's own reason: this App has no lockfile.
    assert.equal(failure.code, "EUSAGE");
    assert.match(failure.message, /package-lock\.json/u);
    assert.doesNotMatch(failure.message, /complete log/u);
  } finally {
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  }
});
