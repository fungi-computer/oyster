import { computer, routes as routeTable } from "../authorization.js";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { parseArtifactRef, parseSha256Digest } from "@fungi.computer/puffball";
import {
  createAppBuild,
  emptyAppDeclaration,
  type AppCapabilityId,
  type AppDeclaration,
  type AppStorageKey,
} from "@fungi.computer/puffball/app";
import { computerList } from "@fungi.computer/agar/computer";
import { agentApprovalRoutes, type OysterAgents } from "../agents.js";
import type { LiveOysterKey } from "../keys.js";
import type {
  Installation,
  ResourceRef,
} from "@fungi.computer/nacre/app-permissions";
import { fileCapabilities, type FileSource } from "../files.js";
import {
  createOyster,
  type CapabilityEnv,
  type OysterAuthResult,
  type OysterCapability,
  type OysterHost,
} from "../host.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { sha256, verifyRelease } from "../release.js";
import { approvedInstallation } from "./installation.js";
import { defaultTenant } from "../tenant.js";

/** How one capability fixture host admits its single installation. */
export type CapabilityFixtureOptions = Readonly<{
  /** `false` publishes a Release that declares no capability. */
  declared?: boolean;
  /** Capabilities the Release declares; defaults to `computer.list`. */
  capabilities?: readonly AppCapabilityId[];
  /** Adapters the host grants; defaults to a `computer.list` probe. */
  adapters?: readonly OysterCapability[];
  /** Grant the file adapters over this source instead of the probe. */
  fileSource?: FileSource;
  /** Capabilities the owner narrowed to exactly these resources. */
  selected?: Partial<Record<AppCapabilityId, readonly ResourceRef[]>>;
  /** Capabilities the owner approved for only these operations. */
  operations?: Partial<Record<AppCapabilityId, readonly string[]>>;
  /** `false` clears the owner's approval after install. */
  admitted?: boolean;
  authenticate?: (request: Request) => Promise<OysterAuthResult>;
  agents?: OysterAgents;
  liveKey?: (keyId: string) => Promise<LiveOysterKey | null>;
  /** The Computer the host serves; absent, the host has none. */
  computerId?: string;
  /** Declare storage keys in the real fixture Release and serve their native owner. */
  storage?: Readonly<{
    keys: readonly AppStorageKey[];
    workbench: NonNullable<OysterHost["workbench"]>;
  }>;
}>;

