// A deployed Oyster keeps everything through an update. The Oyster npm serves
// as `latest`, bundled from its own shipped worker.ts and wrangler.jsonc, takes
// what a real one holds, through its own routes: an App with data, a chat, a
// key, a saved secret, a Computer with a saved file, a website channel, a
// Discord channel, an Agent's own schedule, an armed scheduled workflow, a generated picture, an App approval and a key
// limited to chosen resources. This checkout's Oyster then starts on the same
// storage, and every one of them must still be there and still work. It ends
// by checking the way back: a changed address refuses, and putting it back
// opens the same Oyster. Needs Docker, for the Computer's own image.
//
//   node --import tsx test/standalone/deployed-upgrade.native.mjs [old Oyster npm version]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { log } from "node:console";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { installRelease, packRelease } from "@fungi.computer/oyster/pack";
import { installOnOyster } from "../../dist/installation-client.js";
import { createSessionClient } from "@fungi.computer/session-wire";
import { deployOyster, publicOyster } from "./deployed-oyster.fixture.mjs";
import {
  nativeAppClient,
  nativeFixturePort,
  until,
} from "./workflow-native.fixture.mjs";
import { workflowGitProvider } from "./workflow-git.fixture.mjs";
import {
  installProofContainerTrap,
  proofContainerDockerfile,
} from "../../../../tooling/proof-containers/proof-janitor.mjs";
import { discordDouble } from "./deployed-upgrade.discord.mjs";
import { appBackend as groveBackend } from "../../../../apps/grove/backend/methods.ts";
import { appBackend as trellisBackend } from "../../../../apps/trellis/backend/methods.ts";
import trellisMetadata from "../../../../apps/trellis/package.json" with { type: "json" };
import { appBackend as probeBackend } from "./workflow-probe/methods.ts";
import groveMetadata from "../../../../apps/grove/package.json" with { type: "json" };

const { fetch, Request } = globalThis;
const groveDeclaration = buildAppDeclaration(
  groveBackend,
  groveMetadata.fungi.app,
);

const trellisDeclaration = buildAppDeclaration(
  trellisBackend,
  trellisMetadata.fungi.app,
);
/** The workflow probe, which may also draw: one App holds both approvals. */
const drawingProbe = buildAppDeclaration(probeBackend, {
  displayName: "Workflow proof App",
  capabilities: ["computer.execute", "computer.readFile", "media.generation"],
  backend: {
    bindings: [{ name: "COMPUTER", operations: ["exec", "processStart"] }],
  },
  handlers: [],
  roles: [],
});

/** What self-hosted Oysters run now; npm names why when it cannot be read. */
const latestOyster = () =>
  execFileSync(
    "npm",
    [
      "view",
      "@fungi.computer/oyster",
      "dist-tags.latest",
      "--prefer-online",
      "--registry",
      "https://registry.npmjs.org",
    ],
    { encoding: "utf8", timeout: 90_000 },
  ).trim();
const oldVersion = process.argv[2] ?? latestOyster();
assert.match(oldVersion, /^\d+\.\d+\.\d+$/u, "npm named no latest Oyster");

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
await mkdir(`${root}.botanical`, { recursive: true });
const work = await mkdtemp(`${root}.botanical/deployed-upgrade-`);
const port = await nativeFixturePort();
const origin = `http://127.0.0.1:${port}`;
/** The address the Oyster believes it has; a loopback one has no model. */
const address = "oyster.test";
const publicOrigin = `https://${address}`;
const computers = installProofContainerTrap("oyster-deployed-upgrade");
const provider = await workflowGitProvider();
const discord = await discordDouble();
const ownerKey = randomBytes(24).toString("hex");
const credentialKey = randomBytes(32).toString("base64url");
const websiteProofKey = randomBytes(32).toString("base64url");
const websiteAddressKey = randomBytes(32).toString("base64url");
const owner = { Authorization: `Bearer ${ownerKey}` };
const json = { "Content-Type": "application/json" };

/**
 * Run one Oyster on the storage both versions share, with its Computer's image,
 * the proof's doubles for outside services, and the address it believes it has.
 */
