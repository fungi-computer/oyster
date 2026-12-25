import {
  createAppBuild,
  emptyAppDeclaration,
} from "@fungi.computer/puffball/app";
import { assetBuildMediaType } from "@fungi.computer/puffball/assets";
import { sha256 } from "../dist/release.js";
import { approvedInstallation } from "../dist/testing/index.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { createOyster } from "../dist/host.js";

/** A real Oyster host with one installed App whose UI is an asset build. */
export async function wasmAssetHost(mainSource, capabilities = [], named = {}) {
  const artifacts = new Map();
  const encode = (text) => new globalThis.TextEncoder().encode(text);
  async function put(bytes) {
    const digest = await sha256(bytes);
    const artifactRef = `artifact:sha256-${digest.slice(7)}`;
    artifacts.set(artifactRef, bytes);
    return { artifactRef, digest, version: digest, byteLength: bytes.length };
  }
  const assets = [];
  for (const [path, contentType, bytes] of [
    [
      "/index.html",
      "text/html; charset=utf-8",
      encode(
        '<!doctype html><body><script type="module" src="./main.js"></script>',
      ),
    ],
    [
      "/main.js",
      "text/javascript",
      encode(
        mainSource ??
          `
        const result = {};
        try {
          const response = await fetch("./module.wasm");
          await WebAssembly.instantiateStreaming(response);
          result.wasm = true;
        } catch { result.wasm = false; }
        for (const url of ["/outside", "https://external.invalid/probe"]) {
          try { await fetch(url); result[url] = "allowed"; }
          catch { result[url] = "blocked"; }
        }
        try { new Function("return 1")(); result.eval = "allowed"; }
        catch { result.eval = "blocked"; }
        document.body.textContent = JSON.stringify(result);
      `,
      ),
    ],
    // Valid, empty WASM module: the browser must fetch and compile real bytes.
    [
      "/module.wasm",
      "application/wasm",
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
    ],
  ]) {
    assets.push({ path, contentType, ...(await put(bytes)) });
  }
  const ui = await put(
    encode(JSON.stringify({ format: "fungi-assets-v1", base: "./", assets })),
  );
  const declaration = { ...emptyAppDeclaration, capabilities, ...named };
  const root = await put(
    encode(
      JSON.stringify(
        createAppBuild(
          { ...ui, mediaType: assetBuildMediaType },
          null,
          declaration,
        ),
      ),
    ),
  );
  let installation = await approvedInstallation({
    installationId: "wasm-probe",
    instanceId: instanceIds.instance.generate(),
    declaration,
    release: {
      appId: "app_wasmprobe",
      releaseId: "rel_wasmprobe",
      artifact: {
        artifactRef: root.artifactRef,
        artifactDigest: root.digest,
        provenance: {
          sourceRevision: `git:${"a".repeat(40)}`,
          sourceTreeDigest: root.digest,
          buildRecipeDigest: root.digest,
        },
      },
    },
  });
  // Declared rights start unapproved, so the App has something to ask for.
  installation = {
    ...installation,
    authority: { ...installation.authority, approvedGrants: [] },
  };
  return createOyster({
    tenantId: "default",
    bootUi: () => Promise.resolve({ kind: "passed" }),
    auth: {
      authenticate: async () => ({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "owner" },
          role: "owner",
        },
      }),
    },
    artifacts: { get: async (ref) => artifacts.get(ref) ?? null },
    installations: {
      generation: async () => "fixture-generation",
      get: async (id) =>
        id === installation.installationId ? installation : null,
      compareAndPut: async (next, expected) => {
        if (expected !== installation.authority.authorityVersion)
          return { ok: false, code: "stale_authority" };
        installation = next;
        return { ok: true };
      },
    },
    instances: {
      get: () => {
        throw new Error("UI assets do not call a backend");
      },
    },
  });
}
