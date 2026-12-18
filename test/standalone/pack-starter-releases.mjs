// The nightly's first leg: pack every starter App once at HEAD, so the proofs
// after it install the shared packs instead of each packing its own.
import { log } from "node:console";
import { performance } from "node:perf_hooks";
import { URL, fileURLToPath } from "node:url";
import { standaloneAppSet } from "@fungi.computer/oyster/starter-apps";
import { headRevision, starterRelease } from "./starter-release.fixture.mjs";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const revision = headRevision(repository);
for (const { installationId } of standaloneAppSet) {
  const began = performance.now();
  const directory = await starterRelease({
    repository,
    installationId,
    revision,
  });
  log(
    `${installationId} at ${revision.slice(0, 10)} in ${((performance.now() - began) / 1000).toFixed(1)}s: ${directory}`,
  );
}
