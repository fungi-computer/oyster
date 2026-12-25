import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { replacedByNewerVersion } from "@fungi.computer/agar/build-on-merge";
import * as Effect from "effect/Effect";
import { base64url } from "jose";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import * as Schema from "effect/Schema";
import {
  parseAppId,
  parseArtifactRef,
  parseReleaseId,
  parseSha256Digest,
  parseSourceRevision,
  type ArtifactRef,
  type Sha256Digest,
} from "@fungi.computer/puffball";
import {
  createCapturedCandidatePreparer,
  normalizeAppPublisherRecipe,
  type AppPublisherCoreConfigInput,
  type BuildOutput,
} from "../src/build/effect.js";
import {
  createLocalBuildExecutor,
  createLocalCommitSourceCapture,
} from "../src/build/local-build.js";
import {
  candidateManifestObjects,
  encodeTeamAppCandidateManifest,
  teamAppCandidateManifestSchema,
  type TeamAppCandidateManifest,
} from "../src/build/submission-contract.js";
import {
  contentObjectRef,
  putContentObject,
  type ContentObjectBucket,
  contentObjectOwner,
} from "../src/build/content-objects.js";
import { stageBuildOutput } from "../src/build/artifact-writer.js";
import { createBuildEgress } from "../src/build-egress.js";
import { backendJsonSchema } from "@fungi.computer/puffball/backend";
import {
  createOysterAppBuilds,
  migrateOysterAppBuilds,
  oysterAppBuildTimeoutMs,
  buildJobLogMaxBytes,
  type OysterAppBuildOptions,
  type OysterBuildComputer,
  type OysterBuildLocation,
  type BuildJobLog,
  retainedBuildLogs,
} from "../src/app-builds.js";
import { buildJobDiagnostic, createBuildJobLog } from "../src/build/job-log.js";
import { standaloneBuildRoutes } from "../src/standalone/builds.js";
import {
  buildOnMergeHostConformance,
  type BuildOnMergeHostHarness,
} from "../src/testing/build-on-merge-host-conformance.js";
import { serveHost } from "../src/authorization.js";
import type { OysterAuthResult } from "../src/host.js";
import {
  verifyRelease,
  type ArtifactDeletes,
  type ArtifactHeads,
  type ArtifactStore,
} from "../src/release.js";

/** The fixture tenant's upload namespace. */
const tenantObjects = contentObjectOwner("tenant-1");

const assets = {
  maxManifestBytes: 65_536,
  maxObjects: 16,
  maxObjectBytes: 65_536,
  maxTotalBytes: 131_072,
};
const appId = "app_fixture";
const computerObjectId = "computer-object-1";

let work: string;
let sourceRevision: string;
/** The fixture build's output, as the Computer's builder holds it. */
let built: BuildOutput;
let candidate: TeamAppCandidateManifest;
let normalized: ReturnType<typeof normalizeAppPublisherRecipe>;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "oyster-app-builds-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, ...args], { encoding: "utf8" }).trim();
  git("init", "--quiet");
  await writeFile(
    join(work, "package.json"),
    JSON.stringify({ name: "fixture" }),
  );
  await mkdir(join(work, "bundle"));
  await writeFile(
    join(work, "bundle/index.html"),
    "<!doctype html><title>Built on the Computer</title>",
  );
  git("add", ".");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  sourceRevision = `git:${git("rev-parse", "HEAD")}`;
  normalized = normalizeAppPublisherRecipe({
    appId,
    recipe: {
      kind: "bundled-html",
      entry: "bundle/index.html",
      assets,
      assetBase: "./",
      backend: null,
      maxOutputBytes: assets.maxTotalBytes,
    },
  });
  // What the fixed builder command produces on the Computer for this commit.
  const prepared = await Effect.runPromise(
    createCapturedCandidatePreparer(
      {
        appId: parseAppId(appId),
        recipe: normalized.recipe,
        buildRecipeDigest: normalized.buildRecipeDigest,
      },
      {
        sourceCapture: createLocalCommitSourceCapture(
          work,
          parseSourceRevision(sourceRevision),
        ),
        buildExecutor: createLocalBuildExecutor(),
      },
    ).prepareCandidate(parseReleaseId("rel_build")),
  );
  built = prepared.output;
  candidate = {
    appId: prepared.appId,
    output: stageBuildOutput(built).manifest,
    provenance: prepared.provenance,
  };
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

/** One stored object and the SHA-256 its writer had the store verify. */
type StoredObject = { bytes: Uint8Array; digest: Sha256Digest | null };

