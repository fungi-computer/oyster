import { expect, it, vi } from "vitest";
import { snapshotPage, type Page } from "../../src/browser/page.js";
import type { Json } from "../../src/browser/cdp-client.js";

function fixture(nodes: Json[]) {
  const call = vi.fn<Page["client"]["call"]>((method): Promise<Json> => {
    if (method === "Accessibility.getFullAXTree")
      return Promise.resolve({ nodes });
    return Promise.resolve({
      node: {
        localName: "input",
        attributes: ["autocomplete", "one-time-code"],
      },
    });
  });
  const page: Page = {
    cdpSessionId: "page-session",
    targetId: "page",
    client: {
      call,
      waitForEvent: () => Promise.resolve({}),
      on: () => () => undefined,
      onClose: () => undefined,
      close: () => undefined,
    },
  };
  return {
    call,
    snapshot: (maskInputs = true) =>
      snapshotPage(page, "lease", new AbortController().signal, maskInputs),
  };
}

function field(index: number): Json {
  return {
    nodeId: `field-${String(index)}`,
    backendDOMNodeId: index + 1,
    role: { value: "textbox" },
    value: { value: `secret-${String(index)}` },
  };
}

it.each([false, true])(
  "fails closed on many real-shaped fields before field inspection (mask=%s)",
  async (mask) => {
    const f = fixture([
      { role: { value: "button" }, name: { value: "secret-69999" } },
      ...Array.from({ length: 70_000 }, (_, index) => field(index)),
    ]);
    expect(await f.snapshot(mask)).toEqual({
      leaseId: "lease",
      tree: "[hidden]",
      truncated: true,
    });
    expect(f.call).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [
    "text",
    [{ role: { value: "StaticText" }, name: { value: "x".repeat(4_194_305) } }],
  ],
  [
    "edges",
    [
      {
        nodeId: "root",
        childIds: Array.from({ length: 131_073 }, (_, index) => String(index)),
      },
    ],
  ],
  [
    "aggregate edges",
    Array.from({ length: 3 }, (_, index) => ({
      nodeId: String(index),
      childIds: Array.from({ length: 50_000 }, (_, child) => String(child)),
    })),
  ],
] satisfies [string, Json[]][])(
  "withholds all text when the %s budget is exceeded",
  async (_dimension, nodes) => {
    const f = fixture([
      { role: { value: "button" }, name: { value: "must-not-escape" } },
      ...nodes,
    ]);
    expect(await f.snapshot()).toMatchObject({
      tree: "[hidden]",
      truncated: true,
    });
    expect(f.call).toHaveBeenCalledTimes(1);
  },
);

it("masks normalized text from an editable descendant in an earlier label", async () => {
  const f = fixture([
    { role: { value: "button" }, name: { value: "Confirm AAA BBB" } },
    {
      nodeId: "editable",
      properties: [{ name: "editable" }],
      childIds: ["text"],
      role: { value: "generic" },
    },
    {
      nodeId: "text",
      role: { value: "StaticText" },
      name: { value: "AAA \n BBB" },
    },
  ]);
  expect(await f.snapshot()).toMatchObject({
    tree: "button · [hidden]\ngeneric · [hidden]",
    truncated: false,
  });
});

it("keeps ordinary labels useful inside the work budgets", async () => {
  const f = fixture([
    { role: { value: "button" }, name: { value: "Continue" } },
    {
      role: { value: "textbox" },
      name: { value: "Code" },
      value: { value: "123" },
    },
  ]);
  expect(await f.snapshot()).toMatchObject({
    tree: "button · Continue\ntextbox · Code · [hidden]",
    truncated: false,
  });
});

it.each([false, true])(
  "masks an address that repeats a protected field, not ordinary links (mask=%s)",
  async (mask) => {
    const f = fixture([
      {
        role: { value: "link" },
        name: { value: "https://example.test/continue?code=private-canary" },
      },
      {
        role: { value: "link" },
        name: { value: "https://example.test/help" },
      },
      {
        role: { value: "textbox" },
        name: { value: "Code" },
        value: { value: "private-canary" },
      },
    ]);
    expect(await f.snapshot(mask)).toEqual({
      leaseId: "lease",
      tree: "link · [hidden]\nlink · https://example.test/help\ntextbox · Code · [hidden]",
      truncated: false,
    });
  },
);

it("cannot infer a protected value from a page address after the field is gone", async () => {
  const address = "https://example.test/continue?code=private-canary";
  const f = fixture([{ role: { value: "link" }, name: { value: address } }]);
  expect(await f.snapshot()).toEqual({
    leaseId: "lease",
    tree: `link · ${address}`,
    truncated: false,
  });
});

it("bounds DOM inspections before Done without exposing earlier labels", async () => {
  const f = fixture([
    { role: { value: "button" }, name: { value: "secret-599" } },
    ...Array.from({ length: 600 }, (_, index) => field(index)),
  ]);
  expect(await f.snapshot(false)).toMatchObject({
    tree: "[hidden]",
    truncated: true,
  });
  expect(
    f.call.mock.calls.filter(([method]) => method === "DOM.describeNode"),
  ).toHaveLength(512);
});

