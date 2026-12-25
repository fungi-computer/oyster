import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import {
  parseAppId,
  parseReleaseId,
  parseArtifactRef,
  type Release,
  parseSha256Digest,
  parseSourceRevision,
  type AppId,
} from "@fungi.computer/puffball";
import type { Artifacts, ArtifactsForkResult } from "@fungi.computer/burrow";
import { normalizeAppPublisherRecipe } from "@fungi.computer/oyster/build-contract";
import {
  forkAppSource,
  forkableAppIds,
  createAppSourceForkRequests,
  appSourceForkSchemaStatements,
  readAppSourceForkParent,
  AppSourceForkError,
  parseTemplateSeedClaim,
  recordTemplateSeed,
  readTeamAppBuildSource,
  selfHostTemplateNaming,
  hostedTemplateNaming,
  type TemplateSeedClaim,
  templateRepositoryForApp,
} from "@fungi.computer/oyster/source";
import {
  ensureAppSourceTables,
  createOysterAppSourceReceipts,
  createOysterAppRegistrations,
  createOysterArtifactsRepositoryMetadataStore,
} from "../src/app-sources.js";

/** Seeded Apps never read a recipe from a commit. */
const noProjects = {
  commitFiles: () => {
    throw new Error("A seeded App read its recipe from a commit");
  },
  hostSizes: {
    maxManifestBytes: 1,
    maxObjects: 1,
    maxObjectBytes: 1,
    maxTotalBytes: 1,
  },
};

const platformAppId: AppId = parseAppId("app_shedproof");
const teamId = "team_orchid";
const seedHead = "a".repeat(40);

/** An in-memory stand-in for the Artifacts provider, exercising exactly the
 * fork surface `forkAppSource` depends on: a named repository either exists
 * with a recorded main head, or it does not. */
function fakeArtifacts(): Pick<
  Artifacts,
  "recoverForkRepository" | "readDefaultBranchHead" | "forkRepository"
> & { seed(name: string, mainHead: string): void } {
  const repos = new Map<string, string>();
  const info = (name: string, mainHead: string): ArtifactsForkResult => ({
    repository: { id: name, name, defaultBranch: "main" },
    mainHead,
    disposition: repos.has(name) ? "existing" : "created",
  });
  return {
    seed(name, mainHead) {
      repos.set(name, mainHead);
    },
    readDefaultBranchHead(name: string): Promise<string | null> {
      return Promise.resolve(repos.get(name) ?? null);
    },
    recoverForkRepository({
      repository,
    }: {
      template: string;
      repository: string;
    }): Promise<ArtifactsForkResult | null> {
      const mainHead = repos.get(repository);
      return Promise.resolve(
        mainHead === undefined ? null : info(repository, mainHead),
      );
    },
    forkRepository({
      repository,
      expectedMainHead,
    }: {
      template: string;
      repository: string;
      expectedMainHead: string;
    }): Promise<ArtifactsForkResult> {
      const existing = repos.get(repository);
      if (existing !== undefined)
        return Promise.resolve(info(repository, existing));
      repos.set(repository, expectedMainHead);
      return Promise.resolve(info(repository, expectedMainHead));
    },
  };
}

/** A fresh registry/receipts/artifacts fixture with the platform App already
 * published and self-registered, as `StandaloneRegistry.publishSource` does. */
function fixture() {
  const database = new DatabaseSync(":memory:");
  const sql = fromNodeSqlite(database).sql;
  ensureAppSourceTables(sql);
  const receipts = createOysterAppSourceReceipts(sql);
  const registry = createOysterAppRegistrations(sql);
  const artifacts = fakeArtifacts();
  const releases = new Map<AppId, Release>();
  const failures: AppSourceForkError[] = [];
  artifacts.seed(templateRepositoryForApp(platformAppId), seedHead);
  return {
    database,
    receipts,
    registry,
    artifacts,
    naming: selfHostTemplateNaming,
    releases,
    failures,
    recordFailure: (failure: AppSourceForkError) => {
      failures.push(failure);
    },
    releaseForApp: (id: AppId) => Promise.resolve(releases.get(id) ?? null),
  };
}

