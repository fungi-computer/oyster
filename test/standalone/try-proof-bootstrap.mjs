import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const exec = promisify(execFile);

// The CLI reads OYSTER_TRY_OVERRIDES only after it starts. Installing its
// bootstrap with npx first would resolve workspace siblings from the registry,
// including versions that have not been published. npm must see the same local
// closure for the bootstrap as the trial project receives afterwards.
export async function installPackedTrial(
  directory,
  packages,
  env = process.env,
) {
  const overrides = Object.fromEntries(
    Object.entries(packages).map(([name, path]) => [name, `file:${path}`]),
  );
  const oyster = overrides["@fungi.computer/oyster"];
  if (!oyster) throw new Error("The packed trial requires an Oyster tarball");
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      dependencies: { "@fungi.computer/oyster": oyster },
      overrides,
    }),
  );
  await exec("npm", ["install", "--no-audit", "--no-fund"], {
    cwd: directory,
    env,
  });
  return join(directory, "node_modules/.bin/oyster");
}