it("bounds nonmatching secret comparisons and discards already rendered lines", async () => {
  const f = fixture([
    { role: { value: "StaticText" }, name: { value: "ordinary-label" } },
    { role: { value: "StaticText" }, name: { value: "x".repeat(2_000_000) } },
    ...Array.from({ length: 100 }, (_, index) => ({
      role: { value: "textbox" },
      backendDOMNodeId: index + 1,
      value: { value: `secret-${String(index).padStart(200, "0")}` },
    })),
  ]);
  expect(await f.snapshot()).toMatchObject({
    tree: "[hidden]",
    truncated: true,
  });
});

it.each([false, true])(
  "masks whitespace-normalized derived names preceding fields (mask=%s)",
  async (mask) => {
    const f = fixture([
      { role: { value: "button" }, name: { value: "Confirm AAA BBB" } },
      {
        role: { value: "textbox" },
        backendDOMNodeId: 1,
        name: { value: "Code" },
        value: { value: "AAA  BBB" },
      },
    ]);
    expect(await f.snapshot(mask)).toMatchObject({
      tree: "button · [hidden]\ntextbox · Code · [hidden]",
      truncated: false,
    });
  },
);

it("reads an ordinary large page", async () => {
  // Real articles give several accessibility nodes per piece of text: a
  // Wikipedia article measured 9,014 nodes and 189,310 characters.
  const f = fixture([
    { role: { value: "heading" }, name: { value: "Mushroom" } },
    ...Array.from({ length: 12_000 }, (_, index) => ({
      role: { value: "StaticText" },
      name: { value: `paragraph ${String(index)} of an ordinary article` },
    })),
  ]);
  const result = await f.snapshot();
  expect(result.tree.startsWith("heading · Mushroom\n")).toBe(true);
});

it("inspects a field whose other attributes are long", async () => {
  const f = fixture([]);
  f.call.mockImplementation((method): Promise<Json> =>
    Promise.resolve<Json>(
      method === "Accessibility.getFullAXTree"
        ? {
            nodes: [
              { role: { value: "button" }, name: { value: "Continue" } },
              {
                role: { value: "textbox" },
                backendDOMNodeId: 1,
                name: { value: "Search" },
                value: { value: "shoes" },
              },
            ],
          }
        : {
            node: {
              localName: "input",
              attributes: ["class", "a".repeat(5_000), "type", "search"],
            },
          },
    ),
  );
  expect(await f.snapshot(false)).toMatchObject({
    tree: "button · Continue\ntextbox · Search · shoes",
    truncated: false,
  });
});

it("keeps a page with a long native select readable after Done", async () => {
  const options = Array.from(
    { length: 200 },
    (_, index) => `Country number ${String(index)}`,
  );
  const text = (name: string) => ({
    role: { value: "StaticText" },
    name: { value: name },
  });
  const f = fixture([
    {
      nodeId: "select",
      role: { value: "combobox" },
      name: { value: "Country" },
      value: { value: "Country number 7" },
      childIds: ["popup"],
    },
    {
      nodeId: "popup",
      role: { value: "MenuListPopup" },
      childIds: options.map((_, index) => `option-${String(index)}`),
    },
    ...options.map((name, index) => ({
      nodeId: `option-${String(index)}`,
      role: { value: "option" },
      name: { value: name },
    })),
    text("Country number 8 ships"),
    text("You chose Country number 7"),
    ...Array.from({ length: 200 }, (_, index) =>
      text(`ordinary label ${String(index)}`),
    ),
  ]);
  const { tree } = await f.snapshot();
  expect(tree.split("\n").slice(0, 3)).toEqual([
    "combobox · Country · [hidden]",
    "StaticText · Country number 8 ships",
    "StaticText · [hidden]",
  ]);
  expect(tree).toContain("ordinary label 199");
});

it("does not let a blank or one-character field hide the whole page", async () => {
  const f = fixture([
    { role: { value: "textbox" }, value: { value: " \n " } },
    { role: { value: "textbox" }, value: { value: "1" } },
    { role: { value: "button" }, name: { value: "Continue 2019" } },
    { role: { value: "StaticText" }, name: { value: "Quantity: 1" } },
  ]);
  expect((await f.snapshot()).tree.split("\n").slice(2)).toEqual([
    "button · Continue 2019",
    "StaticText · [hidden]",
  ]);
});

it("masks the echo of a numeric field value", async () => {
  const f = fixture([
    { role: { value: "spinbutton" }, value: { value: 4_417 } },
    { role: { value: "StaticText" }, name: { value: "PIN 4417 accepted" } },
  ]);
  expect((await f.snapshot()).tree).toBe(
    "spinbutton · [hidden]\nStaticText · [hidden]",
  );
});
