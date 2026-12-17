import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readlinkSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every source snapshot lives in one of these, directly under the temp root. */
const PREFIX = "app-publisher-";
/** `<pid namespace>-<pid>-<start time>-` names the process that owns it. */
const SCRATCH = /^app-publisher-(?:(\d+)-(\d+)-(\d+)-)?[A-Za-z0-9]{6}$/u;
/** No build runs this long, so a folder whose owner can't be checked is old. */
const UNVERIFIABLE_AGE_MS = 24 * 60 * 60 * 1000;

function unlessMissing<T>(read: () => T): T | null {
  try {
    return read();
  } catch (cause) {
    if (
      cause instanceof Error &&
      "code" in cause &&
      (cause.code === "ENOENT" || cause.code === "ESRCH")
    )
      return null;
    throw cause;
  }
}

/** When Linux started `pid`, in clock ticks since boot; null when it is gone.
 * A reused pid has another start time. */
function startTime(pid: string): string | null {
  const stat = unlessMissing(() => readFileSync(`/proc/${pid}/stat`, "utf8"));
  // The name, in parentheses, may hold spaces; the start time is field 22.
  return stat?.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
}

/** This process, or null where `/proc` can't name it. Pids mean nothing in
 * another pid namespace, and builds that share a temp root may each run in
 * their own. */
function currentProcess(): { namespace: string; name: string } | null {
  const pid = String(process.pid);
  const started = startTime(pid);
  const link = unlessMissing(() => readlinkSync("/proc/self/ns/pid"));
  const namespace = /\d+/u.exec(link ?? "")?.[0];
  // A `/proc` mounted for another namespace lists other pids than ours.
  if (
    started === null ||
    namespace === undefined ||
    started !== startTime("self")
  )
    return null;
  return { namespace, name: `${namespace}-${pid}-${started}-` };
}

/** A new private folder, named for this process where that can be checked. */
export function createScratch(): string {
  const owner = currentProcess()?.name ?? "";
  return mkdtempSync(join(tmpdir(), `${PREFIX}${owner}`));
}

/** The folders that killed builds left behind: a process that is killed runs no
 * finalizer. Only this user's own folders are considered. One is abandoned when
 * the process it names is gone, or after a day when that can't be checked. */
async function abandonedScratch(root: string): Promise<string[]> {
  const namespace = currentProcess()?.namespace;
  const abandoned: string[] = [];
  for (const name of await readdir(root)) {
    const named = SCRATCH.exec(name);
    if (named === null) continue;
    const path = join(root, name);
    const found = await lstat(path).catch((cause: unknown) => {
      // Its own build, or another sweep, removed it first.
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
        return null;
      throw cause;
    });
    if (!found?.isDirectory()) continue;
    if (found.uid !== process.getuid?.()) continue;
    const [, ownerNamespace, pid, started] = named;
    if (
      pid !== undefined && ownerNamespace === namespace
        ? startTime(pid) !== started
        : Date.now() - found.mtimeMs > UNVERIFIABLE_AGE_MS
    )
      abandoned.push(path);
  }
  return abandoned;
}

/** Removes every folder named in its arguments, whatever happens to one. */
const REMOVER = `
const { rmSync } = require("node:fs");
for (const path of process.argv.slice(1))
  try { rmSync(path, { recursive: true, force: true, maxRetries: 3 }); }
  catch { process.exitCode = 1; }
`;

/** A leftover can hold gigabytes in 150,000 files. Another process removes
 * them, so neither this build nor its process's exit waits for it. */
async function removeElsewhere(root: string, paths: string[]): Promise<void> {
  const remover = spawn(process.execPath, ["--eval", REMOVER, "--", ...paths], {
    cwd: root,
    detached: true,
    env: { ...process.env, NODE_OPTIONS: "" },
    stdio: "ignore",
  });
  remover.unref();
  await once(remover, "exit");
  if (remover.exitCode !== 0)
    throw new Error(`Folder removal exited with ${String(remover.exitCode)}`);
}

async function sweepScratch(): Promise<void> {
  try {
    const root = tmpdir();
    const paths = await abandonedScratch(root);
    if (paths.length > 0) await removeElsewhere(root, paths);
  } catch (cause) {
    // No build needs that space, so a leftover never stops one; the next
    // build tries again.
    console.warn("Could not remove abandoned build folders", cause);
  }
}

let sweep: Promise<void> | undefined;

/** Remove what killed builds left behind, once at a time. It never rejects, and
 * a build must not await it. */
export function removeAbandonedScratch(): Promise<void> {
  sweep ??= sweepScratch().finally(() => {
    sweep = undefined;
  });
  return sweep;
}
