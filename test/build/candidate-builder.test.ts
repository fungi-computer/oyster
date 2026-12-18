import { uploadCandidateObject } from "../../src/build/candidate-upload.js";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import * as Schema from "effect/Schema";
import { createHash } from "node:crypto";
import {
  normalizeAppPublisherRecipe,
  teamAppCandidateManifestSchema,
  workspaceBuildPolicy,
  type PinnedRecipe,
} from "@fungi.computer/oyster/build-contract";
import { privateTeamBuildSource } from "@fungi.computer/oyster/source";
import {
  buildTeamCandidate,
  candidateBuildLog,
  teamCandidateLayout,
} from "../../src/build/candidate-builder.js";
import { releaseSchema } from "@fungi.computer/puffball/effect";
const exec = promisify(execFile);
async function candidateFixture() {
  const root = await mkdtemp(join(tmpdir(), "team-candidate-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const repository = join(root, "repository");
  await mkdir(join(repository, "bundle"), { recursive: true });
  await exec("git", ["init", "--initial-branch=main", repository]);
  const git = (args: string[]) => exec("git", ["-C", repository, ...args]);
  await git(["config", "user.name", "Publication fixture"]);
  await git(["config", "user.email", "fixture@example.invalid"]);
  await writeFile(join(repository, "bundle/index.html"), "<p>First edit</p>");
  await git(["add", "bundle/index.html"]);
  await git(["commit", "-m", "First edit"]);
  const first = (await git(["rev-parse", "HEAD"])).stdout.trim();
  const pinned = normalizeAppPublisherRecipe({
    appId: "app_fork",
    recipe: {
      kind: "bundled-html",
      entry: "bundle/index.html",
      backend: null,
      assets: {
        maxManifestBytes: 4096,
        maxObjects: 8,
        maxObjectBytes: 4096,
        maxTotalBytes: 8192,
      },
      assetBase: "/",
      maxOutputBytes: 8192,
    },
  });
  const source = privateTeamBuildSource({
    appId: "app_fork",
    repository: "app_fork",
    templateSeed: { appId: "app_seed", revision: `git:${first}` },
    ...pinned,
  });
  await writeFile(join(repository, "bundle/index.html"), "<p>Second edit</p>");
  await git(["add", "bundle/index.html"]);
  await git(["commit", "-m", "Second edit"]);
  const second = (await git(["rev-parse", "HEAD"])).stdout.trim();
  await writeFile(
    join(repository, "bundle/index.html"),
    "<p>Uncommitted content must not ship</p>",
  );
  return { root, repository, first, second, source, pinned };
}

it("builds exact committed edits with the recorded builder, independent of the live checkout", async () => {
  const { root, repository, first, second, source, pinned } =
    await candidateFixture();
  expect(source.recipe.assetBase).toBe("./");
  expect(source.recipe.toolchain).toEqual(pinned.recipe.toolchain);
  const candidates = [];
  for (const [revision, expected] of [
    [first, "First edit"],
    [second, "Second edit"],
  ]) {
    if (!revision || !expected) throw new Error("Missing fixture revision");
    const outputPath = join(root, revision);
    const report = await buildTeamCandidate({
      configuration: {
        buildPolicy: workspaceBuildPolicy,
        appId: source.appId,
        recipe: source.recipe,
        buildRecipeDigest: source.buildRecipeDigest,
        sourceRevision: `git:${revision}`,
      },
      repositoryPath: repository,
      outputPath,
    });
    const layout = teamCandidateLayout(outputPath);
    const wire = await readFile(layout.manifest, "utf8");
    expect(report.bytes).toBe(Buffer.byteLength(wire));
    // The builder reports where its time went, phase by phase; this
    // bundled recipe installs nothing, so only its capture takes time.
    expect(
      Object.values(report.phases).every(
        (milliseconds) => Number.isFinite(milliseconds) && milliseconds >= 0,
      ),
    ).toBe(true);
    expect(report.phases.capture).toBeGreaterThan(0);
    const candidate = Schema.decodeUnknownSync(
      Schema.fromJsonString(teamAppCandidateManifestSchema),
    )(wire);
    expect(candidate.provenance.sourceRevision).toBe(`git:${revision}`);
    expect(candidate.provenance.buildRecipeDigest).toBe(
      source.buildRecipeDigest,
    );
    if (
      candidate.output.kind !== "ui" ||
      candidate.output.ui.content.kind !== "assets"
    )
      throw new Error("Expected UI assets");
    expect(candidate.output.ui.content.base).toBe("./");
    // The manifest names each object; its bytes are written beside it.
    const [asset] = candidate.output.ui.content.assets;
    if (asset === undefined) throw new Error("Expected one asset");
    const bytes = await readFile(layout.object(asset.digest));
    expect(bytes.byteLength).toBe(asset.byteLength);
    expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(
      asset.digest,
    );
    expect(new TextDecoder().decode(bytes)).toContain(expected);
    candidates.push(candidate);
  }
  expect(candidates[0]?.provenance.sourceTreeDigest).not.toBe(
    candidates[1]?.provenance.sourceTreeDigest,
  );
});

it("refuses a digest that does not name the recorded recipe", async () => {
  const { root, repository, first, source } = await candidateFixture();
  await expect(
    buildTeamCandidate({
      configuration: {
        buildPolicy: workspaceBuildPolicy,
        appId: source.appId,
        recipe: source.recipe,
        buildRecipeDigest: `sha256:${"0".repeat(64)}`,
        sourceRevision: `git:${first}`,
      },
      repositoryPath: repository,
      outputPath: join(root, "bad"),
    }),
  ).rejects.toMatchObject({ code: "invalid_recipe" });
});

async function candidateReportFixture(
  fixture: Awaited<ReturnType<typeof candidateFixture>>,
  reply?: Readonly<{
    status: number;
    body: string;
    contentType: string | undefined;
  }>,
  beforeUpload?: () => Promise<Response | undefined>,
) {
  const { root, repository, first, source } = fixture;
  const reports: string[] = [];
  const uploads: string[] = [];
  const failures: unknown[] = [];
  const receive = async (
    request: IncomingMessage,
    response: ServerResponse,
  ) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request)
      chunks.push(
        Buffer.from(Schema.decodeUnknownSync(Schema.Uint8Array)(chunk)),
      );
    const body = Buffer.concat(chunks);
    const object = /^\/objects\/sha256-([0-9a-f]{64})$/u.exec(
      request.url ?? "",
    );
    if (object !== null) {
      expect(request.method).toBe("PUT");
      expect(request.headers["x-team-app-build"]).toBe("fixture-upload-grant");
      expect(request.headers["content-length"]).toBe(String(body.byteLength));
      expect(createHash("sha256").update(body).digest("hex")).toBe(object[1]);
      const refusal = await beforeUpload?.();
      if (refusal) {
        response
          .writeHead(refusal.status, Object.fromEntries(refusal.headers))
          .end();
        return;
      }
      uploads.push(object[1] ?? "");
      reports.push("/objects");
      response.writeHead(204).end();
      return;
    }
    if (request.url === "/candidate") {
      const uploaded = Schema.decodeUnknownSync(
        Schema.fromJsonString(teamAppCandidateManifestSchema),
      )(body.toString("utf8"));
      if (
        uploaded.output.kind !== "ui" ||
        uploaded.output.ui.content.kind !== "assets"
      )
        throw new Error("Expected UI assets");
      expect(uploads.sort()).toEqual(
        uploaded.output.ui.content.assets
          .map((asset) => asset.digest.slice("sha256:".length))
          .sort(),
      );
      expect(uploaded.provenance.sourceRevision).toBe(`git:${first}`);
      expect(request.headers["x-team-app-build"]).toBe("fixture-upload-grant");
      reports.push(request.url);
      const contentType =
        reply === undefined ? "application/json" : reply.contentType;
      response
        .writeHead(
          reply?.status ?? 200,
          contentType === undefined ? {} : { "Content-Type": contentType },
        )
        .end(
          reply?.body ??
            JSON.stringify({
              kind: "submitted",
              release: {
                appId: uploaded.appId,
                releaseId: "rel_fixture",
                artifact: {
                  artifactRef: "artifact:fixture",
                  artifactDigest: `sha256:${"a".repeat(64)}`,
                  provenance: uploaded.provenance,
                },
              },
            }),
        );
      return;
    }
    reports.push(request.url ?? "");
    response.writeHead(204).end();
  };
  const server = createServer((request, response) => {
    void receive(request, response).catch((cause: unknown) => {
      failures.push(cause);
      response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      }),
    );
    if (failures.length > 0)
      throw new AggregateError(failures, "Candidate report fixture failed");
  });
  const address = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Number }),
  )(server.address());
  const configuration = Buffer.from(
    JSON.stringify({
      buildPolicy: workspaceBuildPolicy,
      appId: source.appId,
      recipe: source.recipe,
      buildRecipeDigest: source.buildRecipeDigest,
      sourceRevision: `git:${first}`,
      uploadGrant: "fixture-upload-grant",
    }),
  ).toString("base64");
  return {
    reports,
    run: () =>
      exec(
        process.execPath,
        [
          new URL("../../dist/build/candidate-cli.mjs", import.meta.url)
            .pathname,
          configuration,
          repository,
          join(root, "cli-candidate"),
        ],
        {
          env: {
            PATH: process.env.PATH,
            TEAM_BUILD_REPORT: `http://127.0.0.1:${address.port.toString()}`,
          },
        },
      ),
  };
}

