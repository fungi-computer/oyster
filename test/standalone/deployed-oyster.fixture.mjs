// Real deployed Oysters for upgrade proofs: a public version from npm or this
// checkout, each run from its own shipped worker.ts and wrangler.jsonc.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { parse as parseJsonc } from "jsonc-parser";
import { until } from "./workflow-native.fixture.mjs";

const { fetch } = globalThis;

/** Accepts every key for OpenAI and lists one model; the rest goes out as is. */
const modelProviderSource = `const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  return hostname === "api.openai.com"
    ? Promise.resolve(Response.json({ object: "list", data: [{ id: "gpt-6-astra", object: "model" }] }))
    : send(input, init);
};
`;

/** The default proof builds no container: it needs no Docker. */
function withoutComputer(config) {
  delete config.containers;
}

/** Install one public Oyster from npm, as a self-hosted project does. */
export async function publicOyster(work, version) {
  const project = join(work, "old");
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "package.json"), '{"private":true}');
  execFileSync(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--save-exact",
      `@fungi.computer/oyster@${version}`,
      "wrangler",
      "react",
      "react-dom",
    ],
    { cwd: project, stdio: ["ignore", "ignore", "inherit"] },
  );
  const packageDirectory = join(project, "node_modules/@fungi.computer/oyster");
  assert.equal(
    JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"))
      .version,
    version,
  );
  return {
    packageDirectory,
    wranglerBin: join(project, "node_modules/wrangler/bin/wrangler.js"),
  };
}

/**
 * Run one Oyster's shipped Worker under `work`, on the storage every version
 * started there shares. With `modelProviders`, a stand-in answers for the
 * model provider, so a made-up key can be saved and nothing leaves this machine.
 * A proof that needs more than that shapes the version's own config in
 * `configure`, and adds its secrets and `wrangler dev` arguments.
 */
export async function deployOyster({
  work,
  port,
  ownerKey,
  credentialKey,
  name,
  packageDirectory,
  wranglerBin,
  address = `http://127.0.0.1:${port}`,
  modelProviders = false,
  configure = withoutComputer,
  secrets = {},
  args = [],
  readyMs = 120_000,
}) {
  const origin = `http://127.0.0.1:${port}`;
  const project = join(work, name);
  await mkdir(project, { recursive: true });
  const examples = join(packageDirectory, "examples/standalone");
  const config = parseJsonc(
    await readFile(join(examples, "wrangler.jsonc"), "utf8"),
  );
  // No model by default: from a loopback address both Oysters end a turn with
  // "setup_required" before any call; what is read back is the chat itself.
  const worker = join(examples, "worker.ts");
  config.main = worker;
  if (modelProviders) {
    config.main = join(project, "worker.ts");
    await writeFile(join(project, "providers.ts"), modelProviderSource);
    await writeFile(
      config.main,
      `import "./providers.ts";\nexport * from ${JSON.stringify(worker)};\nexport { default } from ${JSON.stringify(worker)};\n`,
    );
  }
  config.vars.OYSTER_ORIGIN = address;
  await configure(config, { project, packageDirectory, worker });
  await writeFile(join(project, "wrangler.json"), JSON.stringify(config));
  const hidden = {
    OYSTER_OWNER_KEY: ownerKey,
    OYSTER_CREDENTIAL_KEY: credentialKey,
    ...secrets,
  };
  const child = spawn(
    process.execPath,
    [
      wranglerBin,
      "dev",
      "--config",
      join(project, "wrangler.json"),
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      join(work, "state"),
      ...args,
      ...Object.entries(hidden).flatMap(([name, value]) => [
        "--var",
        `${name}:${value}`,
      ]),
    ],
    {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
      // No Cloudflare account: nothing here may reach a real one.
      env: {
        ...process.env,
        CLOUDFLARE_API_TOKEN: undefined,
        CLOUDFLARE_ACCOUNT_ID: undefined,
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
  const exited = new Promise((done) => child.once("exit", done));
  const diagnostics = () =>
    Object.entries(hidden)
      .reduce(
        (text, [name, value]) => text.replaceAll(value, `[${name}]`),
        output,
      )
      .split("\n")
      .slice(-60)
      .join("\n");
  const stop = async () => {
    child.kill("SIGTERM");
    await exited;
  };
  try {
    await until(
      () => {
        assert.equal(child.exitCode, null, `${name} stopped early`);
        return fetch(`${origin}/login`).then(
          ({ status }) => status,
          () => 0,
        );
      },
      (status) => status !== 0 && status < 500,
      `${name} answers`,
      readyMs,
    );
  } catch (cause) {
    await stop();
    throw new Error(`${name} did not start:\n${diagnostics()}`, { cause });
  }
  return { stop, diagnostics };
}