async function seedPlatform(fixtures: ReturnType<typeof fixture>) {
  const { recipe, buildRecipeDigest } = normalizeAppPublisherRecipe({
    appId: platformAppId,
    recipe: {
      entry: "apps/shed/index.html",
      backend: null,
      maxOutputBytes: 100_000,
    },
  });
  await fixtures.receipts.record({
    appId: platformAppId,
    sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
    sourceTreeDigest: parseSha256Digest(`sha256:${"c".repeat(64)}`),
    seedRevision: parseSourceRevision(`git:${seedHead}`),
    recipe,
    buildRecipeDigest,
  });
  const registered = await fixtures.registry.register({
    appId: platformAppId,
    teamId,
    sourceSharing: { kind: "forkable", license: "MIT" },
    source: {
      provider: "artifacts",
      repository: templateRepositoryForApp(platformAppId),
      branch: "main",
    },
  });
  expect(registered.kind).toBe("created");
  fixtures.releases.set(platformAppId, released(platformAppId));
}

function released(appId: AppId): Release {
  return {
    appId,
    releaseId: parseReleaseId(`rel_${appId.slice(4)}`),
    artifact: {
      artifactRef: parseArtifactRef(`artifact:${appId}`),
      artifactDigest: parseSha256Digest(`sha256:${"a".repeat(64)}`),
      provenance: {
        sourceRevision: parseSourceRevision(`git:${seedHead}`),
        sourceTreeDigest: parseSha256Digest(`sha256:${"c".repeat(64)}`),
        buildRecipeDigest: parseSha256Digest(`sha256:${"b".repeat(64)}`),
      },
    },
  };
}

it("registers a fork as its own App bound to its own repository", async () => {
  const fixtures = fixture();
  try {
    await seedPlatform(fixtures);
    const forkAppId = parseAppId("app_forkone");
    const result = await forkAppSource(
      { teamId, platformAppId, appId: forkAppId, repository: "bonsai--my-app" },
      fixtures,
    );
    // The host names the destination repository; the App id stays the fork's own.
    expect(result).toMatchObject({
      kind: "forked",
      appId: forkAppId,
      repository: "bonsai--my-app",
    });
    const registration = await fixtures.registry.read(forkAppId);
    expect(registration).toMatchObject({
      kind: "found",
      registration: {
        appId: forkAppId,
        teamId,
        source: { provider: "artifacts", repository: "bonsai--my-app" },
        templateSeed: { appId: platformAppId },
      },
    });
  } finally {
    fixtures.database.close();
  }
});

it("forks a third-party App and a fork of that App through the shared owner", async () => {
  const fixtures = fixture();
  try {
    await seedPlatform(fixtures);
    const thirdParty = parseAppId("app_customereditor");
    const next = parseAppId("app_customereditorcopy");
    expect(
      await forkAppSource(
        { teamId, platformAppId, appId: thirdParty, repository: thirdParty },
        fixtures,
      ),
    ).toMatchObject({ kind: "forked" });
    fixtures.releases.set(thirdParty, released(thirdParty));
    expect(
      await forkAppSource(
        { teamId, platformAppId: thirdParty, appId: next, repository: next },
        fixtures,
      ),
    ).toMatchObject({ kind: "forked", appId: next });
    expect((await fixtures.registry.read(next)).kind).toBe("found");
  } finally {
    fixtures.database.close();
  }
});

it("keeps immediate App/Release, license and pinned builder separate for forks of forks", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const child = parseAppId("app_customchild");
    const grandchild = parseAppId("app_customgrandchild");
    expect(
      await forkAppSource(
        { teamId, platformAppId, appId: child, repository: child },
        f,
      ),
    ).toMatchObject({ kind: "forked" });
    f.releases.set(child, released(child));
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId: child,
          appId: grandchild,
          repository: grandchild,
        },
        f,
      ),
    ).toMatchObject({ kind: "forked" });
    const observed = await f.registry.read(grandchild);
    expect(observed).toMatchObject({
      kind: "found",
      registration: {
        teamId,
        forkedFrom: {
          appId: child,
          releaseId: released(child).releaseId,
          license: "MIT",
        },
        sourceSharing: { kind: "private" },
        templateSeed: { appId: platformAppId, revision: `git:${seedHead}` },
      },
    });
    expect(
      observed.kind === "found" && "preApproved" in observed.registration,
    ).toBe(false);
  } finally {
    f.database.close();
  }
});

