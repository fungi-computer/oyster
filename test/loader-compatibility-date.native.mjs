// Native proof of what the pinned workerd does with a guest compatibility date
// (named-computer-refusals-optin slice 0). A tiny root Worker asks the real
// Worker Loader for a guest dated each probe date and answers with the guest's
// reply or the loader's own refusal. Run with the npm Oyster's wrangler.
/* global URL, fetch, setTimeout, console, process, AbortSignal */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { appComputerNamedRefusalsDate } from "@fungi.computer/agar/computer-contracts";

const root = fileURLToPath(new URL("../", import.meta.url));
// The cap below was measured on this wrangler (and its workerd). A different
// one means the cap has moved: measure it again before trusting this test.
const measuredWrangler = "4.159.0";
const installedWrangler = JSON.parse(
  await readFile(`${root}node_modules/wrangler/package.json`, "utf8"),
).version;
assert.equal(
  installedWrangler,
  measuredWrangler,
  `wrangler is ${installedWrangler}, not ${measuredWrangler}: re-measure the cap`,
);
await mkdir(`${root}.botanical`, { recursive: true });
const work = await mkdtemp(`${root}.botanical/loader-date-`);
// workerd 1.20261109.1 (the npm Oyster's wrangler 4.159.0) refuses a guest date
// past "the newest date supported by this server binary", 2026-11-16 here.
const newest = "2026-11-16";
const beyond = "2026-11-17";
const far = "2027-06-01";
// The cutover date the Hub gates named refusals on must boot on this Oyster.
const dates = [
  "2026-09-04",
  "2026-09-25",
  appComputerNamedRefusalsDate,
  "2026-11-09",
  newest,
  beyond,
  far,
];
const mustBoot = dates.length - 2;

await writeFile(
  `${work}/root.mjs`,
  `export default {
  async fetch(request, env) {
    const date = new URL(request.url).searchParams.get("date");
    try {
      const worker = env.LOADER.get("date-" + date, () => ({
        compatibilityDate: date,
        mainModule: "guest.js",
        modules: { "guest.js": "export default { fetch() { return new Response('booted'); } }" },
        env: {},
        globalOutbound: null,
      }));
      const reply = await worker.getEntrypoint().fetch("http://guest/");
      return Response.json({ date, booted: true, body: await reply.text() });
    } catch (cause) {
      return Response.json({ date, booted: false, error: String(cause?.message ?? cause) });
    }
  },
};
`,
);
await writeFile(
  `${work}/wrangler.json`,
  JSON.stringify({
    name: "loader-date-proof",
    main: `${work}/root.mjs`,
    compatibility_date: "2026-09-04",
    worker_loaders: [{ binding: "LOADER" }],
  }),
);
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const { port } = socket.address();
await new Promise((resolve) => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const wrangler = spawn(
  `${root}node_modules/.bin/wrangler`,
  [
    "dev",
    "--inspector-port",
    "0",
    "--config",
    `${work}/wrangler.json`,
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--persist-to",
    `${work}/state`,
  ],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: process.env },
);
let output = "";
wrangler.stdout.on("data", (chunk) => (output += chunk));
wrangler.stderr.on("data", (chunk) => (output += chunk));
const stopped = new Promise((resolve) => wrangler.once("exit", resolve));
try {
  const results = {};
  for (let attempt = 0; ; attempt += 1) {
    try {
      const probe = await fetch(`${origin}/?date=${dates[0]}`, {
        signal: AbortSignal.timeout(2000),
      });
      results[dates[0]] = await probe.json();
      break;
    } catch (cause) {
      if (attempt > 60) throw new Error("wrangler did not start", { cause });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  for (const date of dates.slice(1))
    results[date] = await (await fetch(`${origin}/?date=${date}`)).json();
  console.log(JSON.stringify(results, null, 2));
  for (const date of dates.slice(0, mustBoot))
    assert.equal(
      results[date].booted,
      true,
      `${date} boots: ${JSON.stringify(results[date])}`,
    );
  for (const date of [beyond, far]) {
    assert.equal(results[date].booted, false, `${date} is refused`);
    assert.match(
      results[date].error,
      /newest date supported by this server binary is "2026-11-16"/u,
    );
  }
  console.log(
    `PASS guests dated up to ${newest} boot on the pinned workerd; ${beyond} and later are refused with the binary's own message`,
  );
} catch (cause) {
  console.error(output);
  throw cause;
} finally {
  wrangler.kill("SIGTERM");
  await stopped;
  await rm(work, { recursive: true, force: true });
}
