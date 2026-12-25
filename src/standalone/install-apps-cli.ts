#!/usr/bin/env node
import { handoffTrialPackage } from "./trial-package.js";
import { reportTryFailure, TryError } from "./try-error.js";
// `oyster try` starts a local Oyster; `oyster install-apps`: seed, build on the Oyster's own Computer, and install
// the eight starter Apps (Tourtois, Bonsai, Shed, Inkcap, Trellis, Prints,
// Grove and Terrarium). Each comes from its own public repository by default,
// or from a Botanical checkout with `--from <directory>`.
//
//   OYSTER_URL=https://… OYSTER_OWNER_KEY=… oyster install-apps
//     [--repositories <base URL>] [--ref <branch or tag>]
//     [--from <checkout directory>] [--concurrency 1-3] [--timings <file>] [--only <app>[,<app>]]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { Cli } from "@fungi.computer/lantern";
import { installPreviewNotes, installQuestion } from "../install-preview.js";
import {
  installReleaseCommand,
  installReleaseUsage,
} from "../install-release-cli.js";
import {
  defaultStarterBuildConcurrency,
  installStandaloneAppSet,
  type InstalledStarterApp,
  type StarterAppSource,
} from "./app-set.js";

/** The starter Apps' public source repositories. */
const defaultRepositories = "https://github.com/fungi-computer";

const usage =
  "Usage: oyster install-apps [--repositories <base URL>] [--ref <ref>] [--from <checkout>] [--concurrency 1-3] [--timings <file>] [--only <app>[,<app>]] [--yes]";

const urlSource =
  "OYSTER_URL is the address of your deployed Oyster Worker, such as https://oyster.<your-subdomain>.workers.dev. You set it when you deploy. For a local trial, run `oyster try`; it sets up its Computer and starter Apps.";
const keySource =
  "OYSTER_OWNER_KEY is the owner key you chose for that Oyster: export OYSTER_OWNER_KEY=$(openssl rand -hex 24), then store it with `wrangler secret put OYSTER_OWNER_KEY`.";

const helpText = `${usage}

Builds the eight starter Apps on your Oyster's own Computer, shows what they
built, what failed and the permissions they ask for, asks you to confirm once,
then installs them.
Starter builds need a deployed Oyster host; this command does not create one.
Deploy first (see the Oyster README), then set:

  ${urlSource}
  ${keySource}

Options:
  --repositories <base URL>  fetch each App from <base URL> instead of the public repositories
  --ref <ref>                branch or tag to build (default main)
  --from <checkout>          install from a Botanical checkout directory
  --concurrency 1-3          Apps to build at once
  --only <app>[,<app>]       install only these Apps, such as --only prints
  -y, --yes                  confirm the permissions without asking (required without a terminal)
  --timings <file>           write the build timings as JSON
  -h, --help                 show this help
`;

/**
 * The commit a checkout installs from. A checkout with uncommitted edits is
 * the owner's own, so it is recorded as a commit holding those edits (the
 * tracked files as they are on disk, plus anything staged), never as the
 * release tag's commit it started from.
 *
 * The edits are captured through a private copy of the index. The command
 * `git stash create` rewrites the checkout's own index, and when another git
 * process (an editor, a file watcher, a second command) holds `index.lock` it
 * exits 1 with no message, which would fail the install for a reason the
 * owner cannot see.
 */