it("source sharing belongs to the publisher Team and private source is a visible refusal", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    expect(
      await f.registry.setSourceSharing(platformAppId, "another-team", {
        kind: "private",
      }),
    ).toBe("denied");
    expect(
      await f.registry.setSourceSharing(platformAppId, teamId, {
        kind: "private",
      }),
    ).toBe("updated");
    const result = await forkAppSource(
      {
        teamId,
        platformAppId,
        appId: parseAppId("app_privatecopy"),
        repository: "private-copy",
      },
      f,
    );
    expect(result).toEqual({
      kind: "refused",
      code: "source_private",
      message:
        "The publisher keeps this App's source private, so it cannot be forked.",
    });
    expect(await f.registry.read(parseAppId("app_privatecopy"))).toEqual({
      kind: "absent",
    });
  } finally {
    f.database.close();
  }
});

it("offers Fork exactly where the source owner would accept the copy", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const own = parseAppId("app_owncopy");
    expect(
      await forkAppSource(
        { teamId, platformAppId, appId: own, repository: own },
        f,
      ),
    ).toMatchObject({ kind: "forked" });
    const appIds = [platformAppId, own, "app_neverregistered", platformAppId];
    // The Team's copy is private to others, yet the Team may copy it again.
    expect(await forkableAppIds({ teamId, appIds }, f.registry)).toEqual([
      platformAppId,
      own,
    ]);
    expect(
      await forkableAppIds({ teamId: "another-team", appIds }, f.registry),
    ).toEqual([platformAppId]);
    await f.registry.setSourceSharing(platformAppId, teamId, {
      kind: "private",
    });
    expect(
      await forkableAppIds(
        { teamId: "another-team", appIds: [platformAppId] },
        f.registry,
      ),
    ).toEqual([]);
  } finally {
    f.database.close();
  }
});

it("does not silently fork a source head newer than the installed Release", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    f.artifacts.seed(templateRepositoryForApp(platformAppId), "b".repeat(40));
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId,
          appId: parseAppId("app_stalecopy"),
          repository: "stale-copy",
        },
        f,
      ),
    ).toMatchObject({ kind: "refused", code: "source_changed" });
  } finally {
    f.database.close();
  }
});

it("provider I/O failure carries its cause to the one host boundary and a plain refusal to the caller", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const cause = new Error("Fixture provider offline");
    const result = await forkAppSource(
      {
        teamId,
        platformAppId,
        appId: parseAppId("app_offlinecopy"),
        repository: "offline-copy",
      },
      {
        ...f,
        artifacts: {
          ...f.artifacts,
          forkRepository: () => Promise.reject(cause),
        },
      },
    );
    expect(result).toMatchObject({
      kind: "refused",
      code: "provider_unavailable",
    });
    expect(f.failures).toHaveLength(1);
    expect(f.failures[0]).toBeInstanceOf(AppSourceForkError);
    expect(f.failures[0]?.cause).toBe(cause);
  } finally {
    f.database.close();
  }
});

it("a second fork of the same App is idempotent on the recorded receipt", async () => {
  const fixtures = fixture();
  try {
    await seedPlatform(fixtures);
    const forkAppId = parseAppId("app_forktwo");
    const input = {
      teamId,
      platformAppId,
      appId: forkAppId,
      repository: forkAppId,
    };
    const first = await forkAppSource(input, fixtures);
    const second = await forkAppSource(input, fixtures);
    expect(first).toMatchObject({ kind: "forked", appId: forkAppId });
    expect(second).toMatchObject({ kind: "forked", appId: forkAppId });
  } finally {
    fixtures.database.close();
  }
});

it("refuses a fork name already claimed by an unrelated repository, typed", async () => {
  const fixtures = fixture();
  try {
    await seedPlatform(fixtures);
    const forkAppId = parseAppId("app_forkthree");
    // An unrelated repository already occupies this exact fork name, with a
    // main head that was never seeded from this platform App.
    fixtures.artifacts.seed(forkAppId, "f".repeat(40));
    const result = await forkAppSource(
      { teamId, platformAppId, appId: forkAppId, repository: forkAppId },
      fixtures,
    );
    expect(result).toMatchObject({ kind: "refused", code: "fork_conflict" });
    expect(await fixtures.registry.read(forkAppId)).toEqual({
      kind: "absent",
    });
  } finally {
    fixtures.database.close();
  }
});

