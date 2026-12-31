import type { SettingsAction } from "@fungi.computer/agar/settings";
import { channelsActions } from "@fungi.computer/agar/settings/channels";
import { computersActions } from "@fungi.computer/agar/settings/computers";
import { connectionsActions } from "@fungi.computer/agar/settings/connections";
import { keysActions } from "@fungi.computer/agar/settings/keys";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import { expect, it } from "vitest";
import * as z from "zod";
import { addressKey } from "@fungi.computer/nacre/app-directory";
import { appPermissionActions } from "@fungi.computer/nacre/app-permissions/settings-actions";
import {
  OysterRouteRefusal,
  readRoute,
  type OysterCalls,
} from "../src/settings-rail/answer.js";
import { appsAnswers } from "../src/settings-rail/apps.js";
import { channelsAnswers } from "../src/settings-rail/channels.js";
import { computersAnswers } from "../src/settings-rail/computers.js";
import { connectionsAnswers } from "../src/settings-rail/connections.js";
import { keysAnswers } from "../src/settings-rail/keys.js";
import { modelKeyReasons } from "../src/settings-rail/reasons.js";
import { vaultAnswers } from "../src/settings-rail/vault.js";

const answers = [
  ...appsAnswers,
  ...computersAnswers,
  ...channelsAnswers,
  ...vaultAnswers,
  ...keysAnswers,
  ...connectionsAnswers,
];
const directory = {
  computerContext: "owner-fleet",
  apps: [],
  roles: {},
};
const studio = { computerId: "computer_studio", name: "Studio" };
const website = {
  bindingId: "web_1",
  agentId: "agent_1",
  lifecycle: "active",
  authorityVersion: 2,
  selector: { provider: "web", siteKey: "site_1", origins: ["shop.test"] },
  persona: "Kind",
};
const discord = {
  bindingId: "discord_1",
  agentId: "agent_1",
  lifecycle: "active",
  authorityVersion: 1,
  selector: {
    provider: "discord",
    applicationId: "12345678901234567",
    publicKey: "public",
    guildIds: ["12345678901234568"],
    channelIds: [],
  },
  persona: "",
};
const key = {
  keyId: "key_1",
  name: "Deploys",
  grants: [],
  grantVersion: 1,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: 1,
};
const defaultChoice = {
  keySource: "workers-ai",
  model: { providerId: "workers-ai", modelId: "standard" },
};
const models = {
  defaultChoice,
  agents: [{ agentId: "agent_1", name: "Gardener", choice: defaultChoice }],
  catalogs: {},
  providers: [{ id: "openai", label: "OpenAI", accountId: false }],
  models: "ready",
};

/** Answer one action over routes that reply with these bodies. */
async function perform<Input, Output>(
  action: SettingsAction<Input, Output>,
  input: Input,
  replies: Readonly<Record<string, Response>>,
) {
  const sent: { route: string; query?: unknown; body?: unknown }[] = [];
  const oyster: OysterCalls = {
    request: (
      path,
      schema,
      { method = "GET", query, body, ...expected } = {},
    ) => {
      const route = `${method} ${path.path}`;
      if (method !== "GET")
        sent.push({
          route,
          ...(query !== undefined && { query }),
          ...(body !== undefined && { body }),
        });
      const reply = replies[route];
      if (reply === undefined) throw new Error(`Nothing answers ${route}`);
      return readRoute(reply.clone(), schema, expected);
    },
  };
  const found = answers.find((entry) => entry.action.name === action.name);
  if (found === undefined) throw new Error(`${action.name} is not answered`);
  const output = await found.run({
    // Through text, as an App's request arrives.
    input: z.json().parse(JSON.parse(JSON.stringify(input))),
    oyster,
    requestId: "request_1",
    caller: { installationId: "settings" },
  });
  return { output, sent };
}
const computers = {
  "GET /api/workbench/directory": Response.json(directory),
  "GET /api/workbench/computers": Response.json({
    computers: [studio],
    nextOffset: null,
  }),
};

