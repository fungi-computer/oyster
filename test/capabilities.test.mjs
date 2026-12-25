import assert from "node:assert/strict";
import { test } from "node:test";
import { agent, computer, owner, routes } from "../dist/authorization.js";
import { agentCapabilities } from "../dist/agents.js";
import { capabilityFixture as fixture } from "../dist/testing/index.js";
import { computerSlots } from "../dist/computer.js";

test("browser transports admit only same-origin upgrades for a current installation", async () => {
  const host = await fixture({
    capabilities: ["computer.execute"],
    adapters: [
      {
        ...computerSlots.terminal,
        permission: "computer.execute",
        routes: routes().get("/terminal", computer(), (context) =>
          context.json({ admitted: true }),
        ),
      },
    ],
  });
  const request = (headers = {}, installation = "capability-fixture") =>
    host.app.request(
      `https://oyster.test/computer/terminal?oysterInstallation=${installation}`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: "https://oyster.test",
          ...headers,
        },
      },
    );
  assert.equal((await request()).status, 200);
  assert.equal((await request({ Origin: "https://foreign.test" })).status, 403);
  assert.equal((await request({ Origin: "null" })).status, 403);
  assert.equal((await request({ Upgrade: "" })).status, 403);
  assert.equal((await request({}, "missing")).status, 403);
  assert.equal((await request({ "x-who": "anonymous" })).status, 401);
  await host.removeDeclaration();
  assert.equal((await request()).status, 403);
});

test("the terminal contract is admitted by the Release's execute permission", async () => {
  const host = await fixture({
    capabilities: ["computer.execute"],
    adapters: [
      {
        ...computerSlots.terminal,
        permission: "computer.execute",
        routes: routes().get("/terminal", computer(), (context) =>
          context.json({ admitted: true }),
        ),
      },
    ],
  });
  const request = () =>
    host.app.request("https://oyster.test/computer/terminal", {
      headers: { "X-Oyster-Installation": "capability-fixture" },
    });
  assert.equal((await request()).status, 200);
  assert.match(
    await (await host.page()).text(),
    /"id":"computer.terminal","version":2/u,
  );
  await host.removeDeclaration();
  assert.equal((await request()).status, 403);
  assert.match(await (await host.page()).text(), /"capabilities":\[\]/u);
});

test("two grants of one capability reach the page as one, and each covers only its own methods", async () => {
  const { instrumentControl } = computerSlots;
  const { start, stop, ...manage } = instrumentControl.methods;
  const table = routes()
    .post("/instrument/stop", computer(), (context) => context.json({}))
    .put("/instrument/internet-access", computer(), (context) =>
      context.json({}),
    );
  const adapters = [
    {
      ...instrumentControl,
      methods: { start, stop },
      permission: "computer.execute",
      routes: table,
    },
    {
      ...instrumentControl,
      methods: manage,
      permission: "computer.manage",
      routes: table,
    },
  ];
  const status = async (host, method, path) =>
    (
      await host.app.request(
        `https://oyster.test/computer/instrument/${path}`,
        {
          method,
          headers: {
            Origin: "https://oyster.test",
            "X-Oyster-Installation": "capability-fixture",
          },
        },
      )
    ).status;
  const both = await fixture({
    capabilities: ["computer.execute", "computer.manage"],
    adapters,
  });
  const page = await (await both.page()).text();
  assert.equal(page.split('"id":"computer.instrument.control"').length - 1, 1);
  assert.match(page, /"stop":/u);
  assert.match(page, /"setInternetAccess":/u);
  assert.equal(await status(both, "PUT", "internet-access"), 200);
  const running = await fixture({
    capabilities: ["computer.execute"],
    adapters,
  });
  assert.equal(await status(running, "POST", "stop"), 200);
  assert.equal(await status(running, "PUT", "internet-access"), 403);
  assert.doesNotMatch(
    await (await running.page()).text(),
    /"setInternetAccess":/u,
  );
});

