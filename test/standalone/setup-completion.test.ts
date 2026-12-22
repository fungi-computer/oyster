import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { expect, it } from "vitest";
import {
  AgentDirectory,
  standaloneAgents,
} from "../../src/standalone/agents.js";
import { modelKeyRoutes } from "../../src/agents.js";
import { serveHost } from "../../src/authorization.js";
import { agentDurableObjectState, agentEnv } from "./agent-do-state.fixture.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";

const owner = {
  actor: { kind: "member", memberId: "owner" },
  role: "owner",
} as const;

it("publishes pending setup for a fresh Oyster, without mistaking older Agents for a first launch", async () => {
  const database = new DatabaseSync(":memory:");
  const state = agentDurableObjectState(() => 0);
  Object.defineProperty(state, "storage", {
    value: {
      ...state.storage,
      ...cloudflareStorageFixture(fromNodeSqlite(database)),
      list: () => Promise.resolve(new Map()),
    },
  });
  const env = agentEnv();
  const directory = new AgentDirectory(state, env);
  Object.defineProperty(env, "AGENT_DIRECTORY", {
    configurable: true,
    value: { getByName: () => directory },
  });
  const agents = standaloneAgents(env);
  const host = serveHost(
    modelKeyRoutes(agents),
    () => Promise.resolve({ kind: "admitted", principal: owner }),
    {
      liveKey: () => Promise.resolve(null),
      appToolPolicy: () => null,
      publicOrigin: null,
    },
  );
  const facts = async () => {
    const response = await host.fetch(
      new Request("https://oyster.test/api/setup"),
    );
    expect(response.status).toBe(200);
    return response.json();
  };
  try {
    expect(await facts()).toMatchObject({
      completion: "pending",
      models: "missing",
    });
    // Same persisted directory after a restart: no transient UI flag owns setup.
    const reopened = new AgentDirectory(state, env);
    Object.defineProperty(env, "AGENT_DIRECTORY", {
      configurable: true,
      value: { getByName: () => reopened },
    });
    expect(await facts()).toMatchObject({ completion: "pending" });
    Object.defineProperty(env, "AI", { value: {} });
    expect(await facts()).toMatchObject({
      completion: "pending",
      models: "ready",
    });
    const existing = directory.create(
      "Existing",
      "existing",
      owner,
      "owner-direct",
    );
    expect(await facts()).toMatchObject({ completion: "unknown" });
    directory.recordArchive(existing.agentId, true, 1);
    expect(directory.list()).toEqual([]);
    expect(await facts()).toMatchObject({ completion: "unknown" });
  } finally {
    database.close();
  }
});