export function checkoutRevision(directory: string): string {
  const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
    execFileSync("git", args, {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, ...env },
    }).trim();
  const head = git({}, "rev-parse", "HEAD");
  const scratch = mkdtempSync(join(tmpdir(), "oyster-checkout-index-"));
  try {
    const index = join(scratch, "index");
    const realIndex = resolve(
      directory,
      git({}, "rev-parse", "--git-path", "index"),
    );
    if (existsSync(realIndex)) copyFileSync(realIndex, index);
    const env = { GIT_INDEX_FILE: index };
    if (!existsSync(index)) git(env, "read-tree", "HEAD");
    git(env, "add", "--all");
    const tree = git(env, "write-tree");
    if (tree === git({}, "rev-parse", "HEAD^{tree}")) return head;
    return git(
      env,
      "commit-tree",
      tree,
      "-p",
      head,
      "-m",
      "On HEAD: install-apps checkout",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function missingVariableMessage(
  url: string | undefined,
  key: string | undefined,
): string {
  const lines = [];
  if (!url) lines.push(`OYSTER_URL is not set. ${urlSource}`);
  if (!key) lines.push(`OYSTER_OWNER_KEY is not set. ${keySource}`);
  lines.push("Run oyster install-apps --help for details.");
  return lines.join("\n");
}

function seconds(milliseconds: number) {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

function timingTable(results: readonly InstalledStarterApp[]): string[] {
  const rows = results.map(({ installationId, timings }) => [
    installationId,
    seconds(timings.fetch),
    seconds(timings.publish),
    seconds(timings.queue),
    seconds(timings.build),
    timings.computer === null ? "-" : seconds(timings.computer.clone),
    timings.computer === null ? "-" : seconds(timings.computer.install),
    timings.computer === null ? "-" : seconds(timings.computer.build),
    timings.computer === null ? "-" : seconds(timings.computer.upload),
    seconds(timings.install),
  ]);
  const header = [
    "App",
    "fetch",
    "seed",
    "queue",
    "build",
    "clone",
    "deps",
    "compile",
    "upload",
    "install",
  ];
  const table = [header, ...rows];
  const widths = header.map((_, column) =>
    Math.max(...table.map((row) => row[column]?.length ?? 0)),
  );
  return table.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

export async function installApps(
  args: readonly string[],
  install: typeof installStandaloneAppSet = installStandaloneAppSet,
  ui: Cli = new Cli({ brand: "fungi" }),
) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      repositories: { type: "string" },
      ref: { type: "string" },
      from: { type: "string" },
      concurrency: { type: "string" },
      timings: { type: "string" },
      only: { type: "string" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (values.help === true) {
    process.stdout.write(helpText);
    return;
  }
  ui.welcome("Oyster: install the starter Apps");
  const url = process.env.OYSTER_URL;
  const key = process.env.OYSTER_OWNER_KEY;
  if (!url || !key) throw new Error(missingVariableMessage(url, key));
  if (values.from !== undefined && values.repositories !== undefined)
    throw new Error("Choose either --from or --repositories");
  const concurrency =
    values.concurrency === undefined
      ? defaultStarterBuildConcurrency()
      : Number(values.concurrency);
  const only =
    values.only === undefined
      ? undefined
      : values.only.split(",").map((name) => name.trim());
  const scratch = await mkdtemp(join(tmpdir(), "oyster-install-apps-"));
  try {
    let source: StarterAppSource;
    if (values.from === undefined)
      source = {
        kind: "repositories",
        base: (values.repositories ?? defaultRepositories).replace(/\/+$/u, ""),
        ref: values.ref ?? "main",
        scratch,
      };
    else {
      const directory = resolve(values.from);
      source = {
        kind: "checkout",
        directory,
        revision: `git:${checkoutRevision(directory)}`,
      };
    }
    const started = performance.now();
    const { installed, failed, declined } = await install({
      source,
      url,
      key,
      concurrency,
      only,
      // Once, after every build settles: what built, what failed and why, and
      // the permissions of what built. Nothing installs before the answer.
      confirm: async ({ previews, failed }) => {
        ui.note(
          "Built",
          previews.map(({ installationId }) => installationId),
        );
        if (failed.length > 0)
          ui.note(
            "Failed; these will not be installed",
            failed.map(
              ({ installationId, reason }) => `${installationId}: ${reason}`,
            ),
          );
        for (const note of installPreviewNotes(previews))
          ui.note(note.title, [...note.lines]);
        if (values.yes === true) return true;
        const answer = await ui.confirm({
          message: installQuestion(
            previews,
            failed.length > 0 ? ` (${String(failed.length)} failed)` : "",
          ),
        });
        return answer === true;
      },
      // Builds run side by side, so each report is its own line, not a spinner.
      report: (message) => {
        ui.step(message);
      },
    });
    const elapsed = performance.now() - started;
    if (declined)
      throw new Error(
        "Install cancelled; nothing was installed. Run with --yes to confirm without asking.",
      );
    if (installed.length > 0) ui.note("Build timings", timingTable(installed));
    ui.note("Apps", [
      ...installed.map((app) => `${app.installationId}  installed`),
      ...failed.map((app) => `${app.installationId}  failed: ${app.reason}`),
    ]);
    const summary = `Installed ${String(installed.length)} Apps; failed ${String(failed.length)} in ${seconds(elapsed)}.`;
    if (failed.length > 0)
      ui.warn(
        summary,
        `Fix the failed Apps above and run oyster install-apps again.`,
      );
    else ui.outro(`${summary} Open ${url}/ to use the installed Apps.`);
    if (values.timings !== undefined)
      await writeFile(
        values.timings,
        JSON.stringify(
          {
            concurrency,
            elapsedMs: elapsed,
            apps: installed.map(({ installationId, jobId, timings }) => ({
              installationId,
              jobId,
              timings,
            })),
            failed,
          },
          null,
          2,
        ) + "\n",
      );
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function combinedUsage(): Promise<string> {
  const { tryUsage } = await import("./try-cli.js");
  const { resetUsage } = await import("./trial-reset.js");
  const { backupUsage, restoreUsage } = await import("./trial-backup-cli.js");
  const { stopComputersUsage } = await import("./stop-computers-cli.js");
  return [
    tryUsage,
    resetUsage,
    backupUsage,
    restoreUsage,
    usage,
    installReleaseUsage,
    stopComputersUsage,
    "",
  ].join("\n");
}

export async function runInstallAppsCli(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const [command, ...rest] = args;
  if (command === "--help" || command === "-h") {
    process.stdout.write(await combinedUsage());
  } else if (
    command !== "try" &&
    command !== "reset" &&
    command !== "backup" &&
    command !== "restore" &&
    command !== "stop-computers" &&
    command !== "install-apps" &&
    command !== "install"
  ) {
    process.stderr.write(
      `Start with: npx @fungi.computer/oyster try\n\n${await combinedUsage()}`,
    );
    process.exitCode = 2;
  } else if (command === "reset") {
    const { resetLocalOyster } = await import("./trial-reset.js");
    const ui = new Cli({ brand: "fungi" });
    await resetLocalOyster(rest, ui).catch((cause: unknown) => {
      reportTryFailure(cause, ui);
      process.exitCode = 1;
    });
  } else if (command === "backup" || command === "restore") {
    const { backupLocalOyster, restoreLocalOyster } =
      await import("./trial-backup-cli.js");
    const ui = new Cli({ brand: "fungi" });
    await (
      command === "backup"
        ? backupLocalOyster(rest, ui)
        : restoreLocalOyster(rest, ui)
    ).catch((cause: unknown) => {
      reportTryFailure(cause, ui);
      process.exitCode = 1;
    });
  } else if (command === "try") {
    const { createTryCli, tryOyster } = await import("./try-cli.js");
    const ui = createTryCli(rest);
    await (async () => {
      // The local Computer and the App builder need POSIX process groups.
      if (process.platform === "win32")
        throw new TryError(
          "unsupported_platform",
          "oyster try does not support Windows yet; run it inside WSL2 (Windows Subsystem for Linux).",
        );
      const selected = await handoffTrialPackage(rest, {
        packageDirectory: join(import.meta.dirname, "../.."),
      });
      if (selected.kind === "handed-off") process.exitCode = selected.exitCode;
      else await tryOyster(rest, undefined, ui);
    })().catch((cause: unknown) => {
      reportTryFailure(cause, ui);
      process.exitCode = 1;
    });
  } else
    await (
      command === "install"
        ? installReleaseCommand(rest)
        : command === "stop-computers"
          ? import("./stop-computers-cli.js").then(({ stopComputers }) =>
              stopComputers(rest),
            )
          : installApps(rest)
    ).catch((cause: unknown) => {
      new Cli({ brand: "fungi", output: process.stderr }).problem(
        cause instanceof Error ? cause.message : String(cause),
        `Run \`oyster ${command} --help\` for the options.`,
      );
      process.exitCode = 1;
    });
}