it("finishes a slow 25 MiB PUT admitted just before the retry deadline", async () => {
  // Native AbortSignal timers bypass Vitest's clock.
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((delay) => {
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort();
      }, delay);
      return controller.signal;
    });
  try {
    let attempts = 0;
    let transferred = 0;
    const upload = uploadCandidateObject(async (signal?: AbortSignal) => {
      attempts++;
      if (attempts === 1) {
        vi.advanceTimersByTime(28_000);
        return new Response(null, {
          status: 503,
          headers: { "Retry-After": "1" },
        });
      }
      expect(performance.now()).toBe(29_000);
      const body = new Blob([new Uint8Array(25 * 1024 * 1024)]);
      for await (const value of body.stream()) {
        const chunk = Schema.decodeUnknownSync(Schema.Uint8Array)(value);
        vi.advanceTimersByTime((1000 * chunk.byteLength) / (1024 * 1024));
        signal?.throwIfAborted();
        transferred += chunk.byteLength;
      }
      return new Response(null, { status: 204 });
    });
    const completed = expect(upload).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await completed;
    expect(attempts).toBe(2);
    expect(transferred).toBe(25 * 1024 * 1024);
    expect(performance.now()).toBe(54_000);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});

it("finishes both CLI jobs when the second must wait for upload capacity", async () => {
  const occupied = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const first = await candidateReportFixture(
    await candidateFixture(),
    undefined,
    async () => {
      occupied.resolve(undefined);
      await release.promise;
      return undefined;
    },
  );
  const attempts: number[] = [];
  const second = await candidateReportFixture(
    await candidateFixture(),
    undefined,
    () => {
      attempts.push(performance.now());
      if (attempts.length === 1) {
        release.resolve(undefined);
        return Promise.resolve(
          new Response(null, { status: 503, headers: { "Retry-After": "1" } }),
        );
      }
      return Promise.resolve(undefined);
    },
  );
  const running = first.run();
  await occupied.promise;
  await Promise.all([running, second.run()]);
  expect(attempts).toHaveLength(2);
  expect((attempts[1] ?? 0) - (attempts[0] ?? 0)).toBeGreaterThanOrEqual(950);
  for (const job of [first, second])
    expect(job.reports).toEqual([
      "/objects",
      "/candidate",
      "/artifact",
      "/status",
    ]);
}, 20000);

