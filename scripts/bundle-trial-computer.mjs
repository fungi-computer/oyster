// Truffle's Computer is a prebuilt child of Oyster, not a separately published
// runtime dependency. Preserve its module-relative native and preload assets.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { createRequire, findPackageJSON, isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as z from "zod";

const manifestSchema = z.object({
  name: z.string(),
  version: z.string(),
  bin: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
});
const metadata = async (path) =>
  manifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
export async function bundleTrialComputer({
  source,
  destination,
  external,
  plugins = [],
  workingDirectory = process.cwd(),
  // Pi loads Bedrock and its OAuth flows through variable specifiers that a
  // bundle cannot follow. Pi's own registrations make them literal imports,
  // so a self-contained Computer carries them instead of reaching for files.
  registerLazyPi = false,
}) {
  const manifest = await metadata(join(source, "package.json"));
  if (manifest.name !== "@fungi.computer/truffle")
    throw new Error("Expected the retained Truffle source.");
  await mkdir(join(destination, "dist"), { recursive: true });
  const output = join(destination, "dist/computer-cli.js");
  const result = await build({
    absWorkingDir: workingDirectory,
    ...(registerLazyPi
      ? {
          stdin: {
            contents: [
              "#!/usr/bin/env node",
              'import { registerLazyBedrockProvider } from "@earendil-works/pi-ai/lazy-bedrock-provider";',
              'import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";',
              "registerLazyBedrockProvider();",
              "registerLazyOAuthFlows();",
              'await import("./dist/computer-cli.js");',
            ].join("\n"),
            resolveDir: source,
            sourcefile: "computer-entry.js",
          },
        }
      : { entryPoints: [join(source, "dist/computer-cli.js")] }),
    outfile: output,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    external: [...external, "bun:*"],
    plugins,
    metafile: true,
    minify: true,
    keepNames: true,
    legalComments: "inline",
    banner: {
      js: "import { createRequire as __computerRequire } from 'node:module'; import { fileURLToPath as __computerFilePath } from 'node:url'; const require = __computerRequire(import.meta.url); const __filename = __computerFilePath(import.meta.url); process.env.FUNGI_BUNDLED_CLI = __filename;",
    },
  });
  // The generated entry has no file to audit; its imports are all real inputs.
  if (registerLazyPi)
    delete result.metafile.inputs[
      relative(workingDirectory, join(source, "computer-entry.js"))
    ];
  await chmod(output, 0o755);
  const nativeOwner = await metadata(
    new URL("../../../apps/tui/package.json", import.meta.url),
  );
  const optionalDependencies = Object.fromEntries(
    ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"].map(
      (platform) => [
        `@fungi.computer/spore-native-${platform}`,
        nativeOwner.version,
      ],
    ),
  );
  await writeFile(
    join(destination, "package.json"),
    JSON.stringify(
      {
        name: manifest.name,
        version: manifest.version,
        type: "module",
        bin: manifest.bin,
        optionalDependencies,
      },
      null,
      2,
    ) + "\n",
  );
  for (const asset of ["computerd-loopback.cjs", "dist/seatbelt"])
    await cp(join(source, asset), join(destination, asset), {
      recursive: true,
    });
  await mkdir(join(destination, "dist/internal"), { recursive: true });
  await cp(
    createRequire(pathToFileURL(join(source, "package.json"))).resolve(
      "@fungi.computer/cordyceps/cli",
    ),
    join(destination, "dist/internal/computerd.cjs"),
  );
  await mkdir(join(destination, "native"), { recursive: true });
  const cordyceps = findPackageJSON(
    "@fungi.computer/cordyceps",
    pathToFileURL(join(source, "package.json")),
  );
  if (!cordyceps)
    throw new Error("Cordyceps native license metadata is unavailable.");
  await cp(
    join(dirname(cordyceps), "native/apply-patch/LICENSE.codex"),
    join(destination, "native/LICENSE.codex"),
  );
  return result.metafile;
}

export async function bundleOysterTrialComputer() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const oyster = await metadata(join(root, "package.json"));
  // Repository-only artifact input; Turbo orders and hashes Truffle's build.
  const source = fileURLToPath(
    new URL("../../../runtimes/local/", import.meta.url),
  );
  // Use the native producer's available platform trust anchors in the child.
  execFileSync(
    process.execPath,
    [join(source, "scripts/generate-native-digests.mjs"), "--cross"],
    { stdio: "inherit" },
  );
  await cp(
    join(source, "src/private-local-native-digests.js"),
    join(source, "dist/private-local-native-digests.js"),
  );
  const computerPath = findPackageJSON(
    "@fungi.computer/computer",
    pathToFileURL(join(root, "package.json")),
  );
  if (!computerPath)
    throw new Error(
      `Computer image metadata is unavailable (resolution base: ${root}).`,
    );
  const computer = await realpath(dirname(computerPath));
  const computerMetadata = await metadata(computerPath);
  execFileSync(
    process.execPath,
    [join(computer, "scripts/assemble-image.mjs")],
    { stdio: "inherit" },
  );
  const image = join(root, "dist/cloudflare-computer");
  await mkdir(image, { recursive: true });
  await writeFile(
    join(image, "package.json"),
    JSON.stringify(
      {
        name: computerMetadata.name,
        version: computerMetadata.version,
        type: "module",
      },
      null,
      2,
    ) + "\n",
  );
  for (const asset of [
    "Dockerfile",
    "container",
    "dist/computerd.cjs",
    "dist/conversation-supervisor.cjs",
    "dist/conversation-wall-proof.cjs",
    "dist/bwrap",
    "dist/team-candidate-builder.mjs",
    "dist/apply-patch",
  ]) {
    await mkdir(dirname(join(image, asset)), { recursive: true });
    await cp(join(computer, asset), join(image, asset), { recursive: true });
  }
  const metafile = await bundleTrialComputer({
    source,
    destination: join(root, "dist/local-computer"),
    // The staged child runs in Oyster's dependency tree. Bundle Node-only
    // modules absent from that host instead of requiring duplicate declarations.
    external: [
      ...Object.keys(oyster.dependencies),
      ...Object.keys(oyster.peerDependencies),
    ],
  });
  const missing = new Set();
  for (const output of Object.values(metafile.outputs))
    for (const dependency of output.imports) {
      if (
        !dependency.external ||
        isBuiltin(dependency.path) ||
        dependency.path.startsWith("bun:")
      )
        continue;
      const path = findPackageJSON(
        dependency.path,
        pathToFileURL(join(source, "dist/computer-cli.js")),
      );
      if (!path)
        throw new Error(
          `Missing Computer dependency metadata: ${dependency.path}`,
        );
      const owner = manifestSchema
        .pick({ name: true })
        .parse(JSON.parse(await readFile(path, "utf8")));
      if (
        !Object.hasOwn(oyster.dependencies, owner.name) &&
        !Object.hasOwn(oyster.peerDependencies, owner.name)
      )
        missing.add(owner.name);
    }
  if (missing.size)
    throw new Error(
      `Declare the Computer's runtime dependencies in Oyster: ${[...missing].join(", ")}`,
    );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await bundleOysterTrialComputer();
