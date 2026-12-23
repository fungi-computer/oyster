// Native proof: a folder attached to a standalone Oyster's Computer as an
// execution backend, end to end through the production StandaloneRegistry,
// ComputerDO and owner MCP on workerd, the `fungi computer` owners (attach,
// run, detach) and the real computerd daemon on this machine.
//
//  1. Attach by the CLI owners with the owner key: the device key and the
//     absolute folder path stay in Local's credential file; the Oyster keeps
//     only the public key and two labels.
//  2. A folder file reaches the Computer; a Computer write reaches the folder;
//     a command routed to the machine runs there, in the folder.
//  3. Offline: an explicit backend fails (no silent fallback), the Computer's
//     own files keep working, and the Computer wins every path changed or
//     deleted on both sides when the machine reconnects. The daemon restarts
//     between connections, so deletions survive its restart.
//  4. Detach closes the live socket and the host rejects a signed redial.
//
// Run: node test/standalone/local-backend.native.mjs
import { installPackedTrial, packTrialTree } from "./try-proof-bootstrap.mjs";
import { startTrialComputer } from "../../dist/standalone/trial-computer.js";
import { nativeMcpConnector } from "../native-mcp-client.fixture.mjs";
import assert from "node:assert/strict";
import { TextEncoder } from "node:util";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import console from "node:console";
import { randomBytes, createHash } from "node:crypto";
import { installOnOyster } from "../../dist/installation-client.js";
import { createServer as createTlsServer } from "node:https";
import { createRequire } from "node:module";
import tls from "node:tls";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { ProtocolError } from "@modelcontextprotocol/client";
import { z } from "zod";
import * as Schema from "effect/Schema";
import { chromium } from "playwright";
import {
  createAppBuild,
  appDeclarationSchema,
} from "@fungi.computer/puffball/app";
import { assetBuildMediaType } from "@fungi.computer/puffball/assets";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import {
  attachPrivateLocalComputer,
  detachPrivateLocalComputer,
  listPrivateLocalComputers,
  runPrivateLocalComputer,
} from "../../../../runtimes/local/dist/private-local-computer-attach.js";
import { saveOysterMcpKey } from "../../../../runtimes/local/dist/private-oyster-mcp-auth.js";
import { createPrivateCredentialStore } from "../../../../runtimes/local/dist/private-file-credential-store.js";
import {
  importSeamSigner,
  seamHeader,
  signSeamRequest,
  unsignedPayload,
} from "@fungi.computer/seam";

// Reuse the dev platform's maintained HTTP/WebSocket proxy.
const { createProxyMiddleware } = createRequire(
  new URL("../../../../tooling/celld-platform/package.json", import.meta.url),
)("http-proxy-middleware");

/* global fetch, AbortController */

const root = fileURLToPath(new URL("../../", import.meta.url));
await mkdir(join(root, ".botanical"), { recursive: true });
const work = await mkdtemp(join(root, ".botanical/local-backend-"));
const folder = await realpath(await mkdtemp(join(work, "computer-")));
const credentialPath = join(work, "credentials.json");
const key = randomBytes(24).toString("hex");
const freePort = async () => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const { port } = z.object({ port: z.number() }).parse(socket.address());
  await new Promise((resolve) => socket.close(resolve));
  return port;
};
// Registry tenant origins require HTTPS, and a machine's dial signature covers
// the exact public URL. A certificate-verifying edge supplies the authority
// the Worker and Local both see; Local trusts only this run's certificate.
const port = await freePort();
const edgePort = await freePort();
const origin = `https://127.0.0.1:${edgePort}`;
const endpoint = `${origin}/mcp`;
// The owner's own tools reach the Worker directly, so taking the machine's
// network away (the edge) never cuts the owner off.
const direct = `https://127.0.0.1:${port}`;
const keyPath = join(work, "edge-key.pem");
const certPath = join(work, "edge-cert.pem");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-keyout",
    keyPath,
    "-out",
    certPath,
  ],
  { stdio: "ignore" },
);
tls.setDefaultCACertificates([
  ...tls.getCACertificates("default"),
  await readFile(certPath, "utf8"),
]);
const classes = [
  "OysterMcp",
  "OysterRegistry",
  "StandaloneInstance",
  "AgentDirectory",
  "StandaloneTenants",
  "OysterKeys",
  "ComputerDO",
];
const bindings = [
  "MCP",
  "REGISTRY",
  "INSTANCES",
  "AGENT_DIRECTORY",
  "TENANTS",
  "KEYS",
  "COMPUTER",
];
await writeFile(
  join(work, "wrangler.json"),
  JSON.stringify({
    name: "oyster-local-backend-proof",
    main: join(root, "test/standalone/local-backend.native.fixture.ts"),
    compatibility_date: "2026-09-04",
    compatibility_flags: ["nodejs_compat"],
    vars: {
      OYSTER_OWNER_KEY: key,
      OYSTER_ORIGIN: origin,
      OYSTER_COMPUTER_ID: "workspace",
      OYSTER_COMPUTER_BACKEND: "local",
    },
    worker_loaders: [{ binding: "LOADER" }],
    r2_buckets: [{ binding: "RELEASES", bucket_name: "local-backend-proof" }],
    durable_objects: {
      bindings: classes.map((class_name, index) => ({
        name: bindings[index],
        class_name,
      })),
    },
    migrations: [{ tag: "v1", new_sqlite_classes: classes }],
  }),
);

