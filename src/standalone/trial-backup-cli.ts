import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import type { Cli } from "@fungi.computer/lantern";
import { backupTrial, restoreTrial, startCommand } from "./trial-backup.js";
import { osKeychain, type TrialKeychain } from "./trial-keychain.js";
import type { RestoredCounts } from "./trial-restore-counts.js";
import { trialOwnerFile, trialPathExists as exists } from "./try-custody.js";
import { failureReason, TryError } from "./try-error.js";

export const backupUsage = "Usage: oyster backup [directory] [--output <file>]";
export const restoreUsage =
  "Usage: oyster restore <backup file> <new directory>";

function parseArguments(args: readonly string[], usage: string) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        output: { type: "string", short: "o" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (cause) {
    throw new TryError("invalid_arguments", failureReason(cause), usage, {
      cause,
    });
  }
}

/** Ctrl-C stops the work, which then removes what it had written. */
async function interruptible<T>(
  outcome: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const cancellation = new AbortController();
  const interrupt = () => {
    cancellation.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    return await work(cancellation.signal);
  } catch (cause) {
    if (cancellation.signal.aborted)
      throw new TryError(
        "backup_failed",
        `Stopped. ${outcome}`,
        "Run the same command to start over.",
      );
    if (cause instanceof TryError) throw cause;
    throw new TryError(
      "backup_failed",
      outcome,
      "Fix that, then run the same command again.",
      { cause },
    );
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

const megabytes = new Intl.NumberFormat("en", {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 1,
});

const counted = (count: number, one: string) =>
  `${String(count)} ${one}${count === 1 ? "" : "s"}`;

function cameBack(counts: RestoredCounts | undefined): string {
  if (counts === undefined)
    return "What came back could not be counted. Check your Apps and their permissions after you start it.";
  return `Came back: ${counted(counts.releases, "App release")}, ${counted(counts.files, "Computer file")}, ${counted(counts.permissions, "App permission")}.`;
}

/** `oyster backup`: one file with everything a stopped local Oyster holds. */
export async function backupLocalOyster(
  args: readonly string[],
  ui: Cli,
  keychain: TrialKeychain = osKeychain,
): Promise<void> {
  const { values, positionals } = parseArguments(args, backupUsage);
  if (values.help === true) {
    ui.info(backupUsage);
    return;
  }
  if (positionals.length > 1)
    throw new TryError(
      "invalid_arguments",
      "Name one folder to back up.",
      backupUsage,
    );
  const here = await exists(join(process.cwd(), trialOwnerFile));
  const directory = resolve(positionals[0] ?? (here ? "." : "my-oyster"));
  if (!(await exists(join(directory, trialOwnerFile))))
    throw new TryError(
      "project_missing",
      `${directory} is not an Oyster made by \`oyster try\`.`,
      "Name the folder that holds your local Oyster.",
    );
  const time = new Date().toISOString().slice(0, 16).replaceAll(":", "");
  const output = resolve(
    values.output ??
      join(dirname(directory), `${basename(directory)}-backup-${time}.tar.gz`),
  );
  ui.info(`Saving the Oyster in ${directory}`);
  const { bytes } = await interruptible("No backup was made.", (signal) =>
    backupTrial({ directory, output, keychain, signal }),
  );
  ui.info(
    `Saved and checked ${megabytes.format(bytes / 1e6)} in ${output}. Whoever has this file has your Oyster: its owner key, saved model keys, chats and files.`,
  );
  ui.info(
    "This saves the Oyster on this computer only. An Oyster you deployed keeps its own data and is not in this file.",
  );
  ui.info("Start your Oyster again with:");
  ui.literal(startCommand(directory));
}

/** `oyster restore`: a new local Oyster from a backup file. */
export async function restoreLocalOyster(
  args: readonly string[],
  ui: Cli,
): Promise<void> {
  const { values, positionals } = parseArguments(args, restoreUsage);
  if (values.help === true) {
    ui.info(restoreUsage);
    return;
  }
  const [from, to, extra] = positionals;
  if (
    from === undefined ||
    to === undefined ||
    extra !== undefined ||
    values.output !== undefined
  )
    throw new TryError(
      "invalid_arguments",
      "Name the backup file and a new folder.",
      restoreUsage,
    );
  const file = resolve(from);
  const directory = resolve(to);
  if (!(await exists(file)))
    throw new TryError(
      "backup_invalid",
      `There is no file ${file}.`,
      "Name the file that `oyster backup` made.",
    );
  ui.info(`Restoring ${file}`);
  const { port, linksLeftOut, counts } = await interruptible(
    "Nothing was restored.",
    (signal) => restoreTrial({ file, directory, signal }),
  );
  ui.info(`Restored your Oyster to ${directory}.`);
  ui.info(cameBack(counts));
  ui.info(
    "Access is back as it was when the backup was made, including any permissions, sign-ins or keys you revoked since. Review them after you start it.",
  );
  ui.info("A local backup does not restore an Oyster you deployed.");
  if (linksLeftOut.length > 0)
    ui.info(
      `Links that point outside it were left out (${String(linksLeftOut.length)}): ${linksLeftOut.slice(0, 5).join(", ")}${linksLeftOut.length > 5 ? " and more" : ""}.`,
    );
  ui.info(
    port === undefined
      ? "Start it with:"
      : `It uses port ${String(port)}, like the original, so run one of the two at a time. Start it with:`,
  );
  ui.literal(startCommand(directory));
}
