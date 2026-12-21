import * as z from "zod";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { sha256DigestSchema } from "@fungi.computer/puffball/effect";
import { ownerCodec, type DeclaredOperations } from "./installation.js";

/**
 * Updates that wait for a person. A Release that asks for more than the running
 * one is kept here, beside the installation row and never in it: the running
 * Release, its approvals and its Instance are untouched until someone accepts.
 * Both hosts' stores use these tables and these transitions; `target` is the
 * host's own description of what accepting selects.
 *
 * `running_release_id` is the Release the update was offered to replace. A host
 * version without these tables can move the App without touching them, so an
 * update offered against another running Release is no longer an offer.
 *
 * A decline is a fact about a Release, not about the row that asked: it outlives
 * whatever else was offered since.
 */
export const heldUpdatesSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS app_held_updates (
    installation_id TEXT PRIMARY KEY,
    release_id TEXT NOT NULL,
    target TEXT NOT NULL,
    running_release_id TEXT NOT NULL,
    offered_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS app_declined_updates (
    installation_id TEXT NOT NULL,
    release_id TEXT NOT NULL,
    PRIMARY KEY (installation_id, release_id)
  ) STRICT`,
] as const;

/** Declines remembered for one installation; the oldest leave first. */
const declinedUpdateLimit = 64;

const heldUpdateRow = z.strictObject({
  release_id: z.string().min(1),
  target: z.string(),
  running_release_id: z.string(),
});

/** One update kept back for a decision. */
export type HeldUpdate = Readonly<{
  releaseId: string;
  target: string;
  /** Waiting for an answer, or declined and still available. */
  state: "waiting" | "declined";
}>;

/** The held update an answer was given to, as the person saw it. */
export type AnsweredUpdate = Pick<HeldUpdate, "releaseId" | "state">;

/** Callers run each write inside their own store transaction. */
export function createHeldUpdates(sql: WatchdogSqliteOwner["sql"]) {
  const stateOf = (
    installationId: string,
    releaseId: string,
  ): HeldUpdate["state"] =>
    sql
      .exec(
        "SELECT 1 AS declined FROM app_declined_updates WHERE installation_id=? AND release_id=?",
        installationId,
        releaseId,
      )
      .toArray().length === 0
      ? "waiting"
      : "declined";
  const read = (
    installationId: string,
    runningReleaseId: string,
    includeSelected = false,
  ): HeldUpdate | null => {
    const row = sql
      .exec(
        "SELECT release_id,target,running_release_id FROM app_held_updates WHERE installation_id=?",
        installationId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    const held = heldUpdateRow.parse(row);
    return (held.running_release_id !== runningReleaseId ||
      held.release_id === runningReleaseId) &&
      !(includeSelected && held.release_id === runningReleaseId)
      ? null
      : {
          releaseId: held.release_id,
          target: held.target,
          state: stateOf(installationId, held.release_id),
        };
  };
  const clear = (installationId: string): void => {
    sql.exec(
      "DELETE FROM app_held_updates WHERE installation_id=?",
      installationId,
    );
  };
  /** Whether exactly the update a person answered is still the one kept. */
  const isCurrent = (
    installationId: string,
    runningReleaseId: string,
    answered: AnsweredUpdate,
    includeSelected = false,
  ): boolean => {
    const held = read(installationId, runningReleaseId, includeSelected);
    return (
      held?.releaseId === answered.releaseId && held.state === answered.state
    );
  };
  return {
    /** The update this installation keeps back from its running Release, if any. */
    read,
    isCurrent,
    /**
     * Keep one update per installation. A different Release replaces the one
     * waiting. A Release the person declined never asks again, and never takes
     * the place of another that still waits for them.
     */
    offer(
      installationId: string,
      runningReleaseId: string,
      update: Pick<HeldUpdate, "releaseId" | "target">,
      offeredAt: number,
    ): HeldUpdate {
      const offered = {
        ...update,
        state: stateOf(installationId, update.releaseId),
      };
      if (
        offered.state === "declined" &&
        read(installationId, runningReleaseId)?.state === "waiting"
      )
        return offered;
      sql.exec(
        `INSERT INTO app_held_updates(installation_id,release_id,target,running_release_id,offered_at)
          VALUES(?,?,?,?,?)
          ON CONFLICT(installation_id) DO UPDATE SET release_id=excluded.release_id,
            target=excluded.target,running_release_id=excluded.running_release_id,
            offered_at=excluded.offered_at`,
        installationId,
        update.releaseId,
        update.target,
        runningReleaseId,
        offeredAt,
      );
      return offered;
    },
    /** Keep the running version; false when the update is not as it was read. */
    decline(
      installationId: string,
      runningReleaseId: string,
      answered: AnsweredUpdate,
    ): boolean {
      if (!isCurrent(installationId, runningReleaseId, answered)) return false;
      sql.exec(
        "INSERT OR IGNORE INTO app_declined_updates(installation_id,release_id) VALUES(?,?)",
        installationId,
        answered.releaseId,
      );
      sql.exec(
        `DELETE FROM app_declined_updates WHERE installation_id=? AND rowid NOT IN (
          SELECT rowid FROM app_declined_updates WHERE installation_id=?
          ORDER BY rowid DESC LIMIT ?)`,
        installationId,
        installationId,
        declinedUpdateLimit,
      );
      return true;
    },
    /** Activation completed: remove only the offer that actually succeeded. */
    complete(installationId: string, releaseId: string): void {
      sql.exec(
        "DELETE FROM app_held_updates WHERE installation_id=? AND release_id=?",
        installationId,
        releaseId,
      );
      sql.exec(
        "DELETE FROM app_declined_updates WHERE installation_id=? AND release_id=?",
        installationId,
        releaseId,
      );
    },
    /** A person chose this version, so nothing waits and it is not declined. */
    choose(installationId: string, releaseId: string): void {
      clear(installationId);
      sql.exec(
        "DELETE FROM app_declined_updates WHERE installation_id=? AND release_id=?",
        installationId,
        releaseId,
      );
    },
    /**
     * The host itself moved the running version; what waited over the previous
     * one still waits. A row bound to any other version stays void.
     */
    follow(
      installationId: string,
      previousReleaseId: string,
      runningReleaseId: string,
    ): void {
      sql.exec(
        "UPDATE app_held_updates SET running_release_id=? WHERE installation_id=? AND running_release_id=?",
        runningReleaseId,
        installationId,
        previousReleaseId,
      );
    },
    /** The installation is gone, and every question about it. */
    forget(installationId: string): void {
      clear(installationId);
      sql.exec(
        "DELETE FROM app_declined_updates WHERE installation_id=?",
        installationId,
      );
    },
  };
}

/** A person's answer to the one held update they were shown. */
export type UpdateDecision = AnsweredUpdate &
  Readonly<{
    decision: "accept" | "decline";
    /** What the new version can do. */
    declaredOperationsDigest: DeclaredOperations["digest"];
    /** Exactly what the card listed, so nothing else can be accepted. */
    asksDigest: DeclaredOperations["digest"];
  }>;
/** Wire form of {@link UpdateDecision}. @internal */
export const updateDecisionSchema = z.strictObject({
  decision: z.enum(["accept", "decline"]),
  releaseId: z.string().min(1),
  state: z.enum(["waiting", "declined"]),
  declaredOperationsDigest: ownerCodec(sha256DigestSchema),
  asksDigest: ownerCodec(sha256DigestSchema),
}) satisfies z.ZodType<UpdateDecision>;

/**
 * Text an App wrote, on one line and without characters that hide or reorder
 * it, so what is shown is what is there.
 */
export function plainAppText(text: string): string {
  return text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
}

const appNameLimit = 60;
/**
 * An App's own name inside a sentence of ours: always in quotes it cannot
 * close, on one line and bounded, so it never reads as the host speaking.
 */
export function quotedAppName(name: string): string {
  const plain = Array.from(plainAppText(name.replaceAll(/["“”„‟«»]/gu, "'")));
  return plain.length > appNameLimit
    ? `“${plain.slice(0, appNameLimit - 1).join("")}…”`
    : `“${plain.join("")}”`;
}
