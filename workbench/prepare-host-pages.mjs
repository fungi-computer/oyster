import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { hostPage, hostPageAsset, previewStyles } from "../dist/host-page.js";
import { hostPageAssets } from "#host-page-assets";
import { createOyster } from "../dist/host.js";
import { appPermissionPageSchema } from "@fungi.computer/nacre/app-permissions";
import { computerHost } from "../test/computer-host.fixture.mjs";

import { hostPageCases } from "./host-page-cases.mjs";

const output = fileURLToPath(
  new URL("../.botanical/host-page-workbench/public/", import.meta.url),
);
await mkdir(output, { recursive: true });
for (const asset of Object.values(hostPageAssets)) {
  const response = await hostPageAsset(asset.path);
  const target = resolve(output, asset.path.slice(1));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, new Uint8Array(await response.arrayBuffer()));
}
const styles = await previewStyles();
const host = await computerHost(
  { actor: { kind: "member", memberId: "workbench" }, role: "owner" },
  null,
  { displayName: "Fernwood Garden Co." },
);
const app = createOyster(host);
const config = appPermissionPageSchema.parse(
  await (
    await app.request("/api/installations/context-probe/grants", {
      headers: { Accept: "application/json" },
    })
  ).json(),
);
await mkdir(resolve(output, "oyster-host-pages"), { recursive: true });
for (const [state] of hostPageCases) {
  const options = { state, inlineStyles: styles };
  if (state === "permissions")
    options.permissions = { config, script: "/workbench-read-only.js" };
  if (state === "signing-in")
    options.signIn = {
      action: "/workbench-read-only",
      key: "workbench-fixture-only",
    };
  if (state === "open-preview")
    options.previewEntry = {
      action: "/workbench-read-only",
      port: 5173,
      computerId: "fernwood-studio",
      computerName: "Fernwood studio",
    };
  const response = await hostPage(options);
  await writeFile(
    resolve(output, `oyster-host-pages/${state}.html`),
    await response.text(),
  );
}