it.each([
  { retry: "1000", reason: "upload capacity", count: 1 },
  { retry: null, reason: "HTTP 503", count: 1 },
  { retry: "invalid", reason: "HTTP 503", count: 1 },
])(
  "bounds CLI upload retries for Retry-After $retry",
  async ({ retry, reason, count }) => {
    let attempts = 0;
    const report = await candidateReportFixture(
      await candidateFixture(),
      undefined,
      () => {
        attempts++;
        const headers = new Headers();
        if (retry !== null) headers.set("Retry-After", retry);
        return Promise.resolve(new Response(null, { status: 503, headers }));
      },
    );
    await expect(report.run()).rejects.toThrow(reason);
    expect(attempts).toBe(count);
    expect(report.reports).toEqual([]);
  },
);

it("uploads committed candidate objects before reporting the release and status", async () => {
  const fixture = await candidateFixture();
  const report = await candidateReportFixture(fixture);
  const executed = await report.run();
  expect(executed.stderr).toBe("");
  const recorded = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        bytes: Schema.Number,
        digest: Schema.String,
        release: releaseSchema,
      }),
    ),
  )(executed.stdout);
  expect(recorded.bytes).toBeGreaterThan(0);
  expect(recorded.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
  expect(report.reports).toEqual([
    "/objects",
    "/candidate",
    "/artifact",
    "/status",
  ]);
});

