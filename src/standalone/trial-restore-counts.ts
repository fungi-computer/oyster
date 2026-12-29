import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as z from "zod";
import { reportCatchFailure } from "@fungi.computer/agar/host-contract";
import {
  trialPathExists as exists,
  trialStateDirectory,
} from "./try-custody.js";

// What a restore brought back, as numbers a person can check. Nothing here
// reads a name, a key or who was granted anything, and nothing is written.

export type RestoredCounts = Readonly<{
  releases: number;
  /** Files in the Computer's folder. */
  files: number;
  permissions: number;
}>;

const releaseRowsSchema = z.array(z.object({ release_id: z.string() }));
const tablesSchema = z.array(z.object({ name: z.string() }));
const recordsSchema = z.array(z.object({ record: z.string() }));
const installationSchema = z.object({
  status: z.string(),
  release: z.object({ releaseId: z.string() }),
  authority: z.object({ approvedGrants: z.array(z.unknown()) }),
});

/** The releases and approved permissions in one of the Oyster's SQLite files. */
function readDatabase(path: string) {
  using database = new DatabaseSync(path, { readOnly: true });
  const tables = new Set(
    tablesSchema
      .parse(
        database
          .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
          .all(),
      )
      .map(({ name }) => name),
  );
  const releases: string[] = [];
  let permissions = 0;
  // An App's own database may reuse a table name, so each is known by a pair.
  if (tables.has("oyster_releases") && tables.has("oyster_owner"))
    for (const row of releaseRowsSchema.parse(
      database.prepare("SELECT release_id FROM oyster_releases").all(),
    ))
      releases.push(row.release_id);
  if (tables.has("installations") && tables.has("installation_store"))
    for (const { record } of recordsSchema.parse(
      database.prepare("SELECT record FROM installations").all(),
    )) {
      const installation = installationSchema.parse(JSON.parse(record));
      if (installation.status === "deleted") continue;
      releases.push(installation.release.releaseId);
      permissions += installation.authority.approvedGrants.length;
    }
  return { releases, permissions };
}

/** A release is often both kept and installed, so releases count once each. */
async function countSaved(directory: string) {
  const releases = new Set<string>();
  let permissions = 0;
  const state = trialStateDirectory(directory);
  if (await exists(state))
    for (const name of await readdir(state, { recursive: true })) {
      if (!name.endsWith(".sqlite")) continue;
      const found = readDatabase(join(state, name));
      for (const release of found.releases) releases.add(release);
      permissions += found.permissions;
    }
  return { releases: releases.size, permissions };
}

async function countFiles(folder: string): Promise<number> {
  if (!(await exists(folder))) return 0;
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return entries.filter((entry) => entry.isFile()).length;
}

/** `undefined` when they could not be read. */
export async function countRestored(
  directory: string,
): Promise<RestoredCounts | undefined> {
  // The restore is already in place: a count that fails must not undo it.
  try {
    return {
      ...(await countSaved(directory)),
      files: await countFiles(join(directory, "computer")),
    };
  } catch (cause) {
    reportCatchFailure("trial.restore.count", cause);
    return undefined;
  }
}
