import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const retrySeconds = z
  .string()
  .regex(/^[0-9]+$/u)
  .transform(Number);
const retryBudgetMs = 30_000;
const maxAttempts = 8;

/** Only the write-once object PUT is replayable. The Hub signals contention
 * with Retry-After in seconds. A bare 503 is a host failure. */
export async function uploadCandidateObject(
  put: () => Promise<Response>,
): Promise<void> {
  // The deadline governs starting another attempt. An admitted body can
  // still be transferring when the retry window ends.
  const deadline = performance.now() + retryBudgetMs;
  let drops = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (performance.now() >= deadline) break;
    const response = await put().catch((cause: unknown) => {
      drops++;
      if (
        drops >= 3 ||
        attempt === maxAttempts ||
        performance.now() >= deadline
      )
        throw cause;
      return null;
    });
    if (response === null) continue;
    await response.body?.cancel();
    if (response.ok) return;
    const retry = retrySeconds.safeParse(response.headers.get("Retry-After"));
    if (response.status !== 503 || !retry.success)
      throw new Error(
        `the Hub refused the App build upload (HTTP ${String(response.status)})`,
      );
    const backoffMs = Math.min(4_000, 1_000 * 2 ** (attempt - 1));
    const delay = Math.max(backoffMs, retry.data * 1_000);
    if (attempt === maxAttempts || performance.now() + delay >= deadline) break;
    await sleep(delay);
  }
  throw new Error(
    "the Computer had no App build upload capacity within the retry limit (HTTP 503)",
  );
}
