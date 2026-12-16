import { deliverCloudflareAlarms } from "@fungi.computer/shiitake/testing";
import { it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import { botanicalAgentExtensions } from "@fungi.computer/shiitake-extensions/roster";
import { parkedSetupRequestLaw } from "../../../shiitake-extensions/test/fixtures/parked-setup.js";
import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";

it.each([false, true])(
  "Oyster runs independent person work with setup parked (explicit wait: %s)",
  (explicitWait) =>
    parkedSetupRequestLaw(explicitWait, async ({ model, tools }) => {
      const database = new DatabaseSync(":memory:");
      const tasks: Promise<unknown>[] = [];
      const state = agentDurableObjectState(() => 0);
      Object.assign(
        state.storage,
        cloudflareStorageFixture(fromNodeSqlite(database)),
      );
      Object.assign(state, {
        waitUntil: (task: Promise<unknown>) => {
          tasks.push(task);
        },
      });
      class SetupAgent extends StandaloneAgentBase {
        protected hostFor(): never {
          return unavailable();
        }
        protected override shiitakeOptions() {
          return Promise.resolve({
            instructions: {
              load: () =>
                Promise.resolve({
                  revision: "setup-test",
                  text: "Help the person.",
                }),
            },
            extensions: botanicalAgentExtensions,
            tools,
            model: {
              acquire: () =>
                Promise.resolve({ ...model, release: () => Promise.resolve() }),
            },
          });
        }
        client() {
          return this.shiitake();
        }
        close() {
          return this.closeShiitake();
        }
      }
      const agent = new SetupAgent(state, agentEnv());
      const stopAlarms = deliverCloudflareAlarms(state, () => agent.alarm());
      const client = await agent.client();
      return {
        session: client.session("setup"),
        send: async (text, requestId) => {
          await client
            .session("setup")
            .command({ type: "prompt", text, requestId, delivery: "followUp" });
        },
        drain: async () => {
          for (const task of tasks) await task;
        },
        close: async () => {
          stopAlarms();
          for (const task of tasks) await task;
          await agent.close();
          database.close();
        },
      };
    }),
);
