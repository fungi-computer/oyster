import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { PassThrough } from "node:stream";
import { Cli } from "@fungi.computer/lantern";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tryOyster } from "../../src/standalone/try-cli.js";
import { handoffTrialPackage } from "../../src/standalone/trial-package.js";

let root: string;
beforeEach(async () => {
  const scratch = fileURLToPath(new URL("../../.botanical/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  root = await mkdtemp(join(scratch, "try-recovery-"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
  vi.stubEnv("npm_config_userconfig", join(root, "npmrc"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
async function project() {
  const directory = join(root, "project");
  await mkdir(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ name: "trial-recovery", version: "1.0.0", private: true }),
  );
  return { directory };
}

it("owner lookup preserves the real filesystem failure at package handoff", async () => {
  await symlink(".oyster-owner", join(root, ".oyster-owner"));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  await expect(
    handoffTrialPackage([], {
      packageDirectory: fileURLToPath(new URL("../../", import.meta.url)),
    }),
  ).rejects.toMatchObject({
    name: "TryError",
    code: "filesystem_error",
    cause: { code: "ELOOP" },
  });
});

it("startup preserves an unreadable owner instead of treating it as absent", async () => {
  const { directory } = await project();
  await symlink(".oyster-owner", join(directory, ".oyster-owner"));
  const ui = new Cli({
    brand: "fungi",
    output: new PassThrough(),
    interactive: false,
  });
  await expect(
    tryOyster([directory, "--no-open"], undefined, ui),
  ).rejects.toMatchObject({
    name: "TryError",
    code: "filesystem_error",
    cause: { code: "ELOOP" },
  });
  expect(await readFile(join(directory, "package.json"), "utf8")).toContain(
    "trial-recovery",
  );
});

it("invalid options have a typed code and retain the native parser cause", async () => {
  const ui = new Cli({
    brand: "fungi",
    output: new PassThrough(),
    interactive: false,
  });
  await expect(
    tryOyster(["--no-such-option"], undefined, ui),
  ).rejects.toMatchObject({
    name: "TryError",
    code: "invalid_arguments",
    cause: { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" },
  });
});

it("package handoff uses the same typed argument boundary as startup", async () => {
  await expect(
    handoffTrialPackage(["--no-such-option"], {
      packageDirectory: fileURLToPath(new URL("../../", import.meta.url)),
    }),
  ).rejects.toMatchObject({
    name: "TryError",
    code: "invalid_arguments",
    cause: { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" },
  });
});
