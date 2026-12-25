import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import { error } from "node:console";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { createOyster } from "../src/host.js";
import { computerHost } from "./computer-host.fixture.mjs";

const repository = fileURLToPath(
  new globalThis.URL("../../../", import.meta.url),
);
const output = `${repository}.botanical/standalone-allow`;
const shots = `${output}/screenshots`;
await mkdir(output, { recursive: true });
await mkdir(shots, { recursive: true });
const fixtureComputer = "fixture-computer";
const fileSets = new Map();
for (const computerId of [fixtureComputer, null]) {
  const bundle = await build({
    stdin: {
      contents: `
      import { mountPlatformControls } from "./apps/tourtois/src/oyster-platform-controls.tsx";
      import { WORKBENCH_NOTICES } from "./apps/tourtois/src/app-toast.ts";
      import { Toaster } from "./apps/tourtois/node_modules/@fungi.computer/caps/dist/components/toaster.js";
      import { createElement } from "./apps/tourtois/node_modules/react/index.js";
      import { createRoot } from "./apps/tourtois/node_modules/react-dom/client.js";
      import { keyWire } from "./packages/ear-tag/src/keys.ts";
      import { oysterKeyVocabulary } from "./packages/oyster/src/keys.ts";
      import { createShellAppAccess } from "./packages/oyster/src/page/app-access.ts";
      import { askToSaveInShell } from "./packages/oyster/src/page/save-question.tsx";
      import { createBrowserActionHandler } from "./packages/nacre/src/browser-actions.ts";
      import { workbenchDirectorySchema } from "./packages/nacre/src/workbench-directory.ts";
      // The desktop's own place for the shell's toasts.
      createRoot(document.getElementById("notices")).render(
        createElement(Toaster, { id: WORKBENCH_NOTICES, closeButton: true }));
      const mounted = await mountPlatformControls(document.getElementById("controls"), {
        teamId: "fixture",
        keysWire: keyWire(oysterKeyVocabulary),
        requestAppAccess: createShellAppAccess(async () =>
          workbenchDirectorySchema.parse(await (await fetch("/api/workbench/directory")).json())),
      });
      // The desktop that opens the Settings App, noting the page it was asked for.
      const noGill = () => Promise.reject(new Error("No Gill in this fixture"));
      mounted.controls.attachDesktopSettings({
        readGill: noGill, addGill: noGill, removeGill: noGill,
        openSettingsApp: (location) => {
          document.body.dataset.settings = location.section;
          return Promise.resolve(true);
        },
      });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Two Apps' frames. One takes focus and saves the moment it is answered.
      const frame = document.getElementById("app");
      const act = createBrowserActionHandler({
        frame, hostWindow: window, signal: new AbortController().signal,
        askToSave: askToSaveInShell,
      });
      // The other App's window is mounted the same way, as on the desktop.
      createBrowserActionHandler({
        frame: document.getElementById("other"), hostWindow: window,
        signal: new AbortController().signal, askToSave: askToSaveInShell,
      });
      window.onmessage = async (event) => {
        if (event.source !== frame.contentWindow || event.data.save !== true) return;
        document.getElementById("copied").textContent =
          JSON.stringify(await act({ kind: "saveFile", name: "taken.txt", mime: "text/plain", bytes: new Uint8Array([1]) }, event.data.request));
      };
      document.getElementById("request").onclick = async () => {
        document.getElementById("outcome").textContent = await mounted.controls.requestAppAccess(
          { surfaceId: "installation:context-probe", title: "Permission probe", computerId: ${JSON.stringify(computerId)} },
          { computers: ["computer.execute"] },
        );
        frame.contentWindow.postMessage("answered", "*");
      };
      document.getElementById("request").disabled = false;
    `,
      resolveDir: repository,
      loader: "js",
    },
    bundle: true,
    format: "esm",
    write: false,
    outdir: output,
    loader: {
      ".woff2": "file",
      ".woff": "file",
      ".svg": "file",
      ".png": "file",
    },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  fileSets.set(
    computerId,
    new Map(
      bundle.outputFiles.map((file) => [
        file.path.slice(output.length),
        file.contents,
      ]),
    ),
  );
}

for (const width of [1440, 390]) {
  for (const commit of ["saved", "stale", "refused", "missing-window"]) {
    test(`standalone Allow ${commit} at ${width}px`, async () => {
      const files = fileSets.get(
        commit === "missing-window" ? null : fixtureComputer,
      );
      assert.ok(files);
      const host = await computerHost(
        { actor: { kind: "member", memberId: "fixture-owner" }, role: "owner" },
        fixtureComputer,
        { displayName: "Permission probe", capabilities: ["computer.execute"] },
        [],
        ["computer.execute"],
      );
      const installed = await host.installations.get("context-probe");
      let current = {
        ...installed,
        authority: {
          ...installed.authority,
          approvedGrants: [],
        },
      };
      const app = createOyster({
        ...host,
        auth: {
          ...host.auth,
          authenticate: async (request) => {
            if (commit === "refused" && request.method === "PUT")
              return {
                kind: "admitted",
                principal: {
                  actor: { kind: "member", memberId: "fixture-owner" },
                  role: "member",
                },
              };
            return host.auth.authenticate(request);
          },
        },
        workbench: {
          directory: async () => ({
            roles: {},
            apps: [
              {
                address: {
                  kind: "installation",
                  installationId: "context-probe",
                },
                installationId: "context-probe",
                surfaceId: "installation:context-probe",
                appId: current.appId,
                displayName: "Permission probe",
                releaseId: current.release.releaseId,
                authorityVersion: current.authority.authorityVersion,
                enforcement: null,
                handlers: [],
                roles: [],
                commands: [],
                gills: [],
                declaredCapabilities: ["computer.execute"],
                availability: "available",
                surface: { stableRoute: "/apps/context-probe/" },
                surfacePath: "/apps/context-probe/",
              },
            ],
          }),
        },
        installations: {
          generation: async () => "fixture-generation",
          list: async () => [current],
          get: async (id) => (id === "context-probe" ? current : null),
          compareAndPut: async (next, expected, expectedGeneration) => {
            if (expectedGeneration !== "fixture-generation")
              return { ok: false, code: "stale_authority" };
            if (expected !== current.authority.authorityVersion)
              return { ok: false, code: "stale_authority" };
            current = next;
            return { ok: true };
          },
        },
      });
      const browser = await launchIsolatedChromium(chromium, [], {
        headless: true,
      });
      try {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
        });
        const commits = [];
        page.on("pageerror", error);
        await page.route("http://oyster.test/**", async (route) => {
          const request = route.request();
          const path = new globalThis.URL(request.url()).pathname;
          if (path === "/fixture") {
            await route.fulfill({
              contentType: "text/html",
              body: `<link rel="stylesheet" href="/stdin.css"><button disabled id="request">Request permission</button><output id="outcome"></output><output id="copied"></output><iframe id="app" sandbox="allow-scripts" srcdoc="<script>let request=0;onmessage=()=>{focus();setTimeout(()=>{request+=1;parent.postMessage({type:'fungi.app.activation',request},{targetOrigin:'*',includeUserActivation:true});parent.postMessage({save:true,request},'*')},50)}</script>"></iframe><iframe id="other" sandbox="allow-scripts" srcdoc="<button style='width:200px;height:80px'>Other App</button>"></iframe><div id="notices"></div><div id="controls"></div><script type="module" src="/stdin.js"></script>`,
            });
            return;
          }
          const file = files.get(path);
          if (file !== undefined) {
            await route.fulfill({
              body: Buffer.from(file),
              contentType: path.endsWith(".css")
                ? "text/css"
                : "text/javascript",
            });
            return;
          }
          if (commit === "stale" && request.method() === "PUT") {
            current = {
              ...current,
              authority: {
                ...current.authority,
                authorityVersion: current.authority.authorityVersion + 1,
              },
            };
          }
          const response = await app.request(request.url(), {
            method: request.method(),
            headers: request.headers(),
            body: request.postDataBuffer() ?? undefined,
          });
          if (request.method() === "PUT") commits.push(response.status);
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        });
        await page.goto("http://oyster.test/fixture");
        await page.screenshot({
          path: `${shots}/fixture-${commit}-${width}.png`,
          fullPage: true,
        });
        await page.getByRole("button", { name: "Request permission" }).click();
        if (commit === "missing-window") {
          // No Approve could act here, so the App's permissions open instead.
          await page
            .locator("#outcome")
            .filter({ hasText: "customize" })
            .waitFor();
          await page.locator('body[data-settings="permissions"]').waitFor();
          assert.equal(
            await page
              .getByRole("button", { name: "Approve", exact: true })
              .count(),
            0,
          );
          assert.deepEqual(commits, []);
          return;
        }
        await page
          .getByRole("button", { name: "Approve", exact: true })
          .waitFor();
        await page.screenshot({
          path: `${shots}/allow-${commit}-dialog-${width}.png`,
          fullPage: true,
        });
        await page
          .getByRole("button", { name: "Approve", exact: true })
          .click();
        if (commit !== "saved") {
          await page
            .locator("#outcome")
            .filter({ hasText: "declined" })
            .waitFor();
          assert.deepEqual(commits, [commit === "stale" ? 409 : 403]);
          const notice = page.locator("[data-sonner-toast]").filter({
            hasText:
              commit === "stale"
                ? "changed somewhere else, so nothing was saved"
                : "only an owner can approve this",
          });
          await notice.waitFor();
          assert.equal(await notice.count(), 1);
          assert.equal(
            await page.locator("#outcome").textContent(),
            "declined",
          );
          await page.screenshot({
            path: `${shots}/allow-${commit}-failure-${width}.png`,
            fullPage: true,
          });
          assert.equal(
            await page
              .getByRole("button", { name: "Approve", exact: true })
              .count(),
            0,
          );
          const stored = await app.request(
            "http://oyster.test/api/installations/context-probe/grants",
            { headers: { Accept: "application/json" } },
          );
          assert.equal(stored.status, 200);
          assert.deepEqual(
            (await stored.json()).permissions.authority.approvedGrants,
            [],
          );
          const call = await app.request(
            "http://oyster.test/apps/context-probe/methods/context",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            },
          );
          assert.equal(call.status, 403);
          return;
        }
        await page.locator("#outcome").filter({ hasText: "granted" }).waitFor();
        assert.deepEqual(commits, [200]);
        // The click on Approve was the desktop's, so it lets the App save nothing.
        const copied = page.locator("#copied").filter({ hasText: "kind" });
        const refusal = { kind: "refused", reason: "no-user-gesture" };
        await copied.waitFor();
        assert.deepEqual(JSON.parse(await copied.innerText()), refusal);
        // A click in another App's window does not let this App save without
        // asking, even when it sends no proof of its own press (as in Firefox
        // and Safari, or from an App that leaves the proof out).
        await page.evaluate(() => {
          globalThis.document.getElementById("copied").textContent = "";
          delete globalThis.MessageEvent.prototype.userActivation;
        });
        await page.waitForTimeout(5_500);
        await page.locator("#other").click({ position: { x: 40, y: 40 } });
        await page.evaluate(() => {
          globalThis.document
            .getElementById("app")
            .contentWindow.postMessage("answered", "*");
        });
        const question = page
          .getByRole("dialog")
          .filter({ hasText: "Save “taken.txt” from" });
        // Whichever comes first: the question, or an outcome the App got without one.
        await question.or(copied).first().waitFor();
        assert.equal(
          await page.locator("#copied").innerText(),
          "",
          "nothing saved before the answer",
        );
        await question.getByRole("button", { name: "Cancel" }).click();
        await copied.waitFor();
        assert.deepEqual(JSON.parse(await copied.innerText()), {
          kind: "refused",
          reason: "denied",
        });
        const stored = await app.request(
          "http://oyster.test/api/installations/context-probe/grants",
          { headers: { Accept: "application/json" } },
        );
        assert.equal(stored.status, 200);
        assert.equal(
          (await stored.json()).permissions.authority.approvedGrants.some(
            (grant) => grant.capability === "computer.execute",
          ),
          true,
        );
        assert.equal(
          current.authority.approvedGrants.some(
            (grant) => grant.capability === "computer.execute",
          ),
          true,
        );
        const call = await app.request(
          "http://oyster.test/apps/context-probe/methods/context",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          },
        );
        assert.equal(call.status, 200);
        await page.reload();
        await page.getByRole("button", { name: "Request permission" }).click();
        await page.locator("#outcome").filter({ hasText: "granted" }).waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "Approve", exact: true })
            .count(),
          0,
        );
        await page.goto(
          "http://oyster.test/api/installations/context-probe/grants",
        );
        await page
          .getByRole("heading", { name: "“Permission probe” permissions" })
          .waitFor();
        // Allowed for the one Computer the App asked about, not all of them.
        const allowedOnItsComputer = page.getByRole("switch", {
          name: "fixture-computer: Run commands",
          exact: true,
          checked: true,
        });
        await allowedOnItsComputer.waitFor();
        await page.reload();
        await allowedOnItsComputer.waitFor();
        await page.screenshot({
          path: `${shots}/allow-saved-reloaded-${width}.png`,
          fullPage: true,
        });
      } finally {
        await browser.close();
      }
    });
  }
}
