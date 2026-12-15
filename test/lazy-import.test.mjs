import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { test } from "node:test";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { LazyImportError, loadLazily } from "../dist/lazy-import.js";

async function moduleFile(context) {
  const scratch = fileURLToPath(
    new URL("../../../.botanical/lazy-import-tests/", import.meta.url),
  );
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, "module-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "module.mjs");
  return { path, load: () => import(pathToFileURL(path).href) };
}

test("a lazily loaded module that fails to load names itself and keeps the cause", async () => {
  const cause = new Error("Cannot find module './host-page.js'");
  await assert.rejects(
    loadLazily(() => Promise.reject(cause), "Oyster's host page renderer"),
    (failure) => {
      assert.ok(failure instanceof LazyImportError);
      assert.equal(failure.code, "module_load_failed");
      assert.equal(
        failure.message,
        "Oyster's host page renderer failed to load",
      );
      assert.equal(failure.cause, cause);
      return true;
    },
  );
});

test("a lazily loaded module that loads is returned as it is", async () => {
  const loaded = { render: () => "page" };
  assert.equal(await loadLazily(() => Promise.resolve(loaded), "x"), loaded);
});

test("concurrent first loads share the real module's identity", async (context) => {
  const module = await moduleFile(context);
  await writeFile(module.path, "export const identity = {};\n");
  const [first, second] = await Promise.all([
    loadLazily(module.load, "fixture"),
    loadLazily(module.load, "fixture"),
  ]);
  assert.equal(first, second);
  assert.equal(first.identity, second.identity);
});

test("a missing real module keeps its resolution cause and can be retried after repair", async (context) => {
  const module = await moduleFile(context);
  await assert.rejects(loadLazily(module.load, "fixture"), (failure) => {
    assert.ok(failure instanceof LazyImportError);
    assert.equal(failure.code, "module_load_failed");
    assert.equal(failure.message, "fixture failed to load");
    assert.ok(failure.cause instanceof Error);
    assert.equal(failure.cause.code, "ERR_MODULE_NOT_FOUND");
    return true;
  });
  await writeFile(module.path, "export const ready = true;\n");
  assert.equal((await loadLazily(module.load, "fixture")).ready, true);
});

test("repeated real initialization failures keep the original cause", async (context) => {
  const module = await moduleFile(context);
  await writeFile(
    module.path,
    'throw new Error("fixture initialization failed");\n',
  );
  let original;
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(loadLazily(module.load, "fixture"), (failure) => {
      assert.ok(failure instanceof LazyImportError);
      assert.equal(failure.code, "module_load_failed");
      assert.ok(failure.cause instanceof Error);
      assert.equal(failure.cause.message, "fixture initialization failed");
      if (attempt === 0) original = failure.cause;
      else assert.equal(failure.cause, original);
      return true;
    });
  }
});

test("Worker entries name a failed HTTP host load and recover on retry", async (context) => {
  for (const kind of ["plain", "git"]) {
    await context.test(kind, async (t) => {
      const module = await moduleFile(t);
      let broken = true;
      const hooks = registerHooks({
        resolve(specifier, parent, nextResolve) {
          if (
            specifier === "cloudflare:workers" ||
            specifier === "cloudflare:workflows"
          )
            return {
              url: import.meta
                .resolve("@fungi.computer/oyster/testing/workers-runtime"),
              shortCircuit: true,
            };
          if (
            broken &&
            specifier === "./host.js" &&
            /\/workers(?:-git)?\.js$/u.test(parent.parentURL ?? "")
          )
            return nextResolve(pathToFileURL(module.path).href, parent);
          return nextResolve(specifier, parent);
        },
      });
      t.after(() => hooks.deregister());
      const { OysterRegistry, createOysterWorker, registryOwnerSessions } =
        await import("../dist/workers.js");
      const { createOysterGitWorker, oysterGitRoot } =
        await import("../dist/workers-git.js");
      const { defaultTenant, tenantScope, implicitTenancy } =
        await import("../dist/tenant.js");
      const { ownerKeyAuth } = await import("../dist/auth.js");
      const origin = "https://oyster.invalid";
      const ownerKey = "module-load-fixture-owner-key-1234567890";
      const scope = tenantScope(defaultTenant, origin);
      const database = new DatabaseSync(":memory:");
      t.after(() => database.close());
      const storage = fromNodeSqlite(database);
      const registry = new OysterRegistry(
        {
          id: { name: scope.durableName("registry") },
          exports: {},
          storage: { ...storage, getAlarm: async () => null },
          blockConcurrencyWhile: (work) => work(),
        },
        { OYSTER_ORIGIN: origin },
      );
      const env = {
        OYSTER_ORIGIN: origin,
        OYSTER_OWNER_KEY: ownerKey,
        REGISTRY: { getByName: () => registry },
        RELEASES: {},
      };
      const worker =
        kind === "plain"
          ? createOysterWorker()
          : createOysterGitWorker(
              oysterGitRoot({
                tenancy: () =>
                  implicitTenancy(
                    origin,
                    ownerKeyAuth(
                      ownerKey,
                      "owner",
                      registryOwnerSessions(() => registry),
                    ),
                  ),
              }),
            );
      const logged = [];
      t.mock.method(globalThis.console, "error", (...entry) =>
        logged.push(entry),
      );
      const fetch = () =>
        worker.fetch(
          new globalThis.Request(`${origin}/api/installations`, {
            headers: { authorization: `Bearer ${ownerKey}` },
          }),
          env,
          {},
        );
      const failures = await Promise.all([fetch(), fetch()]);
      for (const response of failures) {
        assert.equal(response.status, 503);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(await response.json(), {
          error: "module_load_failed",
          message: "Oyster's HTTP host failed to load",
        });
      }
      assert.equal(logged.length, 2, "one failure log per request");
      for (const [, failure] of logged) {
        assert.ok(failure instanceof LazyImportError);
        assert.equal(failure.code, "module_load_failed");
        assert.equal(failure.cause.code, "ERR_MODULE_NOT_FOUND");
      }
      broken = false;
      assert.equal((await fetch()).status, 200);
      assert.equal(logged.length, 2, "recovery adds no failure log");
    });
  }
});