/** One Oyster host with a single installation whose capability grants the options shape. */
export async function capabilityFixture(
  options: CapabilityFixtureOptions = {},
) {
  const artifacts = new Map<string, Uint8Array>();
  async function put(bytes: Uint8Array) {
    const digest = parseSha256Digest(await sha256(bytes));
    const artifactRef = parseArtifactRef(`artifact:sha256-${digest.slice(7)}`);
    artifacts.set(artifactRef, bytes);
    return { artifactRef, digest };
  }
  const encode = (text: string) => new TextEncoder().encode(text);
  const uiBytes = encode("<!doctype html><title>Capability fixture</title>");
  const ui = {
    ...(await put(uiBytes)),
    version: "fixture",
    byteLength: uiBytes.length,
    mediaType: "text/html; charset=utf-8" as const,
  };
  async function release(
    releaseId: string,
    capabilities: readonly AppCapabilityId[],
  ): Promise<Installation["release"]> {
    let declaration: AppDeclaration = { capabilities, handlers: [], roles: [] };
    if (options.storage !== undefined)
      declaration = { ...declaration, storage: options.storage.keys };
    const root = await put(
      encode(JSON.stringify(createAppBuild(ui, null, declaration))),
    );
    return Schema.decodeUnknownSync(releaseSchema)({
      releaseId,
      appId: "app_capability",
      artifact: {
        artifactRef: root.artifactRef,
        artifactDigest: root.digest,
        provenance: {
          sourceRevision: `git:${"a".repeat(40)}`,
          sourceTreeDigest: root.digest,
          buildRecipeDigest: root.digest,
        },
      },
    });
  }
  const routes = routeTable<CapabilityEnv>().post(
    "/list",
    computer(),
    (context) => context.json({ entries: [] }),
  );
  const capabilities: readonly OysterCapability[] =
    options.adapters ??
    (options.fileSource
      ? fileCapabilities(options.fileSource)
      : [
          {
            id: computerList.id,
            permission: "computer.list",
            version: computerList.version,
            base: "/probe/",
            routes,
            methods: { list: { kind: "json", method: "POST", path: "list" } },
          },
        ]);
  const declaredRelease = await release(
    "rel_declared",
    options.declared === false
      ? []
      : (options.capabilities ?? ["computer.list"]),
  );
  const declaration = (
    await verifyRelease(
      {
        get: (ref) => Promise.resolve(artifacts.get(ref) ?? null),
        put: () => Promise.reject(new Error("Fixture artifacts are read-only")),
      },
      declaredRelease,
    )
  ).declaration;

  let installation = await approvedInstallation({
    installationId: "capability-fixture",
    instanceId: instanceIds.instance.generate(),
    release: declaredRelease,
    declaration: declaration ?? emptyAppDeclaration,
    descriptors: capabilities,
    selected: options.selected ?? {},
    operations: options.operations ?? {},
  });
  if (options.admitted === false)
    installation = {
      ...installation,
      authority: {
        ...installation.authority,
        approvedGrants: [],
        approval: null,
      },
    };
  const readOnly = () =>
    Promise.reject(new Error("Fixture installations are read-only"));
  let base: OysterHost = {
    tenantId: defaultTenant,
    bootUi: () => Promise.resolve({ kind: "passed" as const }),
    auth: {
      resolve: () =>
        Promise.reject(new Error("Capability fixture resolves no actor")),
      authenticate:
        options.authenticate ??
        ((request) =>
          Promise.resolve(
            request.headers.get("x-who") === "anonymous"
              ? { kind: "refused", status: 401 }
              : {
                  kind: "admitted",
                  principal: {
                    actor: { kind: "member", memberId: "owner" },
                    role: "owner",
                  },
                },
          )),
    },
    artifacts: {
      get: (ref) => Promise.resolve(artifacts.get(ref) ?? null),
      put: () => Promise.reject(new Error("Fixture artifacts are read-only")),
    },
    installations: {
      generation: () => Promise.resolve("fixture-generation"),
      list: () => Promise.resolve([installation]),
      get: (id) =>
        Promise.resolve(
          id === installation.installationId ? installation : null,
        ),
      compareAndPut: readOnly,
    },
    instances: {
      get: () => {
        throw new Error("Capability routes must not execute an App backend");
      },
    },
    capabilities,
  };
  if (options.liveKey !== undefined)
    base = { ...base, keys: { live: options.liveKey } };
  if (options.computerId !== undefined)
    base = { ...base, computerId: options.computerId };
  if (options.storage !== undefined)
    base = { ...base, workbench: options.storage.workbench };
  const host: OysterHost =
    options.agents === undefined
      ? base
      : { ...base, ownerRoutes: agentApprovalRoutes(options.agents) };
  const app = createOyster(host);
  return {
    app,
    page: () => app.request("https://oyster.test/apps/capability-fixture/"),
    request: () =>
      app.request("https://oyster.test/probe/list", {
        method: "POST",
        headers: { "X-Oyster-Installation": installation.installationId },
      }),
    /** The owner turns the App off; its installation stays. */
    disable() {
      installation = { ...installation, status: "disabled" };
    },
    async removeDeclaration() {
      installation = {
        ...installation,
        release: await release("rel_undeclared", []),
        authority: {
          ...installation.authority,
          authorityVersion: installation.authority.authorityVersion + 1,
        },
      };
    },
  };
}
