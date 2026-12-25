import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { c as archive } from "tar";
import { afterEach, expect, it, vi } from "vitest";
import {
  PrebuiltDesktopError,
  desktopApp,
  installLocalStarter,
  starterReleaseTag,
} from "../../src/standalone/local-desktop.js";
import { approvedInstallation } from "../../src/testing/installation.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { parseAppId } from "@fungi.computer/puffball";
import { declaration, release } from "../apps-fixture.js";

const tourtoisRelease = { ...release, appId: parseAppId(desktopApp.appId) };
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function bundle(appId = desktopApp.appId) {
  const directory = await mkdtemp(join(tmpdir(), "prebuilt-desktop-test-"));
  directories.push(directory);
  await mkdir(join(directory, "artifacts"));
  await writeFile(
    join(directory, "release.json"),
    JSON.stringify({ ...release, appId }),
  );
  await writeFile(join(directory, "artifacts/notes"), "built App bytes");
  const file = join(directory, "release.tgz");
  await archive({ cwd: directory, file, gzip: true }, [
    "release.json",
    "artifacts",
  ]);
  // The desktop must install even on a machine without Git or a build tool.
  vi.stubEnv("PATH", join(directory, "no-executables"));
  return new Uint8Array(await readFile(file));
}
const input = {
  url: "http://127.0.0.1:8787",
  key: "test-owner",
  packageStoreDirectory: "/unused",
};

/** The public API publishes the upload's digest and resolves the version tag. */
function githubResponse(
  url: string,
  bytes: Uint8Array,
  revision = "b".repeat(40),
): Response | undefined {
  if (
    url.startsWith(
      "https://api.github.com/repos/fungi-computer/tourtois/releases/tags/",
    )
  )
    return Response.json({
      assets: [
        {
          name: "tourtois.release.tgz",
          digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        },
      ],
    });
  if (
    url.startsWith(
      "https://api.github.com/repos/fungi-computer/tourtois/commits/tags%2F",
    )
  )
    return Response.json({ sha: revision });
  return undefined;
}

function serveBundle(
  bytes: Uint8Array,
  revision = "b".repeat(40),
  download = bytes,
) {
  const request = vi.fn<typeof fetch>((target, init) => {
    const url = new Request(target, init).url;
    const metadata = githubResponse(url, bytes, revision);
    if (metadata !== undefined) return Promise.resolve(metadata);
    expect(url).toContain(
      "https://github.com/fungi-computer/tourtois/releases/download/",
    );
    return Promise.resolve(new Response(download));
  });
  vi.stubGlobal("fetch", request);
  return request;
}

it("installs the versioned prebuilt desktop after Oyster is ready without a local build", async () => {
  const bytes = await bundle();
  const installation = await approvedInstallation({
    declaration,
    release: tourtoisRelease,
    installationId: "tourtois",
    instanceId: instanceIds.instance.generate(),
  });
  const tag = await starterReleaseTag();
  const downloaded: string[] = [];
  const uploaded: string[] = [];
  const checks: unknown[] = [];
  let ready = false;
  let requestId: string | null = null;
  const request: typeof fetch = async (target, init) => {
    const incoming = new Request(target, init);
    if (
      incoming.url ===
      `https://github.com/fungi-computer/tourtois/releases/download/${tag}/tourtois.release.tgz`
    ) {
      downloaded.push(incoming.url);
      return new Response(bytes);
    }
    const metadata = githubResponse(incoming.url, bytes);
    if (metadata !== undefined) return metadata;
    expect(ready).toBe(true);
    expect(incoming.headers.get("authorization")).toBe("Bearer test-owner");
    if (incoming.method === "PUT" && incoming.url.includes("/api/artifacts/")) {
      uploaded.push(await incoming.text());
      return new Response(null, { status: 204 });
    }
    if (incoming.method === "POST") {
      expect(incoming.url).toBe(`${input.url}/api/installations`);
      expect(await incoming.json()).toEqual({
        release: tourtoisRelease,
        installationId: "tourtois",
        defaultApp: true,
      });
      requestId = incoming.headers.get("idempotency-key");
      return Response.json(
        {
          state: "pending",
          requestId,
          requestedInstallationId: "tourtois",
          installationId: "tourtois",
          release: tourtoisRelease,
        },
        { status: 202 },
      );
    }
    expect(incoming.method).toBe("GET");
    expect(new URL(incoming.url).pathname).toBe(
      "/api/installations/tourtois/status",
    );
    expect(new URL(incoming.url).searchParams.get("requestId")).toBe(requestId);
    return Response.json(
      {
        state: "succeeded",
        requestId,
        requestedInstallationId: "tourtois",
        installationId: "tourtois",
        release: tourtoisRelease,
        creation: "fresh",
        installation,
        reference: {
          generation: "fixture-generation",
          instanceId: installation.instanceId,
          authorityVersion: installation.authority.authorityVersion,
          status: installation.status,
        },
        uiCheck: { kind: "passed" },
      },
      { status: 200 },
    );
  };
  vi.stubGlobal("fetch", request);
  expect(
    await installLocalStarter(desktopApp, {
      ...input,
      beforeInstall: () => {
        ready = true;
        return Promise.resolve();
      },
      onUiCheck: (outcome) => {
        checks.push(outcome);
      },
    }),
  ).toBe("installed");
  expect(downloaded).toHaveLength(1);
  expect(uploaded).toEqual(["built App bytes"]);
  expect(checks).toEqual([{ kind: "passed" }]);
});

it("reports a missing prebuilt release without building or installing", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", request);
  await expect(installLocalStarter(desktopApp, input)).rejects.toThrow(
    "has no prebuilt release",
  );
  expect(request).toHaveBeenCalledOnce();
});