test("ANY transport templates admit real HTTP methods and still recheck the Release", async () => {
  const host = await fixture({
    capabilities: ["agent.send"],
    adapters: [
      {
        id: "agent.send",
        permission: "agent.send",
        version: 1,
        base: "/agents/",
        routes: routes().all("/:agentId/sessions/*", agent(), (context) =>
          context.json({
            agent: context.req.param("agentId"),
            method: context.req.method,
          }),
        ),
        methods: {
          open: { kind: "transport", method: "ANY", path: ":agentId/sessions" },
        },
      },
    ],
  });
  const request = (method) =>
    host.app.request("https://oyster.test/agents/amber/sessions/one/messages", {
      method,
      headers: { "X-Oyster-Installation": "capability-fixture" },
    });
  for (const method of ["GET", "POST", "DELETE"]) {
    const response = await request(method);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { agent: "amber", method });
  }
  await host.removeDeclaration();
  assert.equal((await request("POST")).status, 403);
});

test("nested transport routes recheck the declaring installation", async () => {
  const host = await fixture({
    capabilities: ["agent.read"],
    adapters: [
      {
        id: "agent.read",
        permission: "agent.read",
        version: 1,
        base: "/agent-door/",
        routes: routes().get(
          "/session/sessions",
          owner("direct-or-app"),
          (context) => context.json({ sessions: [] }),
        ),
        methods: {
          open: { kind: "transport", method: "GET", path: "session" },
        },
      },
    ],
  });
  const request = () =>
    host.app.request(
      "https://oyster.test/agent-door/session/sessions?agentId=amber",
      {
        headers: { "X-Oyster-Installation": "capability-fixture" },
      },
    );
  assert.equal((await request()).status, 200);
  await host.removeDeclaration();
  assert.equal((await request()).status, 403);
});

test("overlapping Agent routes use an admitted capability without widening read authority", async () => {
  const agentRoutes = routes().all("/:agentId/sessions", agent(), (context) =>
    context.json({ ok: true }),
  );
  const host = await fixture({
    capabilities: ["agent.read"],
    adapters: [
      {
        id: "agent.manage",
        permission: "agent.manage",
        version: 1,
        base: "/agents/",
        routes: agentRoutes,
        methods: {
          open: { kind: "transport", method: "ANY", path: ":agentId/sessions" },
        },
      },
      {
        id: "agent.read",
        permission: "agent.read",
        version: 1,
        base: "/agents/",
        routes: agentRoutes,
        methods: {
          open: { kind: "transport", method: "GET", path: ":agentId/sessions" },
        },
      },
    ],
  });
  const request = (method) =>
    host.app.request("https://oyster.test/agents/amber/sessions", {
      method,
      headers: { "X-Oyster-Installation": "capability-fixture" },
    });
  assert.equal((await request("GET")).status, 200);
  assert.equal((await request("POST")).status, 403);
});

/** Oyster's own Agent capabilities over a host that records what reached it. */
async function agentHost(capabilities) {
  const reached = [];
  const agents = new Proxy(
    {},
    {
      get: (_target, name) => () => {
        reached.push(name);
        return Promise.resolve({ archived: true, revision: 1 });
      },
    },
  );
  const host = await fixture({
    capabilities,
    adapters: agentCapabilities(agents),
  });
  return {
    reached,
    request: (method, path) =>
      host.app.request(`https://oyster.test/${path}`, {
        method,
        headers: { "X-Oyster-Installation": "capability-fixture" },
      }),
  };
}

test("an App's Agent transport never carries a call another capability declares", async () => {
  const own = ["agent.read", "agent.send"];
  const host = await agentHost(own);
  const calls = agentCapabilities({}).flatMap((capability) =>
    own.includes(capability.id)
      ? []
      : Object.values(capability.methods).filter(({ kind }) => kind === "json"),
  );
  assert.ok(calls.some(({ path }) => path === "agents/:agentId/archive"));
  for (const { method, path } of calls) {
    const address = path.replaceAll(/:\w+/gu, "amber");
    const response = await host.request(method, address);
    assert.equal(response.status, 403, `${method} ${address}`);
  }
  assert.deepEqual(host.reached, []);
});