it("reads websites and changes only the one that was named", async () => {
  const held = {
    embedOrigin: "https://oyster.test",
    missing: { host: "server", chat: [], check: [] },
    agents: [{ agentId: "agent_1", name: "Gardener" }],
    websites: [{ ...website, internalNote: "not for the App" }],
  };
  expect(
    await perform(
      channelsActions.list,
      {},
      { "GET /api/websites": Response.json(held) },
    ),
  ).toEqual({
    sent: [],
    output: {
      embedOrigin: held.embedOrigin,
      missing: held.missing,
      channels: [{ binding: website, delivery: null }],
    },
  });
  expect(
    await perform(
      channelsActions.updateWebsite,
      { bindingId: "web_1", expectedVersion: 2, lifecycle: "suspended" },
      { "PUT /api/websites/web_1": Response.json({ binding: website }) },
    ),
  ).toEqual({
    sent: [
      {
        route: "PUT /api/websites/web_1",
        body: { expectedVersion: 2, lifecycle: "suspended" },
      },
    ],
    output: { binding: website },
  });
  expect(
    await perform(
      channelsActions.createWebsite,
      { agentId: "agent_1", origins: ["shop.test"], persona: "Kind" },
      { "POST /api/websites": Response.json({ binding: website }) },
    ),
  ).toMatchObject({
    sent: [
      {
        body: {
          agentId: "agent_1",
          selector: { provider: "web", origins: ["shop.test"] },
          persona: "Kind",
        },
      },
    ],
  });
});

it("never gives an App a Discord application's bot token", async () => {
  const { output } = await perform(
    channelsActions.discordApplications,
    {},
    {
      "GET /api/discord": Response.json({
        interactionsOrigin: "https://oyster.test",
        agents: [],
        discords: [{ ...discord, botToken: "synthetic-canary" }],
      }),
    },
  );
  expect(output).toMatchObject({ applications: [discord] });
  expect(JSON.stringify(output)).not.toContain("synthetic-canary");
});

it("lists stored keys for one owner, with no value among them", async () => {
  const { output } = await perform(
    vaultActions.read,
    {},
    {
      ...computers,
      "GET /api/agent-models": Response.json(models),
      "GET /api/setup": Response.json({ media: "missing" }),
      "GET /api/vault": Response.json({
        coverage: { state: "complete" },
        credentials: [],
        modelKeys: [
          {
            keyId: "model_1",
            provider: "openai",
            label: "Studio",
            createdAt: 1,
            apiKey: "synthetic-canary",
          },
        ],
      }),
    },
  );
  expect(output).toMatchObject({
    role: { manageTeam: true, managePersonal: true },
    scopes: ["team"],
    modelKeys: [{ keyId: "model_1", scope: "team", baseUrl: null }],
    subjects: {
      agents: [{ id: "agent_1", name: "Gardener" }],
      computers: [{ id: "computer_studio", name: "Studio" }],
    },
    images: "missing",
  });
  expect(JSON.stringify(output)).not.toContain("synthetic-canary");
});

it("lets one Agent or Computer use a secret, and takes it back", async () => {
  const path = "/api/vault/credentials/secret_1/subjects/agent/agent_1";
  const input = {
    connectionId: "secret_1",
    subject: { kind: "agent" as const, id: "agent_1" },
  };
  for (const [allowed, method] of [
    [true, "PUT"],
    [false, "DELETE"],
  ] as const)
    expect(
      await perform(
        vaultActions.changeAccess,
        { ...input, allowed },
        { [`${method} ${path}`]: Response.json({}) },
      ),
    ).toEqual({ sent: [{ route: `${method} ${path}` }], output: {} });
});

it("lists remote services without a token, and changes one Agent's use of one", async () => {
  const service = {
    connectionId: "mcp_1",
    name: "linear",
    label: "Linear",
    kind: "mcp",
    url: "https://mcp.linear.test/mcp",
    auth: "token",
    state: "connected",
    grants: [{ agentId: "agent_1", access: "all" }],
  };
  const held = {
    callbackUrl: null,
    agents: [{ agentId: "agent_1", name: "Gardener" }],
  };
  const listed = await perform(
    connectionsActions.list,
    {},
    {
      "GET /api/connections": Response.json({
        ...held,
        connections: [{ ...service, bearer: "not for the App" }],
      }),
    },
  );
  expect(listed.output).toEqual({ ...held, connections: [service] });
  const route = "/api/connections/mcp_1/agents/agent_1";
  const use = { connectionId: "mcp_1", agentId: "agent_1" };
  expect(
    await perform(
      connectionsActions.changeAccess,
      { ...use, access: "read" },
      { [`PUT ${route}`]: Response.json({}) },
    ),
  ).toEqual({
    sent: [{ route: `PUT ${route}`, body: { access: "read" } }],
    output: {},
  });
  expect(
    await perform(
      connectionsActions.changeAccess,
      { ...use, access: null },
      { [`DELETE ${route}`]: Response.json({}) },
    ),
  ).toEqual({ sent: [{ route: `DELETE ${route}` }], output: {} });
});

