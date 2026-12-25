// Who gets a retained shell back, on a real container Computer: the production
// root with two installed Shed Apps, driven through /computer/terminal.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { log } from "node:console";
import { mkdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { installRelease } from "@fungi.computer/oyster/pack";
import { starterRelease } from "./starter-release.fixture.mjs";
import {
  nativeAppClient,
  nativeWorkflowRoot,
  until,
} from "./workflow-native.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: repository,
})
  .toString()
  .trim();
// The Worker's own output: a refused upgrade states its cause only there.
const workerLog = `${root}.botanical/computer-terminal-owner.log`;
await mkdir(`${root}.botanical`, { recursive: true });
const host = await nativeWorkflowRoot({
  workerLog,
  root,
  prefix: "terminal-owner-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "terminal-owner-artifacts",
  computer: "platform-container",
});

/** One terminal socket of an installed App, with everything it printed. */
function open(installationId) {
  const url = new URL("/computer/terminal", host.origin);
  url.protocol = "ws:";
  url.search = new globalThis.URLSearchParams({
    oysterInstallation: installationId,
    session: "one",
    cols: "80",
    rows: "24",
  }).toString();
  const socket = new globalThis.WebSocket(url, {
    headers: { ...host.auth, Origin: host.tenantOrigin },
  });
  socket.binaryType = "arraybuffer";
  const shell = { socket, text: "", opened: false, code: null };
  socket.addEventListener("open", () => {
    shell.opened = true;
  });
  socket.addEventListener("message", ({ data }) => {
    // Binary frames are terminal bytes; text frames are control JSON.
    shell.text +=
      data instanceof globalThis.ArrayBuffer
        ? new globalThis.TextDecoder().decode(data)
        : String(data);
  });
  socket.addEventListener("close", ({ code }) => {
    shell.code = code;
  });
  return shell;
}
const shows = (shell, pattern) =>
  until(
    () => shell.text,
    (text) => pattern.test(text),
    `terminal ${String(pattern)}`,
    120_000,
  );
/** What the terminal socket and the Worker said, for a shell that never came. */
const silence = async (shell) =>
  [
    `opened ${String(shell.opened)}, close ${String(shell.code)}`,
    ...(await readFile(workerLog, "utf8"))
      .split("\n")
      .filter((line) =>
        /computer\/terminal|Computer (runtime|container)/u.test(line),
      )
      .slice(-10),
  ].join("\n");
/** A ready shell from one upgrade: a close or a silence is a fault to report. */
const connect = async (installationId) => {
  const shell = open(installationId);
  try {
    await until(
      () => ({ closed: shell.code !== null, text: shell.text }),
      ({ closed, text }) => closed || /"type":"ready"/u.test(text),
      `${installationId} terminal`,
      120_000,
    );
    assert.equal(shell.code, null, `${installationId} closed before ready`);
  } catch (cause) {
    throw new Error(await silence(shell), { cause });
  }
  return shell;
};
/** Run one line and wait for what it prints. */
async function run(shell, line, printed) {
  shell.socket.send(new globalThis.TextEncoder().encode(`${line}\r`));
  await shows(shell, printed);
}
async function close(shell) {
  shell.socket.close();
  await delay(2_000);
}

try {
  await host.ready();
  const { approve } = nativeAppClient(host.origin, host.auth, {
    key: host.key,
  });
  const directory = await starterRelease({
    repository,
    installationId: "shed",
    revision,
  });
  for (const installationId of ["shed", "shed-two"]) {
    const installed = await installRelease({
      directory,
      url: host.origin,
      key: host.key,
      installationId,
    });
    assert.equal(installed.status, 201, `${installationId} installation`);
    await approve(installationId);
  }

  const first = await connect("shed");
  await run(first, "KEPT=alive-$((40+2)); echo set-$KEPT", /set-alive-42/u);
  await close(first);

  const again = await connect("shed");
  await run(again, "echo back-[$KEPT]", /back-\[alive-42\]/u);
  await close(again);
  log("The same member and App got their shell back");

  const other = await connect("shed-two");
  await run(other, "echo other-[$KEPT]", /other-\[\]/u);
  await close(other);
  log("Another App using the same session id got its own shell");
} finally {
  await host.close();
}
