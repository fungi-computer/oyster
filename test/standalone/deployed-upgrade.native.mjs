// A deployed Oyster keeps everything through an update. The last public Oyster,
// from npm and bundled from its own shipped worker.ts and wrangler.jsonc, takes
// an App with data, a chat, a key and a saved secret; this checkout's Oyster
// then starts on that same storage, and every one of them must still be there
// and still work. It ends by checking the way back: a changed address refuses,
// and putting it back opens the same Oyster.
//
//   node --import tsx test/standalone/deployed-upgrade.native.mjs [old Oyster npm version]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { log } from "node:console";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { installRelease, packRelease } from "@fungi.computer/oyster/pack";
import { createSessionClient } from "@fungi.computer/session-wire";
import { parse as parseJsonc } from "jsonc-parser";
import {
  nativeAppClient,
  nativeFixturePort,
  until,
} from "./workflow-native.fixture.mjs";
import { appBackend as groveBackend } from "../../../../apps/grove/backend/methods.ts";
import groveMetadata from "../../../../apps/grove/package.json" with { type: "json" };

const { fetch, Request } = globalThis;
const groveDeclaration = buildAppDeclaration(
  groveBackend,
  groveMetadata.fungi.app,
);

/** The last public Oyster, in Fungi 0.162.1: what self-hosted Oysters run. */
const lastPublicOyster = "0.91.1";
const oldVersion = process.argv[2] ?? lastPublicOyster;

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
await mkdir(`${root}.botanical`, { recursive: true });
const work = await mkdtemp(`${root}.botanical/deployed-upgrade-`);
const port = await nativeFixturePort();
const origin = `http://127.0.0.1:${port}`;
const ownerKey = randomBytes(24).toString("hex");
const credentialKey = randomBytes(32).toString("base64url");
const owner = { Authorization: `Bearer ${ownerKey}` };
const json = { "Content-Type": "application/json" };

/** Run one Oyster's shipped Worker on the storage both versions share. */
async function deploy(name, packageDirectory, wranglerBin, address = origin) {
  const project = join(work, name);
  await mkdir(project, { recursive: true });
  const examples = join(packageDirectory, "examples/standalone");
  const config = parseJsonc(
    await readFile(join(examples, "wrangler.jsonc"), "utf8"),
  );
  // No Docker here: the Computer's container image is not part of this proof.
  // No model either: from a loopback address both Oysters end a turn with
  // "setup_required" before any call; what is read back is the chat itself.
  delete config.containers;
  config.main = join(examples, "worker.ts");
  config.vars.OYSTER_ORIGIN = address;
  await writeFile(join(project, "wrangler.json"), JSON.stringify(config));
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
      "--var",
      `OYSTER_OWNER_KEY:${ownerKey}`,
      "--var",
      `OYSTER_CREDENTIAL_KEY:${credentialKey}`,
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
    output
      .replaceAll(ownerKey, "[owner key]")
      .replaceAll(credentialKey, "[credential key]")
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
      120_000,
    );
  } catch (cause) {
    await stop();
    throw new Error(`${name} did not start:\n${diagnostics()}`, { cause });
  }
  return { stop, diagnostics };
}

