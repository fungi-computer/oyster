import { Buffer } from "node:buffer";
import console from "node:console";
import { bundleTrialComputer } from "./bundle-trial-computer.mjs";
// Prepare the published CLI, shared SDK, declarations and runtime assets.
import { build } from "esbuild";
import { rollup, VERSION } from "rollup";
import { dts } from "rollup-plugin-dts";
import ts from "typescript";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { builtinModules, findPackageJSON, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as z from "zod";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const nativeExternal = [
  "wrangler",
  "esbuild",
  "@napi-rs/keyring",
  "sql.js",
  "sharp",
  "miniflare",
];
const identityExternal = [
  "effect",
  "zod",
  "@fungi.computer/cairn",
  "@fungi.computer/mycelium",
  "@fungi.computer/puffball",
  "@fungi.computer/capnweb",
  "hono",
];
// These actual public import boundaries choose different Node/Worker shims.
// Keep that choice with the final consumer while sharing Oyster constructors.
const conditionalExternal = [
  "@modelcontextprotocol/server",
  "@modelcontextprotocol/client",
  "@octokit/webhooks-methods",
  "unicorn-magic",
  "axios",
  "@aws-sdk/client-bedrock-runtime",
  "@smithy/node-http-handler",
  "http-proxy-agent",
  "https-proxy-agent",
];
// The existing local builder reaches these CommonJS packages through pnpm.
// Their static builtin require calls need their original Node module context;
// the shared SDK graph cannot inject node:module into browser entry points.
const nodeCjsExternal = [
  "minipass",
  "ssri",
  "bole",
  "split2",
  "graceful-fs",
  "write-file-atomic",
  "isexe",
  "@zkochan/which",
  "which",
  "cross-spawn",
  "follow-redirects",
  "safe-buffer",
  "to-buffer",
  "sha.js",
  "@oozcitak/url",
  "xmlbuilder2",
  "node-webpmux",
];
// These packages omit their upstream license texts from the npm archives.
// Retain their original packages when no verified source supplement is owned.
const noticeExternal = [
  "@nangohq/node",
  "@cfworker/json-schema",
  "clean-git-ref",
  "diff3",
];
const basePackages = [
  ...noticeExternal,
  ...nativeExternal,
  ...identityExternal,
  ...conditionalExternal,
  "@fungi.computer/cordyceps",
  "react",
  "react-dom",
  // Base UI's store reaches React through this CommonJS shim. React stays
  // external, so the shim stays real for the consumer's bundler to resolve.
  "use-sync-external-store",
];
const realPackages = [...basePackages, ...nodeCjsExternal];
// These published declarations contain intentional optional type probes that
// TypeScript understands but declaration bundlers cannot resolve as modules.
const declarationExternal = ["@anthropic-ai/sdk", "openai"];
const environmentTypes = ["@cloudflare/workers-types"];
const nodeBanner = {
  js: "import { createRequire as __oysterCreateRequire } from 'node:module';\nimport { fileURLToPath as __oysterFilePath } from 'node:url';\nconst require = __oysterCreateRequire(import.meta.url);\nconst __filename = __oysterFilePath(import.meta.url);",
};
const bare = (specifier) =>
  !specifier.startsWith(".") &&
  !isAbsolute(specifier) &&
  !specifier.startsWith("#") &&
  !isBuiltin(specifier) &&
  !specifier.startsWith("bun:") &&
  !specifier.startsWith("cloudflare:");
const preserve = (specifier) =>
  isBuiltin(specifier) ||
  specifier.startsWith("bun:") ||
  specifier.startsWith("cloudflare:") ||
  specifier.startsWith("@types/") ||
  [...realPackages, ...declarationExternal, ...environmentTypes].some(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
const contained = (root, path) => {
  const tail = relative(root, path);
  return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`);
};
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n");

// Retained from apps/tui/scripts/package-notices.mjs: a package scope can be
// an unnamed {type: "module"} stub, so notices belong to its named ancestor.
async function namedPackageOwner(path) {
  for (
    let directory = dirname(path);
    directory !== dirname(directory);
    directory = dirname(directory)
  ) {
    try {
      const metadata = await json(join(directory, "package.json"));
      if (metadata.name) return { directory, ...metadata };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (directory === repository) break;
  }
  throw new Error(`No named package owns bundle input ${path}`);
}

// TypeScript owns syntax in audits. Embedded source-code string constants do
// not become fake executable import.meta sites.
function syntaxEvidence(ts, path, text) {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const imports = [];
  const locators = [];
  const urls = [];
  const cjsBuiltins = [];
  const record = (specifier) => {
    imports.push(specifier);
  };
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      record(node.moduleSpecifier.text);
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      record(node.argument.literal.text);
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteral(node.moduleReference.expression)
    )
      record(node.moduleReference.expression.text);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      isBuiltin(node.arguments[0].text)
    )
      cjsBuiltins.push(node.arguments[0].text);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    )
      record(node.arguments[0].text);
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
    ) {
      const position = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      urls.push({ property: node.name.text, line: position.line + 1 });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "resolve" &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const owner = node.expression.expression;
      if (
        (ts.isIdentifier(owner) && owner.text === "require") ||
        (ts.isCallExpression(owner) &&
          ts.isIdentifier(owner.expression) &&
          owner.expression.text === "createRequire")
      )
        locators.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return {
    imports,
    locators,
    urls,
    cjsBuiltins,
    typeReferences: source.typeReferenceDirectives.map((item) => item.fileName),
  };
}

export async function bundleOysterPackage({ source, stage, output, truffle }) {
  source = await realpath(source);
  stage = await realpath(stage);
  output = resolve(output);
  truffle = await realpath(truffle);
  if (
    [stage, truffle].some(
      (input) => contained(input, output) || contained(output, input),
    ) ||
    contained(output, source) ||
    (contained(source, output) &&
      !contained(join(source, ".botanical"), output))
  )
    throw new Error(
      "Output must be separate from built inputs and source files",
    );
  const manifest = await json(join(stage, "package.json"));
  const ownerManifest = await json(join(source, "package.json"));
  if (
    manifest.name !== "@fungi.computer/oyster" ||
    manifest.version !== ownerManifest.version
  )
    throw new Error("Staged Oyster and built source versions disagree");
  const computerManifest = await json(
    join(stage, "dist/cloudflare-computer/package.json"),
  );
  if (computerManifest.name !== "@fungi.computer/computer")
    throw new Error("Expected the assembled Computer image context");
  const truffleManifest = await json(join(truffle, "package.json"));
  if (truffleManifest.name !== "@fungi.computer/truffle")
    throw new Error("Computer input is not the Truffle owner");
  // Refuse to overwrite any existing artifact, including a previous failed run.
  await mkdir(output);
  const report = {
    status: "fail",
    version: manifest.version,
    localComputerVersion: truffleManifest.version,
    tools: { rollup: VERSION, typescript: ts.version },
    profiles: {},
    computerResourceVersion: computerManifest.version,
    dependencies: {},
    removedDependencies: [],
    runtimeUrls: [],
    declarationImports: [],
    diagnostics: [],
    scope:
      "bundling completed only; packed runtime/strict-consumer and performance proofs still required",
  };
  const combined = { inputs: {}, outputs: {} };
  const evidence = [];
  const note = (specifier, importer, reason) => {
    // esbuild records its generated helper module as an external <runtime>
    // edge in input metadata; it is emitted inline, never a package import.
    if (specifier !== "<runtime>" && bare(specifier))
      evidence.push({ specifier, importer, reason });
  };
  const assetCopy = async (from, to) => {
    await mkdir(dirname(to), { recursive: true });
    await cp(from, to, { recursive: true });
  };
  try {
    // Retain authored docs/examples/license and non-code package data. Old dist
    // implementation modules are superseded by bundles; do not ship both trees.
    for (const entry of await readdir(stage, { withFileTypes: true })) {
      if (["dist", "node_modules", "package.json"].includes(entry.name))
        continue;
      await assetCopy(join(stage, entry.name), join(output, entry.name));
    }
    // Keep the stage's non-code dist assets (including the release-generated
    // trial lock). Their existing paths remain the runtime file contract.
    const copyDistAssets = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (path === join(stage, "dist/build/candidate-cli-metafile.json"))
          continue;
        if (entry.isDirectory()) await copyDistAssets(path);
        else if (!/\.(?:[cm]?js|[cm]?ts|map)$/u.test(entry.name))
          await assetCopy(
            path,
            join(output, "dist", relative(join(stage, "dist"), path)),
          );
      }
    };
    await copyDistAssets(join(stage, "dist"));
    await assetCopy(
      join(stage, "dist/cloudflare-computer"),
      join(output, "dist/cloudflare-computer"),
    );
    // Wrangler's prebuilt Worker is an executable runtime artifact, not an
    // implementation module to rebundle into the CLI or shared SDK.
    await assetCopy(
      join(stage, "dist/standalone/prebuilt"),
      join(output, "dist/standalone/prebuilt"),
    );
    const runtimeEntries = {};
    const sdkInputs = new Set();
    const declarationEntries = {};
    const addRuntime = (value) => {
      const path = z.string().parse(value);
      if (!path.startsWith("./dist/") || !path.endsWith(".js"))
        throw new Error(`Unsupported runtime entry ${String(path)}`);
      runtimeEntries[path.slice("./dist/".length, -3)] = join(stage, path);
    };
    const addDeclaration = (value) => {
      const path = z.string().parse(value);
      if (!path.startsWith("./dist/") || !path.endsWith(".d.ts"))
        throw new Error(`Unsupported declaration entry ${String(path)}`);
      declarationEntries[path.slice("./dist/".length, -5)] = join(source, path);
    };
    for (const entry of Object.values(manifest.exports)) {
      addRuntime(entry.import);
      addDeclaration(entry.types);
    }
    // These already-generated source-text assets are also package-import roots.
    for (const entry of Object.values(manifest.imports ?? {})) {
      addRuntime(entry.default);
      entry.types = entry.default.replace(/\.js$/u, ".d.ts");
      addDeclaration(entry.types);
    }
    // Pi deliberately leaves these Node-only loads variable in browser graphs.
    // Preserve the two URL owners byte-for-byte, and compile their actual
    // fallback targets in this SAME SDK graph so shared stream/state modules
    // retain identity. The browser graph stops at the original variable edge.
    const piMetadata = findPackageJSON(
      "@earendil-works/pi-ai",
      pathToFileURL(join(source, "package.json")),
    );
    if (!piMetadata)
      throw new Error("The retained Pi runtime owner is unavailable.");
    const piRoot = await realpath(dirname(piMetadata));
    const piLoaders = new Map();
    const piImports = {};
    for (const resource of [
      "api/bedrock-converse-stream.lazy.js",
      "auth/oauth/load.js",
    ]) {
      const input = join(piRoot, "dist", resource);
      const alias = `#oyster-pi/${resource}`;
      piLoaders.set(await realpath(input), alias);
      piImports[alias] = `./dist/pi-ai/${resource}`;
      await assetCopy(input, join(output, "dist/pi-ai", resource));
    }
    const piTargets = [
      "api/lazy.js",
      "api/bedrock-converse-stream.js",
      ...[
        "anthropic",
        "openai-codex",
        "openai-chatgpt",
        "github-copilot",
        "openrouter",
        "kimi-coding",
        "meta",
        "xai",
        "radius",
      ].map((name) => `auth/oauth/${name}.js`),
    ];
    for (const resource of piTargets)
      runtimeEntries[`pi-ai/${resource.slice(0, -3)}`] = join(
        piRoot,
        "dist",
        resource,
      );
    manifest.imports = { ...manifest.imports, ...piImports };
    const preservePiLoaders = {
      name: "preserve-pi-runtime-owners",
      setup(builder) {
        builder.onResolve(
          { filter: /(?:bedrock-converse-stream\.lazy|load)\.js$/ },
          async (args) => {
            if (args.pluginData?.oysterPiResolution) return;
            const resolved = await builder.resolve(args.path, {
              importer: args.importer,
              resolveDir: args.resolveDir,
              kind: args.kind,
              pluginData: { oysterPiResolution: true },
            });
            if (resolved.errors.length) return { errors: resolved.errors };
            if (resolved.external || resolved.namespace !== "file") return;
            const resource = piLoaders.get(await realpath(resolved.path));
            if (resource) return { path: resource, external: true };
          },
        );
      },
    };
    // Bare CommonJS builtins and node: spellings share Node's own inventory.
    const external = [
      ...basePackages,
      "node:*",
      "bun:*",
      "cloudflare:*",
      ...builtinModules,
    ];
    const runGraph = async (name, entryPoints, options) => {
      const result = await build({
        absWorkingDir: repository,
        entryPoints,
        bundle: true,
        format: "esm",
        target: "node24",
        external,
        metafile: true,
        minify: true,
        keepNames: true,
        legalComments: "linked",
        logLevel: "warning",
        ...options,
      });
      await writeJson(join(output, `${name}-metafile.json`), result.metafile);
      Object.assign(combined.inputs, result.metafile.inputs);
      Object.assign(combined.outputs, result.metafile.outputs);
      for (const [input, information] of Object.entries(
        result.metafile.inputs,
      )) {
        for (const item of information.imports)
          if (item.external)
            note(item.path, resolve(repository, input), `runtime:${name}`);
      }
      report.profiles[name] = {
        inputs: Object.keys(result.metafile.inputs).length,
        bytes: Object.values(result.metafile.outputs).reduce(
          (sum, item) => sum + item.bytes,
          0,
        ),
      };
      return result.metafile;
    };
    // Keep the command behind its dynamic import. Bundling it into the bin
    // hoists Node builtins that older releases cannot load before the check.
    const bin = "dist/standalone/install-apps-bin.js";
    await runGraph("bin", [join(stage, bin)], {
      platform: "node",
      outfile: join(output, bin),
      banner: nodeBanner,
      plugins: [
        {
          name: "defer-oyster-cli",
          setup(builder) {
            builder.onResolve(
              { filter: /^\.\/install-apps-cli\.js$/ },
              ({ path }) => ({
                path,
                external: true,
              }),
            );
          },
        },
      ],
    });
    const cliPaths = new Map([
      ["cli", "dist/standalone/install-apps-cli.js"],
      ["try-worker", "dist/standalone/try-worker.js"],
    ]);
    for (const [name, path] of cliPaths)
      await runGraph(name, [join(stage, path)], {
        platform: "node",
        outfile: join(output, path),
        banner: nodeBanner,
        keepNames: name === "cli",
      });
    // Bundle only Local's existing Computer entry. Its original dist-relative
    // native/seatbelt/preload/metadata layout survives beneath this stable root.
    const localRoot = join(output, "dist/local-computer");
    const computerMetafile = await bundleTrialComputer({
      source: truffle,
      destination: localRoot,
      external,
      workingDirectory: repository,
      plugins: [
        {
          name: "share-pi-runtime-with-sdk",
          setup(builder) {
            builder.onResolve(
              { filter: /^@earendil-works\/pi-ai(?:\/|$)/ },
              async (args) => {
                if (args.pluginData?.oysterPiComputerResolution) return;
                const resolved = await builder.resolve(args.path, {
                  importer: args.importer,
                  resolveDir: args.resolveDir,
                  kind: args.kind,
                  pluginData: { oysterPiComputerResolution: true },
                });
                if (resolved.errors.length) return { errors: resolved.errors };
                const actual = await realpath(resolved.path);
                if (!contained(join(piRoot, "dist"), actual))
                  throw new Error(`Unexpected retained Pi entry ${actual}`);
                const resource = relative(join(piRoot, "dist"), actual)
                  .split(sep)
                  .join("/");
                runtimeEntries[`pi-ai/${resource.slice(0, -3)}`] = actual;
                return { path: `../../pi-ai/${resource}`, external: true };
              },
            );
          },
        },
      ],
    });
    // Read the final child, not cached build output: its native versions come
    // from the current release's TUI metadata even when Turbo restores dist.
    manifest.optionalDependencies = z
      .object({
        optionalDependencies: z.record(z.string(), z.string()),
      })
      .parse(await json(join(localRoot, "package.json"))).optionalDependencies;
    Object.assign(combined.inputs, computerMetafile.inputs);
    Object.assign(combined.outputs, computerMetafile.outputs);
    for (const [input, information] of Object.entries(computerMetafile.inputs))
      for (const item of information.imports)
        if (item.external)
          note(item.path, resolve(repository, input), "runtime:local-computer");
    report.profiles["local-computer"] = {
      inputs: Object.keys(computerMetafile.inputs).length,
      bytes: Object.values(computerMetafile.outputs).reduce(
        (sum, item) => sum + item.bytes,
        0,
      ),
    };

    // One shared SDK graph preserves Oyster-owned constructor identity across
    // all public entries. Match the retained Worker recipe for portable code;
    // actual conditional shims above remain for the final consumer to select.
    const sdk = await runGraph("sdk", runtimeEntries, {
      // Match the shipped Worker config: name wrappers cost startup CPU.
      keepNames: false,
      platform: "neutral",
      target: "es2022",
      conditions: ["workerd", "worker", "browser"],
      mainFields: ["browser", "module", "main"],
      splitting: true,
      external: [...external, ...nodeCjsExternal],
      plugins: [preservePiLoaders],
      outbase: join(stage, "dist"),
      outdir: join(output, ".botanical/sdk"),
      entryNames: "[dir]/[name]",
      chunkNames: "chunks/[name]-[hash]",
      legalComments: "inline",
    });
    for (const [input, information] of Object.entries(sdk.inputs)) {
      sdkInputs.add(input);
      // A prebundled CommonJS require of a package external is opaque to the
      // final Worker bundler. Keep its actual CommonJS owner real so that
      // consumer's maintained bundler can transform the original require.
      for (const item of information.imports)
        if (
          item.external &&
          item.kind === "require-call" &&
          !isBuiltin(item.path)
        )
          throw new Error(
            `Shared SDK retains an external CommonJS require of ${item.path} at ${input}; retain its importing package owner`,
          );
    }
    // Rollup owns live export facades and environment boundaries. Name chunks
    // by their input modules so ordinary source edits keep the strict inventory
    // stable without merging Node-only code into Worker/browser entry points.
    const sdkOwners = new Map(
      Object.entries(sdk.outputs).map(([path, information]) => [
        resolve(repository, path),
        Object.keys(information.inputs).sort(),
      ]),
    );
    const chunkName = (prefix, sources) =>
      `${prefix}/shared-${createHash("sha256")
        .update(JSON.stringify([...new Set(sources)].sort()))
        .digest("hex")
        .slice(0, 16)}`;
    const sdkFacades = await rollup({
      input: Object.fromEntries(
        Object.keys(runtimeEntries).map((name) => [
          name,
          join(output, ".botanical/sdk", `${name}.js`),
        ]),
      ),
      preserveEntrySignatures: "strict",
      external: (id) => !id.startsWith(".") && !isAbsolute(id),
      onwarn(warning) {
        report.diagnostics.push({
          code: warning.code,
          message: warning.message,
          id: warning.id ?? null,
        });
      },
    });
    try {
      const built = await sdkFacades.write({
        dir: join(output, "dist"),
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: (chunk) =>
          `${chunkName(
            "chunks/sdk",
            chunk.moduleIds.flatMap((id) => {
              const owners = sdkOwners.get(id);
              if (!owners) throw new Error(`Unknown SDK chunk input ${id}`);
              return owners;
            }),
          )}.js`,
        compact: true,
      });
      report.profiles.sdk.bytes = built.output.reduce(
        (sum, item) =>
          sum +
          (item.type === "chunk"
            ? Buffer.byteLength(item.code)
            : Buffer.byteLength(item.source)),
        0,
      );
      report.profiles.sdk.files = built.output.map((item) => item.fileName);
    } finally {
      await sdkFacades.close();
    }
    // Existing candidate builder is already prebundled with esbuild as its only
    // package external. Keep that actual process asset and audit its imports.
    const candidatePath = "dist/build/candidate-cli.mjs";
    await assetCopy(join(stage, candidatePath), join(output, candidatePath));
    const candidateSyntax = syntaxEvidence(
      ts,
      candidatePath,
      await readFile(join(stage, candidatePath), "utf8"),
    );
    for (const specifier of candidateSyntax.imports)
      note(specifier, join(stage, candidatePath), "runtime:candidate-builder");

    // Audit executable module URLs before dependency pruning. No generic URL
    // rewriting: Node CLI and Computer bundles intentionally keep their layouts.
    const oysterUrlOwners = new Set([
      "dist/standalone/try-cli.js",
      "dist/standalone/local-desktop.js",
      "dist/standalone/try-worker.js",
      "dist/standalone/trial-dependencies.js",
      bin,
      "dist/standalone/install-apps-cli.js",
    ]);
    const computerUrlOwners = new Set([
      "dist/computer-cli.js",
      "dist/private-fungi-mcp-connection.js",
      "dist/private-local-native-staging.js",
      "dist/private-local-bwrap.js",
      "dist/private-local-seatbelt.js",
      "dist/private-local-sandbox.js",
      "dist/private-local-computer-backend.js",
    ]);
    const unsupportedCommonJs = [];
    for (const input of Object.keys(combined.inputs)) {
      const absolute = resolve(repository, input);
      const syntax = syntaxEvidence(
        ts,
        input,
        await readFile(absolute, "utf8"),
      );
      for (const specifier of syntax.locators)
        note(specifier, absolute, "runtime:package-locator");
      // Pi's retained empty-environment fallback is guarded by process.versions.bun.
      // Bun supplies require in ESM; Node and Workers return before that branch.
      // Bundling preserves that native branch without injecting Node into Workers.
      const bunEnvironmentFallback = absolute.endsWith(
        "/@earendil-works/pi-ai/dist/utils/provider-env.js",
      );
      if (
        sdkInputs.has(input) &&
        syntax.cjsBuiltins.length > 0 &&
        !bunEnvironmentFallback
      )
        unsupportedCommonJs.push(input);
      for (const site of syntax.urls) {
        const owned =
          (contained(stage, absolute) &&
            oysterUrlOwners.has(relative(stage, absolute))) ||
          (contained(truffle, absolute) &&
            computerUrlOwners.has(relative(truffle, absolute)));
        report.runtimeUrls.push({ source: input, ...site, owned });
        if (!owned)
          throw new Error(
            `Unowned executable import.meta.${site.property} at ${input}:${site.line}; keep its owner real or preserve its exact asset layout before pruning`,
          );
      }
    }
    if (unsupportedCommonJs.length > 0)
      throw new Error(
        `Shared SDK still embeds CommonJS builtin require calls at ${unsupportedCommonJs.join(", ")}; retain those actual package owners before pruning`,
      );
    let declarations;
    try {
      declarations = await rollup({
        input: declarationEntries,
        preserveEntrySignatures: "strict",
        external(id, importer) {
          if (!preserve(id)) return false;
          note(id, importer, "declaration");
          return true;
        },
        plugins: [
          {
            name: "declaration-dependency-evidence",
            buildEnd() {
              report.declarationModules = [...this.getModuleIds()].map(
                (id) => ({
                  id,
                  importedIds: this.getModuleInfo(id).importedIds,
                }),
              );
            },
          },
          dts({
            tsconfig: join(source, "tsconfig.build.json"),
            compilerOptions: { preserveSymlinks: false },
            respectExternal: true,
          }),
        ],
        onwarn(warning) {
          report.diagnostics.push({
            code: warning.code,
            message: warning.message,
            id: warning.id ?? null,
          });
        },
      });
      const built = await declarations.write({
        dir: join(output, "dist"),
        format: "es",
        entryFileNames: "[name].d.ts",
        chunkFileNames: (chunk) =>
          `${chunkName(
            "chunks/types",
            chunk.moduleIds.map((id) =>
              relative(repository, id).split(sep).join("/"),
            ),
          )}.d.ts`,
        sourcemap: false,
      });
      for (const item of built.output) {
        if (item.type !== "chunk") continue;
        const syntax = syntaxEvidence(ts, item.fileName, item.code);
        for (const specifier of syntax.imports.filter(bare)) {
          report.declarationImports.push({ file: item.fileName, specifier });
          if (!preserve(specifier))
            throw new Error(
              `Unbundled declaration import ${specifier} in ${item.fileName}`,
            );
        }
      }
    } finally {
      await declarations?.close();
    }
    if (report.diagnostics.some((item) => item.code === "UNRESOLVED_IMPORT"))
      throw new Error("Declaration build has unresolved imports");
    // These are resolved and linked from the fetched runtime, rather than
    // imported as JavaScript. Retain the actual tool packages once.
    for (const tool of ["wrangler", "pnpm"])
      note(tool, join(source, "package.json"), "runtime:trial-command-tool");
    const byOwner = new Map();
    for (const use of evidence) {
      if (
        use.specifier.startsWith("@types/") ||
        environmentTypes.some(
          (name) =>
            use.specifier === name || use.specifier.startsWith(`${name}/`),
        )
      )
        continue;
      if (
        Object.keys(manifest.peerDependencies ?? {}).some(
          (name) =>
            use.specifier === name || use.specifier.startsWith(`${name}/`),
        )
      )
        continue;
      if (!use.importer)
        throw new Error(`Missing importer for external ${use.specifier}`);
      const location = findPackageJSON(
        use.specifier,
        pathToFileURL(use.importer),
      );
      if (!location)
        throw new Error(
          `No package metadata for ${use.specifier} from ${use.importer}`,
        );
      const owner = z
        .object({ name: z.string(), version: z.string() })
        .parse(await json(location));
      const record = byOwner.get(owner.name) ?? {
        versions: new Set(),
        uses: [],
      };
      record.versions.add(owner.version);
      record.uses.push(use);
      byOwner.set(owner.name, record);
    }
    const dependencies = {};
    for (const [name, { versions, uses }] of byOwner) {
      if (versions.size !== 1)
        throw new Error(
          `External ${name} resolves to ${[...versions].join(", ")}; cannot publish a single pin. Uses: ${JSON.stringify(uses)}`,
        );
      dependencies[name] = [...versions][0];
      report.dependencies[name] = {
        spec: dependencies[name],
        versions: [...versions],
        evidence: uses,
      };
    }
    for (const name of ["@fungi.computer/truffle", "@fungi.computer/computer"])
      if (Object.hasOwn(dependencies, name))
        throw new Error(`Bundle still depends on broad resource owner ${name}`);
    report.removedDependencies = Object.keys(manifest.dependencies ?? {})
      .filter((name) => !Object.hasOwn(dependencies, name))
      .sort();
    manifest.dependencies = Object.fromEntries(
      Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)),
    );
    // Linked legal comments are emitted by esbuild. Preserve complete license
    // texts with the existing maintained notice-file discovery owner too.
    const { noticeFiles } = await import(
      pathToFileURL(
        join(repository, "packages/cordyceps/native/apply-patch/notices.mjs"),
      )
    );
    // Reuse the retained TUI's exact-version, checksum-verified upstream
    // supplements for packages whose npm archive omits its license text.
    const supplements = new Map();
    for (const noticeRoot of [
      join(repository, "apps/tui/npm/licenses"),
      join(source, "scripts/licenses"),
    ]) {
      for (const group of await json(join(noticeRoot, "upstream.json"))) {
        const texts = [];
        for (const notice of group.notices) {
          const bytes = await readFile(join(noticeRoot, notice.file));
          if (
            createHash("sha256").update(bytes).digest("hex") !== notice.sha256
          )
            throw new Error(
              `Upstream notice checksum mismatch: ${notice.file}`,
            );
          texts.push(bytes.toString("utf8"));
        }
        for (const identity of group.packages) supplements.set(identity, texts);
      }
    }
    const owners = new Map();
    const licenseInputs = new Set(
      Object.keys(combined.inputs).map((input) => resolve(repository, input)),
    );
    const cordycepsMetadata = findPackageJSON(
      "@fungi.computer/cordyceps",
      pathToFileURL(join(source, "package.json")),
    );
    if (!cordycepsMetadata)
      throw new Error("The computerd notice graph is unavailable");
    for (const [file, base] of [
      [join(source, "dist/build/candidate-cli-metafile.json"), source],
      [
        join(dirname(cordycepsMetadata), "dist/metafile.json"),
        dirname(cordycepsMetadata),
      ],
    ]) {
      const graph = await json(file);
      for (const input of Object.keys(graph.inputs))
        licenseInputs.add(resolve(base, input));
    }
    const upstream = join(dirname(cordycepsMetadata), "upstream");
    const missingNotices = [];
    for (const input of licenseInputs) {
      const owner = await namedPackageOwner(input);
      if (owners.has(owner.directory)) continue;
      const noticeRoot = contained(upstream, owner.directory)
        ? upstream
        : owner.directory;
      const texts = await Promise.all(
        (await noticeFiles(noticeRoot)).map((path) => readFile(path, "utf8")),
      );
      texts.push(...(supplements.get(`${owner.name}@${owner.version}`) ?? []));
      if (texts.length === 0) {
        if (owner.name.startsWith("@fungi.computer/")) continue;
        missingNotices.push(`${owner.name}@${owner.version}`);
        continue;
      }
      owners.set(owner.directory, {
        name: owner.name,
        version: owner.version,
        texts,
      });
    }
    if (missingNotices.length > 0)
      throw new Error(
        `No upstream notice text for bundled packages ${missingNotices.join(", ")}`,
      );
    await writeFile(
      join(output, "THIRD_PARTY_NOTICES"),
      [...owners.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(
          (owner) =>
            `${owner.name}@${owner.version}\n\n${owner.texts.join("\n\n")}`,
        )
        .join("\n\n---\n\n") + "\n",
    );
    manifest.files = [
      ...new Set([...(manifest.files ?? []), "THIRD_PARTY_NOTICES"]),
    ];
    await writeJson(join(output, "package.json"), manifest);
    await writeJson(join(output, "bundle-metafile.json"), combined);
    report.status = "pass";
  } catch (cause) {
    report.diagnostics.push({
      code: cause.code ?? "bundle-failed",
      message: cause.message ?? String(cause),
    });
    throw cause;
  } finally {
    await writeJson(join(output, "bundle-report.json"), report);
  }
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      stage: { type: "string" },
      out: { type: "string" },
      truffle: { type: "string" },
    },
    strict: true,
  });
  if (!values.source || !values.stage || !values.out)
    throw new Error(
      "Usage: bundle-package.mjs --source BUILT_OYSTER --stage PREPARED_PACKAGE --out NEW_ARTIFACT [--truffle BUILT_LOCAL]",
    );
  const report = await bundleOysterPackage({
    source: values.source,
    stage: values.stage,
    output: values.out,
    truffle: values.truffle ?? join(repository, "runtimes/local"),
  });
  console.log(
    JSON.stringify(
      {
        status: report.status,
        version: report.version,
        dependencies: Object.keys(report.dependencies),
        removedDependencies: report.removedDependencies,
        profiles: report.profiles,
        scope: report.scope,
      },
      null,
      2,
    ),
  );
}
