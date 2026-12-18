// Local qualification: project each App's editable source distribution from
// one committed revision, commit it as its own repository (as a Team template
// or fork would hold it), then build that repository with Oyster's captured
// builder. The App's own manifest declares its build policy; Oyster derives
// the steps from the distribution's package graph alone.
import assert from "node:assert/strict";
import console from "node:console";
import { channel } from "node:diagnostics_channel";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { TextDecoder, parseArgs } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parseReleaseId, parseSourceRevision } from "@fungi.computer/puffball";
import {
  appBuildRecipe,
  readBuildManifest,
  createAppCandidatePreparer,
  createFirstPartyAppSourceDistribution,
  createLocalBuildExecutor,
  createLocalCommitSourceCapture,
  repositoryEnvironment,
} from "../dist/build.js";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const git = (cwd, args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: repositoryEnvironment(),
  }).trim();
const revision = parseSourceRevision(
  `git:${git(repository, ["rev-parse", "HEAD"])}`,
);
const store = execFileSync("pnpm", ["store", "path"], {
  cwd: repository,
  encoding: "utf8",
}).trim();
// Each App's page and backend, built together as one publication.
const apps = {
  tourtois: ["apps/tourtois/index.html", "Tourtois"],
  bonsai: ["apps/bonsai/web/index.html", "BonsaiApp"],
  inkcap: ["apps/inkcap/index.html", "Inkcap"],
  shed: ["apps/shed/index.html", "Shed"],
  prints: ["apps/prints/index.html", "Prints"],
  trellis: ["apps/trellis/index.html", "Trellis"],
};
// Trellis ships one inlined page (vite-plugin-singlefile); the rest split assets.
const singleFile = new Set(["trellis"]);
const names = Object.keys(apps);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "project-only": { type: "boolean", default: false } },
});
const selected =
  positionals[0] === undefined
    ? names
    : [Schema.decodeUnknownSync(Schema.Literals(names))(positionals[0])];

for (const name of selected) {
  const [entry, exportName] = apps[name];
  const appId = `app_${name}`;
  const distribution = await Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        createLocalCommitSourceCapture(repository, revision).capture(),
        (source) =>
          createFirstPartyAppSourceDistribution({ appId, source, entry }),
      ),
    ),
  );
  const notice = distribution.files.find((file) => file.path === "LICENSE");
  assert.ok(notice, "projected App source must retain its license notice");
  assert.equal(
    new TextDecoder().decode(notice.contents),
    await readFile(join(repository, "LICENSE"), "utf8"),
  );
  const rootPackage = distribution.files.find(
    (file) => file.path === "package.json",
  );
  assert.ok(rootPackage, "Projected repository has a root package.json");
  const manifest = readBuildManifest(
    new TextDecoder().decode(rootPackage.contents),
  );
  assert.equal(
    manifest.fungi.appId,
    appId,
    "Root metadata carries the projected App identity",
  );
  const recipe = appBuildRecipe(manifest, "");
  assert.equal(
    recipe.entry,
    entry,
    "Root recipe addresses the projected entry",
  );
  assert.equal(recipe.backend?.exportName, exportName);
  if (values["project-only"]) {
    console.log(
      "PASS " +
        name +
        ": projected root App identity/recipe; candidate build UNRUN (--project-only)",
    );
    continue;
  }
  const template = await mkdtemp(join(tmpdir(), `oyster-${name}-source-`));
  // Observe the actual captured build. The frozen install prepares the tree.
  // Running a fixed compiler should not start the package manager again.
  const children = channel("child_process");
  const compilers = [];
  const observe = ({ process: child }) => {
    child.once("spawn", () => {
      if (
        child.spawnargs.some(
          (arg) =>
            arg.endsWith("/.publisher-build.mjs") ||
            arg.endsWith("/.publisher-dependencies.mjs"),
        )
      )
        compilers.push(child.spawnfile);
    });
  };
  children.subscribe(observe);
  try {
    for (const file of distribution.files) {
      const target = join(template, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.contents);
    }
    git(template, ["init", "--quiet", "--initial-branch=main"]);
    git(template, ["add", "--all"]);
    git(template, [
      "-c",
      "user.name=Source distribution proof",
      "-c",
      "user.email=proof@example.invalid",
      "commit",
      "--quiet",
      "--message",
      `Seed ${name} from ${revision}`,
    ]);
    const seed = parseSourceRevision(
      `git:${git(template, ["rev-parse", "HEAD"])}`,
    );
    const started = Date.now();
    const prepared = await Effect.runPromise(
      Effect.scoped(
        createAppCandidatePreparer({
          config: {
            appId,
            recipe,
          },
          sourceCapture: createLocalCommitSourceCapture(template, seed),
          buildExecutor: createLocalBuildExecutor({
            packageStoreDirectory: store,
          }),
        }).prepareCandidate(parseReleaseId(`rel_${name}source`)),
      ),
    );
    assert.ok(compilers.length > 0, "observed the captured UI compiler");
    for (const command of compilers)
      assert.equal(
        command,
        process.execPath,
        "launch fixed compilers directly with Node",
      );
    assert.notEqual(prepared.output.kind, "backend");
    const ui = prepared.output.ui.content;
    const decoder = new TextDecoder();
    const uncompiled = /@(?:source|theme|utility|plugin|apply)\b/;
    let assetCount = 1;
    if (singleFile.has(name)) {
      assert.equal(ui.kind, "html", `${name}: single-file page build`);
      const page = decoder.decode(ui.bytes);
      assert.match(page, /<style\b/u, `${name}: inlines its stylesheet`);
      assert.doesNotMatch(page, uncompiled, `${name}: inlined CSS is compiled`);
    } else {
      assert.equal(ui.kind, "assets", `${name}: split asset build`);
      const paths = ui.assets.map((asset) => asset.path);
      assetCount = paths.length;
      assert.ok(paths.includes("/index.html"), `${name}: emits index.html`);
      const stylesheets = ui.assets.filter((asset) =>
        asset.path.endsWith(".css"),
      );
      assert.ok(stylesheets.length > 0, `${name}: emits a stylesheet`);
      for (const stylesheet of stylesheets)
        assert.doesNotMatch(
          decoder.decode(stylesheet.bytes),
          uncompiled,
          `${name}: ${stylesheet.path} is compiled`,
        );
    }
    console.log(
      `PASS ${name}: ${distribution.files.length} source files, ${assetCount} assets, ${Math.round((Date.now() - started) / 1000)}s`,
    );
  } finally {
    children.unsubscribe(observe);
    await rm(template, { recursive: true, force: true });
  }
}
