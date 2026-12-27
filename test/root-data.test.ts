import { approvedInstallation } from "../dist/testing/index.js";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { parseArtifactRef, parseSha256Digest } from "@fungi.computer/puffball";
import {
  appDeclarationSchema,
  createAppBuild,
} from "@fungi.computer/puffball/app";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import type { Installation } from "@fungi.computer/nacre/app-permissions";
import type { AppStorageAdmission } from "@fungi.computer/oyster/app-storage";
import { createOysterRootData } from "../src/root-data.js";
import {
  ReleaseError,
  sha256,
  verifyRelease,
  type ArtifactStore,
} from "../src/release.js";
import type { OysterRootDataOptions } from "../src/root-data.js";
import { projectAppCatalog } from "@fungi.computer/nacre/app-directory";

const release = Schema.decodeUnknownSync(releaseSchema)({
  appId: "app_notes",
  releaseId: "rel_notes",
  artifact: {
    artifactRef: "artifact:notes",
    artifactDigest: `sha256:${"a".repeat(64)}`,
    provenance: {
      sourceRevision: `git:${"b".repeat(40)}`,
      sourceTreeDigest: `sha256:${"c".repeat(64)}`,
      buildRecipeDigest: `sha256:${"d".repeat(64)}`,
    },
  },
});
const declaration = Schema.decodeUnknownSync(appDeclarationSchema)({
  displayName: "Notes",
  icon: "Notebook",
  capabilities: ["app.storage"],
  handlers: ["file.open"],
  roles: ["files"],
  commands: [],
  gills: [],
  storage: [{ key: "desktop", scopes: ["team", "member"], maxBytes: 16384 }],
});

async function fixture(
  hasUi = true,
  declared = declaration,
  homeInstallationId?: string,
  resolveRelease?: OysterRootDataOptions["resolveRelease"],
  artifacts: ArtifactStore = {
    get: () => Promise.resolve(null),
    put: () => Promise.resolve(),
  },
) {
  const database = new DatabaseSync(":memory:");
  const sqlite = fromNodeSqlite(database);
  let installations: Installation[] = [
    await approvedInstallation({
      installationId: "notes",
      instanceId: instanceIds.instance.generate(),
      release,
      declaration: declared,
    }),
  ];
  const options = {
    artifacts,
    installations: { list: () => Promise.resolve(installations) },
    resolveRelease:
      resolveRelease ??
      (() =>
        Promise.resolve({
          declaration: declared,
          ui: hasUi
            ? {
                kind: "html" as const,
                artifactRef: release.artifact.artifactRef,
                digest: release.artifact.artifactDigest,
              }
            : null,
        })),
    sql: sqlite.sql,
    commit: <A>(body: () => A) =>
      Effect.try({
        try: () => sqlite.transactionSync(body),
        catch: (cause) =>
          cause instanceof Error
            ? cause
            : new Error("Commit failed", { cause }),
      }),
  };
  if (homeInstallationId !== undefined)
    Object.assign(options, { homeInstallationId });
  const root = createOysterRootData(options);
  return {
    root,
    database,
    installations: () => installations,
    replace: (next: Installation[]) => {
      installations = next;
    },
    reopen: () => createOysterRootData(options),
  };
}

