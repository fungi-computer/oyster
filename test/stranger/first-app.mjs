// Run in the project `oyster try` makes, with only the packages npm installs
// for it: the docs page's own commands, then every public entry.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { json, text } from "node:stream/consumers";
import { URL, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { emptyAppDeclaration } from "@fungi.computer/puffball/app";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { approvedInstallation } from "../../dist/testing/installation.js";

/** Rejects with the output when the command fails. */
const run = promisify(execFile);
const project = process.cwd();
const ownerKey = "stranger-owner-key-1234567890";
/** The entries a project uses without installing Oyster's optional peers. */
const selfContained = ["./pack", "./standalone"];

/** The shell block of the "Make your own App" page that holds `marker`. */
async function pageCommand(marker) {
  const page = await readFile(
    fileURLToPath(
      new URL(
        "../../../../apps/docs/src/content/docs/apps/my-first-app.mdx",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const blocks = [...page.matchAll(/^```sh\n(.*?)^```$/gmsu)]
    .map((match) => match[1])
    .filter((block) => block.includes(marker));
  assert.equal(blocks.length, 1, `One command block holds ${marker}`);
  return blocks[0];
}

/** An Oyster that keeps what it receives and answers one install. */
async function receivingOyster() {
  const received = { artifacts: 0, installation: undefined };
  let settled;
  const handle = async (request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${ownerKey}`);
    const answer = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "PUT") {
      await text(request);
      received.artifacts += 1;
      return answer(201, {});
    }
    if (request.url === "/api/installations/preview") {
      const { release } = await json(request);
      return answer(200, {
        name: release.appId,
        capabilities: [],
        update: null,
      });
    }
    if (request.method === "POST") {
      const { release, installationId } = await json(request);
      const installation = await approvedInstallation({
        release: Schema.decodeUnknownSync(releaseSchema)(release),
        declaration: emptyAppDeclaration,
        installationId,
        instanceId: instanceIds.instance.generate(),
      });
      received.installation = installation;
      settled = {
        requestId: request.headers["idempotency-key"],
        requestedInstallationId: installationId,
        installationId,
        release,
        state: "succeeded",
        installation,
        reference: {
          generation: "stranger-generation",
          instanceId: installation.instanceId,
          authorityVersion: installation.authority.authorityVersion,
          status: installation.status,
        },
        creation: "fresh",
        uiCheck: { kind: "passed" },
      };
      return answer(202, settled);
    }
    return answer(200, settled);
  };
  const server = createServer((request, response) => {
    handle(request, response).catch((cause) => {
      response.writeHead(500);
      response.end(String(cause));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    received,
    url: `http://127.0.0.1:${String(server.address().port)}`,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}

async function proveFirstAppPage() {
  // The page starts beside `my-oyster` and copies the bundle Hello came with.
  const beside = await mkdtemp(join(dirname(project), "first-app-"));
  const oyster = await receivingOyster();
  try {
    await symlink(join("..", basename(project)), join(beside, "my-oyster"));
    await mkdir(join(project, "hello-app/bundle"), { recursive: true });
    await writeFile(join(project, "hello-app/bundle/main.js"), "export {};\n");
    await writeFile(join(project, "hello-app/bundle/lesson.css"), "body {}\n");
    await writeFile(join(project, ".oyster-owner"), `${ownerKey}\n`);
    const home = join(beside, "home");
    await mkdir(home);
    const script = `${await pageCommand("mkdir my-app")}\n${await pageCommand("cat > install-my-app.mjs")}`;
    const result = await run("bash", ["-e", "-c", script], {
      cwd: beside,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: tmpdir(),
        OYSTER_URL: oyster.url,
      },
    });
    assert.match(result.stdout, /^Packing My App from [0-9a-f]{40}$/mu);
    assert.match(result.stdout, /^Installed my-app\.$/mu);
    assert.equal(oyster.received.installation?.appId, "app_myapp");
    assert.ok(oyster.received.artifacts > 0, "The App's files were uploaded");
  } finally {
    await oyster.close();
    await rm(beside, { recursive: true, force: true });
  }
}

/**
 * A missing package is an optional peer the README tells a library consumer
 * to install, never one npm should have installed, and never for an entry the
 * docs use without them.
 */
async function provePublicEntries() {
  const manifest = JSON.parse(
    await readFile(
      join(project, "node_modules/@fungi.computer/oyster/package.json"),
      "utf8",
    ),
  );
  const probe = join(project, "public-entries.mjs");
  await writeFile(
    probe,
    `const failures = [];
for (const entry of process.argv.slice(2))
  await import("@fungi.computer/oyster" + entry.slice(1)).catch((cause) => {
    failures.push({ entry, code: cause.code, message: cause.message });
  });
process.stdout.write(JSON.stringify(failures));
process.exit(0);
`,
  );
  const entries = Object.keys(manifest.exports);
  const result = await run(process.execPath, [probe, ...entries], {
    cwd: project,
  });
  const optional = new Set(Object.keys(manifest.peerDependenciesMeta));
  const broken = JSON.parse(result.stdout).filter(
    ({ entry, code, message }) => {
      // Worker entries load only in workerd, which supplies this scheme.
      if (code === "ERR_UNSUPPORTED_ESM_URL_SCHEME") return false;
      const missing = /^Cannot find package '([^']+)'/u.exec(message)?.[1];
      return selfContained.includes(entry) || !optional.has(missing);
    },
  );
  assert.deepEqual(broken, []);
}

await provePublicEntries();
await proveFirstAppPage();
