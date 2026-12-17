import { z } from "zod";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";

/** Host rate-limit bindings have the same small contract on either runtime. */
export type DiscordApprovalLimiter = Readonly<{
  limit: (
    input: Readonly<{ key: string }>,
  ) => Promise<Readonly<{ success: boolean }>>;
}>;
/** A click refused before native approval work because its quota is exhausted or unavailable. */
export type DiscordApprovalRateRefusal = Readonly<{
  kind: "refused";
  reason: "user-rate-limited" | "guild-rate-limited" | "rate-limit-unavailable";
}>;
/** Binding configuration: ten clicks per account, one hundred per server, per minute. */
const discordApprovalQuota = {
  user: 10,
  guild: 100,
  windowMs: 60_000,
} as const;

/** Each stage admits its bucket once: user at ingress, guild after the linked-owner lookup. */
export async function admitDiscordApprovalClick(
  input: Readonly<{ applicationId: string; userId: string; guildId: string }>,
  bucket: "user" | "guild",
  limiter: DiscordApprovalLimiter | null,
  report: (operation: string, cause: unknown) => void,
): Promise<DiscordApprovalRateRefusal | null> {
  try {
    if (limiter === null)
      throw new Error(
        `Discord approval ${bucket} rate-limit binding is unavailable`,
      );
    const result = await limiter.limit({
      key: JSON.stringify([
        input.applicationId,
        bucket === "user" ? input.userId : input.guildId,
      ]),
    });
    return result.success
      ? null
      : {
          kind: "refused",
          reason:
            bucket === "user" ? "user-rate-limited" : "guild-rate-limited",
        };
  } catch (cause) {
    report("discord-approval.rate-limit", cause);
    return { kind: "refused", reason: "rate-limit-unavailable" };
  }
}

const bucket = z.enum(["user", "guild"]);
const keySchema = z.string().min(1).max(256);
const countSchema = z.object({ count: z.number().int().positive() });
/** Durable standalone binding: all Agent bindings share one directory, never a per-Agent counter. */
export function discordApprovalSqlLimiter(
  owner: Pick<WatchdogSqliteOwner, "sql" | "transactionSync">,
  now: () => number = Date.now,
) {
  owner.sql.exec(
    "CREATE TABLE IF NOT EXISTS discord_approval_click_windows (bucket TEXT NOT NULL,key TEXT NOT NULL,window INTEGER NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(bucket,key)) STRICT",
  );
  owner.sql.exec(
    "CREATE INDEX IF NOT EXISTS discord_approval_click_expiry ON discord_approval_click_windows(window)",
  );
  return (rawBucket: "user" | "guild", rawKey: string) =>
    owner.transactionSync(() => {
      const kind = bucket.parse(rawBucket);
      const key = keySchema.parse(rawKey);
      const window = Math.floor(now() / discordApprovalQuota.windowMs);
      owner.sql.exec(
        "DELETE FROM discord_approval_click_windows WHERE rowid IN (SELECT rowid FROM discord_approval_click_windows WHERE window<? ORDER BY window LIMIT 100)",
        window - 1,
      );
      const rows = owner.sql
        .exec(
          "INSERT INTO discord_approval_click_windows VALUES (?,?,?,1) ON CONFLICT(bucket,key) DO UPDATE SET window=excluded.window,count=CASE WHEN discord_approval_click_windows.window=excluded.window THEN discord_approval_click_windows.count+1 ELSE 1 END WHERE discord_approval_click_windows.window<>excluded.window OR discord_approval_click_windows.count<? RETURNING count",
          kind,
          key,
          window,
          discordApprovalQuota[kind],
        )
        .toArray();
      const row = rows[0];
      return {
        success:
          row !== undefined &&
          countSchema.parse(row).count <= discordApprovalQuota[kind],
      };
    });
}