await describe("standalone Oyster workbench data", async () => {
  for (const code of [
    "invalid_release",
    "artifact_missing",
    "digest_mismatch",
    "asset_missing",
  ] as const) {
    await it(`reports ${code} as a closed cause without exposing verifier details`, async () => {
      const internal = `artifact:sha256-${"e".repeat(64)}`;
      const f = await fixture(true, declaration, undefined, () =>
        Promise.reject(new ReleaseError(code, `Internal failure ${internal}`)),
      );
      try {
        const directory = await f.root.directory();
        assert.deepEqual(directory.needsUpdate, [
          {
            installationId: "notes",
            appId: "app_notes",
            displayName: "notes",
            icon: null,
            reinstallCommand:
              "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id notes",
            reinstallHint: "Build again; put the folder path after install.",
            cause: code,
          },
        ]);
        assert.equal(JSON.stringify(directory).includes(internal), false);
        assert.deepEqual(directory.apps, []);
      } finally {
        f.database.close();
      }
    });
  }

  for (const failure of [
    new Error("Artifact store timed out"),
    new TypeError("Host projection failed"),
  ]) {
    await it(`fails the read honestly for ${failure.message}`, async (t) => {
      const log = t.mock.method(console, "error", () => undefined);
      const f = await fixture(true, declaration, undefined, (selected) => {
        if (failure instanceof TypeError) return Promise.reject(failure);
        return verifyRelease(
          { get: () => Promise.reject(failure), put: () => Promise.resolve() },
          selected,
        );
      });
      try {
        await assert.rejects(f.root.directory(), (cause) => cause === failure);
        assert.equal(log.mock.calls.length, 1);
        assert.deepEqual(log.mock.calls[0]?.arguments, [
          "App directory verification failed",
          {
            installationId: "notes",
            causeClass: failure instanceof TypeError ? "TypeError" : "Error",
            message: failure.message,
          },
        ]);
      } finally {
        f.database.close();
      }
    });
  }

  for (const [label, bytes] of [
    ["invalid JSON", new TextEncoder().encode("{broken")],
    ["invalid UTF-8", new Uint8Array([0xff])],
  ] as const) {
    await it(`uses the installation name for ${label} without admitting the root`, async () => {
      const damaged = Schema.decodeUnknownSync(releaseSchema)({
        ...release,
        artifact: { ...release.artifact, artifactDigest: await sha256(bytes) },
      });
      const store: ArtifactStore = {
        get: () => Promise.resolve(bytes),
        put: () => Promise.resolve(),
      };
      const f = await fixture(
        true,
        declaration,
        undefined,
        (selected) => verifyRelease(store, selected),
        store,
      );
      try {
        f.replace(
          f.installations().map((app) => ({ ...app, release: damaged })),
        );
        const directory = await f.root.directory();
        assert.deepEqual(directory.needsUpdate, [
          {
            installationId: "notes",
            appId: "app_notes",
            displayName: "notes",
            icon: null,
            reinstallCommand:
              "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id notes",
            reinstallHint: "Build again; put the folder path after install.",
            cause: "invalid_release",
          },
        ]);
        assert.deepEqual(directory.apps, []);
      } finally {
        f.database.close();
      }
    });
  }
  await it("fails honestly when the stored-name read encounters a store outage", async (t) => {
    const outage = new Error("Name read timed out");
    const log = t.mock.method(console, "error", () => undefined);
    const store: ArtifactStore = {
      get: () => Promise.reject(outage),
      put: () => Promise.resolve(),
    };
    const f = await fixture(
      true,
      declaration,
      undefined,
      () => Promise.reject(new ReleaseError("invalid_release", "Invalid root")),
      store,
    );
    try {
      await assert.rejects(f.root.directory(), (cause) => cause === outage);
      assert.equal(log.mock.calls.length, 1);
    } finally {
      f.database.close();
    }
  });

  for (const [appId, id, command] of [
    [
      "app_tourtois",
      "tourtois",
      "npx @fungi.computer/oyster install-apps --only tourtois",
    ],
    [
      "app_bonsai",
      "bonsai",
      "npx @fungi.computer/oyster install-apps --only bonsai",
    ],
    ["app_shed", "shed", "npx @fungi.computer/oyster install-apps --only shed"],
    [
      "app_inkcap",
      "inkcap",
      "npx @fungi.computer/oyster install-apps --only inkcap",
    ],
    [
      "app_trellis",
      "trellis",
      "npx @fungi.computer/oyster install-apps --only trellis",
    ],
    [
      "app_prints",
      "prints",
      "npx @fungi.computer/oyster install-apps --only prints",
    ],
    [
      "app_grove",
      "grove",
      "npx @fungi.computer/oyster install-apps --only grove",
    ],
    [
      "app_inkcap",
      "my-notes",
      "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id my-notes",
    ],
    [
      "app_custom",
      "inkcap",
      "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id inkcap",
    ],
  ] as const) {
    await it(`offers the recovery command for ${appId} installed as ${id}`, async () => {
      const f = await fixture(true, declaration, undefined, () =>
        Promise.reject(new ReleaseError("invalid_release", "Invalid root")),
      );
      try {
        f.replace(
          f.installations().map((app) => {
            const selected = Schema.decodeUnknownSync(releaseSchema)({
              ...app.release,
              appId,
            });
            return {
              ...app,
              installationId: id,
              appId: selected.appId,
              release: selected,
            };
          }),
        );
        const copiedCommand = (await f.root.directory()).needsUpdate?.[0]
          ?.reinstallCommand;
        assert.equal(copiedCommand, command);
        assert.doesNotMatch(copiedCommand, /[<>]/);
      } finally {
        f.database.close();
      }
    });
  }

  await it("keeps healthy Apps and names the unreadable saved release until its selection is corrected", async () => {
    const encoder = new TextEncoder();
    const uiBytes = new TextEncoder().encode(
      "<!doctype html><title>Notes</title>",
    );
    const build = createAppBuild(
      {
        artifactRef: parseArtifactRef("artifact:notes-ui"),
        digest: parseSha256Digest(await sha256(uiBytes)),
        byteLength: uiBytes.length,
        version: "fixture",
        mediaType: "text/html; charset=utf-8",
      },
      null,
      declaration,
    );
    const rootBytes = encoder.encode(JSON.stringify(build));
    const oldBytes = encoder.encode(
      JSON.stringify({
        ...build,
        declaration: {
          ...declaration,
          displayName: "Old Notes",
          icon: "inkcap",
          roles: ["dashboard"],
          capabilities: ["team.workbenchHost"],
        },
      }),
    );
    const oldRelease = Schema.decodeUnknownSync(releaseSchema)({
      ...release,
      releaseId: "rel_oldnotes",
      artifact: {
        ...release.artifact,
        artifactRef: "artifact:old-notes",
        artifactDigest: await sha256(oldBytes),
      },
    });
    const currentRelease = Schema.decodeUnknownSync(releaseSchema)({
      ...release,
      artifact: {
        ...release.artifact,
        artifactDigest: await sha256(rootBytes),
      },
    });
    const files = new Map<string, Uint8Array>([
      [currentRelease.artifact.artifactRef, rootBytes],
      [oldRelease.artifact.artifactRef, oldBytes],
    ]);
    const store = {
      get: (ref: string) => Promise.resolve(files.get(ref) ?? null),
      put: () => Promise.resolve(),
    };
    assert.equal(
      (await verifyRelease(store, currentRelease, undefined, false)).declaration
        ?.displayName,
      "Notes",
    );
    const f = await fixture(
      true,
      declaration,
      undefined,
      (selected) => verifyRelease(store, selected, undefined, false),
      store,
    );
    try {
      const original = f.installations()[0];
      if (original === undefined) throw new Error("Missing Notes fixture");
      const good = { ...original, release: currentRelease };
      const diary = {
        ...good,
        installationId: "diary",
        instanceId: instanceIds.instance.generate(),
      };
      const bad = {
        ...good,
        installationId: "old-notes",
        instanceId: instanceIds.instance.generate(),
        release: oldRelease,
      };
      const saved = [good, diary, bad];
      f.replace(saved);
      const directory = await f.root.directory();
      assert.deepEqual(
        directory.apps.map((app) => app.installationId),
        ["notes", "diary"],
      );
      assert.deepEqual(directory.needsUpdate, [
        {
          installationId: "old-notes",
          appId: "app_notes",
          displayName: "Old Notes",
          icon: "inkcap",
          reinstallCommand:
            "npx @fungi.computer/oyster install ./path-to-your-built-release --installation-id old-notes",
          reinstallHint: "Build again; put the folder path after install.",
          cause: "invalid_release",
        },
      ]);
      assert.deepEqual(
        f.installations(),
        saved,
        "status reads do not change installations or approvals",
      );
      f.replace([good, diary, { ...bad, release: currentRelease }]);
      const refreshed = await f.root.directory();
      assert.equal(refreshed.needsUpdate?.length ?? 0, 0);
      assert.deepEqual(
        refreshed.apps.map((app) => app.installationId),
        ["notes", "diary", "old-notes"],
      );
    } finally {
      f.database.close();
    }
  });

  await it("prefers the approved home and falls back when shell consent is revoked", async () => {
    const shellDeclaration = Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      roles: ["shell"],
      capabilities: ["team.shell"],
    });
    const { root, database, installations, replace } = await fixture(
      true,
      shellDeclaration,
      "home",
    );
    try {
      const fork = installations()[0];
      if (fork === undefined) throw new Error("Installation missing");
      const home = { ...fork, installationId: "home" };
      replace([fork, home]);
      assert.deepEqual((await root.directory()).roles.shell, {
        surfaceId: "installation:home",
        chosen: true,
      });
      const revoke = (installation: Installation): Installation => ({
        ...installation,
        authority: {
          ...installation.authority,
          authorityVersion: 2,
          approvedGrants: [],
        },
      });
      replace([fork, revoke(home)]);
      assert.equal(
        (await root.directory()).roles.shell?.surfaceId,
        "installation:notes",
      );
      replace([revoke(fork), revoke(home)]);
      const directory = await root.directory();
      assert.equal(directory.roles.shell?.surfaceId, null);
      assert.ok(directory.apps.every((app) => !app.roles.includes("shell")));
    } finally {
      database.close();
    }
  });

  await it("projects the installation and Release metadata without Hub administration", async () => {
    const { root, database } = await fixture();
    try {
      assert.deepEqual(await root.directory(), {
        apps: [
          {
            address: { kind: "installation", installationId: "notes" },
            installationId: "notes",
            surfaceId: "installation:notes",
            appId: "app_notes",
            displayName: "Notes",
            icon: "Notebook",
            releaseId: "rel_notes",
            authorityVersion: 1,
            enforcement: null,
            handlers: ["file.open"],
            roles: ["files"],
            declaredCapabilities: ["app.storage"],
            commands: [],
            gills: [],
            availability: "available",
            surface: { stableRoute: "/apps/notes/" },
            surfacePath: "/apps/notes/",
          },
        ],
        // No PUT route and no stored choice exist in standalone: per the ADR,
        // the first available listed App declaring a role is its effective
        // holder, and the choice is never "chosen".
        roles: {
          shell: { surfaceId: null, chosen: false },
          inbox: { surfaceId: null, chosen: false },
          files: { surfaceId: "installation:notes", chosen: false },
          media: { surfaceId: null, chosen: false },
          sessions: { surfaceId: null, chosen: false },
          terminal: { surfaceId: null, chosen: false },
          pages: { surfaceId: null, chosen: false },
          settings: { surfaceId: null, chosen: false },
          repositories: { surfaceId: null, chosen: false },
          store: { surfaceId: null, chosen: false },
        },
      });
    } finally {
      database.close();
    }
  });

  await it("reads live status, excludes removed Apps and uses canonical installation paths", async () => {
    const { root, database, installations, replace } = await fixture();
    try {
      const original = installations()[0];
      if (original === undefined) throw new Error("Installation missing");
      replace([
        {
          ...original,
          installationId: "notes-one",
          authority: {
            ...original.authority,
            authorityVersion: 2,
          },
        },
        { ...original, installationId: "removed", status: "disabled" },
        { ...original, installationId: "deleted", status: "deleted" },
      ]);
      const directory = await root.directory();
      assert.equal(directory.apps.length, 1);
      assert.partialDeepStrictEqual(directory.apps[0], {
        installationId: "notes-one",
        surfaceId: "installation:notes-one",
        authorityVersion: 2,
        availability: "available",
        surfacePath: "/apps/notes-one/",
      });
      replace([
        {
          ...original,
          authority: {
            ...original.authority,
            authorityVersion: 3,
          },
        },
      ]);
      assert.partialDeepStrictEqual((await root.directory()).apps[0], {
        authorityVersion: 3,
        availability: "available",
      });
    } finally {
      database.close();
    }
  });

  await it("does not advertise a backend-only App as a launchable surface or invent destinations", async () => {
    const { root, database } = await fixture(false);
    try {
      const directory = await root.directory();
      assert.partialDeepStrictEqual(directory.apps[0], {
        availability: "unavailable",
        surface: null,
      });
      // The only App declaring "files" is unavailable, so no App is its
      // effective holder.
      assert.deepEqual(directory.roles.files, {
        surfaceId: null,
        chosen: false,
      });
      assert.deepEqual(root.platformDestinations(), []);
    } finally {
      database.close();
    }
  });

  await it("uses the injected SQLite owner for desktop persistence, CAS and invalidation", async () => {
    const { root, database, reopen } = await fixture();
    let active = true;
    const authorize = () =>
      Effect.sync((): AppStorageAdmission => ({
        address: "installation:notes",
        appId: release.appId,
        memberId: "authenticated-owner",
        membershipVersion: 1,
        isOwner: true,
        keys: declaration.storage ?? [],
        assertCurrent: () => {
          if (!active) throw new Error("Owner admission revoked");
        },
      }));
    const view = root.storage.open(authorize);
    try {
      const value = {
        version: 1,
        items: [],
        launcher: { pinned: ["installation:notes"], hidden: [] },
      };
      const saved = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pull = yield* Stream.toPull(view.events("desktop"));
            assert.deepEqual(Array.from(yield* pull), [null]);
            const written = yield* view.write({
              key: "desktop",
              scope: "member",
              basedOn: null,
              value,
            });
            assert.deepEqual(Array.from(yield* pull), [
              {
                appId: "app_notes",
                key: "desktop",
                scope: "member",
                revision: written.revision,
              },
            ]);
            return written;
          }),
        ),
      );
      const reopened = reopen().storage.open(authorize);
      assert.partialDeepStrictEqual(
        await Effect.runPromise(reopened.read("desktop")),
        {
          value,
          source: "member",
          member: { revision: saved.revision },
        },
      );
      await assert.rejects(
        Effect.runPromise(
          reopened.write({
            key: "desktop",
            scope: "member",
            basedOn: saved.revision + 1,
            value: {},
          }),
        ),
        { code: "conflict" },
      );
      active = false;
      await assert.rejects(Effect.runPromise(view.read("desktop")), {
        code: "unavailable",
      });
    } finally {
      database.close();
    }
  });
});

