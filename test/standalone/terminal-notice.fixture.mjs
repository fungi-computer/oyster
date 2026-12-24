// The real custody/notice owner with its supported no-keychain dependency.
import process from "node:process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createTrialOwner,
  trialRuntimeDirectory,
  trialWorkerConfigurationFile,
} from "../../dist/standalone/try-custody.js";
import { prepareTryModelKeyCustody } from "../../dist/standalone/try-cli.js";

const directory = process.cwd();
await writeFile(
  join(directory, "package.json"),
  JSON.stringify({ type: "module" }),
);
await mkdir(trialRuntimeDirectory(directory), { recursive: true });
await writeFile(
  trialWorkerConfigurationFile(directory),
  JSON.stringify({
    name: "ftux-oyster-notice",
    compatibility_date: "2026-09-04",
    vars: {},
  }),
);
await createTrialOwner(directory, "fixture-owner");
const noKeychain = async () => undefined;
const notice = (message) => {
  process.stderr.write(`${message}\n`);
};
await prepareTryModelKeyCustody(directory, noKeychain, notice);
await prepareTryModelKeyCustody(directory, noKeychain, notice);
