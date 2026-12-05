import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { installPackedTrial } from "./try-proof-bootstrap.mjs";

const exec = promisify(execFile);
const artifacts = fileURLToPath(
  new URL("../../../../.botanical/try-bootstrap/", import.meta.url),
);

test("the packed trial bootstraps unpublished workspace siblings without a registry fallback", async () => {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "proof-"));
  let registry;
  try {
    const tarballs = join(root, "tarballs");
    await mkdir(tarballs);
    const packages = {};
    for (const [name, manifest, source] of [
      [
        "wire",
        {
          name: "@fungi.computer/session-wire",
          version: "0.0.0",
          type: "module",
          exports: "./index.js",
        },
        'export const result = "the packed dependency";',
      ],
      [
        "oyster",
        {
          name: "@fungi.computer/oyster",
          version: "0.0.0-probe",
          type: "module",
          bin: { oyster: "./index.js" },
          dependencies: { "@fungi.computer/session-wire": "0.0.0" },
        },
        '#!/usr/bin/env node\nimport { result } from "@fungi.computer/session-wire"; console.log(result);',
      ],
    ]) {
      const directory = join(root, name);
      await mkdir(directory);
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify(manifest),
      );
      await writeFile(join(directory, "index.js"), source, { mode: 0o755 });
      const packed = JSON.parse(
        (
          await exec(
            "npm",
            ["pack", "--json", "--pack-destination", tarballs],
            { cwd: directory },
          )
        ).stdout,
      )[0];
      packages[manifest.name] = resolve(tarballs, packed.filename);
    }
    const requests = [];
    registry = createServer((request, response) => {
      requests.push(new URL(request.url, "http://fixture.invalid").pathname);
      response
        .writeHead(404, { "content-type": "application/json" })
        .end('{"error":"fixture has no published packages"}');
    });
    await new Promise((done) => registry.listen(0, "127.0.0.1", done));
    const userconfig = join(root, "user.npmrc");
    const globalconfig = join(root, "global.npmrc");
    await writeFile(userconfig, "");
    await writeFile(globalconfig, "");
    const env = {
      ...process.env,
      npm_config_registry: `http://127.0.0.1:${registry.address().port}`,
      npm_config_cache: join(root, "npm-cache"),
      npm_config_userconfig: userconfig,
      npm_config_globalconfig: globalconfig,
      // This fixture qualifies dependency resolution, not npm upgrade checks.
      npm_config_update_notifier: "false",
      npm_config_fetch_retries: "0",
      npm_config_fetch_timeout: "5000",
    };
    const directory = join(root, "bootstrap");
    await mkdir(directory);
    const binary = await installPackedTrial(directory, packages, env);
    assert.equal(
      (await exec(binary, [], { cwd: directory, env })).stdout.trim(),
      "the packed dependency",
    );
    assert.deepEqual(
      requests,
      [],
      "every workspace dependency must come from the packed tree",
    );
  } finally {
    if (registry) {
      registry.closeAllConnections();
      await new Promise((done, fail) =>
        registry.close((cause) => (cause ? fail(cause) : done())),
      );
    }
    await rm(root, { recursive: true, force: true });
  }
});