await it("projects the same declared call list for standalone consent", async () => {
  const calls = [
    { appId: "app_bonsai", methods: ["files.read", "files.save"] },
  ];
  const { root, database } = await fixture(true, {
    ...declaration,
    capabilities: ["app.storage", "apps.call"],
    calls,
  });
  try {
    assert.deepEqual((await root.directory()).apps[0]?.calls, calls);
  } finally {
    database.close();
  }
});

void it("never lists a shell App in APPS.catalog", async () => {
  const { root } = await fixture();
  const directory = await root.directory();
  const [notes] = directory.apps;
  assert.ok(notes);
  const listed = (roles: string[]) =>
    projectAppCatalog({ ...directory, apps: [{ ...notes, roles }] });
  assert.partialDeepStrictEqual(listed([]), {
    apps: [{ surfaceId: notes.surfaceId }],
  });
  assert.partialDeepStrictEqual(listed(["shell"]), { apps: [] });
});

void it("offers a widget with its choices in APPS.catalog", async () => {
  const gill = {
    view: "rows",
    id: "open-changes",
    title: "Open Changes",
    source: "changes.list",
    limit: 20,
    desktop: { sizes: ["M"] },
    params: [
      {
        key: "repo",
        label: "Repository",
        kind: "repository",
        required: true,
        options: "repos.options",
      },
    ],
  } as const;
  const { root } = await fixture(
    true,
    Schema.decodeUnknownSync(appDeclarationSchema)({
      ...declaration,
      gills: [gill],
    }),
  );
  assert.partialDeepStrictEqual(projectAppCatalog(await root.directory()), {
    apps: [{ gills: [{ id: "open-changes", params: gill.params }] }],
  });
});