it("says in words why a stored value could not be changed", async () => {
  const route = "/api/vault/credentials/secret_1";
  await expect(
    perform(
      vaultActions.revoke,
      { connectionId: "secret_1", expectedVersion: 3 },
      {
        [`DELETE ${route}`]: Response.json(
          { error: "conflict" },
          { status: 409 },
        ),
      },
    ),
  ).rejects.toEqual(
    new OysterRouteRefusal(
      409,
      "That credential changed since you opened it. Reload the page.",
      "conflict",
    ),
  );
});

it("passes on a provider's own answer to a key", async () => {
  const refused = Response.json(
    { error: "key_rejected", message: "OpenAI refused this key (401)." },
    { status: 422 },
  );
  await expect(
    readRoute(refused, z.null(), { reasons: modelKeyReasons }),
  ).rejects.toEqual(
    new OysterRouteRefusal(
      422,
      "OpenAI refused this key (401).",
      "key_rejected",
    ),
  );
});

it("puts an Agent on a stored key's model, or back on this Oyster's default", async () => {
  const replies = {
    "GET /api/agent-models": Response.json(models),
    "PUT /api/agent-models/agent_1": Response.json({}),
  };
  const chosen = { keyId: "model_1", provider: "openai", modelId: "worker" };
  expect(
    await perform(
      vaultActions.chooseAgentModel,
      { agentId: "agent_1", model: chosen },
      replies,
    ),
  ).toMatchObject({
    sent: [
      {
        body: {
          keySource: "byok",
          keyId: "model_1",
          model: { providerId: "openai", modelId: "worker" },
        },
      },
    ],
  });
  expect(
    await perform(
      vaultActions.chooseAgentModel,
      { agentId: "agent_1", model: null },
      replies,
    ),
  ).toMatchObject({ sent: [{ body: defaultChoice }] });
});

it("ends a key under the App's own request id", async () => {
  const input = { requestId: "revoke_1", keyId: "key_1" };
  expect(
    await perform(keysActions.revoke, input, {
      "POST /api/keys/revoke": Response.json({ key: { ...key, revokedAt: 2 } }),
    }),
  ).toEqual({
    sent: [{ route: "POST /api/keys/revoke", body: input }],
    output: {
      key: { ...key, revokedAt: 2 },
      delivery: { state: "unaffected", outstanding: 0 },
    },
  });
});

it("restarts only the runtime the owner saw", async () => {
  const route = "POST /api/computers/computer_studio/start";
  expect(
    await perform(
      computersActions.restart,
      { computerId: "computer_studio", runtimeId: "run_1" },
      { [route]: Response.json({}) },
    ),
  ).toEqual({
    sent: [
      {
        route,
        body: {
          operation: "restart",
          runtimeId: "run_1",
          confirmUnsavedFileLoss: true,
        },
      },
    ],
    output: { kind: "requested" },
  });
});

const losing = {
  unsavedFiles: { paths: ["/workspace/notes.txt"], total: 1 },
  confirmation: "list_1",
  repeated: false,
};

