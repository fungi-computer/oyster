import { nativeMcpConnector } from "../native-mcp-client.fixture.mjs";
import { nativeWorkflowRoot } from "./workflow-native.fixture.mjs";
import assert from "node:assert/strict";
import console from "node:console";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import {
  computerProcessSchema,
  processListOutputSchema,
  listOutputSchema,
  readOutputSchema,
} from "@fungi.computer/computer-contract";

/* global fetch */

const root = fileURLToPath(new URL("../../", import.meta.url));
const host = await nativeWorkflowRoot({
  root,
  prefix: "mcp-fleet-",
  main: "mcp-fleet.native.fixture.ts",
  artifactBucket: "mcp-fleet-proof",
  computer: "platform-container",
  computerInstances: 2,
});
const { origin, key } = host;
const connect = nativeMcpConnector({ origin, name: "Oyster fleet isolation" });

async function execute(client, code) {
  const result = await client.execute(code);
  assert.notEqual(result.isError, true, host.redact(result.text));
  return JSON.parse(
    z.object({ text: z.string() }).parse(result.content[0]).text,
  );
}

// A fresh MCP catalog captures the owner's selected Computer, just as a new
// client does. All file and process calls still cross the real Computer grant.
async function select(computerId) {
  const response = await fetch(`${origin}/api/computers/selected`, {
    method: "PUT",
    headers: { ...host.auth, "Content-Type": "application/json" },
    body: JSON.stringify({ computerId }),
  });
  assert.equal(
    response.status,
    200,
    host.redact(await response.clone().text()),
  );
  assert.equal(
    z.object({ computerId: z.string() }).parse(await response.json())
      .computerId,
    computerId,
  );
}

try {
  await host.ready();
  const login = await fetch(`${origin}/login`);
  assert.equal(login.status, 200, await login.text());
  const owner = await nativeMcpConnector({
    origin,
    name: "Oyster fleet proof",
  })(key);
  try {
    const created = await owner.execute(
      'const a = await env.computers.create({name:"Fleet proof",requestId:"same-request"}); const b = await env.computers.create({name:"Fleet proof",requestId:"same-request"}); const list = await env.computers.list({}); const state = await env.computers.state({computerId:a.computer.computerId}); const start1 = await env.computers.start({computerId:a.computer.computerId}); const start2 = await env.computers.start({computerId:a.computer.computerId}); return {a,b,list,state,start1,start2}',
    );
    assert.notEqual(created.isError, true, created.text);
    const result = z
      .object({
        a: z.object({
          kind: z.literal("created"),
          requestId: z.string(),
          computer: z.object({ computerId: z.string() }),
        }),
        b: z.object({
          kind: z.literal("created"),
          requestId: z.string(),
          computer: z.object({ computerId: z.string() }),
        }),
        list: z.object({
          computers: z.array(z.object({ computerId: z.string() })),
        }),
        state: z.object({ state: z.string() }),
        start1: z.object({ state: z.string() }),
        start2: z.object({ state: z.string() }),
      })
      .parse(
        JSON.parse(
          z.object({ text: z.string() }).parse(created.content[0]).text,
        ),
      );
    assert.equal(result.a.requestId, "same-request");
    assert.deepEqual(result.b, result.a);
    assert.deepEqual(
      result.list.computers.map((entry) => entry.computerId),
      [result.a.computer.computerId],
    );
    assert.equal(result.state.state, "sleeping");
    assert.equal(result.start1.state, "running");
    assert.equal(result.start2.state, "running");
    assert.equal(owner.asked(), 4, "each fleet mutation requires confirmation");
    const page = await fetch(`${origin}/api/computers`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    assert.equal(page.status, 200, await page.clone().text());
    const inventory = z
      .object({
        computers: z.array(z.object({ name: z.string() })),
      })
      .parse(await page.json());
    assert.deepEqual(
      inventory.computers.map((entry) => entry.name),
      ["Fleet proof"],
    );

    const second = z
      .object({
        computer: z.object({ computerId: z.string() }),
      })
      .parse(
        await execute(
          owner,
          'return await env.computers.create({name:"Fleet B",requestId:"second-computer"})',
        ),
      );
    const aId = result.a.computer.computerId;
    const bId = second.computer.computerId;
    assert.notEqual(aId, bId);
    const startedB = await execute(
      owner,
      `return await env.computers.start(${JSON.stringify({ computerId: bId })})`,
    );
    assert.equal(startedB.state, "running");

    await select(aId);
    const a = await connect(key);
    try {
      const path = "/workspace/fleet-isolation.txt";
      const content = "only Computer A owns this file";
      await execute(
        a,
        `return await env.computers.workspace.write(${JSON.stringify({ path, content })})`,
      );
      assert.equal(
        readOutputSchema.parse(
          await execute(
            a,
            `return await env.computers.workspace.read(${JSON.stringify({ path })})`,
          ),
        ).content,
        content,
      );
      const process = computerProcessSchema.parse(
        await execute(
          a,
          'return await env.computers.workspace.start_process({command:"sleep 300",cwd:"/workspace"})',
        ),
      );
      assert.equal(process.state, "running");
      try {
        await select(bId);
        const b = await connect(key);
        try {
          const processes = processListOutputSchema.parse(
            await execute(
              b,
              "return await env.computers.workspace.list_processes({})",
            ),
          );
          assert.deepEqual(processes.processes, [], "B never sees A's process");
          const files = listOutputSchema.parse(
            await execute(
              b,
              'return await env.computers.workspace.list({path:"/workspace"})',
            ),
          );
          assert.equal(
            files.nextOffset,
            null,
            "inspect the whole fresh workspace",
          );
          assert.ok(
            !files.entries.some(
              (entry) => entry.name === "fleet-isolation.txt",
            ),
            "B never sees A's file",
          );
          // The same path on B has independent contents, not a shared backing.
          await execute(
            b,
            `return await env.computers.workspace.write(${JSON.stringify({ path, content: "only Computer B owns this file" })})`,
          );
          assert.equal(
            readOutputSchema.parse(
              await execute(
                b,
                `return await env.computers.workspace.read(${JSON.stringify({ path })})`,
              ),
            ).content,
            "only Computer B owns this file",
          );
        } finally {
          await b.close();
        }
        // Select A again: B's write must leave A's file and process intact.
        await select(aId);
        assert.equal(
          readOutputSchema.parse(
            await execute(
              a,
              `return await env.computers.workspace.read(${JSON.stringify({ path })})`,
            ),
          ).content,
          content,
        );
        const ownProcesses = processListOutputSchema.parse(
          await execute(
            a,
            "return await env.computers.workspace.list_processes({})",
          ),
        );
        assert.equal(
          ownProcesses.processes.find(({ id }) => id === process.id)?.state,
          "running",
        );
      } finally {
        await select(aId);
        await execute(
          a,
          `return await env.computers.workspace.kill_process(${JSON.stringify({ id: process.id })})`,
        );
      }
    } finally {
      await a.close();
    }
    console.log(
      "PASS Oyster MCP fleet: two real Computers; A's running process is absent on B; files at the same path stay independent",
    );
  } finally {
    await owner.close();
  }
} catch (error) {
  console.error(host.redact(host.output()));
  throw error;
} finally {
  await host.close();
}