it("refuses a fork for a platform App that was never published", async () => {
  const fixtures = fixture();
  try {
    const forkAppId = parseAppId("app_forkfour");
    const result = await forkAppSource(
      {
        teamId,
        platformAppId: parseAppId("app_unknown"),
        appId: forkAppId,
        repository: forkAppId,
      },
      fixtures,
    );
    expect(result).toMatchObject({
      kind: "refused",
      code: "source_unavailable",
    });
  } finally {
    fixtures.database.close();
  }
});

function seedClaim(
  overrides: Partial<TemplateSeedClaim> = {},
): TemplateSeedClaim {
  return {
    appId: platformAppId,
    sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
    sourceTreeDigest: parseSha256Digest(`sha256:${"c".repeat(64)}`),
    seedRevision: parseSourceRevision(`git:${seedHead}`),
    recipe: normalizeAppPublisherRecipe({
      appId: platformAppId,
      recipe: {
        entry: "apps/shed/index.html",
        backend: null,
        maxOutputBytes: 100_000,
      },
    }).recipe,
    ...overrides,
  };
}

it("parses a seed claim body strictly at its boundary", () => {
  const claim = seedClaim();
  expect(parseTemplateSeedClaim(JSON.stringify(claim))).toEqual(claim);
  for (const malformed of [
    { ...claim, buildRecipeDigest: `sha256:${"d".repeat(64)}` },
    { ...claim, seedRevision: "main" },
    { ...claim, files: [] },
    null,
  ])
    expect(parseTemplateSeedClaim(JSON.stringify(malformed))).toBeNull();
  expect(parseTemplateSeedClaim("{")).toBeNull();
});

it("records a pushed seed only when the template's main is that commit", async () => {
  const fixtures = fixture();
  try {
    const { receipts, artifacts } = fixtures;
    const recorded = await recordTemplateSeed(
      receipts,
      artifacts,
      platformAppId,
      seedClaim(),
      selfHostTemplateNaming,
    );
    expect(recorded).toMatchObject({
      kind: "recorded",
      receipt: {
        appId: platformAppId,
        repository: templateRepositoryForApp(platformAppId),
        seedRevision: `git:${seedHead}`,
      },
    });
    // The recipe digest is the Oyster's own, never the claim's.
    const stored = await receipts.read(
      platformAppId,
      parseSourceRevision(`git:${seedHead}`),
    );
    expect(stored?.buildRecipeDigest).toBe(
      recorded.kind === "recorded" ? recorded.receipt.buildRecipeDigest : null,
    );
    expect(
      await recordTemplateSeed(
        receipts,
        artifacts,
        platformAppId,
        seedClaim(),
        selfHostTemplateNaming,
      ),
    ).toMatchObject({ kind: "existing" });
    // Another provenance for the same seed commit is a conflict, write-once.
    expect(
      await recordTemplateSeed(
        receipts,
        artifacts,
        platformAppId,
        seedClaim({
          sourceRevision: parseSourceRevision(`git:${"9".repeat(40)}`),
        }),
        selfHostTemplateNaming,
      ),
    ).toEqual({ kind: "conflict" });
    // A claim for any commit but the current head is refused.
    expect(
      await recordTemplateSeed(
        receipts,
        artifacts,
        platformAppId,
        seedClaim({
          seedRevision: parseSourceRevision(`git:${"b".repeat(40)}`),
        }),
        selfHostTemplateNaming,
      ),
    ).toEqual({ kind: "conflict" });
    // The claim names the routed App, exactly.
    expect(
      await recordTemplateSeed(
        receipts,
        artifacts,
        "app_other",
        seedClaim(),
        selfHostTemplateNaming,
      ),
    ).toEqual({ kind: "conflict" });
  } finally {
    fixtures.database.close();
  }
});

it("names the step of a seed claim that could not be recorded", async () => {
  const fixtures = fixture();
  const { receipts, artifacts } = fixtures;
  const broken = () => Promise.reject(new Error("storage"));
  const record = (
    brokenReceipts: Partial<typeof receipts>,
    brokenArtifacts: Partial<typeof artifacts> = {},
  ) =>
    recordTemplateSeed(
      { ...receipts, ...brokenReceipts },
      { ...artifacts, ...brokenArtifacts },
      platformAppId,
      seedClaim(),
      selfHostTemplateNaming,
    );
  try {
    await expect(
      record({}, { readDefaultBranchHead: broken }),
    ).rejects.toMatchObject({
      name: "TemplateSeedUnavailableError",
      step: "read_head",
      cause: new Error("storage"),
    });
    await expect(record({ read: broken })).rejects.toMatchObject({
      step: "read_receipt",
    });
    await expect(record({ record: broken })).rejects.toMatchObject({
      step: "record_receipt",
    });
  } finally {
    fixtures.database.close();
  }
});

