import { createServer } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import * as z from "zod";
import { fetchedNpm } from "../../src/build/recipe-npm.js";

// The clean-container journey in create-fungi-app builds with the real archive.
let cache: string;
beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "recipe-npm-"));
});
afterEach(() => rm(cache, { recursive: true, force: true }));

/** A registry that answers every request the same way and counts them. */
async function registryAnswering(status: number, body: Uint8Array | string) {
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url ?? "");
    response.writeHead(status).end(body);
  });
  await new Promise<void>((ready) => {
    server.listen(0, "127.0.0.1", ready);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    requested,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => {
          done();
        });
      }),
  };
}

test("an archive with another hash is refused and nothing of it is kept", async () => {
  const registry = await registryAnswering(200, "not npm");
  await expect(
    fetchedNpm("11.19.0", { cache, registry: registry.url }),
  ).rejects.toThrow(
    `${registry.url}npm/-/npm-11.19.0.tgz is not the npm 11.19.0 that Oyster knows, so nothing from it was run.`,
  );
  expect(registry.requested).toEqual(["/npm/-/npm-11.19.0.tgz"]);
  expect(await readdir(cache)).toEqual([]);
  await registry.close();
});

test("a refused or unreachable registry is named with its reason", async () => {
  const registry = await registryAnswering(403, "blocked");
  await expect(
    fetchedNpm("11.19.0", { cache, registry: registry.url }),
  ).rejects.toThrow("answered HTTP 403.");
  await registry.close();
  await expect(
    fetchedNpm("11.19.0", { cache, registry: registry.url }),
  ).rejects.toThrow("could not be reached (connect ECONNREFUSED");
});

test("a version without a known hash is never requested", async () => {
  await expect(fetchedNpm("11.18.0", { cache })).rejects.toThrow(
    "This Oyster does not build with npm 11.18.0.",
  );
});
