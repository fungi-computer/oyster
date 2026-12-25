// A file written by a detached background job, with no terminal attached and no
// further request, survives the Computer going idle: Oyster saves it and then
// stops the container. Real workerd (wrangler dev), a real platform container
// and the production standalone root, with the real idle window, so this takes
// about twelve minutes. A local platform never ends an idle container itself,
// so only Oyster's own save and stop can finish the wait.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { log } from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { URL, fileURLToPath } from "node:url";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { teamComputerSchema } from "@fungi.computer/nacre/workbench";
import { proofContainerDockerfile } from "../../../../tooling/proof-containers/proof-janitor.mjs";
import { nativeWorkflowRoot } from "./workflow-native.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

const host = await nativeWorkflowRoot({
  root,
  prefix: "computer-idle-native-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "computer-idle-native-artifacts",
  computer: "platform-container",
});
// Only this process's Computers: the labels the fixture puts on their image.
const owner = /LABEL (\S+?)="([^"]+)"/u.exec(
  proofContainerDockerfile("oyster-workflows-native", ""),
);
assert.ok(owner, "the proof image names its owner");
const mine = `label=${owner[1]}=${owner[2]}`;
const started = Date.now();
const seconds = () =>
  `t+${String(Math.round((Date.now() - started) / 1_000))}s`;

async function createComputer(name) {
  const response = await globalThis.fetch(`${host.origin}/api/computers`, {
    method: "POST",
    headers: {
      ...host.auth,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name, requestId: name.replaceAll(" ", "-") }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return teamComputerSchema.parse(await response.json()).computerId;
}

/** One MCP program, as an Agent's client runs it; its own failure is returned. */
async function execute(operation) {
  const client = new Client(
    { name: "Oyster idle save proof", version: "1" },
    { capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler("elicitation/create", () => ({
    action: "accept",
    content: { approve: true },
  }));
  const transport = new StreamableHTTPClientTransport(
    new URL(`${host.origin}/mcp`),
    {
      requestInit: { headers: host.auth },
    },
  );
  await client.connect(transport);
  try {
    const result = await client.callTool(
      {
        name: "execute",
        arguments: {
          code: `try { const reply = await ${operation}; return "ok " + JSON.stringify(reply); } catch (cause) { return "failed " + String(cause); }`,
        },
      },
      { timeout: 300_000 },
    );
    return host.redact(result.content.map((part) => part.text ?? "").join(""));
  } finally {
    await transport.terminateSession();
    await client.close();
  }
}

async function select(computerId) {
  const response = await globalThis.fetch(
    `${host.origin}/api/computers/selected`,
    {
      method: "PUT",
      headers: {
        ...host.auth,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ computerId }),
    },
  );
  assert.equal(response.status, 200, await response.clone().text());
}

async function start(command) {
  const reply = await execute(
    `env.computers.workspace.start_process(${JSON.stringify({ command, cwd: "/workspace" })})`,
  );
  log(`${seconds()} start_process: ${reply.slice(0, 600)}`);
  assert.match(reply, /^"?ok /u, reply);
}

// Reads on the engine, so the proof itself is no activity on the Computer.
const computers = () =>
  execFileSync("docker", ["ps", "--quiet", "--filter", mine], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
const files = (container) =>
  execFileSync("docker", ["exec", container, "ls", "/workspace"], {
    encoding: "utf8",
  }).split("\n");
/** What `file` holds in the container; "" when it is not there. */
const contents = (container, file) =>
  files(container).includes(file)
    ? execFileSync("docker", ["exec", container, "cat", `/workspace/${file}`], {
        encoding: "utf8",
      })
    : "";

/** The container holding `file`: a name only this run writes. */
async function containerHolding(file) {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const found = computers().find((id) => files(id).includes(file));
    if (found !== undefined) return found;
    await delay(1_000);
  }
  throw new Error(`No Computer container holds ${file}`);
}

async function scenario(run) {
  await select(await createComputer("Idle proof"));
  const foreground = `foreground-${run}.txt`;

  await start(
    `echo foreground > ${foreground}; nohup sh -c 'sleep 30; echo background > background.txt' >/dev/null 2>&1 & true`,
  );
  const container = await containerHolding(foreground);
  log(`${seconds()} process started; container ${container} is running`);
  await delay(45_000);
  assert.equal(contents(container, "background.txt"), "background\n");
  log(`${seconds()} the background job wrote its file inside the Computer`);

  while (computers().includes(container)) {
    assert.ok(Date.now() - started < 20 * 60_000, "the container never ended");
    await delay(5_000);
  }
  log(`${seconds()} the idle Computer's container ended`);

  const woke = `woke-${run}.txt`;
  await start(`echo woke > ${woke}`);
  const next = await containerHolding(woke);
  assert.notEqual(next, container);
  const listed = contents(next, foreground) + contents(next, "background.txt");
  log(`${seconds()} woken Computer reads: ${JSON.stringify(listed)}`);
  assert.equal(
    listed,
    "foreground\nbackground\n",
    "a file written in the background was lost when the Computer went idle",
  );
  log(`${seconds()} PASS both files are there after the Computer woke`);
}

try {
  await host.ready();
  const run = randomUUID();
  await scenario(run);
} catch (cause) {
  log(host.redact(host.output()).slice(-20_000));
  throw cause;
} finally {
  await host.close();
}