it("refuses a seed claim for a template with no main head", async () => {
  const fixtures = fixture();
  try {
    const unseeded = parseAppId("app_unseeded");
    expect(
      await recordTemplateSeed(
        fixtures.receipts,
        fixtures.artifacts,
        unseeded,
        seedClaim({ appId: unseeded }),
        selfHostTemplateNaming,
      ),
    ).toEqual({ kind: "conflict" });
  } finally {
    fixtures.database.close();
  }
});

it("activates a pending repository record and keeps recovery facts on mismatch", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    const sql = fromNodeSqlite(database).sql;
    ensureAppSourceTables(sql);
    const store = createOysterArtifactsRepositoryMetadataStore(sql);
    const metadata = {
      id: "repo-template",
      name: "template-shedproof",
      defaultBranch: "main",
      remote:
        "https://account.artifacts.cloudflare.net/git/templates/template-shedproof.git",
      parentRepository: null,
    } as const;
    await store.recordPending(metadata, "initial-token");
    // Public reads hide a repository until its initial token is retired.
    expect(await store.read(metadata.name)).toBeNull();
    await expect(store.activate(metadata, "other-token")).rejects.toThrow();
    await expect(
      store.activate({ ...metadata, id: "repo-other" }, "initial-token"),
    ).rejects.toThrow();
    expect(await store.readPending(metadata.name)).toEqual({
      metadata,
      initialToken: "initial-token",
    });
    expect(await store.read(metadata.name)).toBeNull();
    await store.activate(metadata, "initial-token");
    expect(await store.readPending(metadata.name)).toBeNull();
    expect(await store.read(metadata.name)).toEqual(metadata);
    // A replayed activation of the recorded repository is idempotent.
    await store.activate(metadata, "initial-token");
    expect(await store.read(metadata.name)).toEqual(metadata);
  } finally {
    database.close();
  }
});

it("keeps a self-host store's existing template-<app> registrations working under the self-host scheme", async () => {
  const fixtures = fixture();
  try {
    // A store upgraded from release/0.10: its template is `template-shedproof`,
    // seeded and registered before the hosted scheme existed.
    expect(templateRepositoryForApp(platformAppId)).toBe("template-shedproof");
    const { recipe, buildRecipeDigest } = normalizeAppPublisherRecipe({
      appId: platformAppId,
      recipe: {
        entry: "apps/shed/index.html",
        backend: null,
        maxOutputBytes: 100_000,
      },
    });
    await fixtures.receipts.record({
      appId: platformAppId,
      sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
      sourceTreeDigest: parseSha256Digest(`sha256:${"c".repeat(64)}`),
      seedRevision: parseSourceRevision(`git:${seedHead}`),
      recipe,
      buildRecipeDigest,
    });
    const registration = {
      appId: platformAppId,
      teamId,
      source: {
        provider: "artifacts",
        repository: "template-shedproof",
        branch: "main",
      },
      templateSeed: {
        appId: platformAppId,
        revision: parseSourceRevision(`git:${seedHead}`),
      },
    } as const;
    expect((await fixtures.registry.register(registration)).kind).toBe(
      "created",
    );
    // The installer re-run registers the same App again: not a conflict.
    expect((await fixtures.registry.register(registration)).kind).toBe(
      "existing",
    );
    // Receipts resolve to the stored template name.
    const receipt = await fixtures.receipts.read(
      platformAppId,
      parseSourceRevision(`git:${seedHead}`),
    );
    expect(receipt?.repository).toBe("template-shedproof");
    // The App's own template is classified as a template, so its build uses
    // the receipt of the exact commit it builds (the current main head).
    const head = "d".repeat(40);
    fixtures.artifacts.seed("template-shedproof", head);
    await fixtures.receipts.record({
      appId: platformAppId,
      sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
      sourceTreeDigest: parseSha256Digest(`sha256:${"c".repeat(64)}`),
      seedRevision: parseSourceRevision(`git:${head}`),
      recipe,
      buildRecipeDigest,
    });
    const provenance = await readTeamAppBuildSource({
      appId: platformAppId,
      teamId,
      registry: fixtures.registry,
      naming: selfHostTemplateNaming,
      readSeedReceipt: fixtures.receipts.read,
      readDefaultBranchHead: fixtures.artifacts.readDefaultBranchHead,
      ...noProjects,
    });
    expect(provenance.sourceRevision).toBe(`git:${head}`);
    expect(provenance.source.templateSeed?.revision).toBe(`git:${head}`);
    // Under the hosted scheme the same registration reads as a fork pinned to
    // its original seed: the schemes are separate, never mixed.
    const hosted = await readTeamAppBuildSource({
      appId: platformAppId,
      teamId,
      registry: fixtures.registry,
      naming: hostedTemplateNaming,
      readSeedReceipt: fixtures.receipts.read,
      readDefaultBranchHead: fixtures.artifacts.readDefaultBranchHead,
      ...noProjects,
    }).catch((cause: unknown) => cause);
    expect(hosted).toBeInstanceOf(Error);
  } finally {
    fixtures.database.close();
  }
});

