import { nativeMcpConnector } from "../native-mcp-client.fixture.mjs";
import { z } from "zod";
import { computerToolResultSchema } from "@fungi.computer/computer-contract";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { once } from "node:events";
import tls from "node:tls";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { createAppBuild } from "@fungi.computer/puffball/app";
import { mintComputerRequestId } from "@fungi.computer/computer-contract";
import { installOnOyster } from "../../src/installation-client.js";
import { setTimeout as delay } from "node:timers/promises";
import {
  attachPrivateLocalComputer,
  runPrivateLocalComputer,
} from "../../../../runtimes/local/dist/private-local-computer-attach.js";
import {
  runHostConformance,
  runUnavailablePreviewConformance,
} from "./host-conformance.fixture.mjs";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const installationId = "preview-conformance";
const { createProxyMiddleware } = createRequire(
  new URL("../../../../tooling/celld-platform/package.json", import.meta.url),
)("http-proxy-middleware");

async function openHost(name, { imageBinding = "IMAGES" } = {}) {
  const key = randomBytes(24).toString("hex");
  const hub = name === "Hub";
  const local = name === "Local";
  let stopLocal;
  let closeCommands;
  const area = resolve(repository, ".botanical");
  await mkdir(area, { recursive: true });
  const work = await mkdtemp(resolve(area, "files-preview-"));
  const privateKey = resolve(work, "key.pem");
  const certificate = resolve(work, "cert.pem");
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
      privateKey,
      "-out",
      certificate,
    ],
    { stdio: "ignore" },
  );
  tls.setDefaultCACertificates([
    ...tls.getCACertificates("default"),
    await readFile(certificate, "utf8"),
  ]);
  const front = createServer({
    key: await readFile(privateKey),
    cert: await readFile(certificate),
  });
  const sockets = new Set();
  front.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  front.listen(0, "127.0.0.1");
  await once(front, "listening");
  const origin = `https://127.0.0.1:${front.address().port}`;
  const classes = hub
    ? ["ComputerDO"]
    : [
        "OysterMcp",
        "OysterRegistry",
        "StandaloneInstance",
        "AgentDirectory",
        "StandaloneTenants",
        "OysterKeys",
        "ComputerDO",
      ];
  const bindings = hub
    ? ["COMPUTER"]
    : [
        "MCP",
        "REGISTRY",
        "INSTANCES",
        "AGENT_DIRECTORY",
        "TENANTS",
        "KEYS",
        "COMPUTER",
      ];
  const harness = createTestHarness({
    root: repository,
    workers: [
      {
        config: {
          name: hub ? "preview-hub" : "preview-oyster",
          main: resolve(
            repository,
            hub
              ? "apps/hub/test/files-preview-conformance.worker.ts"
              : "packages/oyster/src/standalone/worker.ts",
          ),
          compatibility_date: "2026-09-04",
          dev: { upstream_protocol: "https" },
          compatibility_flags: ["nodejs_compat"],
          images: { binding: imageBinding, remote: false },
          worker_loaders: [{ binding: "LOADER" }],
          r2_buckets: [{ binding: "RELEASES", bucket_name: "preview-proof" }],
          durable_objects: {
            bindings: classes.map((class_name, index) => ({
              name: bindings[index],
              class_name,
            })),
          },
          migrations: [{ tag: "preview-proof", new_sqlite_classes: classes }],
          vars: {
            OYSTER_OWNER_KEY: key,
            OYSTER_ORIGIN: origin,
            OYSTER_COMPUTER_ID: "workspace",
            ...(local && { OYSTER_COMPUTER_BACKEND: "local" }),
          },
        },
      },
    ],
  });
  const close = async () => {
    await closeCommands?.();
    await stopLocal?.();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolveClose, reject) =>
      front.close((error) => (error ? reject(error) : resolveClose())),
    );
    await harness.close();
    await rm(work, { recursive: true, force: true });
  };
  try {
    const listening = await harness.listen();
    const proxy = createProxyMiddleware({ target: listening.url.toString() });
    front.on("request", proxy);
    front.on("upgrade", proxy.upgrade);
    const worker = harness.getWorker();
    const images = (await worker.getEnv())[imageBinding];
    const encode = async (color, width = 128, height = 64) => {
      const encoded = await images
        .input(
          new globalThis.Blob([
            `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`,
          ]).stream(),
        )
        .transform({ width, height, fit: "contain" })
        .output({ format: "image/png" });
      return new Uint8Array(await encoded.response().arrayBuffer());
    };
    const pixels = await encode("red");
    const blue = await encode("blue");
    assert.equal(
      (await images.info(new globalThis.Blob([pixels]).stream())).width,
      128,
    );
    const owner = async (path, init = {}) => {
      try {
        return await globalThis.fetch(`${origin}${path}`, {
          ...init,
          signal: globalThis.AbortSignal.timeout(30_000),
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Origin: origin,
            ...init.headers,
          },
        });
      } catch (cause) {
        throw new Error(`${name}: ${init.method ?? "GET"} ${path} failed`, {
          cause,
        });
      }
    };
    let computerId;
    let permit;
    if (hub) {
      permit = async (read) => {
        const permitted = await owner("/_conformance/permit", {
          method: "POST",
          body: JSON.stringify({ read }),
        });
        assert.equal(permitted.status, 200);
        assert.equal(await permitted.json(), "accepted");
      };
      await permit(true);
    } else {
      const created = await owner("/api/computers", {
        method: "POST",
        body: JSON.stringify({
          name: "Preview",
          requestId: mintComputerRequestId(),
        }),
      });
      assert.equal(created.status, 200, await created.clone().text());
      ({ computerId } = await created.json());
      const selected = await owner("/api/computers/selected", {
        method: "PUT",
        body: JSON.stringify({ computerId }),
      });
      assert.equal(selected.status, 200);
      const persist = async (bytes) => {
        const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
        const artifactRef = `artifact:sha256-${digest.slice(7)}`;
        const response = await owner(
          `/api/artifacts/${artifactRef}?digest=${digest}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: bytes,
          },
        );
        assert.equal(response.status, 204);
        return { artifactRef, digest, byteLength: bytes.byteLength };
      };
      const ui = {
        ...(await persist(
          new globalThis.TextEncoder().encode(
            "<!doctype html><title>Preview proof</title>",
          ),
        )),
        version: "preview-proof",
        mediaType: "text/html; charset=utf-8",
      };
      const artifact = await persist(
        new globalThis.TextEncoder().encode(
          JSON.stringify(
            createAppBuild(ui, null, {
              capabilities: ["computer.readFile", "computer.writeFile"],
              handlers: [],
              roles: [],
            }),
          ),
        ),
      );
      const installed = await installOnOyster({
        url: origin,
        key,
        installationId,
        signal: globalThis.AbortSignal.timeout(30_000),
        release: {
          appId: "app_preview",
          releaseId: "rel_preview",
          artifact: {
            artifactRef: artifact.artifactRef,
            artifactDigest: artifact.digest,
            provenance: {
              sourceRevision: `git:${"a".repeat(40)}`,
              sourceTreeDigest: artifact.digest,
              buildRecipeDigest: artifact.digest,
            },
          },
        },
      }).catch((cause) => {
        throw new Error(`${name}: install the native Files App`, { cause });
      });
      assert.equal(installed.state, "succeeded");
      const grant = installed.installation.authority.approvedGrants.find(
        (item) => item.capability === "computer.readFile",
      );
      assert.ok(
        grant,
        "Installation must admit the actual Files read capability",
      );
      permit = async (read) => {
        const pins = await (
          await owner(`/api/installations/${installationId}/grants`, {
            headers: { Accept: "application/json" },
          })
        ).json();
        const changed = await owner(
          `/api/installations/${installationId}/grants`,
          {
            method: "PUT",
            body: JSON.stringify({
              storeGeneration: pins.storeGeneration,
              authorityVersion: pins.permissions.authority.authorityVersion,
              artifactDigest: pins.artifactDigest,
              declaredOperationsDigest:
                pins.permissions.declaredOperations.digest,
              command: {
                kind: "change-grants",
                changes: [
                  {
                    capability: "computer.readFile",
                    grant: read
                      ? {
                          operations: grant.operations,
                          resources: grant.resources,
                        }
                      : null,
                  },
                ],
              },
            }),
          },
        );
        assert.equal(changed.status, 200);
      };
    }
    let synchronize;
    if (local) {
      const folder = resolve(work, "folder");
      await mkdir(folder);
      const credentialPath = resolve(work, "local.json");
      const endpoint = `${origin}/mcp`;
      const attached = await attachPrivateLocalComputer(
        endpoint,
        { computer: "Preview", folderPath: folder, hostLabel: "preview-proof" },
        { credentialPath, ownerKey: key },
      );
      assert.equal(attached.kind, "attached");
      const controller = new globalThis.AbortController();
      let online = false;
      let failure;
      const running = runPrivateLocalComputer(endpoint, "Preview", {
        credentialPath,
        signal: controller.signal,
        onStatus: (status) => {
          if (status.kind === "online") online = true;
        },
      }).catch((cause) => {
        failure = cause;
      });
      stopLocal = async () => {
        controller.abort();
        await running;
      };
      const deadline = Date.now() + 30_000;
      while (!online) {
        if (failure) throw failure;
        assert.ok(
          Date.now() < deadline,
          "Local backend must attach to the native host",
        );
        await delay(50);
      }
      const commands = await nativeMcpConnector({
        origin,
        name: "Files preview Local",
      })(key);
      closeCommands = () => commands.close();
      synchronize = async (bytes) => {
        const reply = await commands.execute(
          `return await env.computers.workspace.exec(${JSON.stringify({
            command: "true",
            cwd: "/workspace",
            timeoutMs: 30_000,
            backend: attached.backendId,
          })})`,
        );
        assert.notEqual(
          reply.isError,
          true,
          "The attached Local backend must accept the sync command",
        );
        const result = computerToolResultSchema.parse(
          JSON.parse(
            z.object({ text: z.string() }).parse(reply.content[0]).text,
          ),
        );
        assert.equal(result.status, "succeeded");
        assert.equal(result.output?.exitCode, 0);
        const deadline = Date.now() + 30_000;
        while (true) {
          const actual = await readFile(resolve(folder, "preview.png")).catch(
            (cause) => {
              if (
                z.object({ code: z.literal("ENOENT") }).safeParse(cause).success
              )
                return undefined;
              throw cause;
            },
          );
          if (actual?.equals(bytes)) break;
          assert.ok(
            Date.now() < deadline,
            "The real Local folder must settle to the Computer's bytes",
          );
          await delay(50);
        }
      };
    }
    const readPath = hub ? "/files/readBytes" : "/files/content";
    const file = (path, init) =>
      owner(path, {
        ...init,
        headers: {
          ...init?.headers,
          ...(!hub && { "X-Oyster-Installation": installationId }),
        },
      });
    const write = async (bytes) => {
      const written = await file(
        `${hub ? "/files/writeBytes" : "/files/content"}?path=/workspace/preview.png`,
        {
          method: hub ? "POST" : "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: bytes,
        },
      );
      assert.equal(written.status, 204);
      await synchronize?.(bytes);
    };
    await write(pixels);
    return {
      name,
      permit,
      write,
      sources: {
        red: pixels,
        blue,
        invalid: new globalThis.TextEncoder().encode("invalid"),
      },
      oversizedPixels: () => encode("red", 5001, 5001),
      info: (bytes) => images.info(new globalThis.Blob([bytes]).stream()),
      read: (query, init) => file(`${readPath}?${query}`, init),
      close,
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

for (const name of ["Hub", "Oyster", "Local"]) {
  test(`Files preview conformance: ${name}`, { timeout: 180_000 }, async () => {
    const host = await openHost(name);
    try {
      await runHostConformance(host);
    } finally {
      await host.close();
    }
  });
}

for (const name of ["Hub", "Oyster"]) {
  test(
    `Files preview unavailable conformance: ${name}`,
    { timeout: 60_000 },
    async () => {
      // Real Images still encodes the fixture. The production host has no IMAGES binding.
      const host = await openHost(name, { imageBinding: "FIXTURE_IMAGES" });
      try {
        await runUnavailablePreviewConformance(host);
      } finally {
        await host.close();
      }
    },
  );
}
