import assert from "node:assert/strict";
import { TextDecoder, TextEncoder } from "node:util";
import { createAppBuild } from "@fungi.computer/puffball/app";
import { sha256 } from "../dist/release.js";
import { approvedInstallation } from "../dist/testing/index.js";
import { instanceIds } from "@fungi.computer/nacre/app-permissions";
import { oysterMcpCatalogLoad } from "../dist/mcp.js";
import { computerHost } from "./computer-host.fixture.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

/** Real Registry/Release/directory/HTTP owners over disposable saved App state. */
export async function skippedAppsFixture(
  shellCode,
  { includeStarter = false } = {},
) {
  const owner = { actor: { kind: "member", memberId: "owner" }, role: "owner" };
  const instanceFixture = await computerHost(owner, null, { capabilities: [] });
  const probe = await instanceFixture.installations.get("context-probe");
  const probeBuild = JSON.parse(
    new TextDecoder().decode(
      await instanceFixture.artifacts.get(probe.release.artifact.artifactRef),
    ),
  );
  let state;
  let corrected;
  let before;
  let read;
  let host;
  const app = await homePageFixture({
    appDisplayName: "Tourtois",
    appIcon: "tourtois",
    shellModule: true,
    pageScript: null,
    shellCode,
    seedInstalledApps: async (fixture) => {
      host = fixture.host;
      host.instances = instanceFixture.instances;
      host.computerId = "workspace";
      host.computer = () => ({
        getCapabilities: async () => [],
        call: async () => ({}),
      });
      fixture.env.INSTANCES = {
        getByName: () => ({ revoke: async () => undefined }),
      };
      const { artifacts, installations, storage } = fixture;
      artifacts.set(
        probeBuild.backend.artifactRef,
        await instanceFixture.artifacts.get(probeBuild.backend.artifactRef),
      );
      const put = async (text) => {
        const bytes = new TextEncoder().encode(text);
        const digest = await sha256(bytes);
        const artifactRef = `artifact:sha256-${digest.slice(7)}`;
        artifacts.set(artifactRef, bytes);
        return {
          artifactRef,
          digest,
          byteLength: bytes.length,
          version: "fixture",
        };
      };
      const ui = {
        ...(await put(
          "<!doctype html><title>Notes</title><p>Saved notes are ready.</p>",
        )),
        mediaType: "text/html; charset=utf-8",
      };
      const apps = [
        ["notes", "Notes"],
        ["diary", "Diary"],
        ["old-notes", "Old Notes"],
      ];
      if (includeStarter) apps.push(["inkcap", "Inkcap"]);
      for (const [id, name] of apps) {
        const declaration = {
          ...probeBuild.declaration,
          displayName: name,
          icon: "inkcap",
        };
        const currentBuild = createAppBuild(
          ui,
          probeBuild.backend,
          declaration,
        );
        const currentRoot = await put(JSON.stringify(currentBuild));
        const release = {
          ...probe.release,
          appId: `app_${id.replaceAll("-", "")}`,
          releaseId: `rel_${id.replaceAll("-", "")}`,
          artifact: {
            ...probe.release.artifact,
            artifactRef: currentRoot.artifactRef,
            artifactDigest: currentRoot.digest,
          },
        };
        let selected = release;
        if (id === "old-notes" || id === "inkcap") {
          if (id === "old-notes") corrected = release;
          const retiredRoot = await put(
            JSON.stringify({
              ...currentBuild,
              declaration: {
                ...declaration,
                roles: ["dashboard"],
                capabilities: ["team.workbenchHost"],
              },
            }),
          );
          selected = {
            ...release,
            releaseId: `rel_retired${id.replaceAll("-", "")}`,
            artifact: {
              ...release.artifact,
              artifactRef: retiredRoot.artifactRef,
              artifactDigest: retiredRoot.digest,
            },
          };
        }
        const installation = await approvedInstallation({
          installationId: id,
          instanceId: instanceIds.instance.generate(),
          release: selected,
          declaration,
        });
        assert.deepEqual(
          await installations.compareAndPut(
            installation,
            0,
            await installations.generation(),
          ),
          { ok: true },
        );
      }
      // Old saved data is real input. Reads, not a reset/reinstall, must retain it.
      const saved = JSON.stringify({ notes: ["My earlier notes"] });
      storage.sql.exec(
        "INSERT INTO hub_app_storage(address,app_id,key,scope,member_id,membership_version,value,revision,bytes) VALUES (?,?,?,?,?,?,?,?,?)",
        "installation:old-notes",
        "app_oldnotes",
        "saved-notes",
        "team",
        "",
        0,
        saved,
        7,
        new TextEncoder().encode(saved).length,
      );
      read = () =>
        storage.sql
          .exec("SELECT * FROM hub_app_storage ORDER BY address,key")
          .toArray();
      before = read();
      state = await installations.get("old-notes");
    },
  });
  return {
    app,
    catalog: () => oysterMcpCatalogLoad(host)(owner),
    async assertRetained() {
      assert.deepEqual(read(), before);
      const rows = await (await app.request("/api/installations")).json();
      const selected = rows.find((row) => row.installationId === "old-notes");
      assert.equal(selected.instanceId, state.instanceId);
      assert.deepEqual(
        selected.authority.approvedGrants,
        state.authority.approvedGrants,
      );
    },
    async correctSelection() {
      const response = await app.request(
        "http://localhost/api/installations/old-notes/release",
        {
          method: "PUT",
          headers: {
            Origin: "http://localhost",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(corrected),
        },
      );
      assert.equal(response.status, 200, "normal Release selection succeeds");
    },
  };
}