it("rechecks a publisher privacy change before copying source", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const artifacts = {
      ...f.artifacts,
      readDefaultBranchHead: async (name: string) => {
        const head = await f.artifacts.readDefaultBranchHead(name);
        await f.registry.setSourceSharing(platformAppId, teamId, {
          kind: "private",
        });
        return head;
      },
    };
    const result = await forkAppSource(
      {
        teamId,
        platformAppId,
        appId: parseAppId("app_privacyrace"),
        repository: "privacy-race",
      },
      { ...f, artifacts },
    );
    expect(result).toMatchObject({ kind: "refused", code: "source_private" });
    expect(await f.artifacts.readDefaultBranchHead("privacy-race")).toBeNull();
  } finally {
    f.database.close();
  }
});

it("names publisher privacy before considering source transport or release availability", async () => {
  const f = fixture();
  const privateApp = parseAppId("app_privateexternal");
  try {
    await f.registry.register({
      appId: privateApp,
      teamId,
      source: {
        provider: "github",
        repository: "publisher/private",
        branch: "main",
      },
      sourceSharing: { kind: "private" },
    });
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId: privateApp,
          appId: parseAppId("app_privateexternalcopy"),
          repository: "private-external-copy",
        },
        f,
      ),
    ).toMatchObject({ kind: "refused", code: "source_private" });
  } finally {
    f.database.close();
  }
});

it("does not give a different Team permission to copy a fork owner's unpublished source", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const child = parseAppId("app_privatechild");
    expect(
      await forkAppSource(
        { teamId, platformAppId, appId: child, repository: child },
        f,
      ),
    ).toMatchObject({ kind: "forked" });
    f.releases.set(child, released(child));
    expect(
      await forkAppSource(
        {
          teamId: "team_foreign",
          platformAppId: child,
          appId: parseAppId("app_foreigncopy"),
          repository: "foreign-copy",
        },
        f,
      ),
    ).toMatchObject({ kind: "refused", code: "source_private" });
  } finally {
    f.database.close();
  }
});

it("rechecks publisher privacy after native copy and before registration", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const copy = f.artifacts.forkRepository.bind(f.artifacts);
    const artifacts: typeof f.artifacts = {
      ...f.artifacts,
      forkRepository: async (input) => {
        const result = await copy(input);
        await f.registry.setSourceSharing(platformAppId, teamId, {
          kind: "private",
        });
        return result;
      },
    };
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId,
          appId: parseAppId("app_withdrawncopy"),
          repository: "withdrawn-copy",
        },
        { ...f, artifacts },
      ),
    ).toMatchObject({ kind: "refused", code: "source_private" });
    expect(await f.registry.read(parseAppId("app_withdrawncopy"))).toEqual({
      kind: "absent",
    });
  } finally {
    f.database.close();
  }
});

it("forks a Hub-published upstream revision through its verified projected seed receipt", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const upstream = released(platformAppId);
    f.releases.set(platformAppId, {
      ...upstream,
      artifact: {
        ...upstream.artifact,
        provenance: {
          ...upstream.artifact.provenance,
          sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
        },
      },
    });
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId,
          appId: parseAppId("app_upstreamcopy"),
          repository: "upstream-copy",
        },
        f,
      ),
    ).toMatchObject({ kind: "forked" });
  } finally {
    f.database.close();
  }
});