it("asks before a Stop loses files, and then loses only what the owner agreed to", async () => {
  const route = "POST /api/computers/computer_studio/stop";
  const { output } = await perform(
    computersActions.stop,
    { computerId: "computer_studio" },
    {
      [route]: Response.json(
        { error: "unsaved_files", runtimeId: "run_1", ...losing },
        { status: 409 },
      ),
    },
  );
  expect(output).toEqual({
    kind: "loses-files",
    runtimeId: "run_1",
    ...losing,
  });
  expect(
    await perform(
      computersActions.stop,
      {
        computerId: "computer_studio",
        agreed: {
          runtimeId: "run_1",
          losingFiles: "list_1",
          losingOthers: true,
        },
      },
      { [route]: Response.json({ state: "sleeping" }) },
    ),
  ).toEqual({
    sent: [
      {
        route,
        query: {
          runtimeId: "run_1",
          losingFiles: "list_1",
          losingOthers: "true",
        },
      },
    ],
    output: { kind: "stopped" },
  });
});

it("asks before a Restart loses changes", async () => {
  const restart = (refusal: Response) =>
    perform(
      computersActions.restart,
      { computerId: "computer_studio", runtimeId: "run_1" },
      {
        "POST /api/computers/computer_studio/start": refusal,
      },
    ).then(({ output }) => output);
  await expect(
    restart(
      Response.json(
        { error: "save_failed", lastSavedAt: null },
        { status: 503 },
      ),
    ),
  ).resolves.toEqual({ kind: "unsaved", lastSavedAt: null });
  await expect(
    restart(
      Response.json({ error: "unsaved_files", ...losing }, { status: 409 }),
    ),
  ).resolves.toEqual({ kind: "loses-files", ...losing });
  await expect(
    restart(Response.json({ error: "no_runtime" }, { status: 503 })),
  ).rejects.toThrow("This Computer has no runtime.");
});

it("switches one setting of one Computer", async () => {
  const { setKeepAwake, setInternetAccess } = computersActions;
  for (const [action, name] of [
    [setKeepAwake, "keep-awake"],
    [setInternetAccess, "internet-access"],
  ] as const) {
    const route = `PUT /api/computers/computer_studio/${name}`;
    expect(
      await perform(
        action,
        { computerId: "computer_studio", enabled: false },
        { [route]: Response.json({ enabled: false }) },
      ),
    ).toEqual({
      sent: [{ route, body: { enabled: false } }],
      output: { enabled: false },
    });
  }
});

const installedGrove = {
  ...directory,
  apps: [
    {
      address: { kind: "installation", installationId: "grove" },
      installationId: "grove",
      surfaceId: "grove",
      appId: "app_grove",
      displayName: "Grove",
      releaseId: "rel_grove",
      authorityVersion: 1,
      enforcement: null,
      handlers: [],
      roles: [],
      declaredCapabilities: [],
      commands: [],
      gills: [],
      availability: "available",
      surface: null,
      surfacePath: "/apps/grove",
      override: null,
      permission: null,
    },
  ],
};
const groveKey = addressKey({
  kind: "installation",
  installationId: "grove",
});

it("copies an App through this Oyster's own fork route", async () => {
  expect(
    await perform(
      appPermissionActions.fork,
      { appKey: groveKey },
      {
        "GET /api/workbench/directory": Response.json(installedGrove),
        "POST /api/apps/forks": Response.json({
          kind: "forked",
          appId: "app_copy",
          repository: "grove-copy",
        }),
      },
    ),
  ).toEqual({
    sent: [
      {
        route: "POST /api/apps/forks",
        body: { platformAppId: "app_grove", requestId: "request_1" },
      },
    ],
    output: { appId: "app_copy", repository: "grove-copy" },
  });
});

it("says why this Oyster made no copy", async () => {
  await expect(
    perform(
      appPermissionActions.fork,
      { appKey: groveKey },
      {
        "GET /api/workbench/directory": Response.json(installedGrove),
        "POST /api/apps/forks": Response.json(
          {
            kind: "refused",
            code: "source_private",
            message: "Its maker keeps the source private.",
          },
          { status: 403 },
        ),
      },
    ),
  ).rejects.toMatchObject({
    message: "Its maker keeps the source private.",
    code: "source_private",
  });
});

it("refuses hosted Fungi models on Oyster without making any model choice request", async () => {
  await expect(
    perform(
      vaultActions.chooseAgentModel,
      { agentId: "agent_1", model: { provider: "@fungi", modelId: "sol" } },
      {},
    ),
  ).rejects.toMatchObject({
    status: 400,
    message: "Fungi platform models are only available on the hosted Hub.",
  });
});