test("an encoded path is the call it decodes to", async () => {
  const host = await agentHost(["agent.send"]);
  for (const path of [
    "agents/amber/%61rchive",
    "agents/amber/unarchiv%65",
    "%61gents/amber/archive",
    "agents/amber/archive/",
    "agents/amber//archive",
  ])
    assert.notEqual((await host.request("POST", path)).status, 200, path);
  assert.deepEqual(
    host.reached.filter((name) => name === "setArchived"),
    [],
  );
});

test("an App that manages Agents archives and restores them", async () => {
  const host = await agentHost(["agent.manage"]);
  for (const operation of ["archive", "unarchive"])
    assert.equal(
      (await host.request("POST", `agents/amber/${operation}`)).status,
      200,
    );
  assert.deepEqual(host.reached, ["setArchived", "setArchived"]);
});

test("the Agent list offers Archive only where the App may manage the Agent", async () => {
  const listed = [
    { agentId: "amber", name: "Amber" },
    { agentId: "birch", name: "Birch" },
  ];
  const offers = async (capabilities, selected, path = "agents") => {
    const host = await fixture({
      capabilities,
      selected,
      adapters: agentCapabilities({
        offerStarter: () => Promise.resolve(),
        list: () => Promise.resolve(listed),
      }),
    });
    const response = await host.app.request(`https://oyster.test/${path}`, {
      headers: { "X-Oyster-Installation": "capability-fixture" },
    });
    assert.equal(response.status, 200);
    return (await response.json()).map((item) => item.mayArchive);
  };
  const both = ["agent.list", "agent.manage"];
  const amber = { "agent.manage": [{ kind: "agent", id: "amber" }] };
  for (const path of ["agents", "archived-agents"]) {
    assert.deepEqual(await offers(["agent.list"], {}, path), [false, false]);
    assert.deepEqual(await offers(both, amber, path), [true, false]);
    assert.deepEqual(await offers(both, {}, path), [true, true]);
  }
});

test("an App approved only to list Agents cannot read the archived ones", async () => {
  const views = [];
  const host = await fixture({
    capabilities: ["agent.list"],
    operations: { "agent.list": ["route:agent.list:list"] },
    adapters: agentCapabilities({
      offerStarter: () => Promise.resolve(),
      list: (options) => {
        views.push(options.archived);
        return Promise.resolve([]);
      },
    }),
  });
  const read = (path) =>
    host.app.request(`https://oyster.test/${path}`, {
      headers: { "X-Oyster-Installation": "capability-fixture" },
    });
  assert.equal((await read("archived-agents")).status, 403);
  assert.equal((await read("agents?archived=true")).status, 200);
  assert.deepEqual(views, [false]);
});

test("capability routes recheck the installation's current Release declaration", async () => {
  const host = await fixture();
  const admitted = await host.request();
  assert.equal(admitted.status, 200);
  assert.deepEqual(await admitted.json(), { entries: [] });
  await host.removeDeclaration();
  assert.equal((await host.request()).status, 403);
});

