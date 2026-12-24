/**
 * `oyster stop-computers`: save and stop every running Computer of a deployed
 * Oyster. A deploy replaces the Computers' container and ends what runs in it,
 * so this runs before `wrangler deploy` and fails unless each one is stopped.
 */
import process from "node:process";
import { Cli } from "@fungi.computer/lantern";
import * as z from "zod";

export const stopComputersUsage = "Usage: oyster stop-computers";

const pageSchema = z.object({
  computers: z.array(z.object({ computerId: z.string(), name: z.string() })),
  nextOffset: z.number().nullable(),
});
const stateSchema = z.object({ state: z.string() });
const refusalSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
});

/** Why one Computer still runs, in the Oyster's own words when it gave any. */
function refusalReason(status: number, body: unknown): string {
  const refusal = refusalSchema.safeParse(body).data;
  if (refusal === undefined)
    return `the Oyster answered HTTP ${String(status)}`;
  return (
    refusal.message ??
    (refusal.error === "busy"
      ? "it is starting or finishing an operation; wait a moment and run this again"
      : refusal.error)
  );
}

export async function stopComputers(
  args: readonly string[],
  ui: Cli = new Cli({ brand: "fungi" }),
): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(
      `${stopComputersUsage}\nSaves and stops every running Computer of the Oyster at OYSTER_URL, signed in with OYSTER_OWNER_KEY. Run it before you deploy a new version. It fails when a Computer still runs.\n`,
    );
    return;
  }
  if (args.length > 0) throw new Error(stopComputersUsage);
  const url = process.env.OYSTER_URL;
  const key = process.env.OYSTER_OWNER_KEY;
  if (!url || !key)
    throw new Error(
      "Set OYSTER_URL to your Oyster's address and OYSTER_OWNER_KEY to its owner key.",
    );
  const call = async (path: string, method: "GET" | "POST" = "GET") => {
    const response = await fetch(new URL(path, url), {
      method,
      headers: { Authorization: `Bearer ${key}` },
      redirect: "error",
    });
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { ok: response.ok, status: response.status, body };
  };
  const read = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const { ok, status, body } = await call(path);
    if (!ok)
      throw new Error(
        `Could not read the Computers of ${url}: ${refusalReason(status, body)}.`,
      );
    return schema.parse(body);
  };

  // The desktop's list: it also names the Computer the Oyster is configured
  // with, which holds the Workspace and has no row in the created fleet.
  const computers = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page: z.infer<typeof pageSchema> = await read(
      `/api/workbench/computers?limit=100&offset=${String(offset)}`,
      pageSchema,
    );
    computers.push(...page.computers);
    offset = page.nextOffset;
  }
  const failed: string[] = [];
  let stopped = 0;
  for (const { computerId, name } of computers) {
    const path = `/api/computers/${encodeURIComponent(computerId)}`;
    if ((await read(`${path}/state`, stateSchema)).state === "sleeping")
      continue;
    await ui.task(`Saving and stopping ${name}`, async () => {
      const { ok, status, body } = await call(`${path}/stop`, "POST");
      if (ok && stateSchema.safeParse(body).data?.state === "sleeping")
        stopped += 1;
      // A machine the owner attached: this Oyster runs nothing for it.
      else if (refusalSchema.safeParse(body).data?.error === "no_runtime")
        return;
      else failed.push(`${name}: ${refusalReason(status, body)}`);
    });
  }
  if (failed.length > 0)
    throw new Error(
      `Still running, so don't deploy yet. ${failed.join(". ")}. A deploy ends a running Computer and loses what it has not saved.`,
    );
  ui.info(
    stopped === 0
      ? "No Computer is running. You can deploy."
      : `Saved and stopped ${String(stopped)} Computer${stopped === 1 ? "" : "s"}. You can deploy now; each starts again when it is next used.`,
  );
}
