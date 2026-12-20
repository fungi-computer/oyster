/** Local Release installation uses the ordinary pack uploader and owner API. */
import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { Cli } from "@fungi.computer/lantern";
import { installationSchema } from "./apps/installation.js";
import { installPreviewNotes } from "./install-preview.js";
import { isWaitingForOwner, needsConsentMessage } from "./instance-refusal.js";
import { installRelease, previewRelease } from "./pack.js";

export const installReleaseUsage =
  "Usage: oyster install <directory|release.json>... [--installation-id <name>] [--yes] [--json]";

export async function installReleaseCommand(
  args: readonly string[],
  // Progress goes to stderr so --json keeps machine-readable stdout.
  ui: Cli = new Cli({ brand: "fungi", output: process.stderr }),
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: {
      "installation-id": { type: "string" },
      yes: { type: "boolean", short: "y" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(
      installReleaseUsage +
        "\nUpload built Releases and install them using OYSTER_URL and OYSTER_OWNER_KEY.\nYou confirm the Apps' permissions once for the whole install; --yes confirms without asking.\nPrints a short installed summary; --json prints each complete installation record instead.\n",
    );
    return;
  }
  if (
    positionals.length === 0 ||
    (positionals.length > 1 && values["installation-id"] !== undefined)
  )
    throw new Error(installReleaseUsage);
  const url = process.env.OYSTER_URL;
  const key = process.env.OYSTER_OWNER_KEY;
  if (!url || !key)
    throw new Error(
      "Set OYSTER_URL and OYSTER_OWNER_KEY for the target Oyster. " +
        installReleaseUsage,
    );
  const directories = await Promise.all(
    positionals.map(async (source) => {
      const path = resolve(source);
      const info = await stat(path);
      if (
        !info.isDirectory() &&
        (!info.isFile() || basename(path) !== "release.json")
      )
        throw new Error("Expected a Release directory or release.json");
      return info.isDirectory() ? path : dirname(path);
    }),
  );
  ui.welcome("Oyster: install Releases");
  // One list for the whole install, from the rule the install itself applies.
  const previews = await ui.task("Checking what the Apps ask for", async () => {
    const found = [];
    for (const directory of directories)
      found.push({
        directory,
        ...(await previewRelease({
          directory,
          url,
          key,
          installationId: values["installation-id"],
        })),
      });
    return found;
  });
  for (const note of installPreviewNotes(previews))
    ui.note(note.title, [...note.lines]);
  if (values.yes !== true) {
    const answer = await ui.confirm({
      message: `Install ${String(previews.length)} App${previews.length === 1 ? "" : "s"} with these permissions?`,
    });
    if (answer !== true)
      throw new Error(
        "Install cancelled; nothing was installed. Run with --yes to confirm without asking.",
      );
  }
  const waiting: string[] = [];
  for (const { directory, release } of previews) {
    const body = await ui.task(
      `Installing ${basename(directory)}`,
      async () => {
        const response = await installRelease({
          directory,
          uploaded: release,
          url,
          key,
          installationId: values["installation-id"],
        });
        if (await isWaitingForOwner(response)) return null;
        const text = await response.text();
        if (!response.ok)
          throw new Error(
            "Installation failed (" + String(response.status) + "): " + text,
          );
        return text;
      },
    );
    if (body === null) waiting.push(basename(directory));
    else if (values.json === true) process.stdout.write(body.trim() + "\n");
    else {
      const installed = installationSchema.parse(JSON.parse(body));
      process.stdout.write(`Installed ${installed.installationId}.\n`);
    }
  }
  // Not a failure, but the new version is not running: scripts must notice.
  if (waiting.length > 0)
    throw new Error(`${waiting.join(", ")}: ${needsConsentMessage}`);
  ui.outro(`Open ${url}/ to use ${directories.length === 1 ? "it" : "them"}.`);
}
