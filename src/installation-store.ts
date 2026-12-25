import * as z from "zod";
import type { Release } from "@fungi.computer/puffball";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { type AnsweredUpdate } from "@fungi.computer/nacre/app-permissions";
import { createHeldUpdates } from "./apps/held-updates.js";
import {
  installationSchema,
  type Installation,
} from "@fungi.computer/nacre/app-permissions";
import type { InstallationCommit } from "./host.js";
import { migrateInstallationRows } from "./installation-migration.js";
import type { TenantId } from "./tenant.js";

const recordRow = z.object({ record: z.string() });
const encode = (value: Installation) =>
  JSON.stringify(installationSchema.parse(value));
// Version 0 names an absent record.
const versionOf = (record: Installation | null) =>
  record?.authority.authorityVersion ?? 0;

/**
 * The installation rows and their one fenced write. Opening it brings stored
 * rows to the current contract. Every change of an App's version or access is
 * committed here, with what it settles, in one transaction.
 */
export function createInstallationStore(
  ports: Readonly<{
    owner: WatchdogSqliteOwner;
    /** The store incarnation a write must have been decided against. */
    generation: () => string;
    hasBackend: (release: Release) => Promise<boolean>;
    /** End the previous version's live authority before another one commits. */
    revoke: (
      previous: Installation &
        Readonly<{ instanceId: NonNullable<Installation["instanceId"]> }>,
      tenantId: TenantId,
    ) => Promise<void>;
    /** Remove a deleted installation's own data, inside the same transaction. */
    purge: (installationId: string) => void;
  }>,
) {
  const { owner, generation } = ports;
  const { sql } = owner;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS installations (installation_id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT",
  );
  migrateInstallationRows(owner);
  const heldUpdates = createHeldUpdates(sql);
  const decode = (row: unknown): Installation =>
    installationSchema.parse(JSON.parse(recordRow.parse(row).record));
  const get = (installationId: string): Installation | null => {
    const row = sql
      .exec(
        "SELECT record FROM installations WHERE installation_id=?",
        installationId,
      )
      .toArray()[0];
    return row === undefined ? null : decode(row);
  };
  return {
    get,
    list: (): Installation[] =>
      sql
        .exec("SELECT record FROM installations ORDER BY installation_id")
        .toArray()
        .map(decode),
    /**
     * Commit `next` over the exact version it was decided against. `answered`
     * is the held update a person accepted: if a newer one replaced it, or
     * someone declined it meanwhile, nothing is written.
     */
    async compareAndPut(
      next: Installation,
      expectedAuthorityVersion: number,
      expectedGeneration: string,
      tenantId: TenantId,
      answered: AnsweredUpdate | null = null,
      deadlineAt?: number,
    ): Promise<InstallationCommit> {
      const stale = { ok: false, code: "stale_authority" } as const;
      const { installationId } = next;
      const current = () => {
        const record = get(installationId);
        return (deadlineAt === undefined || Date.now() < deadlineAt) &&
          generation() === expectedGeneration &&
          versionOf(record) === expectedAuthorityVersion &&
          (answered === null ||
            (record !== null &&
              heldUpdates.isCurrent(
                installationId,
                record.release.releaseId,
                answered,
                true,
              )))
          ? { record }
          : null;
      };
      const before = current();
      if (before === null) return stale;
      const previous = before.record;
      const record = encode(next);
      const previousRecord = previous === null ? null : encode(previous);
      if (
        previous !== null &&
        previous.instanceId !== null &&
        (previous.instanceId !== next.instanceId ||
          previous.authority.authorityVersion !==
            next.authority.authorityVersion ||
          previous.status !== next.status ||
          previous.release.artifact.artifactDigest !==
            next.release.artifact.artifactDigest) &&
        (await ports.hasBackend(previous.release))
      ) {
        if (current() === null) return stale;
        await ports.revoke(
          { ...previous, instanceId: previous.instanceId },
          tenantId,
        );
      }
      return owner.transactionSync((): InstallationCommit => {
        const latest = current();
        if (
          latest === null ||
          (latest.record === null ? null : encode(latest.record)) !==
            previousRecord
        )
          return stale;
        sql.exec(
          "INSERT INTO installations(installation_id, record) VALUES(?,?) ON CONFLICT(installation_id) DO UPDATE SET record=excluded.record",
          installationId,
          record,
        );
        if (next.status === "deleted") {
          heldUpdates.forget(installationId);
          ports.purge(installationId);
        } else if (
          answered === null &&
          previous?.release.releaseId !== next.release.releaseId
        )
          heldUpdates.choose(installationId, next.release.releaseId);
        return { ok: true };
      });
    },
  };
}
