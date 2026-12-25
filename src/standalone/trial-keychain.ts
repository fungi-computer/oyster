import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";
import * as z from "zod";
import { secretServiceAbsent } from "./secret-service.js";
import { trialOwnerFile, trialPathExists as exists } from "./try-custody.js";

/** The wrapping keys that protect a trial's saved model keys and other secrets. */
export const trialKeyringSchema = z.strictObject({
  activeKeyId: z.string(),
  keys: z.record(z.string(), z.string()),
});

/** One OS keychain entry, as `@napi-rs/keyring` exposes it. */
export type TrialKeychainEntry = Readonly<{
  getPassword(): Promise<string | null>;
  setPassword(value: string): Promise<void>;
}>;
/** Opens the entry for an account; `undefined` means this host has no keychain. */
export type TrialKeychain = (
  account: string,
) => Promise<TrialKeychainEntry | undefined>;

/**
 * The host's keychain, never the library's nonpersistent keyutils fallback.
 * A Linux session known to have no Secret Service permits a file; a locked or
 * broken keychain does not.
 */
export const osKeychain: TrialKeychain = async (account) =>
  process.platform === "linux" && (await secretServiceAbsent())
    ? undefined
    : new (await import("@napi-rs/keyring")).AsyncEntry(
        "fungi-oyster-credentials",
        account,
        { linux: { store: "secret-service" } },
      );

/** The keyring's file, used until (or instead of) the OS keychain, beside the real owner key. */
export const trialKeyringFile = (owner: string) =>
  join(dirname(owner), "credential-keyring.json");

/** Whether the person's settings hold the wrapping key, as early trials kept it. */
export async function trialKeyInSettings(directory: string): Promise<boolean> {
  for (const name of [".dev.vars", ".env", ".env.local"]) {
    const file = join(directory, name);
    if (
      (await exists(file)) &&
      Object.hasOwn(
        parseEnv(await readFile(file, "utf8")),
        "OYSTER_CREDENTIAL_KEY",
      )
    )
      return true;
  }
  return false;
}

/** The wrapping keys this trial already has; `undefined` when none were made yet. */
export async function savedTrialKeyring(
  directory: string,
  keychain: TrialKeychain,
): Promise<z.output<typeof trialKeyringSchema> | undefined> {
  const account = await realpath(join(directory, trialOwnerFile));
  const file = trialKeyringFile(account);
  const saved =
    (await (await keychain(account))?.getPassword()) ??
    ((await exists(file)) ? await readFile(file, "utf8") : undefined);
  return saved === undefined
    ? undefined
    : trialKeyringSchema.parse(JSON.parse(saved));
}
