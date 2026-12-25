import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import {
  copyRebuildPage,
  copyRebuildScope,
  readCopyRebuilding,
} from "@fungi.computer/agar/roles/files";

/**
 * Calls an App method and returns its answer, doing what the App's own page does
 * when a files App replies that its saved copy must be rebuilt first. A push that
 * lands while a read is filling that copy gets this reply instead of the file.
 */
export async function appAnswer(
  call,
  app,
  method,
  input,
  deadline = Date.now() + 60_000,
) {
  let answer = await call(app, method, input);
  let cursor = null;
  while (readCopyRebuilding.safeParse(answer).success) {
    assert.ok(Date.now() < deadline, `${method} still answers rebuilding`);
    ({ cursor } = copyRebuildPage.parse(
      await call(app, "rebuildCopies", {
        ...copyRebuildScope(input),
        cursor,
      }),
    ));
    answer = await call(app, method, input);
    if (readCopyRebuilding.safeParse(answer).success) await delay(5);
  }
  return answer;
}
