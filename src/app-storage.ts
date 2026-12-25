/**
 * `env.APP_STORAGE`: the App's own key/value store, as its backend receives
 * it. One contract for every Oyster host (standalone and the Fungi Hub).
 *
 * - **Same handle everywhere.** Method handlers and lifecycle handlers (such
 *   as `onGitPush`) run in the same facet and receive the same `env`. When the
 *   Release declares the `APP_STORAGE` binding, both get this handle with the
 *   same operations.
 * - **Who writes.** In a method call, a member writes their own `member`
 *   layer; an admitted owner may also write the `team` layer, as from the UI.
 *   A lifecycle handler has no
 *   member, so it writes the installation's shared `team` layer; a `member`
 *   write from a lifecycle handler is rejected with `owner_required`.
 * - **Visible to watchers.** Every accepted write or reset is committed by the
 *   host's storage owner, bumps the key's revision and is published to
 *   `appStorage.watch` subscribers, exactly like a write from the App's UI.
 *   A push that writes a key therefore refreshes every open UI watching it.
 * - **Same limits.** Declared keys, scopes, per-key size and `basedOn`
 *   compare-and-set apply unchanged; rejections use Agar's `AppStorageError`
 *   codes. A Team without credit has an allowance per App and per Team; one
 *   with credit has none.
 */
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { createHash } from "node:crypto";
import { advertiseNoThin } from "@fungi.computer/agar/git-wire";
import type { GitRefUpdate } from "@fungi.computer/agar/git";
import { AppGitStorageFullError } from "@fungi.computer/agar/errors";
import * as Schema from "effect/Schema";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import { AppStorageFullError } from "@fungi.computer/agar/errors";
import { appStorageScopes, type AppStorageKey } from "@fungi.computer/puffball";

import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import {
  AppStorageError,
  type AppStorageResult,
  type AppStorageWrite,
  type AppStorageReset,
  type AppStorageClaim,
  type AppStorageClaimed,
  type ResolvedAppStorage,
  type AppStorageEvent,
} from "@fungi.computer/agar/storage";

/** The App storage handle in `env.APP_STORAGE`. */
export type AppStorageBinding = Readonly<{
  /** Read one declared key, resolved across the team and member layers. */
  read(key: string): Promise<AppStorageResult<ResolvedAppStorage>>;
  /** Write one layer of a declared key; `basedOn` is the expected revision. */
  write(
    input: AppStorageWrite,
  ): Promise<AppStorageResult<{ revision: number }>>;
  /** Remove one layer of a declared key. */
  reset(
    input: AppStorageReset,
  ): Promise<AppStorageResult<{ revision: number }>>;
}>;

/** Trusted backend writer: owners may also edit the Team layer; lifecycle has no member. */
export type AppStorageWriter =
  | Readonly<{ kind: "member"; memberId: string; isOwner: boolean }>
  | Readonly<{ kind: "lifecycle"; handler: string }>;

/** Whether `writer` may mutate `scope`; anything else is `owner_required`. */
export function appStorageWritable(
  writer: AppStorageWriter,
  scope: AppStorageWrite["scope"],
): boolean {
  return writer.kind === "member"
    ? scope === "member" || writer.isOwner
    : scope === "team";
}

const unavailable = (cause: unknown) =>
  cause instanceof AppStorageError
    ? cause
    : new AppStorageError("unavailable", { cause });
const revision = Schema.Int.check(Schema.isGreaterThan(0));

/** Trusted live App admission, never supplied by the App or an HTTP body. */
export type AppStorageAdmission = Readonly<{
  address: string;
  appId: string;
  memberId: string;
  membershipVersion: number;
  isOwner: boolean;
  keys: readonly AppStorageKey[];
  /** Recheck local membership, installation and Release inside the transaction. */
  assertCurrent: () => void;
}>;

/** Trusted installation lifecycle admission, with no member identity or private layer. */
export type AppStorageInstallationAdmission = Pick<
  AppStorageAdmission,
  "address" | "appId" | "keys" | "assertCurrent"
>;
type MutationAdmission = AppStorageAdmission | AppStorageInstallationAdmission;
// Team layers and installation rate counters use the existing non-member SQL partition.
const writerIdentity = (admission: MutationAdmission) =>
  "memberId" in admission
    ? {
        memberId: admission.memberId,
        membershipVersion: admission.membershipVersion,
      }
    : { memberId: "", membershipVersion: 0 };