it("refuses an archive for another App before uploading", async () => {
  const request = serveBundle(await bundle("app_other"));
  await expect(installLocalStarter(desktopApp, input)).rejects.toThrow(
    "belongs to another App",
  );
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not upload when stopped while waiting for Oyster", async () => {
  const request = serveBundle(await bundle());
  const controller = new AbortController();
  await expect(
    installLocalStarter(desktopApp, {
      ...input,
      signal: controller.signal,
      beforeInstall: () => {
        controller.abort(new Error("trial stopped"));
        return Promise.resolve();
      },
    }),
  ).rejects.toThrow("trial stopped");
  expect(request).toHaveBeenCalledTimes(3);
});

it("refuses a tampered archive before extraction or upload", async () => {
  const bytes = await bundle();
  const request = serveBundle(
    bytes,
    "b".repeat(40),
    new TextEncoder().encode("tampered bytes"),
  );
  await expect(installLocalStarter(desktopApp, input)).rejects.toMatchObject({
    _tag: "PrebuiltDesktopError",
    reason: "integrity",
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it("refuses a valid archive built from a different commit than the version tag", async () => {
  const request = serveBundle(await bundle(), "c".repeat(40));
  await expect(installLocalStarter(desktopApp, input)).rejects.toMatchObject({
    _tag: "PrebuiltDesktopError",
    reason: "revision",
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it("refuses to install when the published archive digest is absent", async () => {
  const request = vi.fn<typeof fetch>((target, init) => {
    const url = new Request(target, init).url;
    return Promise.resolve(
      url.includes("/commits/")
        ? Response.json({ sha: "b".repeat(40) })
        : Response.json({
            assets: [{ name: "tourtois.release.tgz", digest: null }],
          }),
    );
  });
  vi.stubGlobal("fetch", request);
  await expect(installLocalStarter(desktopApp, input)).rejects.toMatchObject({
    _tag: "PrebuiltDesktopError",
    reason: "metadata",
  });
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(["metadata", "archive"])(
  "reports a GitHub 503 as an upstream failure during %s fetch",
  async (stage) => {
    const bytes = await bundle();
    vi.stubGlobal(
      "fetch",
      (
        target: Parameters<typeof fetch>[0],
        init: Parameters<typeof fetch>[1],
      ) => {
        const url = new Request(target, init).url;
        const metadata =
          stage === "archive" ? githubResponse(url, bytes) : undefined;
        return Promise.resolve(metadata ?? new Response(null, { status: 503 }));
      },
    );
    await expect(installLocalStarter(desktopApp, input)).rejects.toMatchObject({
      _tag: "PrebuiltDesktopError",
      reason: "http",
    });
  },
);

it("translates a network TypeError into a typed download failure", async () => {
  const cause = new TypeError("fetch failed");
  vi.stubGlobal("fetch", () => Promise.reject(cause));
  const failure = await installLocalStarter(desktopApp, input).catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(PrebuiltDesktopError);
  expect(failure).toHaveProperty(
    "message",
    expect.stringContaining("Check your connection"),
  );
  expect(failure).toMatchObject({
    reason: "network",
    cause,
  });
});

it("preserves cancellation while reading verification metadata", async () => {
  const controller = new AbortController();
  const stopped = new Error("trial stopped");
  vi.stubGlobal("fetch", () => {
    controller.abort(stopped);
    return Promise.reject(stopped);
  });
  await expect(
    installLocalStarter(desktopApp, { ...input, signal: controller.signal }),
  ).rejects.toBe(stopped);
});

it("reports a missing version tag after finding its release", async () => {
  const bytes = await bundle();
  const request = vi.fn<typeof fetch>((target, init) => {
    const url = new Request(target, init).url;
    const response = url.includes("/commits/")
      ? new Response(null, { status: 422 })
      : githubResponse(url, bytes);
    if (response === undefined) throw new Error("Unexpected GitHub request");
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", request);
  const pending = installLocalStarter(desktopApp, input);
  await expect(pending).rejects.toMatchObject({
    _tag: "PrebuiltDesktopError",
    reason: "not_found",
  });
  await expect(pending).rejects.toThrow(
    "This Oyster version has no Tourtois release tag",
  );
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps a slow release 404 from being hidden by a fast tag 422", async () => {
  const request = vi.fn<typeof fetch>(async (target, init) => {
    const url = new Request(target, init).url;
    if (url.includes("/commits/")) return new Response(null, { status: 422 });
    await delay(10);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  await expect(installLocalStarter(desktopApp, input)).rejects.toThrow(
    "has no prebuilt release",
  );
  expect(request).toHaveBeenCalledOnce();
});

it.each(["release", "tag", "archive"])(
  "explains GitHub rate limiting during the %s request",
  async (stage) => {
    const bytes = await bundle();
    const request = vi.fn<typeof fetch>((target, init) => {
      const url = new Request(target, init).url;
      const rateLimited =
        stage === "release"
          ? url.includes("/releases/tags/")
          : stage === "tag"
            ? url.includes("/commits/")
            : url.includes("/releases/download/");
      const response = rateLimited
        ? new Response(null, { status: 403 })
        : githubResponse(url, bytes);
      if (response === undefined) throw new Error("Unexpected GitHub request");
      return Promise.resolve(response);
    });
    vi.stubGlobal("fetch", request);
    const pending = installLocalStarter(desktopApp, input);
    await expect(pending).rejects.toMatchObject({
      _tag: "PrebuiltDesktopError",
      reason: "rate_limited",
    });
    await expect(pending).rejects.toThrow(
      "GitHub is rate-limiting downloads; try again in an hour",
    );
  },
);
