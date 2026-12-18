import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Knapsack } from "@fungi.computer/knapsack";
import { expect, it } from "vitest";
import { z } from "zod";
import { fetchUiResponse, invokeUi } from "./agent-browser.fixture.js";

setFlagsFromString("--expose-gc");
const collectGarbage = z
  .function({ input: [], output: z.void() })
  .implement(runInNewContext("gc"));

it("releases the browser connection when the caller aborts after a garbage collection", async () => {
  const ui = Knapsack.ui({
    id: "fixture-ui",
    hasSession: (id) => Promise.resolve(id === "session_fixture"),
  });
  const url = new URL(
    "https://fixture.invalid/browser/sessions/session_fixture/browser/events",
  );
  const page = new AbortController();
  // As in the page fixtures, only the page holds its AbortController; the
  // Request built from its init is not kept by the caller.
  const opened = (() =>
    fetchUiResponse(ui, new Request(url, { signal: page.signal }), url))();
  const reader = (await opened).body?.getReader();
  if (reader === undefined) throw new Error("The event stream has no body");
  expect(new TextDecoder().decode((await reader.read()).value)).toContain(
    "connected",
  );
  collectGarbage();
  await new Promise((resolve) => setTimeout(resolve, 0));
  collectGarbage();
  page.abort();
  await expect(reader.read()).rejects.toThrow();
  await expect(invokeUi(ui, "session_fixture", "discover")).resolves.toEqual({
    status: "unavailable",
    reason: "browser_not_connected",
  });
});