it.each([
  {
    name: "backend construction failure",
    contentType: "application/json",
    status: 503,
    body: JSON.stringify({
      kind: "unavailable",
      bootFailure: "backend_construction_failed",
    }),
    reason:
      "the App built but didn't start: Candidate backend could not construct on App storage",
  },
  {
    name: "bodyless 403",
    contentType: undefined,
    status: 403,
    body: "",
    reason:
      "Team candidate report_failed; Caused by: the Hub refused the build report (HTTP 403)",
  },
  {
    name: "bodyless 503",
    contentType: undefined,
    status: 503,
    body: "",
    reason:
      "Team candidate report_failed; Caused by: the Hub refused the build report (HTTP 503)",
  },
  {
    name: "malformed refusal JSON",
    contentType: undefined,
    status: 503,
    body: "{invalid JSON",
    reason: "Expected a valid JSON string",
  },
])(
  "preserves the cause of $name through the real candidate CLI",
  async ({ status, body, contentType, reason }) => {
    const fixture = await candidateFixture();
    const report = await candidateReportFixture(fixture, {
      status,
      body,
      contentType,
    });
    await expect(report.run()).rejects.toThrow(reason);
    expect(report.reports).toEqual(["/objects", "/candidate"]);
  },
);

/** The request a host encodes into the fixed build command. */
type BuilderRequest = Readonly<{
  buildPolicy?: string;
  appId: string;
  sourceRevision: string;
  recipe: PinnedRecipe;
  buildRecipeDigest: string;
  uploadGrant: string;
}>;

/** Run the Computer builder CLI on one encoded request against a committed
 * one-page repository; answers its exit and whether it built a candidate. */
async function runCli(request: (revision: string) => BuilderRequest) {
  const { root, repository, first: revision } = await candidateFixture();
  const candidate = join(root, "candidate");
  // No report URL: a build that gets past its request still exits 1, but
  // only after writing its candidate.
  const outcome = await exec(
    process.execPath,
    [
      new URL("../../dist/build/candidate-cli.mjs", import.meta.url).pathname,
      Buffer.from(JSON.stringify(request(revision))).toString("base64url"),
      repository,
      candidate,
    ],
    { env: { PATH: process.env.PATH } },
  ).then(
    () => ({ exitCode: 0, stderr: "" }),
    (error: unknown) => {
      const failed = Schema.decodeUnknownSync(
        Schema.Struct({ code: Schema.Number, stderr: Schema.String }),
      )(error);
      return { exitCode: failed.code, stderr: failed.stderr };
    },
  );
  const built = await readFile(teamCandidateLayout(candidate).manifest).then(
    () => true,
    () => false,
  );
  return { ...outcome, built };
}

it("refuses a request whose build policy is not this builder's", async () => {
  const { recipe, buildRecipeDigest } = normalizeAppPublisherRecipe({
    appId: "app_fork",
    recipe: {
      kind: "bundled-html",
      entry: "bundle/index.html",
      backend: null,
      assets: {
        maxManifestBytes: 4096,
        maxObjects: 8,
        maxObjectBytes: 4096,
        maxTotalBytes: 8192,
      },
      assetBase: "./",
      maxOutputBytes: 8192,
    },
  });
  const request = (revision: string) => ({
    appId: "app_fork",
    sourceRevision: `git:${revision}`,
    recipe,
    buildRecipeDigest,
    uploadGrant: "fixture-upload-grant",
  });
  // This builder's own policy builds the candidate.
  expect(
    await runCli((revision) => ({
      ...request(revision),
      buildPolicy: workspaceBuildPolicy,
    })),
  ).toMatchObject({ exitCode: 1, built: true });
  // Missing or superseded policy metadata builds nothing.
  const refused = await runCli(request);
  expect(refused).toMatchObject({ exitCode: 1, built: false });
  expect(refused.stderr).toContain("Team App source/build failed");
  expect(refused.stderr).toContain("buildPolicy");
  expect(
    await runCli((revision) => ({
      ...request(revision),
      buildPolicy: "package-json-fungi-build-v2",
    })),
  ).toMatchObject({ exitCode: 1, built: false });
}, 60_000);

it("keeps every build subprocess stream off the builder's result stdout", () => {
  const written: string[] = [];
  const log = candidateBuildLog((bytes) => {
    written.push(new TextDecoder().decode(bytes));
  });
  log("stdout", new TextEncoder().encode("11.24.0\n"));
  log("stderr", new TextEncoder().encode("warn\n"));
  expect(written).toEqual(["11.24.0\n", "warn\n"]);
});

it("cuts a long build log so the builder's own failure line still fits", () => {
  const written: Uint8Array[] = [];
  const log = candidateBuildLog((bytes) => {
    written.push(bytes);
  });
  const chunk = new Uint8Array(20 * 1_024).fill(65);
  log("stdout", chunk);
  log("stderr", chunk);
  log("stdout", chunk);
  const total = written.reduce((sum, bytes) => sum + bytes.byteLength, 0);
  expect(total).toBeLessThan(33 * 1_024);
  expect(new TextDecoder().decode(written.at(-1))).toContain("cut here");
});
