// @vitest-environment jsdom
import { keysActions } from "@fungi.computer/agar/settings/keys";
import { channelsActions } from "@fungi.computer/agar/settings/channels";
import { connectionsActions } from "@fungi.computer/agar/settings/connections";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import { permissionCatalog } from "@fungi.computer/nacre/app-permissions";
import { appPermissionActions } from "@fungi.computer/nacre/app-permissions/settings-actions";
import type {
  SettingsAnswer,
  SettingsAsk,
} from "@fungi.computer/agar/settings";
import { setTimeout } from "node:timers/promises";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import * as z from "zod";
import { createSettingsQuestions } from "../../src/page/settings-questions.js";
import * as offered from "../../src/settings-rail/offered.js";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const canary = "synthetic-secret-canary";
const windows: AbortController[] = [];
afterEach(() => {
  act(() => {
    for (const window of windows.splice(0)) window.abort();
  });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("draws every question this Oyster tells the App it can ask", () => {
  const page = createSettingsQuestions();
  expect(
    offered.questions.filter((question) => !page.offers(question)),
  ).toEqual([]);
});

it.each(["web", "discord"] as const)(
  "widens a %s channel only from the owner's host window",
  async (provider) => {
    const binding = {
      bindingId: "binding-front",
      agentId: "agent-front",
      selector:
        provider === "web"
          ? {
              provider,
              siteKey: "site-front",
              origins: ["https://ferns.example"],
            }
          : {
              provider,
              applicationId: "123456789012345678",
              publicKey: "a".repeat(64),
              guildIds: ["223456789012345678"],
              channelIds: ["323456789012345678"],
            },
      lifecycle: "active",
      authorityVersion: 8,
      persona: "",
      outsideAccess: "chat",
    };
    const path = `/api/${provider === "web" ? "websites" : "discord"}/${binding.bindingId}`;
    const { sent, answer } = await ask(
      channelsActions.outsideAccess.name,
      { bindingId: binding.bindingId, provider },
      {
        [`GET ${path}`]: () => Response.json({ binding }),
        [`PUT ${path}`]: () => Response.json({ binding }),
      },
    );
    await shown("What people outside your Team can do");
    expect(document.body.textContent).toContain(
      "Visitors may learn what is written in this Agent's instructions. Keep secrets out of them.",
    );
    expect(sent).toEqual([]);
    const select = document.querySelector<HTMLSelectElement>(
      'select[name="outsideAccess"]',
    );
    expect(select?.value).toBe("chat");
    act(() => {
      if (!select) throw new Error("Missing access choice");
      select.value = "everything";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await press("Save access");
    await expect(answer).resolves.toEqual({ outcome: "done" });
    expect(sent).toMatchObject([
      {
        route: `PUT ${path}`,
        body: { expectedVersion: 8, outsideAccess: "everything" },
      },
    ]);
  },
);

it("does not accept an access choice supplied by the App", async () => {
  const { sent, answer } = await ask(
    channelsActions.outsideAccess.name,
    {
      bindingId: "binding-front",
      provider: "web",
      outsideAccess: "everything",
    },
    {},
  );
  await expect(answer).resolves.toMatchObject({ outcome: "refused" });
  expect(sent).toEqual([]);
});

/** Ask over routes that answer like this; anything else is a mistake. */
async function ask(
  question: SettingsAsk["question"],
  input: SettingsAsk["input"],
  routes: Readonly<Record<string, () => Response>>,
) {
  const sent: { route: string; body: unknown; requestId: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((target, init) => {
      const { pathname } = new URL(
        target instanceof Request ? target.url : target,
        document.baseURI,
      );
      const route = `${init?.method ?? "GET"} ${pathname}`;
      const body = z.string().safeParse(init?.body);
      if (body.success)
        sent.push({
          route,
          body: JSON.parse(body.data),
          requestId: new Headers(init?.headers).get("x-request-id"),
        });
      const answer = routes[route];
      if (answer === undefined) throw new Error(`Nothing answers ${route}`);
      return Promise.resolve(answer());
    }),
  );
  const window = new AbortController();
  windows.push(window);
  let resolve!: (answer: SettingsAnswer) => void;
  const answer = new Promise<SettingsAnswer>((settle) => {
    resolve = settle;
  });
  // Inside `act` until it has loaded, so the form is drawn in one go.
  await act(async () => {
    void createSettingsQuestions()
      .ask({ question, input }, window.signal)
      .then(resolve);
    await setTimeout(10);
  });
  return { sent, answer };
}
const shown = (words: string) =>
  vi.waitFor(() => {
    expect(document.body.textContent).toContain(words);
  });
async function type(name: string, value: string) {
  const field = await vi.waitFor(() => {
    const found = document.querySelector(
      `input[name="${name}"], textarea[name="${name}"]`,
    );
    if (found === null) throw new Error(`There is no ${name}`);
    return found;
  });
  act(() => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(name: string) {
  const button = await vi.waitFor(() => {
    const found = [...document.querySelectorAll("button")].find(
      ({ textContent, disabled }) => textContent === name && !disabled,
    );
    if (found === undefined) throw new Error(`Nobody can press ${name}`);
    return found;
  });
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

/** What Oyster answers about models; by default nothing is connected yet. */
const modelSources =
  (
    runsOn: Readonly<{
      models: string;
      defaultChoice: Readonly<{ keySource: string; keyId?: string }>;
    }>,
  ) =>
  () =>
    Response.json({
      providers: [{ id: "openai", label: "OpenAI", accountId: false }],
      ...runsOn,
    });
const providers = modelSources({
  models: "missing",
  defaultChoice: { keySource: "workers-ai" },
});
const typeModelKey = async () => {
  await type("label", "Studio");
  await type("apiKey", canary);
};

it("stores a model key itself and tells the App only that it is done", async () => {
  const { sent, answer } = await ask(
    vaultActions.addModelKey.name,
    {},
    {
      "GET /api/agent-models": providers,
      "POST /api/model-keys": () => Response.json({ apiKey: canary }),
    },
  );
  await vi.waitFor(() => {
    expect(document.activeElement?.getAttribute("name")).toBe("provider");
  });
  await typeModelKey();
  await press("Add model key");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([
    {
      route: "POST /api/model-keys",
      body: { provider: "openai", label: "Studio", apiKey: canary },
    },
  ]);
});

it("keeps the window open with the reason when Oyster refuses", async () => {
  const { answer } = await ask(
    vaultActions.addModelKey.name,
    {},
    {
      "GET /api/agent-models": providers,
      "POST /api/model-keys": () =>
        Response.json({ error: "custody_unavailable" }, { status: 503 }),
    },
  );
  await typeModelKey();
  await press("Add model key");
  await shown("This instance has no credential key.");
  await press("Cancel");
  await expect(answer).resolves.toEqual({ outcome: "cancelled" });
});

it("connects a model from its provider and key alone, and says the provider's own reason", async () => {
  const reason =
    "OpenAI rejected this key (401). Check that you copied all of it and that it still works there.";
  let refused = true;
  const { sent, answer } = await ask(
    vaultActions.connectModel.name,
    {},
    {
      "GET /api/agent-models": providers,
      "POST /api/model-keys": () =>
        refused
          ? Response.json(
              { error: "key_rejected", message: reason },
              { status: 422 },
            )
          : Response.json({}),
    },
  );
  expect(document.querySelector('input[name="label"]')).toBeNull();
  await type("apiKey", canary);
  await press("Connect");
  await shown(reason);
  refused = false;
  await press("Connect");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent.at(-1)).toMatchObject({
    route: "POST /api/model-keys",
    body: { provider: "openai", label: "OpenAI", apiKey: canary },
  });
});

it.each([
  {
    now: "nothing",
    models: "missing",
    defaultChoice: { keySource: "workers-ai" },
    says: "Your Agents run on it from now on, except those set to a model of their own.",
  },
  {
    now: "the gateway",
    models: "ready",
    defaultChoice: { keySource: "ai-gateway" },
    says: "Agents without a model of their own stay on this Oyster's AI Gateway. This key is saved too;",
  },
  {
    now: "Workers AI",
    models: "ready",
    defaultChoice: { keySource: "workers-ai" },
    says: "Agents without a model of their own stay on Cloudflare Workers AI. This key is saved too;",
  },
  {
    now: "an earlier key",
    models: "ready",
    defaultChoice: { keySource: "byok", keyId: "key_2" },
    says: "Agents without a model of their own stay on your stored key “Studio”. This key is saved too;",
  },
])(
  "says what Agents run on once a key is connected beside $now",
  async ({ models, defaultChoice, says }) => {
    await ask(
      vaultActions.connectModel.name,
      {},
      {
        "GET /api/agent-models": modelSources({ models, defaultChoice }),
        "GET /api/model-keys": () =>
          Response.json({
            keys: [
              { keyId: "key_1", label: "Another" },
              { keyId: "key_2", label: "Studio" },
            ],
          }),
      },
    );
    await shown(says);
    expect(document.body.textContent.includes("from now on")).toBe(
      models === "missing",
    );
  },
);

it("never says a lost change was refused", async () => {
  vi.spyOn(console, "error").mockReturnValue(undefined);
  const { answer } = await ask(
    vaultActions.addModelKey.name,
    {},
    {
      "GET /api/agent-models": providers,
      "POST /api/model-keys": () => new Response("", { status: 502 }),
    },
  );
  await typeModelKey();
  await press("Add model key");
  await expect(answer).resolves.toMatchObject({ outcome: "unconfirmed" });
});

const secret = {
  connectionId: "secret_1",
  name: "stripe",
  label: "Stripe",
  kind: "secret",
  origin: "https://api.stripe.com",
  destinations: [{ host: "api.stripe.com", methods: ["GET"] }],
  credential: "value",
  placement: "bearer",
  state: "active",
  version: 4,
  subjects: [],
};

it("replaces the value of the secret as it is now, and tells the App nothing of it", async () => {
  const { sent, answer } = await ask(
    vaultActions.replaceCredential.name,
    { connectionId: "secret_1" },
    {
      "GET /api/vault": () => Response.json({ credentials: [secret] }),
      "PUT /api/vault/credentials/secret_1": () =>
        Response.json({ secret: canary }),
    },
  );
  await shown("Stripe");
  await type("value", canary);
  await press("Replace value");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([
    { body: { expectedVersion: 4, secret: canary } },
  ]);
});

it("changes the sites of the secret as it is now", async () => {
  const { sent, answer } = await ask(
    vaultActions.changeSites.name,
    { connectionId: "secret_1" },
    {
      "GET /api/vault": () => Response.json({ credentials: [secret] }),
      "PUT /api/vault/credentials/secret_1": () => Response.json({}),
    },
  );
  await shown("Stripe");
  await press("Save sites");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([
    {
      body: {
        expectedVersion: 4,
        destinations: [{ host: "api.stripe.com", methods: ["GET"] }],
      },
    },
  ]);
});

it("shows a new key once, and gives the App only its name", async () => {
  let nameFree = false;
  const { answer } = await ask(
    keysActions.create.name,
    {},
    {
      "GET /api/workbench/directory": () =>
        Response.json({
          apps: [],
          roles: {},
          computer: { computerId: "computer_1", name: "Studio" },
        }),
      "GET /api/repos": () => Response.json({ repos: [] }),
      "POST /api/keys": () =>
        !nameFree
          ? Response.json({ error: "conflict" }, { status: 409 })
          : Response.json({
              plaintext: canary,
              key: {
                keyId: "key_1",
                name: "deploys",
                grants: [],
                grantVersion: 1,
                expiresAt: null,
                revokedAt: null,
                lastUsedAt: null,
                createdAt: 1,
              },
            }),
    },
  );
  const allowed = await vi.waitFor(() => {
    const found = document.querySelector('input[aria-label^="Use Computers"]');
    if (!(found instanceof HTMLInputElement))
      throw new Error("Computers can't be allowed");
    return found;
  });
  act(() => {
    allowed.click();
  });
  await type("name", "My laptop");
  await press("Create key");
  await shown("Another key has this name");
  nameFree = true;
  await type("name", "deploys");
  await press("Create key");
  await shown(canary);
  await press("I copied the key");
  const told = await answer;
  expect(told).toEqual({
    outcome: "done",
    result: { keyId: "key_1", name: "deploys" },
  });
  expect(document.body.textContent).not.toContain(canary);
});

it("connects a remote service itself, and refuses an address without https", async () => {
  const { sent, answer } = await ask(
    connectionsActions.addService.name,
    {},
    {
      "GET /api/connections": () => Response.json({ callbackUrl: null }),
      "POST /api/connections": () => Response.json({ authorizeUrl: null }),
    },
  );
  await type("name", "notes");
  await type("url", "http://notes.example/mcp");
  await type("bearer", canary);
  await press("Add service");
  await shown("Use the server's https:// address");
  expect(sent).toEqual([]);
  await type("url", "https://notes.example/mcp");
  await press("Add service");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([
    {
      body: {
        name: "notes",
        url: "https://notes.example/mcp",
        bearer: canary,
      },
    },
  ]);
});

it("asks for a token or an OAuth app, never both", async () => {
  const { sent, answer } = await ask(
    connectionsActions.addService.name,
    {},
    {
      "GET /api/connections": () =>
        Response.json({ callbackUrl: "https://oyster.example/callback" }),
      "POST /api/connections": () => Response.json({ authorizeUrl: null }),
    },
  );
  const fields = () =>
    [...document.querySelectorAll("input")].map(({ name }) => name);
  await type("name", "notes");
  await type("url", "https://notes.example/mcp");
  await type("bearer", canary);
  expect(fields()).toEqual(["name", "url", "bearer"]);
  const choice = document.querySelector<HTMLSelectElement>(
    'select[name="signIn"]',
  );
  act(() => {
    if (choice === null) throw new Error("There is no Authorization");
    choice.value = "oauth";
    choice.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(fields()).toEqual(["name", "url", "clientId", "clientSecret"]);
  await press("Add service");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([{ body: { bearer: null, oauth: {} } }]);
});

it("closes without adding a service", async () => {
  const { sent, answer } = await ask(
    connectionsActions.addService.name,
    {},
    {
      "GET /api/connections": () => Response.json({ callbackUrl: null }),
    },
  );
  await press("Cancel");
  await expect(answer).resolves.toEqual({ outcome: "cancelled" });
  expect(sent).toEqual([]);
});

it("says at the name that it is taken, and keeps the form open", async () => {
  await ask(
    connectionsActions.addService.name,
    {},
    {
      "GET /api/connections": () => Response.json({ callbackUrl: null }),
      "POST /api/connections": () =>
        Response.json({ error: "duplicate_name" }, { status: 409 }),
    },
  );
  await type("name", "notes");
  await type("url", "https://notes.example/mcp");
  await press("Add service");
  await shown("This name is already used. Choose another.");
  const name = document.querySelector('input[name="name"]');
  expect(name?.getAttribute("aria-invalid")).toBe("true");
  const alerts = [
    ...document.querySelectorAll('[role="alert"][aria-hidden="false"]'),
  ];
  expect(alerts).toHaveLength(1);
  expect(name?.closest(".caps-field")?.contains(alerts[0] ?? null)).toBe(true);
  expect(document.querySelector('input[name="bearer"]')).not.toBeNull();
});

it("adds a Discord application once, also when the first try failed", async () => {
  let tries = 0;
  const binding = {
    bindingId: "discord_1",
    agentId: "agent_1",
    lifecycle: "active",
    authorityVersion: 1,
    persona: "",
    selector: {
      provider: "discord",
      applicationId: "12345678901234567",
      publicKey: "a".repeat(64),
      guildIds: ["12345678901234568"],
      channelIds: [],
    },
  };
  const { sent, answer } = await ask(
    channelsActions.addDiscordApplication.name,
    {},
    {
      "GET /api/discord": () =>
        Response.json({ agents: [{ agentId: "agent_1", name: "Gardener" }] }),
      "POST /api/discord": () => {
        tries += 1;
        return tries === 1
          ? Response.json({ error: "limit" }, { status: 409 })
          : Response.json({ binding });
      },
    },
  );
  await type("applicationId", "12345678901234567");
  await type("publicKey", "a".repeat(64));
  await type("botToken", canary);
  await type("guilds", "12345678901234568");
  await press("Add Discord");
  await shown("This Oyster holds as many sealed credentials as it can.");
  await press("Retry saved request");
  await expect(answer).resolves.toEqual({
    outcome: "done",
    result: { bindingId: "discord_1" },
  });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]?.requestId).toBeTruthy();
});

const digest = `sha256:${"a".repeat(64)}`;
const notesPage = (approvedGrants: readonly z.core.util.JSONType[] = []) =>
  Response.json({
    storeGeneration: "generation_1",
    installationId: "notes",
    appId: "app_notes",
    appName: "Notes",
    artifactDigest: digest,
    canEdit: true,
    update: null,
    updateNeedsActivation: false,
    appCalls: [],
    resources: [{ kind: "agent", id: "agent_1", label: "Gardener" }],
    permissions: {
      authority: {
        authorityVersion: 1,
        declaredOperationsDigest: digest,
        approvedGrants,
        approval: null,
      },
      declaredOperations: {
        artifactDigest: digest,
        digest,
        capabilities: [
          { capability: "agent.send", operations: ["send"], fingerprints: {} },
        ],
      },
    },
  });
const mayAsk = (kind: "agent" | "computer", id: string) => ({
  appKey: "installation:notes",
  changes: [
    {
      capability: "agent.send",
      grant: { operations: ["send"], resources: [{ kind, id }] },
    },
  ],
});

it("names an Agent by this Oyster's own name for it", async () => {
  await ask(
    appPermissionActions.confirmPermissions.name,
    mayAsk("agent", "agent_1"),
    { "GET /api/installations/notes/grants": () => notesPage() },
  );
  await shown("Only for: Gardener.");
  expect(document.body.textContent).not.toContain("agent_1");
});

it.each([
  ["agent", "Fungi says this App is safe"],
  ["computer", "agent_1"],
] as const)(
  "refuses an unknown %s before any window opens",
  async (kind, id) => {
    const { answer, sent } = await ask(
      appPermissionActions.confirmPermissions.name,
      mayAsk(kind, id),
      { "GET /api/installations/notes/grants": () => notesPage() },
    );
    await expect(answer).resolves.toEqual({
      outcome: "refused",
      reason:
        "This change names a Computer or Agent that this Oyster doesn't have. Nothing was changed.",
    });
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(sent).toEqual([]);
  },
);

it("says that a deleted Agent leaves the list, without its id", async () => {
  const saved = {
    capability: "agent.send",
    capabilityApproved: true,
    operations: ["send"],
    fingerprints: { send: "send" },
    resources: [{ kind: "agent", id: "agent_gone" }],
  };
  await ask(
    appPermissionActions.confirmPermissions.name,
    mayAsk("agent", "agent_1"),
    { "GET /api/installations/notes/grants": () => notesPage([saved]) },
  );
  await shown("Only for: Gardener.");
  await shown(
    "A deleted Agent no longer exists and is removed from this list.",
  );
  expect(document.body.textContent).not.toContain("agent_gone");
});

/** The owner looks at the page, so its buttons unlock after their short wait. */
const inFront = () => vi.spyOn(document, "hasFocus").mockReturnValue(true);

it("removes an App once the owner confirms, with its data kept", async () => {
  inFront();
  const { answer, sent } = await ask(
    appPermissionActions.remove.name,
    { appKey: "installation:notes" },
    {
      "GET /api/installations/notes/grants": () => notesPage(),
      "PUT /api/installations/notes/status": () => Response.json({}),
    },
  );
  await shown("Remove “Notes”?");
  await shown("“Notes” stops. Its data stays, and adding it back restores it.");
  expect(sent).toEqual([]);
  await press("Remove");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([
    {
      route: "PUT /api/installations/notes/status",
      body: { status: "disabled" },
    },
  ]);
});

it("says why the desktop can't be removed", async () => {
  const reason = "This App is your desktop. Choose another desktop first.";
  inFront();
  await ask(
    appPermissionActions.remove.name,
    { appKey: "installation:notes" },
    {
      "GET /api/installations/notes/grants": () => notesPage(),
      "PUT /api/installations/notes/status": () =>
        Response.json({ error: reason }, { status: 409 }),
    },
  );
  await press("Remove");
  await shown(reason);
});

it("names what an App may do again before it comes back", async () => {
  const approved = {
    capability: "agent.send",
    capabilityApproved: true,
    operations: ["send"],
    fingerprints: { send: "send" },
    resources: "tenant-scope",
  };
  inFront();
  const { answer, sent } = await ask(
    appPermissionActions.addBack.name,
    { appKey: "installation:notes" },
    {
      "GET /api/installations/notes/grants": () => notesPage([approved]),
      "PUT /api/installations/notes/status": () => Response.json({}),
    },
  );
  await shown("Add “Notes” back?");
  await shown("It comes back with its data, and may do this again:");
  await shown(permissionCatalog["agent.send"].description);
  await press("Add back");
  await expect(answer).resolves.toEqual({ outcome: "done" });
  expect(sent).toMatchObject([{ body: { status: "enabled" } }]);
});
