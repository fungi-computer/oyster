/* global document, fetch */
// A real browser signed in to a real standalone Oyster: a page served from
// another port of the same machine (same site, different origin) cannot change
// anything through the owner's session, on each kind of route; the Oyster's own
// page still can.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { error, log } from "node:console";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { chromium } from "playwright/test";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { nativeWorkflowRoot } from "./workflow-native.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const host = await nativeWorkflowRoot({
  root,
  prefix: "same-origin-browser-",
  main: "landed-push-root.fixture.ts",
  artifactBucket: "same-origin-browser-app-artifacts",
  computer: null,
  ai: true,
});
const refusal = {
  error: "origin_mismatch",
  message: "This request didn't come from your Oyster's page.",
};
// One route of each kind: member(), app(), owner direct-or-app and direct, the Git door.
const targets = [
  ["member()", "/apps/probe/calls/other/method"],
  ["app()", "/apps/probe/methods/save"],
  ["owner direct-or-app", "/api/installations/probe/workflows/webhooks"],
  ["owner direct", "/api/model-keys"],
  ["the Git door", "/git/probe/repo.git/git-receive-pack"],
];
let browser;
let other;
try {
  await host.ready();
  other = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>another page</title>");
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherOrigin = `http://127.0.0.1:${other.address().port}`;
  const ports = [...portsOf(host.origin), other.address().port];
  browser = await launchIsolatedChromium(chromium, ports);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${host.origin}/login`);
  await page.getByLabel("Owner key").fill(host.key);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.goto(host.origin);
  const signedIn = await page.evaluate(
    async () => (await fetch("/api/model-keys")).status,
  );
  assert.equal(signedIn, 200, "the browser holds the owner's session");

  // The owner's key typed into a Git address reaches the door, which answers
  // 401 because no such installation exists. Chromium reports that as a
  // rejected login and does not remember it; owner-same-origin.test.mjs covers
  // a request that carries a remembered one.
  const remember = await context.newPage();
  await assert.rejects(
    remember.goto(
      `http://owner:${host.key}@${new URL(host.origin).host}/git/probe/repo.git/info/refs?service=git-upload-pack`,
    ),
    /ERR_INVALID_AUTH_CREDENTIALS/u,
  );
  await remember.close();

  // A form on another port of the same machine posts to each route.
  for (const [kind, path] of targets) {
    // Each in its own tab of the same session: the Git door's refusal asks the
    // browser for credentials, which leaves its tab waiting.
    const tab = await context.newPage();
    await tab.goto(`${otherOrigin}/`);
    const answered = tab.waitForResponse(
      (response) => response.url() === `${host.origin}${path}`,
    );
    await tab.evaluate(
      async ([action]) => {
        const form = document.createElement("form");
        form.method = "POST";
        form.action = action;
        form.enctype = "text/plain";
        const field = document.createElement("input");
        field.name = "{}";
        field.value = "";
        form.append(field);
        document.body.append(form);
        form.submit();
      },
      [`${host.origin}${path}`],
    );
    const answer = await answered;
    assert.equal(answer.status(), 403, `${kind} ${path}`);
    assert.deepEqual(await answer.json(), refusal, `${kind} ${path}`);
    assert.equal(
      await answer.headerValue("www-authenticate"),
      null,
      `${kind} ${path} asks for no credentials`,
    );
    await tab.close();
  }

  // The Oyster's own page still makes a change, and it succeeds.
  await page.goto(host.origin);
  const own = await page.evaluate(async () => {
    const response = await fetch("/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Own page", requestId: "own-page-agent" }),
    });
    return response.status;
  });
  assert.equal(own, 200, "the owner's own page can still make a change");
  log(
    `PASS cross-port refusal on ${targets.length} route kinds; own page change ${own}`,
  );
} catch (cause) {
  error(host.output());
  throw cause;
} finally {
  await browser?.close();
  await new Promise((resolve) => (other ? other.close(resolve) : resolve()));
  await host.close();
}
void process;
