import { expect, it } from "vitest";
import { keyPermissions } from "../../src/settings-rail/key-permissions.js";
import { repositoriesOf } from "../../src/settings-rail/targets.js";
import {
  OysterRouteRefusal,
  type OysterCalls,
} from "../../src/settings-rail/answer.js";

function row(installationId: string, appId: string, scoped: boolean) {
  const entry = {
    address: { kind: "installation", installationId },
    installationId,
    surfaceId: installationId,
    appId,
    releaseId: "rel_one",
    authorityVersion: 1,
    enforcement: null,
    handlers: [],
    roles: [],
    declaredCapabilities: ["git.repository"],
    commands: [],
    gills: [],
    availability: "available",
    surface: null,
    surfacePath: `/apps/${installationId}/`,
  };
  return scoped ? { ...entry, repositoryScopedKeys: true } : entry;
}

it("offers the repositories of every App that scopes keys, whatever its id", async () => {
  const asked: string[] = [];
  const oyster: OysterCalls = {
    request: (path, schema) => {
      if (path.path === "/api/workbench/directory")
        return Promise.resolve(
          schema.parse({
            apps: [
              row("fork", "app_myfork", true),
              row("older", "app_bonsai", false),
              row("listless", "app_listless", true),
            ],
            roles: {},
          }),
        );
      asked.push(path.path);
      if (path.path === "/apps/listless/methods/repos.list")
        return Promise.reject(
          new OysterRouteRefusal(403, "refused", "not_declared"),
        );
      return Promise.resolve(schema.parse({ repos: [{ name: "pond" }] }));
    },
  };
  await expect(repositoriesOf(oyster)).resolves.toEqual({
    repositories: [{ id: "fork/pond", name: "fork / pond" }],
    failed: [],
  });
  expect(asked).toEqual([
    "/apps/fork/methods/repos.list",
    "/apps/listless/methods/repos.list",
  ]);
});

it("lists the other Apps' repositories and names the one that failed", async () => {
  const oyster: OysterCalls = {
    request: (path, schema) => {
      if (path.path === "/api/workbench/directory")
        return Promise.resolve(
          schema.parse({
            apps: [
              row("broken", "app_broken", true),
              row("fork", "app_myfork", true),
            ],
            roles: {},
          }),
        );
      if (path.path === "/apps/broken/methods/repos.list")
        return Promise.reject(
          new OysterRouteRefusal(503, "This Oyster couldn't answer (503)."),
        );
      return Promise.resolve(schema.parse({ repos: [{ name: "pond" }] }));
    },
  };
  const permissions = await keyPermissions(oyster);
  const limit = permissions.find(
    ({ capability }) => capability === "repos.use",
  );
  expect(limit?.label).toBe(
    "Limit repositories (couldn't list those in app_broken)",
  );
  expect(limit?.targets).toEqual([{ id: "fork/pond", name: "fork / pond" }]);
  expect(limit?.hint).toContain(
    "app_broken: This Oyster couldn't answer (503).",
  );
});
