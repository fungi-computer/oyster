import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { expect, it, vi } from "vitest";
import { withCallInputLimit } from "../src/instance-input-limit.js";
import type { InstanceHandle } from "../src/host.js";

const input = { value: "x".repeat(65 * 1024) };
const put = () =>
  new Request("https://app.internal/", {
    method: "PUT",
    body: input.value,
  });

type TestCopies = NonNullable<InstanceHandle["testCopies"]>;
function handles() {
  const call = vi.fn<InstanceHandle["call"]>().mockResolvedValue({
    ok: true,
    value: { kind: "ok", value: null },
  });
  const fetch = vi
    .fn<InstanceHandle["fetch"]>()
    .mockResolvedValue(new Response("ran"));
  const gill = vi.fn<InstanceHandle["gill"]>();
  const testCopies = {
    open: vi.fn<TestCopies["open"]>(),
    inspect: vi.fn<TestCopies["inspect"]>(),
    discard: vi.fn<TestCopies["discard"]>(),
    call: vi.fn<TestCopies["call"]>(),
    fetch: vi.fn<TestCopies["fetch"]>(),
  };
  const handle = withCallInputLimit({ call, fetch, gill, testCopies });
  return { handle, call, fetch, testCopies };
}
// SAFETY: a refusal answers before the facts or the API are read.
const facts = {} as Parameters<InstanceHandle["call"]>[0];
// SAFETY: as above.
const api = {} as Parameters<InstanceHandle["call"]>[1];
// SAFETY: as above.
const authority = {} as Parameters<TestCopies["call"]>[0];
// SAFETY: as above.
const caller = {} as Parameters<TestCopies["call"]>[4];

it("refuses 65 KiB from every caller that does not name the App's page", async () => {
  const { handle, call, fetch, testCopies } = handles();
  const refused = {
    ok: false,
    code: "failed",
    reason: "request_too_large",
    size: { limit: 65_536 },
  };
  expect(await handle.call(facts, api, "save", input)).toMatchObject(refused);
  expect(
    await handle.testCopies.call(authority, "copy", "save", input, caller),
  ).toMatchObject(refused);
  for (const response of [
    await handle.fetch(facts, put()),
    await handle.testCopies.fetch(authority, "copy", put()),
  ]) {
    expect(response.status).toBe(413);
    expect(response.headers.get("Fungi-Body-Limit")).toBe("65536");
  }
  expect(call).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(testCopies.call).not.toHaveBeenCalled();
  expect(testCopies.fetch).not.toHaveBeenCalled();
});

it("dispatches 65 KiB from the member's own page", async () => {
  const { handle, call, fetch } = handles();
  await handle.call(facts, api, "save", input, "member-page");
  expect(call).toHaveBeenCalledOnce();
  await handle.fetch(facts, put(), "member-page");
  expect(fetch).toHaveBeenCalledOnce();
});

it("wraps the one handle standalone Oyster dispatches through", () => {
  const workers = readFileSync(
    new URL("../src/workers.ts", import.meta.url),
    "utf8",
  );
  expect(workers).toMatch(
    /function instanceHandle\([^)]*\): InstanceHandle \{[\s\S]{0,200}?return withCallInputLimit\(\{/u,
  );
  expect(workers.match(/: InstanceHandle \{/gu)).toHaveLength(2);
});