test("a file read declaration cannot authorize writes on the shared files mount", async () => {
  const fileSource = {
    read: async () => new globalThis.TextEncoder().encode("draft"),
    readStream: async () => ({
      body: new globalThis.Response("draft").body,
      total: 5,
      length: 5,
    }),
    write: async () => {
      throw new Error("Undeclared writes must not reach storage");
    },
    list: async () => {
      throw new Error("Undeclared listings must not reach storage");
    },
    mkdir: async () => {
      throw new Error("Undeclared mkdir must not reach storage");
    },
    replace: async () => {
      throw new Error("Undeclared replace must not reach storage");
    },
  };
  const host = await fixture({
    fileSource,
    capabilities: ["computer.readFile"],
  });
  const headers = { "X-Oyster-Installation": "capability-fixture" };
  const read = await host.app.request(
    "https://oyster.test/files/content?path=/draft.md",
    { headers },
  );
  assert.equal(read.status, 200);
  assert.equal(await read.text(), "draft");
  for (const [method, path] of [
    ["PUT", "content?path=/draft.md"],
    ["GET", "list?path=/"],
    ["POST", "mkdir"],
    ["POST", "replace"],
  ]) {
    assert.equal(
      (
        await host.app.request(`https://oyster.test/files/${path}`, {
          method,
          headers,
        })
      ).status,
      403,
    );
  }
  assert.equal(
    (await host.app.request("https://oyster.test/files/content?path=/draft.md"))
      .status,
    403,
  );
});

test("pages offer a capability only when declared and admitted, and never anonymously", async () => {
  const admitted = await fixture();
  assert.match(
    await (await admitted.page()).text(),
    /"capabilities":\[\{"id":"computer.list","version":1,"base":"\/probe\/","methods":\{"list":\{"kind":"json","method":"POST","path":"list"\}\}\}\]/u,
  );
  for (const options of [{ declared: false }, { admitted: false }]) {
    const refused = await fixture(options);
    assert.match(await (await refused.page()).text(), /"capabilities":\[\]/u);
    assert.equal((await refused.request()).status, 403);
  }
  const anonymous = await fixture({
    authenticate: () => Promise.resolve({ kind: "refused", status: 401 }),
  });
  assert.equal((await anonymous.page()).status, 401);
  assert.equal((await anonymous.request()).status, 401);
});

test("a file change stream ends once the App, the key or its Computer access is gone", async () => {
  const keyGrants = [
    { capability: "computer.use", targets: { kind: "all" } },
    { capability: "apps.use", targets: { kind: "all" } },
  ];
  const keys = new Map();
  let revision = 0;
  const unreached = async () => {
    throw new Error("A change stream reads no file");
  };
  const open = async (end) => {
    keys.set("key", {
      keyId: "key",
      owner: "owner",
      grantVersion: 1,
      grants: keyGrants,
    });
    const host = await fixture({
      capabilities: ["computer.list"],
      computerId: "workspace",
      authenticate: async () => ({
        kind: "admitted",
        principal: { actor: { kind: "team-key", keyId: "key" } },
      }),
      liveKey: async (keyId) => keys.get(keyId) ?? null,
      fileSource: {
        read: unreached,
        readStream: unreached,
        write: unreached,
        list: unreached,
        mkdir: unreached,
        replace: unreached,
        // Every wait sees a new revision, so each read is one frame.
        revision: async () => ({ kind: "revision", revision: ++revision }),
      },
    });
    const response = await host.app.request(
      "https://oyster.test/files/changes/events",
      { headers: { "X-Oyster-Installation": "capability-fixture" } },
    );
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    assert.match(
      new globalThis.TextDecoder().decode((await reader.read()).value),
      /^event: revision\ndata: \{"revision":\d+\}\n\n$/u,
    );
    end(host);
    // The frame after the change is never sent: the stream ends.
    assert.deepEqual(await reader.read(), { done: true, value: undefined });
  };
  await open((host) => host.disable());
  await open(() => keys.delete("key"));
  await open(() =>
    keys.set("key", {
      keyId: "key",
      owner: "owner",
      grantVersion: 2,
      grants: keyGrants.filter((grant) => grant.capability !== "computer.use"),
    }),
  );
});

test("a Computer permission limited to other Computers does not reach this one", async () => {
  const limited = (computerId) =>
    fixture({
      computerId,
      selected: { "computer.list": [{ kind: "computer", id: "amber" }] },
    });
  assert.equal((await (await limited("amber")).request()).status, 200);
  assert.equal((await (await limited("birch")).request()).status, 403);
});