async function call(path, { status = 200, headers = owner, body } = {}) {
  const response = await fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? headers : { ...headers, ...json },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text.slice(0, 600)}`);
  return JSON.parse(text);
}
const note = (method, body, headers) =>
  call(`/apps/notes/methods/${method}`, { body, headers });
/** Chats go through Grove, as in the desktop: the host admits only its App. */
const grove = { ...owner, "X-Oyster-Installation": "chat" };
const chats = (agentId) =>
  createSessionClient({
    baseUrl: `${origin}/agents/${agentId}`,
    fetch: (input, init) => {
      const request = new Request(input, init);
      for (const [name, value] of Object.entries(grove))
        request.headers.set(name, value);
      return fetch(request);
    },
  });
const said = (read) => JSON.stringify(read.messages.map(({ value }) => value));

let running;
try {
  const old = join(work, "old");
  await mkdir(old, { recursive: true });
  await writeFile(join(old, "package.json"), '{"private":true}');
  execFileSync(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--save-exact",
      `@fungi.computer/oyster@${oldVersion}`,
      "wrangler",
      "react",
      "react-dom",
    ],
    { cwd: old, stdio: ["ignore", "ignore", "inherit"] },
  );
  const oldPackage = join(old, "node_modules/@fungi.computer/oyster");
  assert.equal(
    JSON.parse(await readFile(join(oldPackage, "package.json"), "utf8"))
      .version,
    oldVersion,
  );
  const release = join(work, "notes-release");
  await packRelease({
    appId: "app_notes",
    releaseId: "rel_beforeupdate",
    sourceDirectory: repository,
    sourceRevision: `git:${execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repository,
      encoding: "utf8",
    }).trim()}`,
    packageStoreDirectory: execFileSync("pnpm", ["store", "path"], {
      cwd: repository,
      encoding: "utf8",
    }).trim(),
    recipe: {
      entry: "packages/oyster/examples/notes-app/ui/index.html",
      assets: {
        maxManifestBytes: 1_048_576,
        maxObjects: 1024,
        maxObjectBytes: 16_777_216,
        maxTotalBytes: 67_108_864,
      },
      assetBase: "./",
      maxOutputBytes: 67_108_864,
      backend: {
        entry: "packages/oyster/examples/notes-app/backend/index.ts",
        exportName: "Notes",
        compatibilityDate: "2026-09-04",
        runtime: { kind: "durable-facet", stateSchema: 1 },
      },
    },
    outDirectory: release,
  });

  running = await deploy(
    "old-oyster",
    oldPackage,
    join(old, "node_modules/wrangler/bin/wrangler.js"),
  );
  const installed = await installRelease({
    directory: release,
    url: origin,
    key: ownerKey,
    installationId: "notes",
  });
  assert.equal(installed.status, 201, await installed.text());
  await note("saveNote", { text: "written before the update" });
  const issued = await call("/api/keys", {
    status: 201,
    body: {
      name: "old-agent",
      grants: [{ capability: "apps.use", targets: { kind: "all" } }],
    },
  });
  const agentKey = { Authorization: `Bearer ${issued.plaintext}` };
  const secret = await call("/api/vault/secrets", {
    status: 201,
    body: {
      name: "old_secret",
      destinations: [{ host: "api.example.com", methods: ["GET"] }],
      placement: "bearer",
      secret: "kept-through-the-update",
    },
  });
  const apps = nativeAppClient(origin, owner, { key: ownerKey });
  await apps.install(
    "chat",
    new URL("../../../../apps/grove/backend/index.ts", import.meta.url),
    "Grove",
    groveDeclaration,
  );
  await apps.approve("chat");
  const { agentId } = await call("/agents", {
    headers: grove,
    body: { name: "Old friend", requestId: "old-agent" },
  });
  const sessionId = await chats(agentId).createSession("old-chat");
  await chats(agentId).session(sessionId).send("Remember the old oak tree");
  const oldChat = await until(
    () => chats(agentId).session(sessionId).read(),
    (read) => read.terminals.length === 1,
    "the old chat's turn settles",
  );
  assert.match(said(oldChat), /old oak tree/u);
  await running.stop();
  running = undefined;
  log(`Oyster ${oldVersion}: an App with data, a chat, a key and a secret`);

  const current = join(root, "node_modules/wrangler/bin/wrangler.js");
  running = await deploy("new-oyster", root, current);
  assert.deepEqual(await note("readNote", {}), {
    text: "written before the update",
  });
  assert.deepEqual(await note("readNote", {}, agentKey), {
    text: "written before the update",
  });
  const chat = chats(agentId).session(sessionId);
  const after = await chat.read();
  assert.deepEqual(after.messages, oldChat.messages);
  assert.deepEqual(after.terminals, oldChat.terminals);
  for (const [path, id] of [
    ["/api/keys", issued.key.keyId],
    ["/api/vault", secret.connectionId],
    ["/api/installations", "chat"],
  ]) {
    assert.ok(id, path);
    assert.match(JSON.stringify(await call(path)), new RegExp(id, "u"), path);
  }
  // Everything old also still takes new work.
  await note("saveNote", { text: "written after the update" });
  await chat.send("And the new birch");
  const continued = await until(
    () => chat.read(),
    (read) => read.terminals.length === 2,
    "the old chat goes on",
  );
  assert.match(said(continued), /old oak tree.*new birch/u);
  await running.stop();
  running = undefined;

  // Another address of the same Worker, as after a move to an own domain.
  const moved = `http://localhost:${port}`;
  running = await deploy("moved-oyster", root, current, moved);
  const answer = await fetch(`${moved}/login`);
  const refused = await answer.json();
  assert.equal(answer.status, 409, JSON.stringify(refused));
  assert.equal(refused.recovery, "restore_origin");
  await running.stop();
  running = await deploy("restored-oyster", root, current);
  assert.deepEqual(await note("readNote", {}), {
    text: "written after the update",
  });
  log(`Oyster ${oldVersion} -> this checkout: nothing lost; PASS`);
} catch (cause) {
  if (running) log(running.diagnostics());
  throw cause;
} finally {
  await running?.stop();
  await delay(200);
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