const deploy = (
  name,
  packageDirectory,
  wranglerBin,
  { host = address, model = "drawing" } = {},
) =>
  deployOyster({
    work,
    port,
    ownerKey,
    credentialKey,
    name,
    packageDirectory,
    wranglerBin,
    address: `https://${host}`,
    configure: (config, version) => withDoubles(config, version, model),
    secrets: {
      OYSTER_WEBSITE_PROOF_KEY: websiteProofKey,
      OYSTER_WEBSITE_ADDRESS_KEY: websiteAddressKey,
    },
    args: ["--local-upstream", host, "--upstream-protocol", "https"],
    // The first start builds the Computer's image.
    readyMs: 600_000,
  });

async function withDoubles(
  config,
  { project, packageDirectory, worker },
  model,
) {
  // The Computer's own image, built from what this version ships.
  const computer = join(packageDirectory, "dist/cloudflare-computer");
  const dockerfile = join(project, "Dockerfile");
  await writeFile(
    dockerfile,
    proofContainerDockerfile(
      computers.name,
      await readFile(join(computer, "Dockerfile"), "utf8"),
    ),
  );
  config.name = computers.workerName;
  config.containers = config.containers.map((container) => ({
    ...container,
    image: dockerfile,
    image_build_context: computer,
  }));
  const shipped = JSON.stringify(worker);
  const doubles = JSON.stringify(
    fileURLToPath(new URL("./deployed-upgrade.doubles.mjs", import.meta.url)),
  );
  config.main = join(project, "worker.mjs");
  await writeFile(
    config.main,
    `import { ProofAi, skippingClock } from ${doubles};
import { StandaloneWorkflowRuns as Runs } from ${shipped};
export * from ${shipped};
export { default } from ${shipped};
export { ProofAi };
export class StandaloneWorkflowRuns extends skippingClock(Runs) {}
`,
  );
  // The AI double is a service: a model call carries its abort signal to it.
  config.compatibility_flags = [
    ...config.compatibility_flags,
    "enable_abortsignal_rpc",
  ];
  delete config.ai;
  delete config.artifacts;
  config.services = [
    { binding: "AI", service: config.name, entrypoint: "ProofAi" },
  ];
  Object.assign(config.vars, {
    GIT_ORIGIN: provider.origin,
    DISCORD_ORIGIN: discord.origin,
    ARTIFACTS_ACCOUNT_ID: "workflow-proof",
    ARTIFACTS_NAMESPACE: "oyster",
    ARTIFACTS_API_TOKEN: "local-provider",
    WORKFLOW_CODE_LOCAL_DEV: "true",
    PROOF_MODEL: model,
  });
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
async function put(path, body, headers = owner) {
  const response = await fetch(`${origin}${path}`, {
    method: "PUT",
    // As the Oyster's own page sends it.
    headers: { ...headers, ...json, Origin: publicOrigin },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `${path}: ${text.slice(0, 600)}`);
}
const apps = nativeAppClient(origin, owner, { key: ownerKey });
const start = (computerId) =>
  until(
    async () => {
      const response = await fetch(
        `${origin}/api/computers/${computerId}/start`,
        { method: "POST", headers: owner },
      );
      return { status: response.status, body: await response.text() };
    },
    ({ status }) => status === 200,
    `Computer ${computerId} starts`,
    180_000,
  );
const readFileOn = (computerId, path, options) =>
  call(
    `/api/computers/${computerId}/files?path=${encodeURIComponent(path)}`,
    options,
  );
/** One picture, asked for as an App asks, under one fixed request. */
const picture = () =>
  call("/media/generate", {
    headers: { ...owner, "X-Oyster-Installation": "probe" },
    body: {
      requestId: "media_request_000000000000000000001",
      destination: { path: "/kept.png" },
      settings: {
        model: "@cf/black-forest-labs/flux-2-klein-4b",
        prompt: "A mushroom",
        width: 1024,
        height: 1024,
      },
    },
  });
const stamps = () => apps.call("probe", "stamps", {});
/**
 * The key reaches its one Computer and its one App, and nothing beside them;
 * the App whose drawing the owner took away may not draw.
 */
async function grantsHold(computerId, limitedKey) {
  const read = async (target, path) => {
    const response = await fetch(
      `${origin}/files/content?path=${encodeURIComponent(path)}&computerId=${target}`,
      { headers: { ...limitedKey, "X-Oyster-Installation": "probe" } },
    );
    return { status: response.status, text: await response.text() };
  };
  assert.deepEqual(await read(computerId, "/kept.txt"), {
    status: 200,
    text: "saved before the update",
  });
  const beside = await read("workspace", "/kept.png");
  assert.equal(beside.status, 403, beside.text);
  await call("/apps/probe/methods/stamps", { body: {}, headers: limitedKey });
  await call("/apps/notes/methods/readNote", {
    body: {},
    headers: limitedKey,
    status: 403,
  });
  await call("/media/generate", {
    body: {},
    headers: { ...owner, "X-Oyster-Installation": "narrowed" },
    status: 403,
  });
}
/** The owner's own edit: one capability no longer belongs to one App. */
async function takeAway(installationId, capability) {
  const path = `/api/installations/${installationId}/grants`;
  const page = await call(path, {
    headers: { ...owner, Accept: "application/json" },
  });
  const response = await fetch(`${origin}${path}`, {
    method: "PUT",
    headers: { ...owner, ...json, Origin: publicOrigin },
    body: JSON.stringify({
      storeGeneration: page.storeGeneration,
      authorityVersion: page.permissions.authority.authorityVersion,
      artifactDigest: page.artifactDigest,
      declaredOperationsDigest: page.permissions.declaredOperations.digest,
      command: {
        kind: "change-grants",
        changes: [{ capability, grant: null }],
      },
    }),
  });
  assert.equal(response.status, 200, await response.text());
}
/** A visitor on the website channel, from the site's own page. */
async function visitor(siteKey, part, { token, body, status, from } = {}) {
  const response = await fetch(
    `${origin}/api/embed/v1/sites/${siteKey}${part}`,
    {
      method: "POST",
      headers: {
        ...json,
        origin: from ?? publicOrigin,
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    },
  );
  const text = await response.text();
  assert.equal(response.status, status, `${part}: ${text.slice(0, 600)}`);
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
const waterings = (read) => said(read).split("Watered the fern").length - 1;
const discordReply = (text) =>
  until(
    discord.posted,
    (posted) => posted.includes(text),
    `Discord gets "${text}"`,
    90_000,
  );

let running;
try {
  const old = await publicOyster(work, oldVersion);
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

  running = await deploy("old-oyster", old.packageDirectory, old.wranglerBin);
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
  await apps.install(
    "chat",
    new URL("../../../../apps/grove/backend/index.ts", import.meta.url),
    "Grove",
    groveDeclaration,
  );
  await apps.approve("chat");
  // A starter as the old setup left it: only what installing grants.
  await apps.install(
    "grove",
    new URL("../../../../apps/grove/backend/index.ts", import.meta.url),
    "Grove",
    groveDeclaration,
  );
  const starterGrants = async () =>
    (await call("/api/installations"))
      .find(({ installationId }) => installationId === "grove")
      .authority.approvedGrants.map(({ capability }) => capability);
  assert.ok(!(await starterGrants()).includes("approvals"));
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
  const offered = async (headers) =>
    (await call("/agents", { headers })).find(
      (item) => item.agentId === agentId,
    ).mayArchive;
  // Releases before Archive do not say whether an App may archive.
  const hadArchive = (await offered(grove)) === true;

  // Two Apps the owner approved, and one the owner then took drawing from.
  const probe = new URL("./workflow-probe/index.fixture.ts", import.meta.url);
  const trellis = new URL(
    "../../../../apps/trellis/backend/index.ts",
    import.meta.url,
  );
  await apps.install("probe", probe, "WorkflowProbe", drawingProbe);
  await apps.approve("probe");
  await apps.install("trellis", trellis, "Trellis", trellisDeclaration);
  await apps.approve("trellis");
  await apps.install("narrowed", probe, "WorkflowProbe", drawingProbe);
  await takeAway("narrowed", "media.generation");

  // A Computer with a saved file, and a key limited to it and to one App.
  const kept = await call("/api/computers", {
    body: { name: "kept", size: "small", requestId: "kept-computer" },
  });
  const keptId = kept.computerId;
  assert.ok(keptId, JSON.stringify(kept));
  await start(keptId);
  await put(`/api/computers/${keptId}/files`, {
    path: "/kept.txt",
    content: "saved before the update",
  });
  const savedFile = await readFileOn(keptId, "/kept.txt");
  await call(`/api/computers/${keptId}/stop`, { body: {} });
  const limited = await call("/api/keys", {
    status: 201,
    body: {
      name: "one-computer-one-app",
      grants: [
        {
          capability: "computer.use",
          targets: { kind: "selected", ids: [keptId] },
        },
        {
          capability: "apps.use",
          targets: { kind: "selected", ids: ["probe"] },
        },
      ],
    },
  });
  const limitedKey = { Authorization: `Bearer ${limited.plaintext}` };

  // A generated picture, saved as a media operation and as a file.
  await start("workspace");
  const drawn = await until(
    picture,
    ({ kind }) => kind !== "pending",
    "the picture is drawn",
  );
  assert.equal(drawn.kind, "succeeded", JSON.stringify(drawn));

  await grantsHold(keptId, limitedKey);

  // A website channel with a visitor's conversation in it.
  const { binding } = await call("/api/websites", {
    status: 201,
    headers: { ...owner, "x-request-id": "kept-website" },
    body: {
      agentId,
      selector: { provider: "web", origins: ["https://site.example"] },
      persona: "Answer visitors kindly.",
    },
  });
  const { siteKey } = binding.selector;
  const guest = await visitor(siteKey, "/visitors", { body: {}, status: 201 });
  await visitor(siteKey, "/messages", {
    token: guest.accessToken,
    body: { requestId: "visitor-before", text: "Are you open today?" },
    status: 202,
  });

  // A Discord channel that has answered a member.
  const { binding: bot } = await call("/api/discord", {
    status: 201,
    headers: { ...owner, "x-request-id": "kept-discord" },
    body: discord.binding(agentId),
  });
  await discord.ask(origin, bot.bindingId, "Is mushroom-1 ready?");
  await discordReply("Noted mushroom-1");

  // A schedule the Agent made for itself, which has already run once.
  const wateringId = await chats(agentId).createSession("watering");
  const watering = () => chats(agentId).session(wateringId);
  await watering().send("Schedule the watering");
  await until(
    () => watering().read(),
    (read) => waterings(read) >= 1,
    "the Agent's schedule runs",
    150_000,
  );

  // An armed workflow that its schedule starts.
  const listed = await apps.call("trellis", "catalog", {});
  const stampable = listed.apps.find(
    ({ installationId }) => installationId === "probe",
  );
  const draft = await apps.call("trellis", "saveDraft", {
    workflowId: "scheduled",
    expectedRevision: 0,
    draft: {
      definition: {
        format: "fungi.workflow/v1",
        title: "Every five minutes",
        apps: { probe: { appId: "app_probe", role: "probe" } },
        input: {
          type: "object",
          properties: {
            scheduledAt: { type: "string" },
            eventId: { type: "string" },
          },
          required: ["scheduledAt", "eventId"],
          additionalProperties: false,
        },
        nodes: [
          {
            id: "stamp",
            kind: "app",
            app: "probe",
            method: "stamp",
            methodDigest: stampable.methods.stamp.digest,
            values: { at: { from: { node: "$input", port: "scheduledAt" } } },
          },
        ],
        edges: [],
        output: { at: { node: "stamp", port: "at" } },
        triggers: [
          {
            id: "clock",
            on: "schedule",
            cron: { expression: "*/5 * * * *", timeZone: "UTC" },
          },
        ],
      },
      layout: {},
    },
  });
  assert.equal(draft.kind, "saved", JSON.stringify(draft));
  const published = await apps.publish("scheduled", draft.revision);
  assert.equal(published.kind, "published", JSON.stringify(published));
  const armed = await apps.call("trellis", "arm", {
    workflowId: "scheduled",
    commit: published.commit,
    triggerId: "clock",
    bindings: { probe: "probe" },
  });
  assert.equal(armed.kind, "armed", JSON.stringify(armed));
  await until(stamps, (rows) => rows.length >= 1, "the schedule fires", 90_000);
  const firedBefore = (await stamps()).length;
  await running.stop();
  running = undefined;
  log(`Oyster ${oldVersion} holds everything; updating`);

  const current = join(root, "node_modules/wrangler/bin/wrangler.js");
  running = await deploy("new-oyster", root, current, { model: "offline" });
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
  // This checkout's setup gives the starter what nobody had decided.
  const starter = (await call("/api/installations")).find(
    ({ installationId }) => installationId === "grove",
  );
  const set = await installOnOyster({
    url: origin,
    key: ownerKey,
    installationId: "grove",
    release: starter.release,
    defaultApp: true,
  });
  assert.equal(set.state, "succeeded", JSON.stringify(set));
  assert.ok((await starterGrants()).includes("approvals"));
  // Archive is a call added to a permission both Apps already held. Nobody
  // decided the starter's by hand, so setup above leaves it granted.
  const starterApp = { ...owner, "X-Oyster-Installation": "grove" };
  assert.equal(await offered(starterApp), true);
  await call(`/agents/${agentId}/archive`, { headers: starterApp, body: {} });
  await call(`/agents/${agentId}/unarchive`, { headers: starterApp, body: {} });
  if (hadArchive) {
    // The owner approved "chat" by hand, Archive included: it keeps it.
    assert.equal(await offered(grove), true);
    await call(`/agents/${agentId}/archive`, { headers: grove, body: {} });
    await call(`/agents/${agentId}/unarchive`, { headers: grove, body: {} });
  } else {
    // The owner approved "chat" by hand: setting it up again adds nothing and
    // asks them for exactly the new calls.
    assert.equal(await offered(grove), false);
    const chatApp = (await call("/api/installations")).find(
      ({ installationId }) => installationId === "chat",
    );
    const asked = await installOnOyster({
      url: origin,
      key: ownerKey,
      installationId: "chat",
      release: chatApp.release,
    });
    assert.notEqual(asked.state, "succeeded", JSON.stringify(asked));
    const [waiting] = (await call("/api/app-updates")).updates;
    assert.equal(waiting.installationId, "chat");
    assert.match(JSON.stringify(waiting.update.asks), /archive/iu);
    assert.equal(await offered(grove), false);
  }
  // The schedule keeps starting its armed workflow, with nothing re-armed.
  await until(
    stamps,
    (rows) => rows.length > firedBefore + 1,
    "the old schedule fires after the update",
    90_000,
  );
  const triggers = await apps.call("trellis", "listTriggers", {});
  assert.deepEqual(
    triggers.schedules.map(({ scheduleId, state }) => [scheduleId, state]),
    [[armed.scheduleId, "active"]],
  );
  // The Agent's own schedule keeps running, with nothing re-made.
  const wateredBefore = waterings(await watering().read());
  await until(
    () => watering().read(),
    (read) => waterings(read) > wateredBefore,
    "the Agent's old schedule runs after the update",
    150_000,
  );
  // The bot keeps its binding, its sealed token and its conversation.
  assert.match(
    JSON.stringify(await call("/api/discord")),
    new RegExp(bot.bindingId, "u"),
  );
  const talked = await call(`/api/discord/${bot.bindingId}/conversations`);
  assert.equal(talked.conversations.length, 1, JSON.stringify(talked));
  await discord.ask(origin, bot.bindingId, "Is mushroom-2 ready?");
  await discordReply("Noted mushroom-2");
  const botChat = await call(
    `/api/discord/${bot.bindingId}/conversations/${talked.conversations[0].sessionId}`,
  );
  assert.match(JSON.stringify(botChat), /mushroom-1.*mushroom-2/u);
  // The Computer starts with its file; the limited key allows and refuses.
  await start(keptId);
  assert.deepEqual(await readFileOn(keptId, "/kept.txt"), savedFile);
  await grantsHold(keptId, limitedKey);
  // The model is offline, so only the saved operation can give this answer.
  await start("workspace");
  assert.deepEqual(await picture(), drawn);
  // The website channel keeps its conversation, its visitor and its rules.
  const sites = await call("/api/websites");
  assert.match(JSON.stringify(sites), new RegExp(siteKey, "u"));
  const { conversations } = await call(
    `/api/websites/${binding.bindingId}/conversations`,
  );
  assert.equal(conversations.length, 1, JSON.stringify(conversations));
  await visitor(siteKey, "/messages", {
    token: guest.accessToken,
    body: { requestId: "visitor-after", text: "And tomorrow?" },
    status: 202,
  });
  await visitor(siteKey, "/visitors", {
    body: {},
    from: "https://elsewhere.example",
    status: 403,
  });
  const transcript = await call(
    `/api/websites/${binding.bindingId}/conversations/${conversations[0].sessionId}`,
  );
  assert.match(JSON.stringify(transcript), /open today.*And tomorrow/u);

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
  running = await deploy("moved-oyster", root, current, { host: "moved.test" });
  const answer = await fetch(`${origin}/login`);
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
  await provider.close();
  await discord.close();
  computers.cleanup();
  await delay(200);
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