/** SQLite tables, indexes and initial revision state used by the App storage owner. */
export const appStorageSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS hub_app_storage (
    address TEXT NOT NULL, app_id TEXT NOT NULL, key TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('team','member')), member_id TEXT NOT NULL, membership_version INTEGER NOT NULL,
    value TEXT NOT NULL, revision INTEGER NOT NULL, bytes INTEGER NOT NULL,
    write_id TEXT, write_member TEXT,
    PRIMARY KEY(address,app_id,key,scope,member_id,membership_version),
    CHECK((scope='team' AND member_id='' AND membership_version=0) OR (scope='member' AND member_id<>'' AND membership_version>0))) STRICT`,
  `CREATE INDEX IF NOT EXISTS hub_app_storage_member ON hub_app_storage(member_id) WHERE scope='member'`,
  `CREATE TABLE IF NOT EXISTS hub_app_storage_clock (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL) STRICT`,
  `INSERT OR IGNORE INTO hub_app_storage_clock VALUES(1,0)`,
  `CREATE TABLE IF NOT EXISTS hub_app_storage_writes (address TEXT NOT NULL, member_id TEXT NOT NULL, membership_version INTEGER NOT NULL, started_at INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(address,member_id,membership_version)) STRICT`,
] as const;

/**
 * Stores made before writes were named gain the two columns, empty: their rows
 * stay as they are, and nothing can follow them until they are next written.
 */
function addWriteNameColumns(sql: WatchdogSqliteOwner["sql"]) {
  const columns = sql.exec("PRAGMA table_info(hub_app_storage)").toArray();
  for (const column of ["write_id", "write_member"])
    if (!columns.some(({ name }) => name === column))
      sql.exec(`ALTER TABLE hub_app_storage ADD COLUMN ${column} TEXT`);
}

/**
 * Values and their quota charges share one SQLite statement, including
 * deletes issued directly by the membership and installation owners.
 */
function initializeStorageUsage(sql: WatchdogSqliteOwner["sql"]) {
  sql.exec(`CREATE TABLE IF NOT EXISTS hub_app_storage_usage (
    kind TEXT NOT NULL CHECK(kind IN ('team','app')),
    address TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes >= 0),
    PRIMARY KEY(kind,address)
  ) STRICT, WITHOUT ROWID`);

  // A nonnegative Team row marks a complete backfill, even for an empty store.
  // Healthy stores only need a primary key lookup.
  if (
    sql
      .exec(
        "SELECT 1 FROM hub_app_storage_usage WHERE kind='team' AND address='' AND bytes>=0",
      )
      .toArray().length === 0
  ) {
    // Surviving App counters may also be stale. Rebuild both from stored values.
    sql.exec("DELETE FROM hub_app_storage_usage");
    sql.exec(`WITH totals AS (
      SELECT address, SUM(bytes) AS bytes FROM hub_app_storage GROUP BY address
    )
    INSERT INTO hub_app_storage_usage(kind,address,bytes)
      SELECT 'app',address,bytes FROM totals
      UNION ALL SELECT 'team','',COALESCE(SUM(bytes),0) FROM totals`);
  }

  sql.exec(`CREATE TRIGGER IF NOT EXISTS hub_app_storage_usage_insert
    AFTER INSERT ON hub_app_storage BEGIN
      UPDATE hub_app_storage_usage SET bytes=bytes+NEW.bytes WHERE kind='team' AND address='';
      INSERT INTO hub_app_storage_usage(kind,address,bytes) VALUES('app',NEW.address,NEW.bytes)
        ON CONFLICT(kind,address) DO UPDATE SET bytes=bytes+excluded.bytes;
    END`);
  sql.exec(`CREATE TRIGGER IF NOT EXISTS hub_app_storage_usage_update
    AFTER UPDATE OF bytes ON hub_app_storage WHEN OLD.bytes<>NEW.bytes BEGIN
      UPDATE hub_app_storage_usage SET bytes=bytes+NEW.bytes-OLD.bytes WHERE kind='team' AND address='';
      UPDATE hub_app_storage_usage SET bytes=bytes+NEW.bytes-OLD.bytes WHERE kind='app' AND address=NEW.address;
    END`);
  sql.exec(`CREATE TRIGGER IF NOT EXISTS hub_app_storage_usage_delete
    AFTER DELETE ON hub_app_storage BEGIN
      UPDATE hub_app_storage_usage SET bytes=bytes-OLD.bytes WHERE kind='team' AND address='';
      UPDATE hub_app_storage_usage SET bytes=bytes-OLD.bytes WHERE kind='app' AND address=OLD.address;
      DELETE FROM hub_app_storage_usage WHERE kind='app' AND address=OLD.address AND bytes=0;
    END`);
}

/** Called only inside the installation owner's delete transaction. */
export function purgeAppStorageInCommit(
  sql: WatchdogSqliteOwner["sql"],
  address: string,
): void {
  sql.exec("DELETE FROM hub_app_storage WHERE address=?", address);
  sql.exec("DELETE FROM hub_app_storage_writes WHERE address=?", address);
}
/** Called only inside the membership owner's removal transaction. */
export function purgeAppMemberStorageInCommit(
  sql: WatchdogSqliteOwner["sql"],
  memberId: string,
  throughVersion: number,
): void {
  sql.exec(
    "DELETE FROM hub_app_storage WHERE scope='member' AND member_id=? AND membership_version<=?",
    memberId,
    throughVersion,
  );
  sql.exec(
    "DELETE FROM hub_app_storage_writes WHERE member_id=? AND membership_version<=?",
    memberId,
    throughVersion,
  );
}

const storedLayer = Schema.Struct({
  scope: Schema.Literals(appStorageScopes),
  value: Schema.fromJsonString(Schema.Json),
  revision,
  bytes: Schema.Int,
  write_id: Schema.NullOr(Schema.String),
  write_member: Schema.NullOr(Schema.String),
});
const storedKey = Schema.Struct({ key: Schema.String });
const usageSchema = Schema.Struct({ bytes: Schema.Int, app_bytes: Schema.Int });
const clockSchema = Schema.Struct({ revision });
/** Durable App storage policy, shared by KV and the admitted exec facet. */
export const appStorageLimits = {
  appBytes: 1024 * 1024,
  gitBytes: 8 * 1024 * 1024,
  gitInflatedObjectBytes: 8 * 1024 * 1024,
  gitInflatedBytes: 32 * 1024 * 1024,
  gitObjectCount: 65536,
  gitDeltaDepth: 32,
  gitDeltaOperations: 65536,
  postReceiptBytes: 1024 * 1024,
  teamBytes: 16 * 1024 * 1024,
  sqlitePageBytes: 4096,
  sqliteMaxPages: 4294967294,
} as const;

// One unfunded pack decode at a time in this isolate. Repository gates let
// pushes to different repositories run together, and every Team host in an
// isolate shares its memory limit, so each decode keeps its bounded peak alone.
const decodePermit = Semaphore.makeUnsafe(1);

/** Run `work` holding one permit; its own failure is rethrown unchanged. */
async function withPermit<A>(
  lock: ReturnType<typeof Semaphore.makeUnsafe>,
  work: () => Promise<A>,
): Promise<A> {
  const result = await Effect.runPromise(
    Effect.result(
      lock.withPermits(1)(
        Effect.tryPromise({ try: work, catch: (cause) => cause }),
      ),
    ),
  );
  if (result._tag === "Failure") throw result.failure;
  return result.success;
}

/** Funding lifts the free facet allowance, including a cap persisted before funding. */
export function appSqliteMaxPages(fundingClass: "funded" | "unfunded"): number {
  return fundingClass === "funded"
    ? appStorageLimits.sqliteMaxPages
    : appStorageLimits.appBytes / appStorageLimits.sqlitePageBytes;
}

/** Admit durable facts inside their owner's transaction; funded Teams lift the free byte allowance. */
export function requireAppStorageCapacity(
  fundingClass: "funded" | "unfunded",
  readUsage: () => Readonly<{
    store: "event_facts" | "git";
    usedBytes: number;
    writeBytes: number;
  }>,
): void {
  if (fundingClass === "funded") return;
  const usage = readUsage();
  const limitBytes =
    usage.store === "git"
      ? appStorageLimits.gitBytes
      : appStorageLimits.appBytes;
  if (usage.usedBytes + usage.writeBytes > limitBytes) {
    if (usage.store === "git")
      throw new AppGitStorageFullError({
        usedBytes: usage.usedBytes,
        writeBytes: usage.writeBytes,
        limitBytes,
      });
    throw new AppStorageFullError({
      ...usage,
      limitBytes,
    });
  }
}

/** Native funded maximum and self-hosted startup lift the receipt allowance. */
export function appPostReceiptLimit(
  sqliteMaxPages: number | undefined,
): number | null {
  return sqliteMaxPages === undefined ||
    sqliteMaxPages === appStorageLimits.sqliteMaxPages
    ? null
    : appStorageLimits.postReceiptBytes;
}

/** Keep the newest receipt keys within the admitted byte allowance, never refusing a delivery. */
export function pruneAppPostReceipts(
  sql: WatchdogSqliteOwner["sql"],
  limitBytes: number | null,
): void {
  if (limitBytes === null) return;
  sql.exec(
    `DELETE FROM app_instance_post_receipts WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, SUM(length(CAST(key AS BLOB))) OVER (ORDER BY rowid DESC) AS bytes
        FROM app_instance_post_receipts
      ) WHERE bytes > ?
    )`,
    limitBytes,
  );
}

/** Canonical ref records are UTF-8 Git packed-ref lines, without transport framing. */
export type AppGitStorageRef = Readonly<{ name: string; hash: string }>;
/** Canonical pack evidence; provider bytes stay with the Git provider. */
export type AppGitStoragePack = Readonly<{
  digest: string;
  byteLength: number;
}>;

/** Measure an opaque provider pack without retaining or inflating its bytes. */
export async function measureAppGitPack(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<AppGitStoragePack> {
  const hash = createHash("sha256");
  let byteLength = 0;
  for await (const chunk of chunks) {
    hash.update(chunk);
    byteLength += chunk.byteLength;
  }
  return { digest: hash.digest("hex"), byteLength };
}

/** One shared byte ledger and mutation gate for a host's installation repositories. */
export type AppGitStorageOwner = Readonly<{
  /** Serialize one repository’s provider mutations; other repositories never wait on its provider. */
  exclusive<A>(repository: string, work: () => Promise<A>): Promise<A>;
  /** Register an existing funded repository without pretending its baseline is empty. */
  observe(installationId: string, repository: string): void;
  /** Whether this exact provider incarnation has a canonical baseline. */
  has(repository: string): boolean;
  /** Retained ref evidence, including the main head pinned for fork retries. */
  storedRefs(repository: string): readonly AppGitStorageRef[];
  /** Import one existing all-ref snapshot, or establish an empty new repository. */
  initialize(
    installationId: string,
    repository: string,
    pack: AppGitStoragePack,
    refs: readonly AppGitStorageRef[],
  ): void;
  /** Advertise self-contained ingress whenever the unfunded byte allowance applies. */
  advertisement(
    fundingClass: "funded" | "unfunded",
    body: Uint8Array,
  ): Uint8Array;
  /**
   * Validate and atomically admit pack evidence and provisional refs before ingress.
   * Funding is read again just before the committing transaction: a Team whose
   * funding lapsed while a pack decoded is admitted as unfunded.
   */
  reserve(
    readFunding: () => Promise<"funded" | "unfunded">,
    installationId: string,
    repository: string,
    pack: Uint8Array,
    updates: readonly GitRefUpdate[],
  ): Promise<void>;
  /** Replace provisional refs with the provider-confirmed ref set. */
  refs(repository: string, refs: readonly AppGitStorageRef[]): void;
  /** Release canonical data only after the provider confirms repository deletion. */
  remove(repository: string): void;
  /** Total known pack-length and UTF-8 ref evidence; an unmeasured funded baseline is not admitted to the unfunded allowance. */
  usage(installationId: string): number;
}>;

/**
 * Own pack digest/length evidence and refs, transactionally reserved before provider ingress.
 * Only digest/length evidence is retained. The maintained Git indexer validates
 * self-contained unfunded ingress in a disposable, isolated object store.
 * Identical packs deduplicate within a repository; other retained packs, including
 * failed/uncertain ref updates, stay charged until that repository is deleted.
 */
export function createAppGitStorage(
  owner: WatchdogSqliteOwner,
): AppGitStorageOwner {
  const { sql } = owner;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_git_storage_repositories (repository TEXT PRIMARY KEY, installation_id TEXT NOT NULL) STRICT",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_git_storage_packs (repository TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(repository,digest)) STRICT",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_git_storage_refs (repository TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(repository,name)) STRICT",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_git_storage_unmeasured (repository TEXT PRIMARY KEY) STRICT",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_git_storage_validated_packs (repository TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(repository,digest)) STRICT",
  );
  const locks = new Map<
    string,
    { lock: ReturnType<typeof Semaphore.makeUnsafe>; users: number }
  >();
  const has = (repository: string) =>
    sql
      .exec(
        "SELECT repository FROM app_git_storage_repositories WHERE repository=? AND NOT EXISTS(SELECT 1 FROM app_git_storage_unmeasured WHERE app_git_storage_unmeasured.repository=app_git_storage_repositories.repository)",
        repository,
      )
      .toArray().length === 1;
  const usage = (installationId: string, measuredOnly = false) =>
    Schema.decodeUnknownSync(Schema.Struct({ bytes: Schema.Int }))(
      sql
        .exec(
          `SELECT
    COALESCE((SELECT SUM(bytes) FROM app_git_storage_packs JOIN app_git_storage_repositories USING(repository) WHERE installation_id=? AND (?=0 OR NOT EXISTS(SELECT 1 FROM app_git_storage_unmeasured u WHERE u.repository=app_git_storage_repositories.repository))),0)
    + COALESCE((SELECT SUM(bytes) FROM app_git_storage_refs JOIN app_git_storage_repositories USING(repository) WHERE installation_id=? AND (?=0 OR NOT EXISTS(SELECT 1 FROM app_git_storage_unmeasured u WHERE u.repository=app_git_storage_repositories.repository))),0) AS bytes`,
          installationId,
          measuredOnly ? 1 : 0,
          installationId,
          measuredOnly ? 1 : 0,
        )
        .toArray()[0],
    ).bytes;
  const putPack = (repository: string, pack: AppGitStoragePack) => {
    if (pack.byteLength === 0) return;
    sql.exec(
      "INSERT OR IGNORE INTO app_git_storage_packs VALUES(?,?,?)",
      repository,
      pack.digest,
      pack.byteLength,
    );
  };
  const refBytes = (ref: AppGitStorageRef) =>
    new TextEncoder().encode(`${ref.hash} ${ref.name}\n`).byteLength;
  const putRef = (repository: string, ref: AppGitStorageRef) =>
    sql.exec(
      "INSERT INTO app_git_storage_refs VALUES(?,?,?,?) ON CONFLICT(repository,name) DO UPDATE SET hash=excluded.hash,bytes=excluded.bytes",
      repository,
      ref.name,
      ref.hash,
      refBytes(ref),
    );
  const refs = (repository: string, values: readonly AppGitStorageRef[]) => {
    sql.exec("DELETE FROM app_git_storage_refs WHERE repository=?", repository);
    for (const ref of values) putRef(repository, ref);
  };
  return {
    async exclusive(repository, work) {
      let entry = locks.get(repository);
      if (entry === undefined) {
        entry = { lock: Semaphore.makeUnsafe(1), users: 0 };
        locks.set(repository, entry);
      }
      entry.users++;
      try {
        return await withPermit(entry.lock, work);
      } finally {
        entry.users--;
        if (entry.users === 0) locks.delete(repository);
      }
    },
    observe(installationId, repository) {
      owner.transactionSync(() => {
        sql.exec(
          "INSERT OR IGNORE INTO app_git_storage_repositories VALUES(?,?)",
          repository,
          installationId,
        );
        sql.exec(
          "INSERT OR IGNORE INTO app_git_storage_unmeasured VALUES(?)",
          repository,
        );
      });
    },
    has,
    storedRefs(repository) {
      return Schema.decodeUnknownSync(
        Schema.Array(
          Schema.Struct({ name: Schema.String, hash: Schema.String }),
        ),
      )(
        sql
          .exec(
            "SELECT name,hash FROM app_git_storage_refs WHERE repository=? ORDER BY name",
            repository,
          )
          .toArray(),
      );
    },
    usage: (installationId) => usage(installationId),
    initialize(installationId, repository, pack, values) {
      owner.transactionSync(() => {
        if (has(repository)) return;
        sql.exec(
          "INSERT OR IGNORE INTO app_git_storage_repositories VALUES(?,?)",
          repository,
          installationId,
        );
        const baseline =
          pack.byteLength + values.reduce((n, ref) => n + refBytes(ref), 0);
        requireAppStorageCapacity("unfunded", () => ({
          store: "git",
          usedBytes: usage(installationId, true) + baseline,
          writeBytes: 0,
        }));
        sql.exec(
          "DELETE FROM app_git_storage_validated_packs WHERE repository=?",
          repository,
        );
        sql.exec(
          "DELETE FROM app_git_storage_packs WHERE repository=?",
          repository,
        );
        putPack(repository, pack);
        refs(repository, values);
        sql.exec(
          "DELETE FROM app_git_storage_unmeasured WHERE repository=?",
          repository,
        );
      });
    },
    advertisement: (fundingClass, body) =>
      fundingClass === "funded" ? body : advertiseNoThin(body),
    async reserve(readFunding, installationId, repository, pack, updates) {
      const checkCapacity = (fundingClass: "funded" | "unfunded") => {
        const identity = Schema.decodeUnknownSync(
          Schema.Struct({ installation_id: Schema.String }),
        )(
          sql
            .exec(
              "SELECT installation_id FROM app_git_storage_repositories WHERE repository=?",
              repository,
            )
            .toArray()[0],
        );
        if (identity.installation_id !== installationId)
          throw new Error("Git storage installation changed");
        const before = usage(installationId, true);
        const digest = createHash("sha256").update(pack).digest("hex");
        const knownPack =
          sql
            .exec(
              "SELECT digest FROM app_git_storage_packs WHERE repository=? AND digest=?",
              repository,
              digest,
            )
            .toArray().length > 0;
        let writeBytes =
          pack.byteLength === 0 || knownPack ? 0 : pack.byteLength;
        const added = new Set<string>();
        for (const update of updates) {
          if (update.after === "0".repeat(40) || added.has(update.ref))
            continue;
          added.add(update.ref);
          if (
            sql
              .exec(
                "SELECT name FROM app_git_storage_refs WHERE repository=? AND name=?",
                repository,
                update.ref,
              )
              .toArray().length === 0
          )
            writeBytes += refBytes({ hash: update.after, name: update.ref });
        }
        requireAppStorageCapacity(fundingClass, () => ({
          store: "git",
          usedBytes: before,
          writeBytes,
        }));
        return {
          digest,
          validated:
            knownPack &&
            sql
              .exec(
                "SELECT digest FROM app_git_storage_validated_packs WHERE repository=? AND digest=?",
                repository,
                digest,
              )
              .toArray().length > 0,
        };
      };
      const admitUnfunded = async () => {
        // Reject compressed bytes before loading or invoking the indexer. A
        // concurrent reservation can change usage while decoding: recheck in
        // the committing transaction below.
        const admission = owner.transactionSync(() =>
          checkCapacity("unfunded"),
        );
        // Only a digest already bounded by this admission needs no second
        // decode. Funded data and imported snapshots are not validation.
        if (admission.validated || pack.byteLength === 0) return;
        requireAppStorageCapacity("unfunded", () => ({
          store: "git",
          usedBytes: usage(installationId, true),
          writeBytes: pack.byteLength,
        }));
        await withPermit(decodePermit, async () => {
          const { requireSelfContainedGitPack } =
            await import("@fungi.computer/agar/git-pack-admission");
          await requireSelfContainedGitPack(pack, {
            maxObjectBytes: appStorageLimits.gitInflatedObjectBytes,
            maxInflatedBytes: appStorageLimits.gitInflatedBytes,
            maxObjects: appStorageLimits.gitObjectCount,
            maxDepth: appStorageLimits.gitDeltaDepth,
            maxDeltaOperations: appStorageLimits.gitDeltaOperations,
          });
        });
      };
      let admitted = false;
      if ((await readFunding()) === "unfunded") {
        await admitUnfunded();
        admitted = true;
      }
      // Read funding again for the commit. A Team whose funding lapsed while
      // this push waited is decoded and admitted as unfunded; a stale read
      // after that late decode can only be stricter than current funding.
      const fundingClass = await readFunding();
      if (fundingClass === "unfunded" && !admitted) await admitUnfunded();
      owner.transactionSync(() => {
        const { digest } = checkCapacity(fundingClass);
        putPack(repository, { digest, byteLength: pack.byteLength });
        if (fundingClass === "unfunded" && pack.byteLength > 0)
          sql.exec(
            "INSERT OR IGNORE INTO app_git_storage_validated_packs VALUES(?,?)",
            repository,
            digest,
          );
        if (fundingClass === "funded")
          sql.exec(
            "INSERT OR IGNORE INTO app_git_storage_unmeasured VALUES(?)",
            repository,
          );
        // Do not credit deletes before the provider confirms them: Git can unpack
        // successfully while refusing some or all ref updates.
        for (const update of updates)
          if (update.after !== "0".repeat(40))
            putRef(repository, { name: update.ref, hash: update.after });
      });
    },
    refs(repository, values) {
      owner.transactionSync(() => {
        refs(repository, values);
      });
    },
    remove(repository) {
      owner.transactionSync(() => {
        sql.exec(
          "DELETE FROM app_git_storage_unmeasured WHERE repository=?",
          repository,
        );
        sql.exec(
          "DELETE FROM app_git_storage_validated_packs WHERE repository=?",
          repository,
        );
        sql.exec(
          "DELETE FROM app_git_storage_packs WHERE repository=?",
          repository,
        );
        sql.exec(
          "DELETE FROM app_git_storage_refs WHERE repository=?",
          repository,
        );
        sql.exec(
          "DELETE FROM app_git_storage_repositories WHERE repository=?",
          repository,
        );
      });
    },
  };
}

const isJsonPrimitive = Schema.is(
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]),
);
function withinDepth(value: Schema.Json, depth = 0): boolean {
  if (isJsonPrimitive(value)) return true;
  if (depth >= 32) return false;
  return Object.values(value).every((child) => withinDepth(child, depth + 1));
}

/** Saves one person may make in one App within a minute without credit. */
const freeSavesPerMinute = 60;
/** More than a person makes by hand; reported, never refused. */
const manySavesPerMinute = 600;

/** The refusal credit lifts; every other one stands whatever the funding. */
class FreeAllowanceUsed extends AppStorageError {}
/** The refusal of a 61st save; a loop meets it again and again. */
class FreeSavesUsed extends FreeAllowanceUsed {}
/** How long "no credit" stands for that loop before Billing is asked again. */
const noCreditMs = 5_000;

const shownSize = (bytes: number) =>
  bytes % (1024 * 1024) === 0
    ? `${String(bytes / (1024 * 1024))} MiB`
    : `${String(Math.ceil(bytes / 1024))} KiB`;

/**
 * Refuse a save past what a Team without credit may keep. A save that adds
 * nothing always passes, so a Team whose credit ended can still change and
 * shrink all it has.
 */
function requireFreeAllowance(
  usage: typeof usageSchema.Type,
  added: number,
): void {
  if (added <= 0) return;
  const { appBytes, teamBytes } = appStorageLimits;
  const appFull = usage.app_bytes + added > appBytes;
  if (!appFull && usage.bytes + added <= teamBytes) return;
  const [who, used, limit] = appFull
    ? ["This App has", usage.app_bytes, appBytes]
    : ["This Team's Apps have", usage.bytes, teamBytes];
  throw new FreeAllowanceUsed("quota_exceeded", {
    message: `${who} ${shownSize(used)} saved, and this change adds ${shownSize(added)}. Without credit the most is ${shownSize(limit)}. A Team owner can add credit for more space.`,
  });
}

/** One SQLite owner for scoped App values; its views bind the admitted member. */
export function createAppStorage(options: {
  /** The SQLite connection shared with installation and membership changes. */
  sql: WatchdogSqliteOwner["sql"];
  /**
   * The Team's funding, asked only when a save would pass the free allowance:
   * its bytes, or 60 saves a minute for one person in one App. Credit lifts
   * both. A host that bills nobody leaves it out: no byte allowance, and the
   * 60 saves stay.
   */
  fundingClass?: () => Promise<"funded" | "unfunded">;
  /**
   * Told once a minute when one person's saves in one App reach 600, which
   * looks like a loop. Called inside the save's transaction, so it only notes
   * the fact and never throws.
   */
  onManySaves?: (saves: Readonly<{ address: string; appId: string }>) => void;
  /** Millisecond clock used for the count of saves per person and minute. */
  now?: () => number;
  /** Commit the supplied mutation atomically before publishing its invalidation. */
  commit: <A>(body: () => A) => Effect.Effect<A, Error>;
}) {
  const { sql } = options;
  const clock = () => (options.now ?? Date.now)();
  type Notice = AppStorageEvent &
    Readonly<{ address: string; memberId: string }>;
  const listeners = new Set<(notice: Notice) => void>();
  const publish = (
    admission: MutationAdmission,
    input: AppStorageReset,
    result: { revision: number },
  ) => {
    const notice = {
      address: admission.address,
      appId: admission.appId,
      memberId: writerIdentity(admission).memberId,
      key: input.key,
      scope: input.scope,
      revision: result.revision,
    };
    for (const listener of listeners) listener(notice);
  };
  for (const statement of appStorageSchemaStatements) sql.exec(statement);
  addWriteNameColumns(sql);
  initializeStorageUsage(sql);
  const layers = (admission: MutationAdmission, key: string) =>
    sql
      .exec(
        "SELECT scope,value,revision,bytes,write_id,write_member FROM hub_app_storage WHERE address=? AND app_id=? AND key=? AND (scope='team' OR (member_id=? AND membership_version=?))",
        admission.address,
        admission.appId,
        key,
        writerIdentity(admission).memberId,
        writerIdentity(admission).membershipVersion,
      )
      .toArray()
      .map((row) => Schema.decodeUnknownSync(storedLayer)(row));
  const declare = (admission: MutationAdmission, key: string) => {
    const declared = admission.keys.find((entry) => entry.key === key);
    if (declared === undefined) throw new AppStorageError("undeclared_key");
    admission.assertCurrent();
    return declared;
  };
  const nextRevision = () => {
    sql.exec("UPDATE hub_app_storage_clock SET revision=revision+1 WHERE id=1");
    const row = sql
      .exec("SELECT revision FROM hub_app_storage_clock WHERE id=1")
      .toArray()[0];
    return Schema.decodeUnknownSync(clockSchema)(row).revision;
  };
  const consumeWrite = (
    admission: MutationAdmission,
    fundingClass: "funded" | "unfunded",
  ) => {
    const now = clock();
    const row = sql
      .exec(
        "SELECT started_at,count FROM hub_app_storage_writes WHERE address=? AND member_id=? AND membership_version=?",
        admission.address,
        writerIdentity(admission).memberId,
        writerIdentity(admission).membershipVersion,
      )
      .toArray()[0];
    const saved =
      row === undefined
        ? null
        : Schema.decodeUnknownSync(
            Schema.Struct({ started_at: Schema.Int, count: Schema.Int }),
          )(row);
    const current = saved !== null && now < saved.started_at + 60000;
    const count = current ? saved.count + 1 : 1;
    // Only credit takes a count past the limit, so a higher count says that
    // this minute's credit was read: a busy App asks Billing once a minute.
    if (
      count === freeSavesPerMinute + 1 &&
      (fundingClass === "unfunded" || options.fundingClass === undefined)
    )
      throw new FreeSavesUsed("quota_exceeded", {
        message:
          "This App saved 60 times within a minute, the most for one person. Try again in a minute.",
      });
    sql.exec(
      "INSERT INTO hub_app_storage_writes(address,member_id,membership_version,started_at,count) VALUES(?,?,?,?,?) ON CONFLICT(address,member_id,membership_version) DO UPDATE SET started_at=excluded.started_at,count=excluded.count",
      admission.address,
      writerIdentity(admission).memberId,
      writerIdentity(admission).membershipVersion,
      current ? saved.started_at : now,
      count,
    );
    if (count === manySavesPerMinute)
      options.onManySaves?.({
        address: admission.address,
        appId: admission.appId,
      });
  };
  const requireWritable = (
    admission: MutationAdmission,
    scope: AppStorageWrite["scope"],
  ) => {
    const writer: AppStorageWriter =
      "memberId" in admission
        ? {
            kind: "member",
            memberId: admission.memberId,
            isOwner: admission.isOwner,
          }
        : { kind: "lifecycle", handler: "installation" };
    if (!appStorageWritable(writer, scope))
      throw new AppStorageError("owner_required");
  };
  const mutate = (
    admission: MutationAdmission,
    input: AppStorageReset & Pick<AppStorageWrite, "writeId" | "follows">,
    value: Schema.Json | undefined,
    fundingClass: "funded" | "unfunded",
  ) => {
    requireWritable(admission, input.scope);
    const declared = declare(admission, input.key);
    if (!declared.scopes.includes(input.scope))
      throw new AppStorageError("scope_not_declared");
    const current = layers(admission, input.key).find(
      (row) => row.scope === input.scope,
    );
    // The compare-and-set: the revision the writer saw, or the writer's own
    // earlier write, still unanswered when this one was sent.
    const writer = writerIdentity(admission).memberId;
    const follows =
      input.follows !== undefined &&
      current?.write_id === input.follows &&
      current.write_member === writer;
    if ((current?.revision ?? null) !== input.basedOn && !follows)
      throw new AppStorageError("conflict");
    const memberId =
      input.scope === "member" ? writerIdentity(admission).memberId : "";
    const membershipVersion =
      input.scope === "member"
        ? writerIdentity(admission).membershipVersion
        : 0;
    if (value === undefined) {
      consumeWrite(admission, fundingClass);
      sql.exec(
        "DELETE FROM hub_app_storage WHERE address=? AND app_id=? AND key=? AND scope=? AND member_id=? AND membership_version=?",
        admission.address,
        admission.appId,
        input.key,
        input.scope,
        memberId,
        membershipVersion,
      );
      return { revision: nextRevision() };
    }
    if (!withinDepth(value)) throw new AppStorageError("invalid");
    const encoded = JSON.stringify(value);
    const bytes = new TextEncoder().encode(encoded).byteLength;
    if (bytes > declared.maxBytes) throw new AppStorageError("too_large");
    const usage = Schema.decodeUnknownSync(usageSchema)(
      sql
        .exec(
          `SELECT bytes, COALESCE((
            SELECT bytes FROM hub_app_storage_usage WHERE kind='app' AND address=?
          ),0) AS app_bytes
          FROM hub_app_storage_usage WHERE kind='team' AND address=''`,
          admission.address,
        )
        .toArray()[0],
    );
    if (fundingClass === "unfunded")
      requireFreeAllowance(usage, bytes - (current?.bytes ?? 0));
    consumeWrite(admission, fundingClass);
    const revision = nextRevision();
    sql.exec(
      "INSERT INTO hub_app_storage(address,app_id,key,scope,member_id,membership_version,value,revision,bytes,write_id,write_member) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(address,app_id,key,scope,member_id,membership_version) DO UPDATE SET value=excluded.value,revision=excluded.revision,bytes=excluded.bytes,write_id=excluded.write_id,write_member=excluded.write_member",
      admission.address,
      admission.appId,
      input.key,
      input.scope,
      memberId,
      membershipVersion,
      encoded,
      revision,
      bytes,
      input.writeId ?? null,
      writer,
    );
    return { revision };
  };
  const resolveStorage = (
    admission: MutationAdmission,
    key: string,
  ): ResolvedAppStorage => {
    const declared = declare(admission, key);
    const rows = layers(admission, key);
    const team = declared.scopes.includes("team")
      ? rows.find((row) => row.scope === "team")
      : undefined;
    if (!("memberId" in admission) && !declared.scopes.includes("team"))
      throw new AppStorageError("owner_required");
    const member =
      "memberId" in admission && declared.scopes.includes("member")
        ? rows.find((row) => row.scope === "member")
        : undefined;
    const project = (row: typeof team) =>
      row === undefined ? null : { value: row.value, revision: row.revision };
    return {
      value:
        member !== undefined
          ? member.value
          : team !== undefined
            ? team.value
            : null,
      source:
        member !== undefined ? "member" : team !== undefined ? "team" : "none",
      team: project(team),
      member: project(member),
      canWriteTeam: "isOwner" in admission ? admission.isOwner : true,
    };
  };
  /**
   * Keep an existing layer, or store `input.value` in the absent layer with
   * every write check. One transaction, so concurrent first writers settle
   * on one value and none of them sees a `conflict`.
   */
  const claimLayer = (
    admission: MutationAdmission,
    input: AppStorageClaim,
    fundingClass: "funded" | "unfunded",
  ): AppStorageClaimed => {
    requireWritable(admission, input.scope);
    const declared = declare(admission, input.key);
    if (!declared.scopes.includes(input.scope))
      throw new AppStorageError("scope_not_declared");
    const current = layers(admission, input.key).find(
      (row) => row.scope === input.scope,
    );
    if (current !== undefined)
      return {
        value: current.value,
        revision: current.revision,
        claimed: false,
      };
    const { revision } = mutate(
      admission,
      { key: input.key, scope: input.scope, basedOn: null },
      input.value,
      fundingClass,
    );
    return { value: input.value, revision, claimed: true };
  };
  let noCreditUntil = 0;
  /**
   * Commit within the free allowance. Only a save past it waits for the Team's
   * funding, and commits again without the allowance when there is credit.
   * A Team without credit that keeps saving past 60 a minute gets its refusal
   * from memory for a few seconds, so its loop never reaches Billing each time.
   */
  const commitFunded = <A>(
    body: (fundingClass: "funded" | "unfunded") => A,
  ): Effect.Effect<A, Error> => {
    const { fundingClass } = options;
    if (fundingClass === undefined) return options.commit(() => body("funded"));
    return options
      .commit(() => body("unfunded"))
      .pipe(
        Effect.catch((refusal) =>
          refusal instanceof FreeAllowanceUsed &&
          !(refusal instanceof FreeSavesUsed && clock() < noCreditUntil)
            ? Effect.tryPromise({ try: fundingClass, catch: unavailable }).pipe(
                Effect.flatMap((funding) => {
                  if (funding === "funded")
                    return options.commit(() => body("funded"));
                  if (refusal instanceof FreeSavesUsed)
                    noCreditUntil = clock() + noCreditMs;
                  return Effect.fail(refusal);
                }),
              )
            : Effect.fail(refusal),
        ),
      );
  };
  const commitClaim = (admission: MutationAdmission, input: AppStorageClaim) =>
    Effect.uninterruptible(
      commitFunded((funding) => claimLayer(admission, input, funding)).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (result.claimed)
              publish(
                admission,
                { key: input.key, scope: input.scope, basedOn: null },
                result,
              );
          }),
        ),
      ),
    );
  const commitMutation = (
    admission: MutationAdmission,
    input: AppStorageReset,
    value: Schema.Json | undefined,
  ) =>
    Effect.uninterruptible(
      commitFunded((funding) => mutate(admission, input, value, funding)).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            publish(admission, input, result);
          }),
        ),
      ),
    );
  return {
    /** The keys an App has something saved under, for the Team or this member. */
    savedKeys: (
      reader: Pick<
        AppStorageAdmission,
        "address" | "appId" | "memberId" | "membershipVersion"
      >,
    ): string[] =>
      sql
        .exec(
          "SELECT DISTINCT key FROM hub_app_storage WHERE address=? AND app_id=? AND (scope='team' OR (member_id=? AND membership_version=?)) ORDER BY key",
          reader.address,
          reader.appId,
          reader.memberId,
          reader.membershipVersion,
        )
        .toArray()
        .map((row) => Schema.decodeUnknownSync(storedKey)(row).key),
    /** Remove an installation's values and write counters inside its delete transaction. */
    purgeInstallation: (address: string) => {
      purgeAppStorageInCommit(sql, address);
    },
    /** Remove a member's private values and counters through the revoked membership version. */
    purgeMember: (memberId: string, throughVersion: number) => {
      purgeAppMemberStorageInCommit(sql, memberId, throughVersion);
    },
    /** Bind a lifecycle view to fresh installation admission; only declared team layers are accessible. */
    openInstallation(
      authorize: () => Effect.Effect<AppStorageInstallationAdmission, Error>,
    ) {
      const mutation = (
        input: AppStorageReset,
        value: Schema.Json | undefined,
      ) =>
        authorize().pipe(
          Effect.flatMap((admission) =>
            commitMutation(admission, input, value),
          ),
          Effect.mapError(unavailable),
        );
      return {
        /** Read the declared team layer without exposing any member's private value. */
        read: (key: string) =>
          authorize().pipe(
            Effect.flatMap((admission) =>
              Effect.try({
                try: () => resolveStorage(admission, key),
                catch: unavailable,
              }),
            ),
            Effect.mapError(unavailable),
          ),
        /** Commit a declared team-layer write and publish its new revision to watchers. */
        write: (input: AppStorageWrite) => mutation(input, input.value),
        /** Reset a declared team layer; member scope is rejected with owner_required. */
        reset: (input: AppStorageReset) => mutation(input, undefined),
        /** Claim an absent declared team layer, or return the layer already there. */
        claim: (input: AppStorageClaim) =>
          authorize().pipe(
            Effect.flatMap((admission) => commitClaim(admission, input)),
            Effect.mapError(unavailable),
          ),
      };
    },
    /** Bind a member view to live admission, declared keys and the current membership version. */
    open(authorize: () => Effect.Effect<AppStorageAdmission, Error>) {
      const admitted = () => authorize().pipe(Effect.mapError(unavailable));
      return {
        /** Resolve declared member and team layers under current live admission. */
        read: (key: string) =>
          admitted().pipe(
            Effect.flatMap((admission) =>
              Effect.try({
                try: (): ResolvedAppStorage => {
                  return resolveStorage(admission, key);
                },
                catch: unavailable,
              }),
            ),
          ),
        /** Commit an admitted layer write with revision and quota checks, then notify watchers. */
        write: (input: AppStorageWrite) =>
          admitted().pipe(
            Effect.flatMap((admission) =>
              commitMutation(admission, input, input.value),
            ),
            Effect.mapError(unavailable),
          ),
        /** Remove an admitted layer at its expected revision and notify watchers. */
        reset: (input: AppStorageReset) =>
          admitted().pipe(
            Effect.flatMap((admission) =>
              commitMutation(admission, input, undefined),
            ),
            Effect.mapError(unavailable),
          ),
        /** Claim an admitted absent layer, or return the layer already there. */
        claim: (input: AppStorageClaim) =>
          admitted().pipe(
            Effect.flatMap((admission) => commitClaim(admission, input)),
            Effect.mapError(unavailable),
          ),
        /** One bounded invalidation stream. Null marks an armed subscription. */
        events: (key: string) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const admission = yield* admitted();
              const declared = yield* Effect.try({
                try: () => declare(admission, key),
                catch: unavailable,
              });
              const queue = yield* Queue.sliding<AppStorageEvent>(1);
              const listener = (notice: Notice) => {
                if (
                  notice.address !== admission.address ||
                  notice.appId !== admission.appId ||
                  notice.key !== key ||
                  !declared.scopes.includes(notice.scope) ||
                  (notice.scope === "member" &&
                    notice.memberId !== admission.memberId)
                )
                  return;
                Queue.offerUnsafe(queue, {
                  appId: notice.appId,
                  key: notice.key,
                  scope: notice.scope,
                  revision: notice.revision,
                });
              };
              yield* Effect.acquireRelease(
                Effect.sync(() => listeners.add(listener)),
                () =>
                  Effect.sync(() => {
                    listeners.delete(listener);
                    Queue.shutdownUnsafe(queue);
                  }),
              );
              return Stream.concat(
                Stream.succeed(null),
                Stream.fromQueue(queue),
              ).pipe(
                Stream.tap(() =>
                  admitted().pipe(
                    Effect.flatMap((current) =>
                      Effect.try({
                        try: () => declare(current, key),
                        catch: unavailable,
                      }),
                    ),
                  ),
                ),
              );
            }),
          ),
      };
    },
  };
}