const digestOf = (bytes: Uint8Array) =>
  parseSha256Digest(
    `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  );

/** The host artifact store over memory, as R2 keeps it: `put` overwrites and
 * verifies nothing (as `r2ArtifactStore` writes a root), `head` reports the
 * size and any SHA-256 a streamed upload had the store check. */
function memoryStore(): ArtifactStore &
  ArtifactHeads &
  ArtifactDeletes & { objects: Map<string, StoredObject> } {
  const objects = new Map<string, StoredObject>();
  return {
    objects,
    get: (artifactRef: ArtifactRef) =>
      Promise.resolve(objects.get(artifactRef)?.bytes.slice() ?? null),
    put: (artifactRef: ArtifactRef, bytes: Uint8Array) => {
      objects.set(artifactRef, { bytes: bytes.slice(), digest: null });
      return Promise.resolve();
    },
    delete: (artifactRef: ArtifactRef) => {
      objects.delete(artifactRef);
      return Promise.resolve();
    },
    head: (artifactRef: ArtifactRef) => {
      const object = objects.get(artifactRef);
      return Promise.resolve(
        object === undefined
          ? null
          : { byteLength: object.bytes.byteLength, digest: object.digest },
      );
    },
  };
}

/** The same memory as an R2 bucket the egress streams into: a put whose
 * body's SHA-256 differs from the one it names is refused, and a put under
 * `onlyIf: { etagDoesNotMatch: "*" }` on a taken key stores nothing and
 * resolves `null`. */
function bucketOver(
  store: ReturnType<typeof memoryStore>,
): ContentObjectBucket {
  return {
    head: (key) => {
      const object = store.objects.get(key);
      return Promise.resolve(
        object === undefined
          ? null
          : {
              size: object.bytes.byteLength,
              checksums:
                object.digest === null
                  ? {}
                  : {
                      sha256: Uint8Array.from(
                        object.digest.slice("sha256:".length).match(/../gu) ??
                          [],
                        (pair) => Number.parseInt(pair, 16),
                      ).buffer,
                    },
            },
      );
    },
    async put(key, value, { sha256, onlyIf }) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : new Uint8Array(await new Response(value).arrayBuffer());
      const digest = digestOf(bytes);
      if (digest !== `sha256:${sha256}`) throw new Error("Checksum mismatch");
      if (onlyIf?.etagDoesNotMatch === "*" && store.objects.has(key))
        return null;
      store.objects.set(key, { bytes, digest });
      return { key };
    },
  };
}

/** What the Computer's builder uploads through the egress before its manifest. */
async function upload(
  store: ReturnType<typeof memoryStore>,
  output: BuildOutput = built,
) {
  const staged = stageBuildOutput(output);
  for (const object of candidateManifestObjects(staged.manifest)) {
    const bytes = staged.objects.find(
      ({ digest }) => digest === object.digest,
    )?.bytes;
    expect(
      await putContentObject(
        bucketOver(store),
        tenantObjects,
        object,
        new Response(bytes).body,
        object.mediaType,
      ),
    ).toBe("stored");
  }
}

function fixture(
  simulate: (job: { jobId: string; command: string }) => Promise<number>,
  source: ReturnType<typeof normalizeAppPublisherRecipe> = normalized,
  templates: OysterAppBuildOptions["templates"] = {
    read: () => Promise.resolve(null),
  },
  /** The output whose objects the builder uploads before it reports. */
  uploaded: BuildOutput | null = built,
  buildOutput: Readonly<{
    stdout?: string;
    stderr?: string;
    log?: BuildJobLog;
  }> = {},
) {
  const store = memoryStore();
  let hostedBackend = true;
  const port: OysterBuildComputer = {
    buildBackend: () =>
      Promise.resolve(
        hostedBackend ? { kind: "hosted" } : { kind: "no_backend" },
      ),
    async runBuild(input) {
      if (uploaded !== null) await upload(store, uploaded);
      const exitCode = await simulate(input);
      const capture = await createBuildJobLog();
      if (buildOutput.stdout !== undefined)
        capture.append(new TextEncoder().encode(buildOutput.stdout));
      if (buildOutput.stderr !== undefined)
        capture.append(new TextEncoder().encode(buildOutput.stderr));
      return {
        output: { exitCode, stderr: buildOutput.stderr ?? "" },
        log: buildOutput.log ?? capture.finish(),
      };
    },
  };
  const heads = { count: 0 };
  const owner = fromNodeSqlite(new DatabaseSync(":memory:"));
  const reopen = () =>
    createOysterAppBuilds({
      owner,
      tenantId: "tenant-1",
      computer: { name: "workspace", objectId: computerObjectId, port },
      artifacts: {
        ...store,
        head: (artifactRef) => {
          heads.count += 1;
          return store.head(artifactRef);
        },
      },
      templates,
    });
  const builds = reopen();
  builds.registerSource({
    appId: parseAppId(appId),
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-fixture",
    },
    recipe: source.recipe,
    buildRecipeDigest: source.buildRecipeDigest,
  });
  return {
    builds,
    store,
    heads,
    reopen,
    setHostedBackend: (available: boolean) => {
      hostedBackend = available;
    },
  };
}

it("observes durable build state and pages retained bytes without starting another build", async () => {
  const raw = new Uint8Array(128 * 1024 + 7).fill(97);
  raw.set(new TextEncoder().encode("🍄tail"), raw.length - 8);
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    log: {
      encoding: "base64url",
      output: base64url.encode(raw),
      truncated: { droppedBytes: 123 },
    },
  });
  const started = await f.builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner",
  });
  const id = started.build.jobId;
  expect(await f.builds.observe("other", id, 0)).toBeNull();
  expect(await f.builds.observe("bonsai", "missing", 0)).toBeNull();
  const running = await f.builds.observe("bonsai", id, 0);
  expect(running).toMatchObject({
    run: {
      id,
      source: "oyster.build",
      sourceRevision,
      state: "running",
      log: null,
      cost: null,
    },
    log: null,
  });
  expect(running?.run.startedAt).toBeUndefined();
  await started.run();
  const first = await f.reopen().observe("bonsai", id, 0);
  expect(first).toMatchObject({
    run: {
      state: "failed",
      log: { cursor: 131072, size: raw.length, eof: false },
    },
    log: { droppedBytes: 123 },
    result: { status: "failed", release: null },
  });
  expect(base64url.decode(first?.log?.output ?? "")).toEqual(
    raw.subarray(0, 131072),
  );
  const tail = await f
    .reopen()
    .observe("bonsai", id, first?.run.log?.cursor ?? 0);
  expect(tail?.run.log).toEqual({
    cursor: raw.length,
    size: raw.length,
    eof: true,
  });
  expect(base64url.decode(tail?.log?.output ?? "")).toEqual(
    raw.subarray(131072),
  );
  expect(tail?.run.requestedAt).toBe(running?.run.requestedAt);
  expect(tail?.run.endedAt).toBeUndefined();
  expect(
    (await f.builds.observe("bonsai", id, raw.length + 100))?.log?.output,
  ).toBe("");
  await f.store.delete(parseArtifactRef(`artifact:build-log-${id}`));
  expect(await f.reopen().observe("bonsai", id, 0)).toMatchObject({
    run: { state: "failed", log: null },
    log: null,
  });
});

it("retains a failing build's complete combined output in its existing artifact store across reopen", async () => {
  const stdout = "compiler stdout\n";
  const stderr = "Tourtois compile failed: café 🍄\r\n" + "e".repeat(50_000);
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout,
    stderr,
  });
  const started = await f.builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner",
  });
  const completed = await started.run();
  const log = await f.reopen().readLog(completed.jobId);
  expect(log).not.toBeNull();
  expect(log?.truncated).toBeNull();
  expect(base64url.decode(log?.output ?? "")).toEqual(
    new TextEncoder().encode(stdout + stderr),
  );
  expect(completed.detail?.length).toBeLessThanOrEqual(200);
  expect(completed.detail).toContain("?log");
  expect(f.store.objects.size).toBe(1);
  const routes = standaloneBuildRoutes(() => ({
    buildBackend: () => Promise.resolve({ kind: "no_backend" }),
    startBuild: () => Promise.resolve({ kind: "refused", reason: "no_source" }),
    readBuild: (jobId) => Promise.resolve(f.reopen().read(jobId)),
    readBuildLog: (jobId) => f.reopen().readLog(jobId),
  }));
  const served = serveHost(
    routes,
    (request): Promise<OysterAuthResult> =>
      Promise.resolve({
        kind: "admitted",
        principal: {
          actor: {
            kind: "member",
            memberId: request.headers.get("member") ?? "guest",
          },
          role: request.headers.get("member") === "owner" ? "owner" : "member",
        },
      }),
    { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
  );
  const url = `https://oyster.test/api/builds/${completed.jobId}?log`;
  const response = await served.request(url, { headers: { member: "owner" } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(log);
  const refused = await served.request(url, { headers: { member: "guest" } });
  expect(refused.status).toBe(403);
  expect(await refused.text()).not.toContain(stderr.slice(0, 20));
  expect(await f.reopen().readLog("unknown")).toBeNull();
  const backendUrl = "https://oyster.test/api/build-backend";
  const backend = await served.request(backendUrl, {
    headers: { member: "owner" },
  });
  expect(backend.status).toBe(200);
  expect(await backend.json()).toEqual({ kind: "no_backend" });
  const guestBackend = await served.request(backendUrl, {
    headers: { member: "guest" },
  });
  expect(guestBackend.status).toBe(403);
});

/** A provider-shaped key, assembled so source scanners see no key. */
const buildCanary = ["ghp_", "7Zk9P2mQa4Wv6Xc8Bn0Ds3Fg5Hj1Lr9Ty2Ui"].join("");
/** Byte scan: one code unit per byte, so a needle matches raw bytes only. */
const holds = (bytes: Uint8Array, needle: string) =>
  Array.from(bytes, (byte) => String.fromCharCode(byte))
    .join("")
    .includes(needle);

it("scrubs a key a build script prints from the stored log, the diagnostic and the ?log read", async () => {
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout: `deploying with token=${buildCanary}\n`,
    stderr: `fatal: bad credentials ${buildCanary}\n`,
  });
  const started = await f.builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner",
  });
  const completed = await started.run();
  const log = await f.reopen().readLog(completed.jobId);
  const retained = base64url.decode(log?.output ?? "");
  expect(new TextDecoder().decode(retained)).toBe(
    "deploying with token=[REDACTED]\nfatal: bad credentials [REDACTED]\n",
  );
  const served = serveHost(
    standaloneBuildRoutes(() => ({
      buildBackend: () => Promise.resolve({ kind: "no_backend" }),
      startBuild: () =>
        Promise.resolve({ kind: "refused", reason: "no_source" }),
      readBuild: (jobId) => Promise.resolve(f.reopen().read(jobId)),
      readBuildLog: (jobId) => f.reopen().readLog(jobId),
    })),
    (): Promise<OysterAuthResult> =>
      Promise.resolve({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
    { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
  );
  const served200 = await served.request(
    `https://oyster.test/api/builds/${completed.jobId}?log`,
  );
  const sinks = [
    ...[...f.store.objects.values()].map((object) => object.bytes),
    retained,
    new TextEncoder().encode(completed.detail ?? ""),
    new Uint8Array(await served200.arrayBuffer()),
  ];
  expect(sinks).toHaveLength(4);
  for (const sink of sinks) {
    expect(holds(sink, buildCanary)).toBe(false);
    expect(holds(sink, buildCanary.slice(0, 20))).toBe(false);
    expect(holds(sink, buildCanary.slice(-20))).toBe(false);
  }
});

// Each shift is its own test: scanning a ~100 KiB log costs 0.1 to 0.4 s, and
// the six together approached the 5 s default under gate load.
it.each([0, 16_383, 16_384, 32_767, 32_768, 49_151])(
  "masks a key split across events and scan windows without changing other bytes (shift %i)",
  async (shift) => {
    const capture = await createBuildJobLog();
    const text = `${"-".repeat(shift)}\nsecret=${buildCanary}\n${"after\n".repeat(9000)}`;
    const bytes = new TextEncoder().encode(text);
    for (let at = 0; at < bytes.length; at += 997)
      capture.append(bytes.subarray(at, at + 997));
    const result = capture.finish();
    const retained = base64url.decode(result.output);
    expect(holds(retained, buildCanary.slice(0, 12))).toBe(false);
    expect(holds(retained, buildCanary.slice(-12))).toBe(false);
    expect(new TextDecoder().decode(retained)).toBe(
      text.replace(buildCanary, "[REDACTED]"),
    );
  },
);

it("keeps raw terminal and split UTF-8 bytes exactly while scanning", async () => {
  const capture = await createBuildJobLog();
  const raw = Uint8Array.of(
    0xe2,
    0x82,
    0x1b,
    0x5b,
    0x33,
    0x31,
    0x6d,
    0xff,
    0x00,
  );
  capture.append(raw.subarray(0, 2));
  capture.append(raw.subarray(2));
  expect(base64url.decode(capture.finish().output)).toEqual(raw);
});

it("scrubs a key from a build's failure diagnostic", async () => {
  const diagnostic = await buildJobDiagnostic(
    "job_1",
    `push failed with ${buildCanary} rejected`,
  );
  expect(diagnostic).toContain("?log");
  expect(
    holds(new TextEncoder().encode(diagnostic), buildCanary.slice(0, 20)),
  ).toBe(false);
});

it("allocates only for output received by a tiny build", async () => {
  const capture = await createBuildJobLog();
  expect(capture.allocatedBytes).toBe(0);
  expect(base64url.decode(capture.finish().output).byteLength).toBe(0);
  capture.append(new TextEncoder().encode("ok\n"));
  expect(capture.allocatedBytes).toBeLessThanOrEqual(4096);
  expect(base64url.decode(capture.finish().output)).toEqual(
    new TextEncoder().encode("ok\n"),
  );
});

it("grows the tail ring on demand and retains the latest bytes after wrap", async () => {
  const capture = await createBuildJobLog();
  const half = buildJobLogMaxBytes / 2;
  capture.append(new Uint8Array(half).fill(72));
  capture.append(new Uint8Array(3).fill(65));
  expect(capture.allocatedBytes).toBeLessThan(buildJobLogMaxBytes);
  for (let index = 0; index < 300; index += 1)
    capture.append(new Uint8Array(4096).fill(index % 256));
  // Once the head is full, the tail must never allocate more than its 1 MiB.
  expect(capture.allocatedBytes - half).toBeLessThanOrEqual(half);
  const result = capture.finish();
  const expectedTail = new Uint8Array(3 + 300 * 4096);
  expectedTail.fill(65, 0, 3);
  for (let index = 0; index < 300; index += 1)
    expectedTail.fill(index % 256, 3 + index * 4096, 3 + (index + 1) * 4096);
  expect(result.truncated).toEqual({
    droppedBytes: expectedTail.length - half,
  });
  const bytes = base64url.decode(result.output);
  // Deep-equal walks millions of individual array entries in Vitest, making
  // this otherwise cheap ring proof time out under gate load.
  expect(bytes.subarray(0, half).every((byte) => byte === 72)).toBe(true);
  expect(
    bytes
      .subarray(half)
      .every(
        (byte, index) =>
          byte === expectedTail[expectedTail.length - half + index],
      ),
  ).toBe(true);
});

it("grows both retained log buffers logarithmically across small writes", async () => {
  const capture = await createBuildJobLog();
  const chunk = new Uint8Array(64);
  const half = buildJobLogMaxBytes / 2;
  let reallocations = 0;
  let previousCapacity = capture.allocatedBytes;
  for (let index = 0; index < (2 * half) / chunk.byteLength + 1; index += 1) {
    capture.append(chunk);
    if (capture.allocatedBytes !== previousCapacity) {
      reallocations += 1;
      previousCapacity = capture.allocatedBytes;
    }
  }
  // 4 KiB initial capacity then doubling to 1 MiB: nine growths per buffer.
  expect(reallocations).toBeLessThanOrEqual(18);
  expect(capture.allocatedBytes).toBe(buildJobLogMaxBytes);
});

it("keeps only the last five build logs per App and every job's status", async () => {
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout: "out\n",
  });
  const jobIds: string[] = [];
  for (let index = 0; index < retainedBuildLogs + 2; index += 1) {
    const started = await f.builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner",
    });
    await started.run();
    jobIds.push(started.build.jobId);
  }
  const reopened = f.reopen();
  const [pruned, kept] = [jobIds.slice(0, 2), jobIds.slice(2)];
  for (const jobId of pruned) {
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(false);
    // A pruned log reads as absent; its job status remains.
    expect(await reopened.readLog(jobId)).toBeNull();
    expect(reopened.read(jobId)).not.toBeNull();
  }
  for (const jobId of kept)
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
  expect(kept).toHaveLength(retainedBuildLogs);
});