it("does not bind an upstream Release to a seed receipt for a different source tree", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const upstream = released(platformAppId);
    f.releases.set(platformAppId, {
      ...upstream,
      artifact: {
        ...upstream.artifact,
        provenance: {
          ...upstream.artifact.provenance,
          sourceRevision: parseSourceRevision(`git:${"0".repeat(40)}`),
          sourceTreeDigest: parseSha256Digest(`sha256:${"d".repeat(64)}`),
        },
      },
    });
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId,
          appId: parseAppId("app_wrongtree"),
          repository: "wrong-tree",
        },
        f,
      ),
    ).toMatchObject({ kind: "refused", code: "source_changed" });
  } finally {
    f.database.close();
  }
});

it("refuses a recovered destination from a different valid seed of the same App", async () => {
  const f = fixture();
  try {
    await seedPlatform(f);
    const receipt = await f.receipts.read(
      platformAppId,
      parseSourceRevision(`git:${seedHead}`),
    );
    if (receipt === null) throw new Error("fixture seed missing");
    const otherSeed = parseSourceRevision(`git:${"b".repeat(40)}`);
    await f.receipts.record({
      appId: platformAppId,
      seedRevision: otherSeed,
      sourceRevision: parseSourceRevision(`git:${"1".repeat(40)}`),
      sourceTreeDigest: parseSha256Digest(`sha256:${"d".repeat(64)}`),
      recipe: receipt.recipe,
      buildRecipeDigest: receipt.buildRecipeDigest,
    });
    f.artifacts.seed("recovered-wrong-seed", "b".repeat(40));
    expect(
      await forkAppSource(
        {
          teamId,
          platformAppId,
          appId: parseAppId("app_recoveredwrong"),
          repository: "recovered-wrong-seed",
        },
        f,
      ),
    ).toMatchObject({ kind: "refused", code: "fork_conflict" });
  } finally {
    f.database.close();
  }
});

it("exposes fork lineage only after the server workflow completes in its own home", async () => {
  const f = fixture();
  const owner = fromNodeSqlite(f.database);
  try {
    await seedPlatform(f);
    for (const statement of appSourceForkSchemaStatements)
      owner.sql.exec(statement);
    let available = false;
    const requests = createAppSourceForkRequests({
      teamId,
      sql: owner.sql,
      commit: (body) => Promise.resolve(owner.transactionSync(body)),
      authorize: () => Promise.resolve(null),
      installedSource: () =>
        Promise.resolve({
          kind: "installed" as const,
          release: released(platformAppId),
        }),
      repository: (appId) => appId,
      forkAndRegister: async (input) =>
        available
          ? forkAppSource(input, f)
          : {
              kind: "refused",
              code: "provider_unavailable",
              message: "unavailable",
            },
      recordFailure: f.recordFailure,
    });
    const input = {
      actorUserId: "owner",
      requestId: "fork-lineage",
      platformAppId,
    };
    await requests.fork(input);
    const row = owner.sql
      .exec(
        "SELECT json_extract(receipt,'$.appId') AS appId FROM app_source_fork_requests",
      )
      .toArray()[0];
    const forkId = parseAppId(row?.appId);
    expect(readAppSourceForkParent(owner.sql, teamId, forkId)).toBeNull();
    owner.sql.exec(
      "INSERT INTO app_source_fork_requests(home_key,request_id,input,receipt) VALUES(?,?,?,?)",
      "team_other",
      "foreign-fork",
      JSON.stringify({ ...input, requestId: "foreign-fork" }),
      JSON.stringify({
        state: "pending",
        appId: "app_foreign",
        repository: "app_foreign",
        release: released(platformAppId),
      }),
    );
    expect(requests.inventory()).toEqual([
      { appId: forkId, repository: forkId },
    ]);
    available = true;
    expect(await requests.fork(input)).toMatchObject({
      kind: "forked",
      appId: forkId,
    });
    expect(readAppSourceForkParent(owner.sql, teamId, forkId)).toBe(
      platformAppId,
    );
    expect(requests.inventory()).toEqual([
      { appId: forkId, repository: forkId },
    ]);
    expect(readAppSourceForkParent(owner.sql, "team_other", forkId)).toBeNull();
    expect(
      readAppSourceForkParent(owner.sql, teamId, parseAppId("app_unknown")),
    ).toBeNull();
  } finally {
    f.database.close();
  }
});
