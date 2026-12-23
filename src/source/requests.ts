import * as Schema from "effect/Schema";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { appIdSchema, releaseSchema } from "@fungi.computer/puffball/effect";
import { type AppId, type Release, parseAppId } from "@fungi.computer/puffball";
import {
  appSourceForkResultSchema,
  type AppSourceForkResult,
  type AppSourceForkRefusal,
} from "@fungi.computer/puffball/publisher";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { AppSourceForkError, refuseAppSourceFork } from "./fork.js";

/** A home owns its reservations; one request cannot address another home's row. */
export const appSourceForkSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS app_source_fork_requests (home_key TEXT NOT NULL, request_id TEXT NOT NULL, input TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(home_key,request_id))`,
] as const;
const ids = defineIdFamily({
  family: "app-source-fork",
  version: 1,
  kinds: { app: { prefix: "app" } },
});
const identity = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);
const requestSchema = Schema.Struct({
  actorUserId: identity,
  requestId: identity,
  platformAppId: appIdSchema,
});
const repositorySchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
);
/** A reservation pins the installed Release it forks. One reserved before
 * Releases were pinned (Hub's earlier fork table) has none; its retry pins the
 * Team's installed selection and keeps the reserved App id. */
const pendingSchema = Schema.Struct({
  state: Schema.Literal("pending"),
  appId: appIdSchema,
  repository: repositorySchema,
  release: Schema.optionalKey(releaseSchema),
});
/** A finished fork is only its App and repository; nothing reads its Release. */
const completeSchema = Schema.Struct({
  state: Schema.Literal("complete"),
  appId: appIdSchema,
  repository: repositorySchema,
});
const recordSchema = Schema.Union([pendingSchema, completeSchema]);
const recordCodec = Schema.fromJsonString(recordSchema);
const inputCodec = Schema.fromJsonString(requestSchema);
const closed = { onExcessProperty: "error" } as const;
/** Only a completed, server-recorded fork in this home can inherit its source's installation. */
export function readAppSourceForkParent(
  sql: WatchdogSqliteOwner["sql"],
  teamId: string,
  appId: AppId,
): AppId | null {
  const row = sql
    .exec(
      "SELECT input,receipt FROM app_source_fork_requests WHERE home_key=? AND json_extract(receipt,'$.state')='complete' AND json_extract(receipt,'$.appId')=? ORDER BY rowid DESC LIMIT 1",
      teamId,
      appId,
    )
    .toArray()[0];
  if (row === undefined) return null;
  Schema.decodeUnknownSync(recordCodec, closed)(row.receipt);
  return Schema.decodeUnknownSync(inputCodec, closed)(row.input).platformAppId;
}

export type AppSourceForkRequest = Schema.Schema.Type<typeof requestSchema>;
/** The host supplies its installed selection, never an App-supplied Release. */
export type InstalledForkSource =
  | { kind: "installed"; release: Release }
  | { kind: "unpublished" }
  | { kind: "absent" };

/** Own request identity, source selection, reservation/recovery and completion for both hosts.
 * External authorization, publisher and storage are ports; neither host implements a second fork workflow. */
export function createAppSourceForkRequests(options: {
  teamId: string;
  sql: WatchdogSqliteOwner["sql"];
  commit<T>(body: () => T): Promise<T>;
  authorize(actorUserId: string): Promise<AppSourceForkRefusal | null>;
  installedSource(
    actorUserId: string,
    appId: AppId,
  ): Promise<InstalledForkSource>;
  repository(appId: AppId): string;
  forkAndRegister(input: {
    teamId: string;
    platformAppId: AppId;
    appId: AppId;
    repository: string;
    release: Release;
    /** A reservation from Hub's earlier fork table, before Releases were pinned. */
    reservedBeforeProvenance: boolean;
  }): Promise<AppSourceForkResult>;
  recordFailure(failure: AppSourceForkError): void;
}) {
  const read = (requestId: string, material: string) => {
    const row = options.sql
      .exec(
        "SELECT input,receipt FROM app_source_fork_requests WHERE home_key=? AND request_id=?",
        options.teamId,
        requestId,
      )
      .toArray()[0];
    if (row === undefined) return null;
    if (row.input !== material) return "conflict" as const;
    return Schema.decodeUnknownSync(recordCodec, closed)(row.receipt);
  };
  const receipt = (
    record: Schema.Schema.Type<typeof recordSchema>,
  ): Schema.Schema.Type<typeof appSourceForkResultSchema> => ({
    kind: "forked",
    appId: record.appId,
    repository: record.repository,
  });
  const fork = async (
    raw: AppSourceForkRequest,
  ): Promise<Schema.Schema.Type<typeof appSourceForkResultSchema>> => {
    const parsed = Schema.decodeUnknownResult(requestSchema, closed)(raw);
    if (parsed._tag === "Failure")
      return refuseAppSourceFork("invalid_request");
    const input = parsed.success;
    let stage:
      | "provider_unavailable"
      | "source_metadata_unavailable"
      | "release_unavailable" = "source_metadata_unavailable";
    try {
      let denied = await options.authorize(input.actorUserId);
      if (denied !== null) return refuseAppSourceFork(denied);
      const material = Schema.encodeSync(inputCodec)(input);
      let pending = read(input.requestId, material);
      if (pending === "conflict") return refuseAppSourceFork("fork_conflict");
      if (pending?.state === "complete") return receipt(pending);
      stage = "release_unavailable";
      const source = await options.installedSource(
        input.actorUserId,
        input.platformAppId,
      );
      if (source.kind === "absent") return refuseAppSourceFork("not_installed");
      if (source.kind === "unpublished")
        return refuseAppSourceFork("release_unavailable");
      if (source.release.appId !== input.platformAppId)
        return refuseAppSourceFork("release_unavailable");
      if (pending === null) {
        stage = "source_metadata_unavailable";
        const appId = parseAppId(ids.app.generate());
        const reserved = {
          state: "pending" as const,
          appId,
          repository: options.repository(appId),
          release: source.release,
        };
        denied = await options.authorize(input.actorUserId);
        if (denied !== null) return refuseAppSourceFork(denied);
        pending = await options.commit(() => {
          const raced = read(input.requestId, material);
          if (raced !== null) return raced;
          options.sql.exec(
            "INSERT INTO app_source_fork_requests(home_key,request_id,input,receipt) VALUES(?,?,?,?)",
            options.teamId,
            input.requestId,
            material,
            Schema.encodeSync(recordCodec)(reserved),
          );
          return reserved;
        });
        if (pending === "conflict") return refuseAppSourceFork("fork_conflict");
        if (pending.state === "complete") return receipt(pending);
      }
      denied = await options.authorize(input.actorUserId);
      if (denied !== null) return refuseAppSourceFork(denied);
      const release = pending.release ?? source.release;
      if (source.release.releaseId !== release.releaseId)
        return refuseAppSourceFork("release_unavailable");
      stage = "provider_unavailable";
      const result = Schema.decodeUnknownSync(
        appSourceForkResultSchema,
        closed,
      )(
        await options.forkAndRegister({
          teamId: options.teamId,
          platformAppId: input.platformAppId,
          appId: pending.appId,
          repository: pending.repository,
          release,
          reservedBeforeProvenance: pending.release === undefined,
        }),
      );
      if (result.kind !== "forked") return result;
      if (
        result.appId !== pending.appId ||
        result.repository !== pending.repository
      )
        return refuseAppSourceFork("fork_conflict");
      stage = "source_metadata_unavailable";
      denied = await options.authorize(input.actorUserId);
      if (denied !== null) return refuseAppSourceFork(denied);
      const reserved = pending;
      return await options.commit(() => {
        const current = read(input.requestId, material);
        if (
          current === null ||
          current === "conflict" ||
          current.appId !== reserved.appId
        )
          return refuseAppSourceFork("fork_conflict");
        const complete = {
          state: "complete" as const,
          appId: current.appId,
          repository: current.repository,
        };
        options.sql.exec(
          "UPDATE app_source_fork_requests SET receipt=? WHERE home_key=? AND request_id=? AND input=?",
          Schema.encodeSync(recordCodec)(complete),
          options.teamId,
          input.requestId,
          material,
        );
        return receipt(complete);
      });
    } catch (cause) {
      const failure = new AppSourceForkError(stage, { cause });
      options.recordFailure(failure);
      return refuseAppSourceFork(failure.code);
    }
  };
  const completed = () =>
    options.sql
      .exec(
        "SELECT input,receipt FROM app_source_fork_requests WHERE home_key=? AND json_extract(receipt,'$.state')='complete' ORDER BY rowid DESC",
        options.teamId,
      )
      .toArray()
      .map((row) => ({
        input: Schema.decodeUnknownSync(inputCodec, closed)(row.input),
        record: Schema.decodeUnknownSync(recordCodec, closed)(row.receipt),
      }));
  return {
    fork,
    async list(actorUserId: string) {
      const denied = await options.authorize(actorUserId);
      if (denied !== null) throw new AppSourceForkError(denied);
      return completed()
        .slice(0, 100)
        .map(({ input, record }) => ({
          appId: record.appId,
          repository: record.repository,
          platformAppId: input.platformAppId,
        }));
    },
    forkedRepository: (appId: string): string | null =>
      completed().find(({ record }) => record.appId === appId)?.record
        .repository ?? null,
    repositories: (): string[] =>
      completed().map(({ record }) => record.repository),
    /** Operator erasure inventory includes reserved copies, without their Release or actor. */
    inventory: () =>
      options.sql
        .exec(
          "SELECT input,receipt FROM app_source_fork_requests WHERE home_key=? ORDER BY rowid",
          options.teamId,
        )
        .toArray()
        .map((row) => {
          Schema.decodeUnknownSync(inputCodec, closed)(row.input);
          const record = Schema.decodeUnknownSync(
            recordCodec,
            closed,
          )(row.receipt);
          return { appId: record.appId, repository: record.repository };
        }),
  };
}