it("counts only jobs that stored a log toward the retained five", async () => {
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout: "out\n",
  });
  const logged: string[] = [];
  const buildLogged = async () => {
    const started = await f.builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner",
    });
    await started.run();
    logged.push(started.build.jobId);
  };
  for (let index = 0; index < 3; index += 1) await buildLogged();
  // Jobs that never reach the Computer write no log.
  const logless: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const started = await f.builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner",
    });
    logless.push(started.build.jobId);
  }
  for (let index = 0; index < 3; index += 1) await buildLogged();
  expect(logged).toHaveLength(6);
  for (const jobId of logged.slice(0, 1))
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(false);
  for (const jobId of logged.slice(1))
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
  expect(f.store.objects.size).toBe(retainedBuildLogs);
  for (const jobId of logless) expect(f.reopen().read(jobId)).not.toBeNull();
});

it("looks for stored logs only until the fifth, then deletes older ones directly", async () => {
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout: "out\n",
  });
  const start = () =>
    f.builds.start({ appId, sourceRevision, requestedBy: "owner" });
  for (let index = 0; index < 20; index += 1) await (await start()).run();
  const loglessNewest = 2;
  for (let index = 0; index < loglessNewest; index += 1) await start();
  const last = await start();
  f.heads.count = 0;
  await last.run();
  expect(f.heads.count).toBeLessThanOrEqual(retainedBuildLogs + loglessNewest);
  expect(f.store.objects.size).toBe(retainedBuildLogs);
});

it("prunes one installation's build logs without touching another installation's", async () => {
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stdout: "out\n",
  });
  const otherAppId = "app_other";
  const other = normalizeAppPublisherRecipe({
    appId: parseAppId(otherAppId),
    recipe: normalized.recipe,
  });
  f.builds.registerSource({
    appId: parseAppId(otherAppId),
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-other-fixture",
    },
    recipe: other.recipe,
    buildRecipeDigest: other.buildRecipeDigest,
  });
  const run = async (id: string) => {
    const started = await f.builds.start({
      appId: id,
      sourceRevision,
      requestedBy: "owner",
    });
    await started.run();
    return started.build.jobId;
  };
  const otherJobs = [await run(otherAppId), await run(otherAppId)];
  const firstJobs: string[] = [];
  for (let index = 0; index < retainedBuildLogs + 2; index += 1)
    firstJobs.push(await run(appId));
  // The busier installation pruned its own two oldest logs only.
  for (const jobId of firstJobs.slice(0, 2))
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(false);
  for (const jobId of firstJobs.slice(2))
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
  for (const jobId of otherJobs) {
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
    expect(await f.reopen().readLog(jobId)).not.toBeNull();
  }
  // Pruning the other installation later leaves the first one's five intact.
  const more: string[] = [];
  for (let index = 0; index < retainedBuildLogs; index += 1)
    more.push(await run(otherAppId));
  for (const jobId of otherJobs)
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(false);
  for (const jobId of more)
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
  for (const jobId of firstJobs.slice(2))
    expect(f.store.objects.has(`artifact:build-log-${jobId}`)).toBe(true);
});

it("serves a build log only through the owner door and answers others without its bytes", async () => {
  const stderr = "private compiler failure\n";
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    stderr,
  });
  const started = await f.builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner",
  });
  const { jobId } = await started.run();
  const routes = standaloneBuildRoutes(() => ({
    buildBackend: () => Promise.resolve({ kind: "no_backend" }),
    startBuild: () => Promise.resolve({ kind: "refused", reason: "no_source" }),
    readBuild: (id) => Promise.resolve(f.reopen().read(id)),
    readBuildLog: (id) => f.reopen().readLog(id),
  }));
  const served = serveHost(
    routes,
    (request): Promise<OysterAuthResult> =>
      Promise.resolve({
        kind: "admitted",
        principal: {
          actor: {
            kind: "member",
            memberId: request.headers.get("member") ?? "guest",
          },
          role: request.headers.get("member") === "owner" ? "owner" : "member",
        },
      }),
    { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
  );
  const get = (id: string, member: string) =>
    served.request(`https://oyster.test/api/builds/${id}?log`, {
      headers: { member },
    });
  const owned = await get(jobId, "owner");
  expect(owned.status).toBe(200);
  expect(await owned.text()).toContain("output");
  for (const member of ["member", "guest"]) {
    const refused = await get(jobId, member);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("private");
  }
  // An unknown job answers not found, never fabricated bytes.
  expect((await get("build_unknown", "owner")).status).toBe(404);
});

it("keeps exactly a 2 MiB head/tail and counts discarded raw bytes, including split UTF-8", async () => {
  const capture = await createBuildJobLog();
  const head = new Uint8Array(buildJobLogMaxBytes / 2).fill(72);
  const tail = new Uint8Array(buildJobLogMaxBytes / 2).fill(84);
  const middle = new TextEncoder().encode("🍄\r\n");
  capture.append(head);
  capture.append(middle.subarray(0, 1));
  capture.append(middle.subarray(1));
  capture.append(tail.subarray(0, 29));
  capture.append(tail.subarray(29));
  const raw = capture.finish();
  const f = fixture(() => Promise.resolve(1), normalized, undefined, null, {
    log: raw,
  });
  const started = await f.builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner",
  });
  await started.run();
  const log = await f.reopen().readLog(started.build.jobId);
  expect(log?.truncated).toEqual({ droppedBytes: 6 });
  const bytes = base64url.decode(log?.output ?? "");
  expect(bytes.byteLength).toBe(2 * 1024 * 1024);
  expect(bytes.subarray(0, head.byteLength).every((byte) => byte === 72)).toBe(
    true,
  );
  expect(bytes.subarray(head.byteLength).every((byte) => byte === 84)).toBe(
    true,
  );
});

/** The upload grant the fixed command carries to the Computer's builder. */
function grantOf(command: string): string {
  const encoded = /team-candidate-builder\.mjs '([A-Za-z0-9_-]+)'/u.exec(
    command,
  )?.[1];
  expect(encoded).toBeDefined();
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ uploadGrant: Schema.String })),
  )(new TextDecoder().decode(base64url.decode(encoded ?? "")), {
    onExcessProperty: "ignore",
  }).uploadGrant;
}

it("repository registration replays with the existing fork identity, not the manifest identity", () => {
  const { builds } = fixture(() => {
    throw new Error("Registration must not run a build");
  });
  const input = {
    appId: "app_original",
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-fixture",
    },
    recipe: {
      kind: "bundled-html",
      entry: "bundle/index.html",
      assets,
      assetBase: "./",
      backend: null,
      maxOutputBytes: assets.maxTotalBytes,
    },
  } satisfies {
    appId: string;
    location: OysterBuildLocation;
    recipe: AppPublisherCoreConfigInput["recipe"];
  };
  const first = builds.registerRepositorySource(input);
  const replay = builds.registerRepositorySource({
    ...input,
    appId: "app_another_attempt",
  });
  expect(first).toMatchObject({
    kind: "registered",
    source: { appId: "app_fixture", location: input.location },
  });
  expect(replay).toEqual(first);
  expect(builds.readSource("app_original")).toBeNull();
  expect(builds.readSource("app_another_attempt")).toBeNull();
});

