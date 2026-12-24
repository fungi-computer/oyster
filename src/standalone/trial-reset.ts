import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import type { Cli } from "@fungi.computer/lantern";
import { portFree } from "./free-port.js";
import { resetTrialData, trialDataPort } from "./trial-project.js";
import { trialOwnerFile, trialPathExists as exists } from "./try-custody.js";
import { failureReason, TryError } from "./try-error.js";

export const resetUsage = "Usage: oyster reset [directory] [--yes]";

function parseResetArguments(args: readonly string[]) {
  try {
    const parsed = parseArgs({
      args: [...args],
      options: { yes: { type: "boolean", short: "y" } },
      allowPositionals: true,
      strict: true,
    });
    if (parsed.positionals.length <= 1) return parsed;
  } catch (cause) {
    throw new TryError("invalid_arguments", failureReason(cause), resetUsage, {
      cause,
    });
  }
  throw new TryError("invalid_arguments", resetUsage);
}

/**
 * Delete one local Oyster's saved data. This is a command of its own: no
 * option of `oyster try` deletes anything.
 */
export async function resetLocalOyster(
  args: readonly string[],
  ui: Cli,
): Promise<void> {
  const { values, positionals } = parseResetArguments(args);
  const here = await exists(join(process.cwd(), trialOwnerFile));
  const directory = resolve(positionals[0] ?? (here ? "." : "my-oyster"));
  if (!(await exists(join(directory, trialOwnerFile))))
    throw new TryError(
      "project_missing",
      `${directory} is not an Oyster made by \`oyster try\`.`,
      "Name the folder that holds your local Oyster.",
    );
  const port = await trialDataPort(directory);
  if (port === undefined) {
    ui.info(`The Oyster in ${directory} has no saved data to delete.`);
    return;
  }
  if (port !== null && !(await portFree(port)))
    throw new TryError(
      "port_unavailable",
      `A program is using port ${String(port)}, so this Oyster may still be running.`,
      "Stop it with Ctrl-C in its terminal, then run this again. Nothing was deleted.",
    );
  ui.info(
    `This deletes from the Oyster in ${directory}, for good: every chat and Agent, the model keys and other secrets you saved, the installed Apps with their data, and the Git repositories kept in it. Your owner key, your Hello source, the files in computer/ and the project's own files stay.`,
  );
  const confirmed =
    values.yes === true ||
    (await ui.confirm({
      message: "Delete this data?",
      initialValue: false,
    })) === true;
  if (!confirmed) {
    ui.info(
      ui.interactive
        ? "Nothing was deleted."
        : "Nothing was deleted. Without a terminal to confirm in, add --yes.",
    );
    return;
  }
  await resetTrialData(directory);
  ui.info("Deleted. The next `oyster try` starts this Oyster empty.");
}