let output = "";
const child = spawn(
  `${root}node_modules/.bin/wrangler`,
  [
    "dev",
    "--inspector-port",
    "0",
    "--config",
    join(work, "wrangler.json"),
    "--local",
    // App frame CSP derives its ancestor origin from the Worker URL. Keep
    // both sides of the TLS front on the same scheme.
    "--local-protocol",
    "https",
    "--https-cert-path",
    certPath,
    "--https-key-path",
    keyPath,
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--persist-to",
    join(work, "state"),
    "--local-upstream",
    `127.0.0.1:${edgePort}`,
    "--upstream-protocol",
    "https",
  ],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: process.env },
);
child.stdout.on("data", (chunk) => (output += chunk));
child.stderr.on("data", (chunk) => (output += chunk));
const stopped = new Promise((resolve) => child.once("exit", resolve));
const statuses = [];
let edge;
const edgeSockets = new Set();
let owner;
let running;

async function until(label, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await check();
    if (found) return found;
    await delay(500);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const ownerFetch = (path, init = {}) => {
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  if (path.startsWith("/computer/")) {
    headers["X-Oyster-Installation"] = "probe";
  }
  return fetch(`${direct}${path}`, {
    ...init,
    headers: { ...headers, ...init.headers },
  });
};

/** One owner MCP execute call; the returned value is the code's JSON result. */
async function execute(code) {
  const result = await owner.execute(code);
  assert.notEqual(result.isError, true, result.text);
  return JSON.parse(
    z.object({ text: z.string() }).parse(result.content[0]).text,
  );
}

function start() {
  const controller = new AbortController();
  const done = runPrivateLocalComputer(endpoint, "Folder", {
    credentialPath,
    signal: controller.signal,
    onStatus: (status) => statuses.push(status.kind),
  });
  return { controller, done };
}

try {
  const proxy = createProxyMiddleware({
    target: direct,
    on: {
      // Dropping the network must also end the tunnel to the Worker.
      proxyReqWs: (forwarded) => {
        forwarded.once("upgrade", (_response, upstream) => {
          edgeSockets.add(upstream);
          upstream.once("close", () => edgeSockets.delete(upstream));
        });
      },
    },
  });
  const tlsOptions = {
    key: await readFile(keyPath),
    cert: await readFile(certPath),
  };
  /** Take the machine's network away (false) or give it back (true). */
  const listen = async (up) => {
    if (up) {
      edge = createTlsServer(tlsOptions, proxy);
      edge.on("upgrade", proxy.upgrade);
      // Upgraded WebSockets leave the HTTP server's own connection tracking.
      edge.on("connection", (connection) => {
        edgeSockets.add(connection);
        connection.once("close", () => edgeSockets.delete(connection));
      });
      await new Promise((resolve, reject) => {
        edge.once("error", reject);
        edge.listen(edgePort, "127.0.0.1", resolve);
      });
      return;
    }
    const closed = new Promise((resolve) => edge.close(resolve));
    for (const connection of edgeSockets) connection.destroy();
    await closed;
    edge = undefined;
  };
  await listen(true);
  for (let attempt = 0; ; attempt += 1) {
    const ready = await fetch(`${direct}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) break;
    if (child.exitCode !== null || attempt >= 240)
      throw new Error(
        `Oyster did not start:\n${output.replaceAll(key, "[redacted]")}`,
      );
    await delay(250);
  }

  // The actual try owner attaches the configured workspace without inventing
  // an inventory creation receipt, and owns a single daemon through shutdown.
  const trialDirectory = join(work, "trial");
  const bootstrap = join(work, "trial-bootstrap");
  const tarballs = join(bootstrap, "tarballs");
  await mkdir(tarballs, { recursive: true });
  await installPackedTrial(bootstrap, await packTrialTree(tarballs));
  const runtimeCli = join(
    bootstrap,
    "node_modules/@fungi.computer/oyster/dist/local-computer/dist/computer-cli.js",
  );
  await chmod(runtimeCli, 0o755);
  process.env.FUNGI_LOCAL_COMPUTER = runtimeCli;
  process.env.NODE_EXTRA_CA_CERTS = certPath;
  const trial = await startTrialComputer({
    directory: trialDirectory,
    url: origin,
    key,
    signal: new AbortController().signal,
  });
  try {
    await stat(join(trialDirectory, "computer"));
    const state = await ownerFetch("/api/computers/workspace/start", {
      method: "POST",
    });
    assert.equal(state.status, 200, await state.clone().text());
    assert.deepEqual(await state.json(), { state: "running" });
    const setup = await ownerFetch("/api/setup");
    assert.equal((await setup.json()).terminal, "exec-only");
  } finally {
    await trial.stop();
  }
  const setupWithoutRuntime = await ownerFetch("/api/setup");
  const unavailable = await setupWithoutRuntime.json();
  assert.equal(unavailable.terminal, "missing");
  assert.ok(unavailable.terminalReason.length > 0);
  console.log(
    "PASS trial attaches workspace, reports exec-only, and stops its runtime",
  );

  // The owner creates and selects the Computer through the ordinary controls.
  const created = await ownerFetch("/api/computers", {
    method: "POST",
    body: JSON.stringify({ name: "Folder", requestId: "folder-proof" }),
  });
  assert.equal(created.status, 200, await created.clone().text());
  const { computerId } = z
    .object({ computerId: z.string() })
    .parse(await created.json());
  const selected = await ownerFetch("/api/computers/selected", {
    method: "PUT",
    body: JSON.stringify({ computerId }),
  });
  assert.equal(selected.status, 200, await selected.clone().text());
  owner = await nativeMcpConnector({
    origin: direct,
    name: "Oyster local backend",
  })(key);
  const persist = async (bytes) => {
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    const stored = await fetch(
      `${direct}/api/artifacts/${artifactRef}?digest=${digest}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${key}` },
        body: bytes,
      },
    );
    assert.equal(stored.status, 204, await stored.text());
    return { artifactRef, digest, byteLength: bytes.length };
  };
  const page = new TextEncoder().encode("<!doctype html><title>Probe</title>");
  const build = await persist(
    new TextEncoder().encode(
      JSON.stringify({
        format: "fungi-app-v1",
        ui: {
          ...(await persist(page)),
          version: "probe",
          mediaType: "text/html; charset=utf-8",
        },
        declaration: {
          capabilities: ["computer.execute", "computer.writeFile"],
          handlers: [],
          roles: [],
        },
      }),
    ),
  );
  const installed = await installOnOyster({
    url: direct,
    key,
    installationId: "probe",
    release: {
      appId: "app_probe",
      releaseId: "rel_probe",
      artifact: {
        artifactRef: build.artifactRef,
        artifactDigest: build.digest,
        provenance: {
          sourceRevision: `git:${"a".repeat(40)}`,
          sourceTreeDigest: build.digest,
          buildRecipeDigest: build.digest,
        },
      },
    },
  });
  assert.equal(installed.state, "succeeded", JSON.stringify(installed));
  assert.equal(installed.creation, "fresh");

  const noRuntime = await ownerFetch(`/computer/processes/start`, {
    method: "POST",
    headers: { "Idempotency-Key": "missing-runtime-proof" },
    body: JSON.stringify({ command: "echo hello" }),
  });
  assert.equal(noRuntime.status, 503);
  assert.deepEqual(await noRuntime.json(), { error: "no_runtime" });
  console.log(
    "PASS process start without runtime is no_runtime, not an exited receipt",
  );
  const backends = async () =>
    (
      await execute(
        `return await env.computers.backends({computerId:${JSON.stringify(computerId)}})`,
      )
    ).backends;
  const bash = (command, backend) =>
    owner.execute(
      `return await env.computers.workspace.exec(${JSON.stringify({
        command,
        cwd: "/workspace",
        timeoutMs: 60_000,
        backend,
      })})`,
    );
  /** An explicitly named backend that is not available fails the call. */
  const refusedExec = async (command, backend) => {
    const seen = output.split("ComputerBackendUnavailableError").length;
    await assert.rejects(bash(command, backend), /MCP tool call failed/u);
    await until(
      "the Computer to name the unavailable backend",
      () => output.split("ComputerBackendUnavailableError").length > seen,
    );
  };
  const readComputer = async (path) => {
    let result;
    try {
      result = await owner.execute(
        `return await env.computers.workspace.read(${JSON.stringify({ path })})`,
      );
    } catch (error) {
      // A path the Computer does not hold fails the tool call; anything else is real.
      if (error instanceof ProtocolError) return undefined;
      throw error;
    }
    if (result.isError === true) return undefined;
    const parsed = JSON.parse(
      z.object({ text: z.string() }).parse(result.content[0]).text,
    );
    return z.object({ content: z.string() }).safeParse(parsed).data?.content;
  };
  const writeComputer = (path, content) =>
    execute(
      `return await env.computers.workspace.write(${JSON.stringify({ path, content })})`,
    );
  const removeComputer = (path) =>
    execute(
      `return await env.computers.workspace.exec(${JSON.stringify({
        command: `rm -f ${path}`,
        cwd: "/workspace",
        timeoutMs: 60_000,
      })})`,
    );
  const inFolder = async (name) =>
    stat(join(folder, name)).then(
      () => true,
      () => false,
    );
  const folderText = (name) => readFile(join(folder, name), "utf8");

  // 1. Attach with the saved owner key; only the public half leaves.
  await writeFile(join(folder, "hello.txt"), "from the folder v1\n");
  await saveOysterMcpKey(new URL(endpoint), Readable.from([Buffer.from(key)]), {
    credentialPath,
  });
  const attached = await attachPrivateLocalComputer(
    endpoint,
    { computer: "Folder", folderPath: folder, hostLabel: "proof-laptop" },
    { credentialPath },
  );
  assert.equal(attached.kind, "attached", JSON.stringify(attached));
  assert.equal(attached.computerId, computerId);
  assert.equal(attached.rootPath, folder);
  const { backendId } = attached;
  assert.match(backendId, /^local-[a-z2-7]{16}$/);
  assert.deepEqual(
    await attachPrivateLocalComputer(
      endpoint,
      { computer: "Folder", folderPath: folder },
      { credentialPath },
    ),
    attached,
    "re-running attach returns the same attachment",
  );
  assert.deepEqual(await listPrivateLocalComputers({ credentialPath }), [
    {
      teamId: null,
      origin,
      computerId,
      computerName: "Folder",
      rootPath: folder,
      backendId,
    },
  ]);
  const record = (
    await createPrivateCredentialStore(credentialPath).readLocalBackends(origin)
  )[0];
  assert.ok(record, "Local keeps the attachment record");
  const attachedView = (await backends()).find(({ id }) => id === backendId);
  assert.deepEqual(attachedView, {
    id: backendId,
    kind: "local",
    status: "offline",
    queuePosition: null,
    hostId: null,
    hostLabel: "proof-laptop",
    folderLabel: record.folderLabel,
    detachable: true,
  });

  running = start();
  await until(
    "the machine to come online",
    async () =>
      (await backends()).find(({ id }) => id === backendId)?.status ===
      "online",
  );

  // The actual Shed page chooses Commands with setup facts. An admitted
  // non-owner may receive 403 from /api/setup, so also exercise its PTY path
  // without those optional facts against the real local-only Computer.
  const dist = new URL("../../../../apps/shed/dist/", import.meta.url);
  const types = new Map([
    ["html", "text/html; charset=utf-8"],
    ["js", "text/javascript"],
    ["css", "text/css"],
    ["woff2", "font/woff2"],
    ["wasm", "application/wasm"],
    ["svg", "image/svg+xml"],
    ["png", "image/png"],
  ]);
  const assets = [];
  for (const path of await readdir(dist, { recursive: true })) {
    const contentType = types.get(path.split(".").at(-1));
    if (contentType)
      assets.push({
        path: `/${path}`,
        version: "local-terminal-proof",
        contentType,
        ...(await persist(await readFile(new URL(path, dist)))),
      });
  }
  const ui = await persist(
    new TextEncoder().encode(
      JSON.stringify({
        format: "fungi-assets-v1",
        base: "./",
        assets,
      }),
    ),
  );
  const manifest = JSON.parse(
    await readFile(
      new URL("../../../../apps/shed/package.json", import.meta.url),
      "utf8",
    ),
  );
  const declaration = Schema.decodeUnknownSync(appDeclarationSchema)(
    manifest.fungi.app,
  );
  const shed = await persist(
    new TextEncoder().encode(
      JSON.stringify(
        createAppBuild(
          {
            ...ui,
            version: "local-terminal-proof",
            mediaType: assetBuildMediaType,
          },
          null,
          declaration,
        ),
      ),
    ),
  );
  const installedShed = await installOnOyster({
    url: direct,
    key,
    installationId: "shed",
    release: {
      appId: "app_shed",
      releaseId: "rel_localterminal",
      artifact: {
        artifactRef: shed.artifactRef,
        artifactDigest: shed.digest,
        provenance: {
          sourceRevision: `git:${"a".repeat(40)}`,
          sourceTreeDigest: shed.digest,
          buildRecipeDigest: shed.digest,
        },
      },
    },
  });
  assert.equal(
    installedShed.state,
    "succeeded",
    "Shed installs from its own declaration",
  );
  const browser = await launchIsolatedChromium(chromium, [port, edgePort], {
    headless: true,
    trustCertificates: [certPath],
  });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) =>
      pageErrors.push(error.message.replaceAll(key, "[redacted]")),
    );
    page.on("console", (message) => {
      if (message.type() === "error")
        pageErrors.push(message.text().replaceAll(key, "[redacted]"));
    });
    const attempts = [];
    const socketErrors = [];
    const frames = [];
    page.on("websocket", (socket) => {
      if (new URL(socket.url()).pathname !== "/computer/terminal") return;
      attempts.push(socket.url());
      socket.on("socketerror", (error) => socketErrors.push(error));
      socket.on("framereceived", ({ payload }) => frames.push(payload));
    });
    await page.goto(`${origin}/login`);
    await page.locator('input[name="key"]').fill(key);
    await Promise.all([
      page.waitForURL(`${origin}/`),
      page.getByRole("button", { name: "Sign in", exact: true }).click(),
    ]);
    await page.goto(`${origin}/apps/shed/`);
    const frame = page.frameLocator("#oyster-app");
    try {
      await frame
        .getByRole("textbox", { name: "Command", exact: true })
        .waitFor();
    } catch (cause) {
      const states = await Promise.all(
        page.frames().map(async (frame) => ({
          url: frame.url().split("?")[0],
          text: (await frame.locator("body").innerText()).replaceAll(
            key,
            "[redacted]",
          ),
        })),
      );
      await writeFile(
        join(root, ".botanical/shed-local-terminal-failure.json"),
        JSON.stringify({ pageErrors, states }, null, 2),
      );
      throw cause;
    }
    assert.equal(
      attempts.length,
      0,
      "exec-only setup chooses Commands without a PTY",
    );
    let forbiddenSetup = 0;
    await page.route("**/api/setup**", (route) => {
      forbiddenSetup += 1;
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ error: "forbidden" }),
      });
    });
    await page.reload();
    const reason =
      "This Computer is local-only and has no terminal. Use Commands instead.";
    await frame.getByText(reason, { exact: true }).waitFor();
    assert.equal(
      forbiddenSetup,
      1,
      "setup=undefined follows the owner-only setup refusal",
    );
    assert.equal(
      attempts.length,
      1,
      "Shed really attempted the PTY without setup facts",
    );
    assert.equal(await frame.getByText(reason, { exact: true }).count(), 1);
    assert.deepEqual(
      socketErrors,
      [],
      "the cause arrives in a frame, not an opaque 502 upgrade",
    );
    assert.ok(
      frames.includes(JSON.stringify({ type: "error", message: reason })),
    );
    await page.screenshot({
      path: join(root, ".botanical/shed-local-terminal-refusal.png"),
      fullPage: true,
    });
    console.log(
      `Shed refusal screenshot: ${join(root, ".botanical/shed-local-terminal-refusal.png")}`,
    );
    await context.close();
    console.log(
      "PASS Shed: setup chooses Commands; setup 403 opens PTY and names the local-only refusal once",
    );
  } finally {
    await browser.close();
  }

  const startProcess = async (command, requestId) => {
    const response = await ownerFetch(`/computer/processes/start`, {
      method: "POST",
      headers: { "Idempotency-Key": requestId },
      body: JSON.stringify({ command }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const receipt = await response.json();
    return until("process exit", async () => {
      const response = await ownerFetch(
        `/computer/processes/logs?id=${receipt.id}`,
      );
      assert.equal(response.status, 200);
      const logs = await response.json();
      return logs.process.state === "exited" ? logs : undefined;
    });
  };
  const hello = await startProcess("echo hello", "hello-proof");
  assert.equal(hello.process.exitCode, 0);
  assert.ok(hello.lines.includes("hello"));
  const denied = await startProcess("touch ~/x", "outside-proof");
  assert.equal(denied.process.exitCode, 1);
  const inside = await startProcess("touch ./x", "inside-proof");
  assert.equal(inside.process.exitCode, 0);
  assert.equal(await inFolder("x"), true);
  console.log(
    "PASS Processes: echo hello exits 0; touch ~/x fails; touch ./x succeeds",
  );

  // 2. Two directions, and a command that runs here, in the folder.
  assert.equal(
    await until("hello.txt in the Computer", () =>
      readComputer("/workspace/hello.txt"),
    ),
    "from the folder v1\n",
  );
  const ran = JSON.parse(
    z
      .object({ text: z.string() })
      .parse(
        (
          await bash(
            "printf 'by the agent\\n' > agent.txt; hostname; pwd",
            backendId,
          )
        ).content[0],
      ).text,
  );
  assert.equal(ran.status, "succeeded", JSON.stringify(ran));
  const [ranOn, ranIn] = ran.output.stdout.trim().split("\n");
  assert.equal(ranOn, hostname(), "the command ran on this machine");
  assert.equal(ranIn, folder, "the command ran in the attached folder");
  assert.equal(await folderText("agent.txt"), "by the agent\n");
  assert.equal(await readComputer("/workspace/agent.txt"), "by the agent\n");
  await writeComputer("/workspace/from-computer.txt", "written in SQLite\n");
  await writeFile(join(folder, "hello.txt"), "from the folder v2\n");
  const synced = await bash("cat from-computer.txt", backendId);
  assert.match(synced.text, /written in SQLite/u);
  assert.equal(await folderText("from-computer.txt"), "written in SQLite\n");
  assert.equal(
    await readComputer("/workspace/hello.txt"),
    "from the folder v2\n",
  );

  // 2b. Create and save never replace what the machine holds and the
  // Computer has not seen yet: each pulls the machine first.
  const files = (path, init) => {
    const target = new URL(path, direct);
    target.searchParams.set("computerId", computerId);
    return ownerFetch(`${target.pathname}${target.search}`, {
      ...init,
      headers: { "X-Oyster-Installation": "probe", ...init.headers },
    });
  };
  const create = (name, content) =>
    files(`/files/content?path=/workspace/${name}&exclusive=true`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: content,
    });
  const save = (name, expectedContent, content) =>
    files("/files/replace", {
      method: "POST",
      body: JSON.stringify({
        path: `/workspace/${name}`,
        expectedContent,
        content,
      }),
    });
  await writeFile(join(folder, "made-here.txt"), "the machine's own\n");
  const taken = await create("made-here.txt", "the Computer's\n");
  assert.equal(taken.status, 409, await taken.clone().text());
  assert.equal(await folderText("made-here.txt"), "the machine's own\n");
  await writeComputer("/workspace/edited-here.txt", "base\n");
  assert.match((await bash("true", backendId)).text, /succeeded/u);
  assert.equal(await folderText("edited-here.txt"), "base\n");
  await writeFile(join(folder, "edited-here.txt"), "edited on the machine\n");
  const stale = await save("edited-here.txt", "base\n", "saved over it\n");
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.deepEqual(await stale.json(), { error: "conflict" });
  assert.equal(await folderText("edited-here.txt"), "edited on the machine\n");
  console.log(
    "PASS create and save see the attached machine's newer file and replace nothing",
  );

  // 3. The network drops (the daemon and Local keep running). Files both
  // sides hold before the machine goes away.
  const syncBoth = async (names) => {
    for (const name of names)
      await writeComputer(`/workspace/${name}`, "base\n");
    assert.match((await bash("true", backendId)).text, /succeeded/u);
    for (const name of names) assert.equal(await folderText(name), "base\n");
  };
  await syncBoth(["conflict.txt", "doomed.txt", "both-deleted.txt"]);
  await listen(false);
  await until(
    "the machine to go offline",
    async () =>
      (await backends()).find(({ id }) => id === backendId)?.status ===
      "offline",
  );
  await refusedExec("touch ran-offline.txt", backendId);
  // The refusal names the offline machine by the label it attached with.
  const unsynced = {
    error: "unsynced",
    reason:
      "a machine attached to this Computer is offline, so saving could overwrite its newer changes",
    machine: "proof-laptop",
  };
  const awayCreate = await create("away.txt", "x\n");
  assert.equal(awayCreate.status, 400, await awayCreate.clone().text());
  assert.deepEqual(await awayCreate.json(), unsynced);
  const awaySave = await save(
    "edited-here.txt",
    "edited on the machine\n",
    "while away\n",
  );
  assert.equal(awaySave.status, 400, await awaySave.clone().text());
  assert.deepEqual(await awaySave.json(), unsynced);
  assert.equal(await readComputer("/workspace/away.txt"), undefined);
  console.log(
    "PASS while the machine is away, create and save refuse and name why",
  );
  assert.equal(
    await inFolder("ran-offline.txt"),
    false,
    "an explicit offline backend fails without falling back",
  );
  await writeComputer("/workspace/while-offline.txt", "while away\n");
  assert.equal(
    await readComputer("/workspace/while-offline.txt"),
    "while away\n",
    "the Computer's own files keep working",
  );
  await writeFile(join(folder, "hello.txt"), "from the folder v3\n");
  await writeComputer("/workspace/conflict.txt", "computer\n");
  await writeFile(join(folder, "conflict.txt"), "folder\n");
  await removeComputer("/workspace/doomed.txt");
  await writeFile(join(folder, "doomed.txt"), "folder edit\n");
  await removeComputer("/workspace/both-deleted.txt");
  await rm(join(folder, "both-deleted.txt"));
  // Let the daemon's shim fold the folder edits into its store first.
  await delay(1_000);
  await listen(true);
  assert.equal(
    await until("while-offline.txt in the folder", async () =>
      (await inFolder("while-offline.txt"))
        ? await folderText("while-offline.txt")
        : false,
    ),
    "while away\n",
  );
  assert.equal(
    await until("hello v3 in the Computer", async () => {
      const content = await readComputer("/workspace/hello.txt");
      return content === "from the folder v3\n" && content;
    }),
    "from the folder v3\n",
  );
  assert.equal(
    await until("conflict.txt to take the Computer's version", async () =>
      (await folderText("conflict.txt")) === "computer\n" ? "ok" : false,
    ),
    "ok",
  );
  assert.equal(await readComputer("/workspace/conflict.txt"), "computer\n");
  await until(
    "doomed.txt to leave the folder",
    async () => !(await inFolder("doomed.txt")),
  );
  assert.equal(await readComputer("/workspace/doomed.txt"), undefined);
  assert.equal(await inFolder("both-deleted.txt"), false);
  assert.equal(await readComputer("/workspace/both-deleted.txt"), undefined);

  // Apart again, and the daemon restarts: its fresh store starts from the
  // folder alone, yet the Computer's deletions and edits still win.
  await syncBoth(["restart-doomed.txt", "restart-conflict.txt"]);
  running.controller.abort();
  assert.equal(await running.done, "stopped");
  await until(
    "the machine to go offline",
    async () =>
      (await backends()).find(({ id }) => id === backendId)?.status ===
      "offline",
  );
  await removeComputer("/workspace/restart-doomed.txt");
  await writeComputer("/workspace/restart-conflict.txt", "computer\n");
  await writeFile(join(folder, "restart-conflict.txt"), "folder\n");
  await writeFile(join(folder, "local-new.txt"), "made while apart\n");
  running = start();
  await until(
    "restart-doomed.txt to leave the folder",
    async () => !(await inFolder("restart-doomed.txt")),
  );
  assert.equal(await readComputer("/workspace/restart-doomed.txt"), undefined);
  assert.equal(
    await until(
      "restart-conflict.txt to take the Computer's version",
      async () =>
        (await folderText("restart-conflict.txt")) === "computer\n"
          ? "ok"
          : false,
    ),
    "ok",
  );
  assert.equal(
    await readComputer("/workspace/restart-conflict.txt"),
    "computer\n",
  );
  assert.equal(
    await until("local-new.txt in the Computer", () =>
      readComputer("/workspace/local-new.txt"),
    ),
    "made while apart\n",
  );

  // The host never holds the device's private key, nor does it list the
  // folder's absolute path. (A command's own output, like pwd, is the
  // Computer's data and may name it.)
  assert.equal(JSON.stringify(await backends()).includes(folder), false);
  const needles = [Buffer.from(record.privateKey)];
  const scan = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await scan(path);
      else {
        const bytes = await readFile(path);
        for (const needle of needles)
          assert.equal(
            bytes.includes(needle),
            false,
            `${path} must not hold the device's private key`,
          );
      }
    }
  };
  await scan(join(work, "state"));

  // 4. Detach through the CLI owner: Local stops, the socket closes, and the
  // host rejects the device's signed redial.
  const signer = await importSeamSigner(
    `${backendId.slice("local-".length)}:${record.privateKey}`,
  );
  const dial = new URL(
    `/api/computers/${encodeURIComponent(computerId)}/backends/${backendId}/connect`,
    origin,
  );
  const signedDial = async () =>
    fetch(dial, {
      headers: {
        [seamHeader]: await signSeamRequest(
          signer,
          `fungi-local-backend:${computerId}:${backendId}`,
          "GET",
          dial.href,
          unsignedPayload,
        ),
      },
    });
  assert.equal(
    (await signedDial()).status,
    426,
    "while attached, a signed plain request is told to upgrade",
  );
  const detached = await detachPrivateLocalComputer(endpoint, "Folder", {
    credentialPath,
  });
  assert.deepEqual(detached, { kind: "detached" });
  assert.equal(await running.done, "detached");
  assert.deepEqual(await listPrivateLocalComputers({ credentialPath }), []);
  assert.equal(
    (await backends()).some(({ id }) => id === backendId),
    false,
  );
  assert.equal(
    (await signedDial()).status,
    404,
    "a detached device's signed redial is rejected",
  );
  await refusedExec("true", backendId);
  assert.deepEqual(
    await detachPrivateLocalComputer(endpoint, "Folder", { credentialPath }),
    { kind: "not-attached" },
  );
  console.log(
    JSON.stringify({
      proof: "oyster-local-backend",
      verdict: "pass",
      statuses: [...new Set(statuses)],
    }),
  );
} catch (error) {
  // Let the Worker's own log lines for the failing request reach the buffer.
  await delay(1_000);
  console.error(output.replaceAll(key, "[redacted]"));
  throw error;
} finally {
  running?.controller.abort();
  await running?.done;
  await owner?.close();
  child.kill("SIGTERM");
  await stopped;
  for (const connection of edgeSockets) connection.destroy();
  edge?.close();
  await rm(work, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
}