it("repository registration refuses an App identity already bound to another repository", () => {
  const { builds } = fixture(() => {
    throw new Error("No build during registration");
  });
  const original = builds.readSource(appId);
  const result = builds.registerRepositorySource({
    appId,
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "different",
    },
    recipe: {
      kind: "bundled-html",
      entry: "bundle/index.html",
      assets,
      assetBase: "./",
      backend: null,
      maxOutputBytes: assets.maxTotalBytes,
    },
  });
  expect(result).toEqual({ kind: "conflict" });
  expect(builds.readSource(appId)).toEqual(original);
});

it("builds a registered source's exact commit on the Computer into a verified Release", async () => {
  // The simulated Computer reads `builds` only once a build runs.
  const { builds } = fixture(async ({ jobId, command }) => {
    expect(command).toContain(
      `TEAM_BUILD_REMOTE=https://git.team.internal/git/bonsai/my-fixture.git`,
    );
    // Scratch is on the Computer's disk, never an on-box VM's RAM-backed /tmp.
    expect(command).toContain("mktemp -d /var/tmp/fungi-app-build-");
    expect(command).toContain('export TMPDIR="$work/tmp"');
    expect(command).toContain(
      `TEAM_BUILD_REPORT=https://build.team.internal/jobs/${jobId}`,
    );
    expect(builds.admitExecution(jobId, computerObjectId)).toBe(true);
    expect(builds.admitExecution(jobId, "another-computer")).toBe(false);
    // The egress clone: one repository, read only, this Computer only.
    const pass = builds.gitPassFor(computerObjectId, {
      installationId: "bonsai",
      repository: "my-fixture",
      scope: "read",
    });
    expect(pass).not.toBeNull();
    const target = {
      installationId: "bonsai",
      repository: "my-fixture",
      scope: "read",
    } as const;
    expect(builds.admitGitPass(pass ?? "", target)).toEqual({
      requestedBy: "owner-1",
    });
    expect(
      builds.admitGitPass(pass ?? "", { ...target, scope: "write" }),
    ).toBeNull();
    expect(
      builds.admitGitPass(pass ?? "", { ...target, repository: "other" }),
    ).toBeNull();
    expect(builds.gitPassFor("another-computer", target)).toBeNull();
    const admitted = builds.admitBuild(jobId, computerObjectId);
    expect(admitted).not.toBeNull();
    expect(builds.admitBuild(jobId, "another-computer")).toBeNull();
    const credentialId = admitted?.credentialId ?? "";
    // Object uploads: this job's grant on this Computer, bounded by its recipe.
    expect(
      await builds.admitObjectUpload(jobId, computerObjectId, grantOf(command)),
    ).toEqual({
      maxObjectBytes: assets.maxObjectBytes * 2,
      owner: tenantObjects,
    });
    expect(
      await builds.admitObjectUpload(jobId, computerObjectId, "forged"),
    ).toBeNull();
    expect(
      await builds.admitObjectUpload(
        jobId,
        "another-computer",
        grantOf(command),
      ),
    ).toBeNull();
    // A wrong grant or a candidate for another commit is refused.
    expect(
      (await builds.submitCandidate(jobId, candidate, "forged", credentialId))
        .status,
    ).toBe(403);
    expect(
      (
        await builds.submitCandidate(
          jobId,
          {
            ...candidate,
            provenance: {
              ...candidate.provenance,
              sourceRevision: parseSourceRevision(`git:${"b".repeat(40)}`),
            },
          },
          grantOf(command),
          credentialId,
        )
      ).status,
    ).toBe(409);
    const submitted = await builds.submitCandidate(
      jobId,
      candidate,
      grantOf(command),
      credentialId,
    );
    expect(submitted.status).toBe(200);
    await builds.record({
      kind: "build-status",
      jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    return 0;
  });
  const { build, run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  expect(build.status).toBe("running");
  const done = await run();
  expect(done.status).toBe("succeeded");
  expect(await builds.observe("bonsai", build.jobId, 0)).toMatchObject({
    run: {
      state: "needs_review",
      outputs: [{ kind: "release", ref: build.releaseId }],
    },
    result: { release: done.release },
  });
  expect(done.release?.releaseId).toBe(build.releaseId);
  expect(done.release?.artifact.provenance.sourceRevision).toBe(sourceRevision);
  expect(builds.release(build.releaseId)).toEqual(done.release);
  // The clone credential ends with the job.
  expect(
    builds.gitPassFor(computerObjectId, {
      installationId: "bonsai",
      repository: "my-fixture",
      scope: "read",
    }),
  ).toBeNull();
});

it("captures a registered fork for its read-only clone and never installs a manual candidate", async () => {
  const fork = {
    kind: "installation",
    installationId: "bonsai",
    repository: "my-fixture-key-composer",
  } as const;
  const target = { ...fork, scope: "read" } as const;
  let clonePass = "";
  const { builds, reopen } = fixture(async ({ jobId, command }) => {
    expect(command).toContain(
      "TEAM_BUILD_REMOTE=https://git.team.internal/git/bonsai/my-fixture-key-composer.git",
    );
    const pass = builds.gitPassFor(computerObjectId, target);
    expect(pass).not.toBeNull();
    clonePass = pass ?? "";
    expect(reopen().admitGitPass(clonePass, target)).toEqual({
      requestedBy: "owner-1",
    });
    for (const refused of [
      { ...target, repository: "my-fixture" },
      { ...target, repository: "another-key-fork" },
      { ...target, installationId: "other-bonsai" },
      { ...target, scope: "write" as const },
    ]) {
      expect(builds.gitPassFor(computerObjectId, refused)).toBeNull();
      expect(builds.admitGitPass(clonePass, refused)).toBeNull();
    }
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    expect(
      (
        await builds.submitCandidate(
          jobId,
          candidate,
          grantOf(command),
          credentialId,
        )
      ).status,
    ).toBe(200);
    await builds.record({
      kind: "build-status",
      jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    return 0;
  });
  builds.registerSource({
    appId: parseAppId(appId),
    location: fork,
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  const { build, run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  // Later source registration cannot redirect this job or widen its pass.
  builds.registerSource({
    appId: parseAppId(appId),
    location: { ...fork, repository: "my-fixture" },
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  const done = await run();
  expect(done.status).toBe("succeeded");
  expect(done.release?.artifact.provenance.sourceRevision).toBe(sourceRevision);
  expect(reopen().release(build.releaseId)).toEqual(done.release);
  expect(done.installation).toBeNull();
  expect(
    await reopen().install(build.jobId, () => {
      throw new Error("A manual candidate must not reach the installer");
    }),
  ).toBe(false);
  expect(reopen().admitGitPass(clonePass, target)).toBeNull();
});

it("records the built Release in the artifact store as an installable, verified Release", async () => {
  const { builds, store } = fixture(async ({ jobId, command }) => {
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    await builds.submitCandidate(
      jobId,
      candidate,
      grantOf(command),
      credentialId,
    );
    await builds.record({
      kind: "build-artifact",
      jobId,
      credentialId,
      digest: `sha256:${"a".repeat(64)}`,
      bytes: 1,
    });
    return 0;
  });
  const { run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  const done = await run();
  // Exit 0 after the artifact report settles succeeded without a status report.
  expect(done.status).toBe("succeeded");
  if (done.release === null) throw new Error("The build recorded no Release");
  const verified = await verifyRelease(store, done.release);
  expect(verified.ui?.kind).toBe("assets");
});

/** Run one build that submits the shared manifest and settles on its artifact report. */
async function buildWith(
  prepare: (store: ReturnType<typeof memoryStore>) => void,
  uploaded: BuildOutput | null = built,
) {
  const { builds, store } = fixture(
    async ({ jobId, command }) => {
      const credentialId =
        builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
      await builds.submitCandidate(
        jobId,
        candidate,
        grantOf(command),
        credentialId,
      );
      await builds.record({
        kind: "build-artifact",
        jobId,
        credentialId,
        digest: `sha256:${"a".repeat(64)}`,
        bytes: 1,
      });
      return 0;
    },
    normalized,
    undefined,
    uploaded,
  );
  prepare(store);
  const { run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "o",
  });
  return { done: await run(), store };
}

function firstAsset() {
  if (built.kind === "backend" || built.ui.content.kind !== "assets")
    throw new Error("The fixture builds an asset UI");
  const [asset] = built.ui.content.assets;
  if (asset === undefined) throw new Error("The fixture builds one asset");
  return {
    artifactRef: parseArtifactRef(
      `artifact:sha256-${digestOf(asset.bytes).slice("sha256:".length)}`,
    ),
    asset,
  };
}

it("shares an object a packed upload already stored, as one representation", async () => {
  const { artifactRef, asset } = firstAsset();
  const { done, store } = await buildWith((memory) => {
    memory.objects.set(artifactRef, {
      bytes: asset.bytes.slice(),
      digest: null,
    });
  });
  expect(done.status).toBe("succeeded");
  if (done.release === null) throw new Error("The build recorded no Release");
  expect((await verifyRelease(store, done.release)).ui?.kind).toBe("assets");
});

it("fails a manifest whose object was never uploaded", async () => {
  const { done, store } = await buildWith(() => undefined, null);
  expect(done.status).toBe("failed");
  expect(done.release).toBeNull();
  // The job log is retained, but no asset manifest or Release root is written.
  expect([...store.objects.keys()]).toEqual([
    `artifact:build-log-${done.jobId}`,
  ]);
});

it("fails a manifest whose stored object has another size or an unverified digest", async () => {
  const { artifactRef, asset } = firstAsset();
  // Bytes some other writer left at the address, never checked by the store.
  const unverified = await buildWith((memory) => {
    memory.objects.set(artifactRef, {
      bytes: new TextEncoder().encode("other"),
      digest: null,
    });
  }, null);
  expect(unverified.done.status).toBe("failed");
  expect(unverified.done.release).toBeNull();
  const resized = await buildWith((memory) => {
    memory.objects.set(artifactRef, {
      bytes: asset.bytes.slice(1),
      digest: digestOf(asset.bytes),
    });
  }, null);
  expect(resized.done.status).toBe("failed");
  expect(resized.done.release).toBeNull();
});

it("refuses an uploaded object whose bytes are not its digest, keeping a verified one", async () => {
  const store = memoryStore();
  const { asset } = firstAsset();
  const named = {
    digest: digestOf(asset.bytes),
    byteLength: asset.bytes.byteLength,
  };
  expect(
    await putContentObject(
      bucketOver(store),
      tenantObjects,
      named,
      new Response(new TextEncoder().encode("forged")).body,
      "application/octet-stream",
    ),
  ).toBe("refused");
  expect(store.objects.size).toBe(0);
  expect(
    await putContentObject(
      bucketOver(store),
      tenantObjects,
      named,
      new Response(asset.bytes).body,
      "application/octet-stream",
    ),
  ).toBe("stored");
  // Write-once: the verified object is kept; another body is read through
  // and discarded (cancelling it would reset the uploader's connection).
  const before = store.objects.get(
    contentObjectRef(tenantObjects, named.digest, "application/octet-stream"),
  );
  expect(
    await putContentObject(
      bucketOver(store),
      tenantObjects,
      named,
      new Response(asset.bytes).body,
      "application/octet-stream",
    ),
  ).toBe("stored");
  expect(
    store.objects.get(
      contentObjectRef(tenantObjects, named.digest, "application/octet-stream"),
    ),
  ).toBe(before);
  // Write-once: bytes the store never checksummed are never replaced. Of
  // another size they refuse the upload; of the named size they are kept for
  // the candidate check to read and hash.
  const plain = new Uint8Array([1, 2]);
  const other = { digest: digestOf(plain), byteLength: plain.byteLength };
  for (const [held, outcome] of [
    [{ bytes: new Uint8Array([1, 2, 3]), digest: null }, "refused"],
    [{ bytes: new Uint8Array([3, 4]), digest: null }, "stored"],
  ] as const) {
    store.objects.set(
      contentObjectRef(tenantObjects, other.digest, "application/octet-stream"),
      held,
    );
    expect(
      await putContentObject(
        bucketOver(store),
        tenantObjects,
        other,
        new Response(plain).body,
        "application/octet-stream",
      ),
    ).toBe(outcome);
    expect(
      store.objects.get(
        contentObjectRef(
          tenantObjects,
          other.digest,
          "application/octet-stream",
        ),
      ),
    ).toBe(held);
  }
});

it("has written a reported failure to the job row by the time record returns", async () => {
  let settled: string | undefined;
  const { builds } = fixture(async ({ jobId }) => {
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    await builds.record({
      kind: "build-status",
      jobId,
      credentialId,
      status: "failed",
      detail: "the build script exited 2",
    });
    settled = builds.read(jobId)?.status;
    return 0;
  });
  await (
    await builds.start({ appId, sourceRevision, requestedBy: "owner-1" })
  ).run();
  expect(settled).toBe("failed");
});

it.each([
  { grant: "denied", length: "3", status: 403 },
  { grant: "live", length: null, status: 411 },
  { grant: "live", length: "-1", status: 411 },
  { grant: "live", length: "4", status: 413 },
  { grant: "live", length: "3", status: 503 },
])(
  "cancels the upload without reading or storing bytes on $status (length $length)",
  async ({ grant, length, status }) => {
    const storeObject = vi.fn(() => Promise.resolve("stored" as const));
    const reportUnavailable = vi.fn();
    const egress = createBuildEgress({
      admitBuild: () => Promise.resolve(null),
      admitObject: (_jobId, presented) =>
        Promise.resolve(
          presented === "live"
            ? { maxObjectBytes: 3, reportUnavailable }
            : null,
        ),
      storeObject,
      submitCandidate: () =>
        Promise.resolve(new Response(null, { status: 500 })),
      record: () => Promise.resolve(),
    });
    const url = new URL(
      `https://build.team.internal/jobs/job-one/objects/sha256-${"a".repeat(64)}`,
    );
    const cancel = vi.fn();
    const pull = vi.fn(
      (controller: ReadableStreamDefaultController<Uint8Array>) => {
        controller.close();
      },
    );
    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "X-Team-App-Build": grant,
    });
    if (length !== null) headers.set("Content-Length", length);
    const init = {
      method: "PUT",
      body: new ReadableStream<Uint8Array>(
        { cancel, pull },
        { highWaterMark: 0 },
      ),
      duplex: "half" as const,
      headers,
    };
    const response = await egress.fetch(new Request(url, init), url);
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).not.toHaveBeenCalled();
    expect(storeObject).not.toHaveBeenCalled();
    expect(reportUnavailable).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
  },
);

it("keeps a recorded Release root out of reach of a later job's object uploads", async () => {
  const manifestBytes = new TextEncoder().encode(
    encodeTeamAppCandidateManifest(candidate),
  );
  const manifestDigest = digestOf(manifestBytes);
  // Each run either records the Release or, as a later job, uploads its
  // canonical manifest bytes as a content object.
  let uploads = false;
  let uploaded: Response | null = null;
  const { builds, store } = fixture(async ({ jobId, command }) => {
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    if (!uploads) {
      await builds.submitCandidate(
        jobId,
        candidate,
        grantOf(command),
        credentialId,
      );
      await builds.record({
        kind: "build-status",
        jobId,
        credentialId,
        status: "succeeded",
        detail: null,
      });
      return 0;
    }
    const egress = createBuildEgress({
      admitBuild: (id) =>
        Promise.resolve(builds.admitBuild(id, computerObjectId)),
      admitObject: (id, grant) =>
        builds.admitObjectUpload(id, computerObjectId, grant),
      storeObject: (object, body, mediaType, admitted) =>
        putContentObject(
          bucketOver(store),
          admitted.owner,
          object,
          body,
          mediaType,
        ),
      submitCandidate: () =>
        Promise.resolve(new Response(null, { status: 500 })),
      record: () => Promise.resolve(),
    });
    const url = new URL(
      `http://egress/jobs/${jobId}/objects/sha256-${manifestDigest.slice("sha256:".length)}`,
    );
    uploaded = await egress.fetch(
      new Request(url, {
        method: "PUT",
        body: manifestBytes,
        headers: {
          "Content-Length": String(manifestBytes.byteLength),
          "Content-Type": "application/octet-stream",
          "X-Team-App-Build": grantOf(command),
        },
      }),
      url,
    );
    return 1;
  });
  const first = await (
    await builds.start({ appId, sourceRevision, requestedBy: "owner-1" })
  ).run();
  expect(first.status).toBe("succeeded");
  if (first.release === null) throw new Error("The build recorded no Release");
  const release = first.release;
  uploads = true;
  const later = await (
    await builds.start({ appId, sourceRevision, requestedBy: "owner-1" })
  ).run();
  expect(later.status).toBe("failed");
  expect(uploaded).not.toBeNull();
  expect((await verifyRelease(store, release)).ui?.kind).toBe("assets");
  uploads = false;
  const rebuilt = await (
    await builds.start({ appId, sourceRevision, requestedBy: "owner-1" })
  ).run();
  expect(rebuilt.status).toBe("succeeded");
  if (rebuilt.release === null)
    throw new Error("The rebuild recorded no Release");
  expect((await verifyRelease(store, rebuilt.release)).ui?.kind).toBe("assets");
});

it("fails a build whose Computer exits without a Release", async () => {
  const { builds } = fixture(() => Promise.resolve(1));
  const { run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  const done = await run();
  expect(done.status).toBe("failed");
  expect(done.release).toBeNull();
});

/** Two build owners over one durable store, as a Durable Object restart
 * leaves them: the first started the job, the second serves the reports. */
function restartedOwners(clock: { now: number }, missingOutput = false) {
  const owner = fromNodeSqlite(new DatabaseSync(":memory:"));
  const store = memoryStore();
  const commands: string[] = [];
  const create = () =>
    createOysterAppBuilds({
      owner,
      tenantId: "tenant-1",
      now: () => clock.now,
      computer: {
        name: "workspace",
        objectId: computerObjectId,
        // The Computer keeps building after the owner that called it is gone.
        port: {
          buildBackend: () => Promise.resolve({ kind: "hosted" }),
          runBuild: async ({ command }) => {
            commands.push(command);
            return missingOutput
              ? {
                  output: null,
                  log: (await createBuildJobLog()).finish(),
                }
              : new Promise<never>(() => undefined);
          },
        },
      },
      artifacts: store,
      templates: { read: () => Promise.resolve(null) },
    });
  return { create, store, commands };
}

it("completes a build from the Computer's reports after its owner restarted mid-run", async () => {
  // Live: the registry Durable Object restarted while Tourtois built; the
  // Computer kept building and its object uploads must still be admitted.
  const clock = { now: Date.now() };
  const { create, store, commands } = restartedOwners(clock);
  const before = create();
  before.registerSource({
    appId: parseAppId(appId),
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-fixture",
    },
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  const { build, run } = await before.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  void run();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const [command = ""] = commands;
  const after = create();
  expect(after.read(build.jobId)?.status).toBe("running");
  const credentialId =
    after.admitBuild(build.jobId, computerObjectId)?.credentialId ?? "";
  expect(credentialId).not.toBe("");
  expect(
    await after.admitObjectUpload(
      build.jobId,
      computerObjectId,
      grantOf(command),
    ),
  ).not.toBeNull();
  await upload(store);
  expect(
    (
      await after.submitCandidate(
        build.jobId,
        received(built, normalized),
        grantOf(command),
        credentialId,
      )
    ).status,
  ).toBe(200);
  await after.record({
    kind: "build-status",
    jobId: build.jobId,
    credentialId,
    status: "succeeded",
    detail: null,
  });
  const done = after.read(build.jobId);
  expect(done?.status).toBe("succeeded");
  expect(done?.release).not.toBeNull();
});

it("fails a definite RPC refusal with its bounded reason and permits retry", async () => {
  // Unlike a missing terminal output, a rejected refusal is a real error.
  const store = memoryStore();
  let command = "";
  const builds = createOysterAppBuilds({
    owner: fromNodeSqlite(new DatabaseSync(":memory:")),
    tenantId: "tenant-1",
    computer: {
      name: "workspace",
      objectId: computerObjectId,
      port: {
        buildBackend: () => Promise.resolve({ kind: "hosted" }),
        runBuild: (input) => {
          command = input.command;
          return Promise.reject(
            new Error("App denied: token=secret-raw", {
              cause: new Error("authority revoked"),
            }),
          );
        },
      },
    },
    artifacts: store,
    templates: { read: () => Promise.resolve(null) },
  });
  builds.registerSource({
    appId: parseAppId(appId),
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-fixture",
    },
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  const { build, run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  expect((await run()).status).toBe("failed");
  expect(builds.read(build.jobId)?.status).toBe("failed");
  expect(builds.read(build.jobId)?.detail).toContain("authority revoked");
  expect(builds.read(build.jobId)?.detail).not.toContain("secret-raw");
  expect(builds.admitBuild(build.jobId, computerObjectId)).toBeNull();
  expect(
    await builds.admitObjectUpload(
      build.jobId,
      computerObjectId,
      grantOf(command),
    ),
  ).toBeNull();
  const retry = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  expect(retry.build.status).toBe("running");
  expect(retry.build.jobId).not.toBe(build.jobId);
});

for (const late of [false, true]) {
  it(`a dropped socket leaves uploads open for minutes and ${late ? "refuses success at expiry" : "accepts success before expiry"}`, async () => {
    const clock = { now: Date.now() };
    // Prints kept building and uploading after its container connection dropped.
    const { create, store, commands } = restartedOwners(clock, true);
    const builds = create();
    builds.registerSource({
      appId: parseAppId(appId),
      location: {
        kind: "installation",
        installationId: "bonsai",
        repository: "my-fixture",
      },
      recipe: normalized.recipe,
      buildRecipeDigest: normalized.buildRecipeDigest,
    });
    const { build, run } = await builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner-1",
    });
    expect((await run()).status).toBe("running");
    clock.now += 4 * 60_000;
    const command = commands[0] ?? "";
    const credentialId =
      builds.admitBuild(build.jobId, computerObjectId)?.credentialId ?? "";
    expect(
      await builds.admitObjectUpload(
        build.jobId,
        computerObjectId,
        grantOf(command),
      ),
    ).not.toBeNull();
    await upload(store);
    expect(
      (
        await builds.submitCandidate(
          build.jobId,
          received(built, normalized),
          grantOf(command),
          credentialId,
        )
      ).status,
    ).toBe(200);
    if (late) {
      clock.now += 13 * 60_000;
      expect(builds.read(build.jobId)?.status).toBe("failed");
    }
    await builds.record({
      kind: "build-status",
      jobId: build.jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    if (late) {
      expect(builds.read(build.jobId)?.status).toBe("failed");
      return;
    }
    clock.now += 60_000;
    await builds.record({
      kind: "build-status",
      jobId: build.jobId,
      credentialId,
      status: "failed",
      detail: "Late failure",
    });
    expect(builds.read(build.jobId)?.status).toBe("succeeded");
  });
}
it("ends a runBuild RPC that never settles before the installer stops", async () => {
  vi.useFakeTimers();
  try {
    const { builds } = fixture(
      () => new Promise<never>(() => undefined),
      normalized,
      undefined,
      null,
    );
    const { build, run } = await builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner-1",
    });
    const running = run();
    await vi.advanceTimersByTimeAsync(oysterAppBuildTimeoutMs);
    expect(builds.read(build.jobId)?.status).toBe("running");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(await Promise.race([running, Promise.resolve(null)])).toMatchObject({
      status: "failed",
      detail: "The Computer stopped responding during the build.",
    });
  } finally {
    vi.useRealTimers();
  }
});

for (const missingOutput of [false, true]) {
  it(`fails an unanswered build before the installer stops ${missingOutput ? "after a dropped socket" : "without a result"}, and refuses its late reports`, async () => {
    const clock = { now: Date.now() };
    const { create, commands } = restartedOwners(clock, missingOutput);
    const before = create();
    before.registerSource({
      appId: parseAppId(appId),
      location: {
        kind: "installation",
        installationId: "bonsai",
        repository: "my-fixture",
      },
      recipe: normalized.recipe,
      buildRecipeDigest: normalized.buildRecipeDigest,
    });
    const { build, run } = await before.start({
      appId,
      sourceRevision,
      requestedBy: "owner-1",
    });
    if (missingOutput) expect((await run()).status).toBe("running");
    else void run();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const credentialId =
      before.admitBuild(build.jobId, computerObjectId)?.credentialId ?? "";
    const after = create();
    expect(after.read(build.jobId)?.status).toBe("running");
    clock.now += 17 * 60_000 - 1;
    expect(after.read(build.jobId)?.status).toBe("running");
    if (missingOutput)
      expect(after.read(build.jobId)?.detail).toBe(
        "Connection lost. Waiting for the build's own report.",
      );
    clock.now += 1;
    expect(after.read(build.jobId)?.status).toBe("failed");
    await after.record({
      kind: "build-status",
      jobId: build.jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    expect(after.read(build.jobId)).toMatchObject({
      status: "failed",
      detail: "The Computer stopped responding during the build.",
      release: null,
    });
    expect(await after.observe("bonsai", build.jobId, 0)).toMatchObject({
      run: { state: "failed" },
    });
    expect(after.admitBuild(build.jobId, computerObjectId)).toBeNull();
    expect(
      (
        await after.submitCandidate(
          build.jobId,
          received(built, normalized),
          grantOf(commands[0] ?? ""),
          credentialId,
        )
      ).status,
    ).toBe(403);
    // A fresh build of the same commit can start.
    const retried = await after.start({
      appId,
      sourceRevision,
      requestedBy: "owner-1",
    });
    expect(retried.build.status).toBe("running");
  });
}

it("refuses a build for an App without a registered source or with a mismatched recipe digest", async () => {
  const { builds } = fixture(() => Promise.resolve(0));
  await expect(
    builds.start({ appId: "app_other", sourceRevision, requestedBy: "o" }),
  ).rejects.toThrow("App has no build source");
  expect(() =>
    builds.registerSource({
      appId: parseAppId(appId),
      location: {
        kind: "installation",
        installationId: "bonsai",
        repository: "my-fixture",
      },
      recipe: normalized.recipe,
      buildRecipeDigest: parseSha256Digest(`sha256:${"0".repeat(64)}`),
    }),
  ).toThrow("Build recipe digest does not match its recipe");
});

/** A Computer's manifest as the build egress receives it: serialized
 * under the transport ceiling, then decoded by the manifest schema. */
function received(
  output: BuildOutput,
  source: ReturnType<typeof normalizeAppPublisherRecipe>,
): TeamAppCandidateManifest {
  return Schema.decodeUnknownSync(teamAppCandidateManifestSchema, {
    onExcessProperty: "error",
  })(
    JSON.parse(
      encodeTeamAppCandidateManifest({
        appId: candidate.appId,
        output: stageBuildOutput(output).manifest,
        provenance: {
          ...candidate.provenance,
          buildRecipeDigest: source.buildRecipeDigest,
        },
      }),
    ),
  );
}

/** Build under `recipe`, with the Computer uploading and submitting `output`. */
async function submitUnder(
  recipe: AppPublisherCoreConfigInput["recipe"],
  output: BuildOutput,
) {
  const source = normalizeAppPublisherRecipe({ appId, recipe });
  let submitted = 0;
  const { builds, store } = fixture(
    async ({ jobId, command }) => {
      const credentialId =
        builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
      submitted = (
        await builds.submitCandidate(
          jobId,
          received(output, source),
          grantOf(command),
          credentialId,
        )
      ).status;
      if (submitted === 200)
        await builds.record({
          kind: "build-status",
          jobId,
          credentialId,
          status: "succeeded",
          detail: null,
        });
      return 0;
    },
    source,
    undefined,
    output,
  );
  const { run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "o",
  });
  const done = await run();
  return { submitted, done, store };
}

/** An over-policy manifest writes nothing beyond its uploaded objects and job log and
 * settles failed; the bound itself builds. */
async function expectBound(
  recipe: (limit: number) => AppPublisherCoreConfigInput["recipe"],
  output: BuildOutput,
  limit: number,
) {
  const over = await submitUnder(recipe(limit - 1), output);
  expect(over.submitted).toBe(422);
  expect(over.done.status).toBe("failed");
  expect(over.done.release).toBeNull();
  expect([...over.store.objects.keys()].sort()).toEqual(
    [
      ...stageBuildOutput(output).objects.map((object) =>
        contentObjectRef(tenantObjects, object.digest, object.mediaType),
      ),
      `artifact:build-log-${over.done.jobId}`,
    ].sort(),
  );
  const at = await submitUnder(recipe(limit), output);
  expect(at.submitted).toBe(200);
  expect(at.done.status).toBe("succeeded");
  if (at.done.release === null)
    throw new Error("The build recorded no Release");
  await verifyRelease(at.store, at.done.release);
}

it("holds a submitted HTML document to its recipe's maxOutputBytes", async () => {
  const bytes = new TextEncoder().encode(
    "<!doctype html><title>Exactly this long</title>",
  );
  await expectBound(
    (maxOutputBytes) => ({
      entry: "bundle/index.html",
      backend: null,
      maxOutputBytes,
    }),
    {
      kind: "ui",
      ui: {
        mediaType: "text/html; charset=utf-8",
        content: { kind: "html", bytes },
      },
    },
    bytes.byteLength,
  );
});

it("holds a submitted backend to its recipe's maxOutputBytes", async () => {
  const backend = {
    runtime: { kind: "durable-facet", stateSchema: 1 },
    compatibilityDate: "2026-09-04",
    exportName: "Fixture",
  } as const;
  const bytes = new TextEncoder().encode(
    Schema.encodeUnknownSync(backendJsonSchema)({
      ...backend,
      code: "export class Fixture {}",
    }),
  );
  await expectBound(
    (maxOutputBytes) => ({ entry: "backend.ts", backend, maxOutputBytes }),
    { kind: "backend", backend: bytes },
    bytes.byteLength,
  );
});

it("holds submitted assets to their recipe's asset policy before writing a root", async () => {
  const output = built;
  if (output.kind === "backend" || output.ui.content.kind !== "assets")
    throw new Error("The fixture builds an asset UI");
  const largest = Math.max(
    ...output.ui.content.assets.map((asset) => asset.bytes.byteLength),
  );
  await expectBound(
    (maxObjectBytes) => ({
      kind: "bundled-html",
      entry: "bundle/index.html",
      assets: { ...assets, maxObjectBytes },
      assetBase: "./",
      backend: null,
      maxOutputBytes: assets.maxTotalBytes,
    }),
    output,
    largest,
  );
});

/** The App's published template as its build source, with one recorded seed. */
function templateFixture(
  simulate: Parameters<typeof fixture>[0],
  recorded: Readonly<{ revision: string; digest: string }> = {
    revision: sourceRevision,
    digest: normalized.buildRecipeDigest,
  },
) {
  const reads: string[] = [];
  const built = fixture(simulate, normalized, {
    read: (readAppId, revision) => {
      reads.push(revision);
      return Promise.resolve(
        readAppId === appId && revision === recorded.revision
          ? {
              appId: parseAppId(appId),
              repository: "template-fixture",
              sourceRevision: parseSourceRevision(`git:${"e".repeat(40)}`),
              sourceTreeDigest: parseSha256Digest(`sha256:${"f".repeat(64)}`),
              seedRevision: parseSourceRevision(revision),
              recipe: normalized.recipe,
              buildRecipeDigest: parseSha256Digest(recorded.digest),
            }
          : null,
      );
    },
  });
  built.builds.registerSource({
    appId: parseAppId(appId),
    location: { kind: "template" },
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  return { ...built, reads };
}

it("builds a template's recorded seed revision, cloning only that template while the job lives", async () => {
  const { builds, reads } = templateFixture(async ({ jobId, command }) => {
    expect(command).toContain(
      "TEAM_BUILD_REMOTE=https://git.team.internal/template-fixture.git",
    );
    expect(
      builds.admitTemplateClone(computerObjectId, "template-fixture"),
    ).toBe(true);
    expect(
      builds.admitTemplateClone("another-computer", "template-fixture"),
    ).toBe(false);
    expect(builds.admitTemplateClone(computerObjectId, "template-other")).toBe(
      false,
    );
    // A template job grants no Git door pass.
    expect(
      builds.gitPassFor(computerObjectId, {
        installationId: "bonsai",
        repository: "template-fixture",
        scope: "read",
      }),
    ).toBeNull();
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    expect(
      (
        await builds.submitCandidate(
          jobId,
          candidate,
          grantOf(command),
          credentialId,
        )
      ).status,
    ).toBe(200);
    await builds.record({
      kind: "build-status",
      jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    return 0;
  });
  const { run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
  });
  const done = await run();
  expect(reads).toEqual([sourceRevision]);
  expect(done.status).toBe("succeeded");
  expect(done.release?.artifact.provenance.sourceRevision).toBe(sourceRevision);
  // The template clone ends with the job.
  expect(builds.admitTemplateClone(computerObjectId, "template-fixture")).toBe(
    false,
  );
});

it("refuses a template build at a revision that is not a seed of its pinned recipe", async () => {
  const unseeded = templateFixture(() => Promise.resolve(0));
  await expect(
    unseeded.builds.start({
      appId,
      sourceRevision: `git:${"d".repeat(40)}`,
      requestedBy: "o",
    }),
  ).rejects.toThrow("Revision is not a seed of this App's template");
  const otherRecipe = templateFixture(() => Promise.resolve(0), {
    revision: sourceRevision,
    digest: `sha256:${"0".repeat(64)}`,
  });
  await expect(
    otherRecipe.builds.start({ appId, sourceRevision, requestedBy: "o" }),
  ).rejects.toThrow("Revision is not a seed of this App's template");
});

it.each(["fresh", "current"] as const)(
  "initializes a %s build store without converting data or probing its schema",
  async (state) => {
    const scratch = fileURLToPath(
      new URL("../../../.botanical/", import.meta.url),
    );
    await mkdir(scratch, { recursive: true });
    const directory = await mkdtemp(join(scratch, "oyster-build-schema-"));
    let database: DatabaseSync | undefined;
    try {
      const path = join(directory, "builds.sqlite");
      database = new DatabaseSync(path);
      let owner = fromNodeSqlite(database);
      const open = () =>
        createOysterAppBuilds({
          owner,
          tenantId: "tenant-1",
          now: () => 1_000,
          computer: {
            name: "workspace",
            objectId: computerObjectId,
            port: {
              buildBackend: () => Promise.resolve({ kind: "hosted" }),
              runBuild: () => {
                throw new Error("Initialization must not execute a build");
              },
            },
          },
          artifacts: memoryStore(),
          templates: { read: () => Promise.resolve(null) },
        });
      const facts = () => ({
        sources: owner.sql.exec("SELECT * FROM oyster_build_sources").toArray(),
        jobs: owner.sql.exec("SELECT * FROM oyster_build_jobs").toArray(),
        releases: owner.sql
          .exec("SELECT * FROM oyster_build_releases")
          .toArray(),
      });
      if (state === "current") {
        const builds = open();
        builds.registerSource({
          appId: parseAppId(appId),
          location: {
            kind: "installation",
            installationId: "bonsai",
            repository: "my-fixture",
          },
          recipe: normalized.recipe,
          buildRecipeDigest: normalized.buildRecipeDigest,
        });
        await builds.start({
          appId,
          sourceRevision,
          requestedBy: "owner-1",
          installAt: "my-fixture",
          requestId: "pending-build",
        });
      }
      const before = state === "current" ? facts() : null;
      database.close();
      database = new DatabaseSync(path);
      owner = fromNodeSqlite(database);
      const conversions: {
        action: number;
        table: string | null;
        column: string | null;
      }[] = [];
      database.setAuthorizer((action, table, column) => {
        if (
          action === constants.SQLITE_PRAGMA ||
          action === constants.SQLITE_ALTER_TABLE ||
          action === constants.SQLITE_DROP_TABLE ||
          (action === constants.SQLITE_UPDATE &&
            table === "oyster_build_sources")
        )
          conversions.push({ action, table, column });
        return constants.SQLITE_OK;
      });
      migrateOysterAppBuilds(owner);
      database.setAuthorizer(null);
      expect(conversions).toEqual([]);
      expect(
        owner.sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
          )
          .toArray(),
      ).toEqual([
        { name: "oyster_build_jobs" },
        { name: "oyster_build_releases" },
        { name: "oyster_build_sources" },
      ]);
      if (before === null) {
        expect(facts()).toEqual({ sources: [], jobs: [], releases: [] });
        expect(open().readSource(appId)).toBeNull();
      } else {
        expect(facts()).toEqual(before);
        expect(open().readSource(appId)?.location).toEqual({
          kind: "installation",
          installationId: "bonsai",
          repository: "my-fixture",
        });
        expect(
          open().latestRepositoryBuild("bonsai", "my-fixture")?.installation,
        ).toEqual({ kind: "pending", installationId: "my-fixture" });
      }
    } finally {
      if (database?.isOpen) database.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each(["installed", "needs_consent", "failed"] as const)(
  "retains typed %s installation outcome on the successful build across owner restart",
  async (kind) => {
    const { builds, reopen } = fixture(async ({ jobId, command }) => {
      const admission = builds.admitBuild(jobId, computerObjectId);
      if (admission === null) throw new Error("Build not admitted");
      expect(
        (
          await builds.submitCandidate(
            jobId,
            candidate,
            grantOf(command),
            admission.credentialId,
          )
        ).status,
      ).toBe(200);
      await builds.record({
        kind: "build-status",
        jobId,
        credentialId: admission.credentialId,
        status: "succeeded",
        detail: null,
      });
      return 0;
    });
    const { build, run } = await builds.start({
      appId,
      sourceRevision,
      requestedBy: "owner-1",
      installAt: "my-fixture",
    });
    await run();
    expect((await reopen().observe("bonsai", build.jobId, 0))?.run.state).toBe(
      "needs_review",
    );
    const outcome =
      kind === "failed"
        ? {
            kind,
            installationId: "my-fixture",
            detail: "Automatic installation unavailable",
          }
        : { kind, installationId: "my-fixture" };
    const resumed = reopen();
    let decisions = 0;
    expect(
      await resumed.install(build.jobId, (release, installationId) => {
        decisions += 1;
        expect(release).toEqual(resumed.read(build.jobId)?.release);
        expect(installationId).toBe("my-fixture");
        if (kind === "failed") throw new Error("internal-secret");
        return Promise.resolve({ kind, installationId });
      }),
    ).toBe(true);
    expect(
      await reopen().install(build.jobId, () => {
        throw new Error("Terminal installations must not run twice");
      }),
    ).toBe(false);
    expect((await reopen().observe("bonsai", build.jobId, 0))?.run.state).toBe(
      kind === "installed"
        ? "verified"
        : kind === "failed"
          ? "failed"
          : "needs_review",
    );
    expect(decisions).toBe(1);
    expect(reopen().read(build.jobId)).toMatchObject({
      status: "succeeded",
      installation: outcome,
    });
  },
);

it("a failed automatic build never accepts an installation outcome and is not left pending install", async () => {
  const { builds, reopen } = fixture(() => Promise.resolve(2));
  const { build, run } = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
    installAt: "my-fixture",
  });
  expect(
    await builds.install(build.jobId, () => {
      throw new Error("An unsettled or failed build must never install");
    }),
  ).toBe(false);
  const done = await run();
  expect(done.status).toBe("failed");
  expect(done.installation).toMatchObject({
    kind: "failed",
    installationId: "my-fixture",
  });
  expect(
    await builds.install(build.jobId, () => {
      throw new Error("An unsettled or failed build must never install");
    }),
  ).toBe(false);
  expect(reopen().read(build.jobId)?.installation).toEqual(done.installation);
});

it("a Workflow node reuses its exact-head build across retries and restart", async () => {
  let executions = 0;
  const { builds, reopen, setHostedBackend } = fixture(() => {
    executions += 1;
    return Promise.resolve(2);
  });
  const input = {
    appId,
    sourceRevision,
    requestedBy: "owner-1",
    installAt: "my-fixture",
    requestId: "workflow-run-node-build",
  };
  const first = await builds.start(input);
  expect(first.build).toMatchObject({
    appId,
    sourceRevision,
    installation: { kind: "pending", installationId: "my-fixture" },
  });
  await first.run();
  setHostedBackend(false);
  const replay = await reopen().start(input);
  expect(replay.build.jobId).toBe(first.build.jobId);
  await replay.run();
  expect(executions).toBe(1);
});

it("refuses no_backend before minting a job or starting a command", async () => {
  const owner = fromNodeSqlite(new DatabaseSync(":memory:"));
  const builds = createOysterAppBuilds({
    owner,
    tenantId: "tenant-1",
    computer: {
      name: "local-only",
      objectId: computerObjectId,
      port: {
        buildBackend: () => Promise.resolve({ kind: "no_backend" }),
        runBuild: () => {
          throw new Error("A local machine must not run an App build");
        },
      },
    },
    artifacts: memoryStore(),
    templates: { read: () => Promise.resolve(null) },
  });
  builds.registerSource({
    appId: parseAppId(appId),
    location: {
      kind: "installation",
      installationId: "bonsai",
      repository: "my-fixture",
    },
    recipe: normalized.recipe,
    buildRecipeDigest: normalized.buildRecipeDigest,
  });
  await expect(
    builds.start({ appId, sourceRevision, requestedBy: "owner-1" }),
  ).rejects.toMatchObject({ reason: "no_backend" });
  expect(
    owner.sql.exec("SELECT job_id FROM oyster_build_jobs").toArray(),
  ).toEqual([]);
});

it("a reopened repository status finds its latest job without a remembered job id and cannot cross the source owner", async () => {
  const { builds, reopen } = fixture(() => Promise.resolve(2));
  expect(builds.latestRepositoryBuild("bonsai", "my-fixture")).toBeNull();
  await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
    installAt: "my-fixture",
  });
  const latest = await builds.start({
    appId,
    sourceRevision,
    requestedBy: "owner-1",
    installAt: "my-fixture",
  });
  await latest.run();
  expect(reopen().latestRepositoryBuild("bonsai", "my-fixture")).toMatchObject({
    jobId: latest.build.jobId,
    status: "failed",
    installation: { kind: "failed", installationId: "my-fixture" },
  });
  expect(
    reopen().latestRepositoryBuild("other-installation", "my-fixture"),
  ).toBeNull();
  expect(
    reopen().latestRepositoryBuild("bonsai", "other-repository"),
  ).toBeNull();
});

/** Oyster's build owner over its real store; the Workflow's two calls into it
 * are made here in the Workflow's order. */
function mergeHarness(): BuildOnMergeHostHarness {
  type How = Parameters<BuildOnMergeHostHarness["finishBuild"]>[1];
  let main: string | null = null;
  let running: string | null = null;
  const jobs = new Map<string, string>();
  const ends = new Map<string, (how: How) => void>();
  const asksForMore = new Set<string>();
  const runs = new Map<string, Promise<unknown>>();
  const refused = new Map<string, string>();
  const commitOf = (jobId: string) =>
    [...jobs].find(([, job]) => job === jobId)?.[0] ?? "";
  const { builds } = fixture(async ({ jobId, command }) => {
    const commit = commitOf(jobId);
    const how = await new Promise<How>((resolve) => {
      ends.set(commit, resolve);
    });
    const credentialId =
      builds.admitBuild(jobId, computerObjectId)?.credentialId ?? "";
    if (how !== "works" && how !== "asks for more") {
      await builds.record({
        kind: "build-status",
        jobId,
        credentialId,
        status: "failed",
        detail: how.breaks,
      });
      return 2;
    }
    if (how === "asks for more") asksForMore.add(commit);
    await builds.submitCandidate(
      jobId,
      {
        ...candidate,
        provenance: {
          ...candidate.provenance,
          sourceRevision: parseSourceRevision(`git:${commit}`),
        },
      },
      grantOf(command),
      credentialId,
    );
    await builds.record({
      kind: "build-status",
      jobId,
      credentialId,
      status: "succeeded",
      detail: null,
    });
    return 0;
  });
  const readMain = () => Promise.resolve(main === null ? null : `git:${main}`);
  const read = (commit: string) => builds.read(jobs.get(commit) ?? "none");
  return {
    moveMain: (commit) => {
      main = commit;
    },
    deliverPush: async (commit) => {
      try {
        const { build, run } = await builds.start({
          appId,
          sourceRevision: `git:${commit}`,
          requestedBy: "owner-1",
          installAt: "my-fixture",
          requestId: `push-${commit}`,
          main: readMain,
        });
        jobs.set(commit, build.jobId);
        runs.set(commit, run());
        await vi.waitFor(() => {
          expect(ends.has(commit)).toBe(true);
        });
      } catch (cause) {
        if (!(cause instanceof Error)) throw cause;
        refused.set(commit, cause.message);
      }
    },
    finishBuild: async (commit, how) => {
      ends.get(commit)?.(how);
      await runs.get(commit);
    },
    settle: async () => {
      for (const [commit, jobId] of jobs)
        await builds.install(
          jobId,
          (release, installationId) => {
            if (asksForMore.has(commit))
              return Promise.resolve({ kind: "needs_consent", installationId });
            running = release.artifact.provenance.sourceRevision.slice(4);
            return Promise.resolve({ kind: "installed", installationId });
          },
          readMain,
        );
    },
    running: () => Promise.resolve(running),
    outcome: (commit) => {
      const reason = refused.get(commit);
      if (reason !== undefined)
        return Promise.resolve({
          kind:
            reason === replacedByNewerVersion
              ? ("replaced" as const)
              : ("failed" as const),
          reason,
        });
      const build = read(commit);
      const installation = build?.installation;
      if (build === null)
        return Promise.resolve({ kind: "none", reason: null });
      if (build.status === "running" || installation?.kind === "pending")
        return Promise.resolve({ kind: "building", reason: null });
      if (installation?.kind === "installed")
        return Promise.resolve({ kind: "installed", reason: null });
      if (installation?.kind === "needs_consent")
        return Promise.resolve({ kind: "needs-permission", reason: null });
      const detail =
        installation?.kind === "failed" ? installation.detail : build.detail;
      return Promise.resolve({
        kind: detail === replacedByNewerVersion ? "replaced" : "failed",
        reason: detail,
      });
    },
    [Symbol.asyncDispose]: () => Promise.resolve(),
  };
}
for (const law of buildOnMergeHostConformance)
  it(`Oyster: ${law.name}`, async () => {
    await using host = mergeHarness();
    await law.run(host);
  });
