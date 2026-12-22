/* global Request, Headers, URL, URLSearchParams, fetch, document, getComputedStyle, innerWidth */
import { memoryOwnerSessions } from "./memory-owner-sessions.mjs";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { chromium } from "playwright";
import { z } from "zod";
import { launchIsolatedChromium } from "../../../tooling/proof-runner/isolated-chromium.mjs";
import { createOyster } from "../dist/host.js";
import { ownerKeyAuth } from "../dist/auth.js";
import { startSignInLink } from "../dist/standalone/sign-in-link.js";
import { computerHost } from "./computer-host.fixture.mjs";
import { homePageFixture } from "./home-page.fixture.mjs";

const base = "http://127.0.0.1:8787";
const key = "oooooooooooooooooooooooooooooooo";
const shots = resolve(
  process.env.OYSTER_HOST_PAGE_SHOTS ?? ".botanical/host-page-shots",
);
const cases = [
  [
    "permissions",
    "/api/installations/context-probe/grants",
    "Choose what this App can do.",
  ],
  ["root", "/", "Your Apps, all together."],
  ["empty", "/", "No Apps installed"],
  ["login", "/login", "Welcome."],
  ["login-invalid", "/login", "That key didn’t open it."],
  ["key-help", "/login/key-help", "Let’s find your key."],
  ["signing-in", null, "Opening your Oyster…"],
  ["not-found", "/missing", "Page not found"],
  ["server-error", "/apps/context-probe/", "That didn’t go through."],
  ["access-denied", "/apps/context-probe/", "This App is out of reach."],
  ["desktop-missing", "/", "Your desktop can’t open"],
];

test(
  "host pages: real document routes, desktop and 390px, plus degraded and sign-in journeys",
  { timeout: 120_000 },
  async (t) => {
    await mkdir(shots, { recursive: true });
    const browser = await launchIsolatedChromium(chromium, [], {
      headless: true,
    });
    const ownerHost = await computerHost(
      { actor: { kind: "member", memberId: "fixture" }, role: "owner" },
      null,
      { displayName: "Hello" },
    );
    const authHost = {
      ...ownerHost,
      auth: ownerKeyAuth(key, "owner", memoryOwnerSessions()),
    };
    const restrictedHost = await computerHost(
      { actor: { kind: "team-key", keyId: "ungranted" } },
      null,
    );
    const receipt = [];

    async function visit(
      state,
      path,
      { width = 1280, javascript = true, fail = null, scheme = "dark" } = {},
    ) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        deviceScaleFactor: 1,
        colorScheme: scheme,
        reducedMotion: "reduce",
        javaScriptEnabled: javascript,
      });
      const host =
        state === "access-denied"
          ? restrictedHost
          : state === "empty"
            ? {
                ...ownerHost,
                installations: {
                  ...ownerHost.installations,
                  list: async () => [],
                },
              }
            : state === "desktop-missing"
              ? { ...ownerHost, homeInstallationId: "missing" }
              : state === "server-error"
                ? {
                    ...ownerHost,
                    installations: {
                      ...ownerHost.installations,
                      get: () => {
                        throw new Error("fixture-private-build-diagnostic");
                      },
                    },
                  }
                : ["login", "login-invalid", "key-help", "signing-in"].includes(
                      state,
                    )
                  ? authHost
                  : ownerHost;
      const app =
        state === "shell-permissions"
          ? await homePageFixture({ approved: false })
          : createOyster(host);
      let helper;
      if (path === null) {
        helper = await startSignInLink({ oysterUrl: base, key });
      }
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (fail === "css" && url.pathname.endsWith(".css"))
          return route.abort();
        if (fail === "art" && /\.(json|avif)$/u.test(url.pathname))
          return route.abort();
        if (fail === "trace" && url.pathname.endsWith(".json"))
          return route.abort();
        let response;
        if (helper && url.origin === new URL(helper.url).origin)
          response = await fetch(request.url());
        else if (url.origin === base) {
          const headers = await request.allHeaders();
          // Exercise the invalid form's actual auth door, not a synthetic page.
          response =
            state === "login-invalid" &&
            url.pathname === "/login" &&
            request.isNavigationRequest()
              ? await app.request("/login", {
                  method: "POST",
                  headers: { Accept: "text/html" },
                  body: new URLSearchParams({ key: "wrong" }),
                })
              : await app.fetch(
                  new Request(request.url(), {
                    method: request.method(),
                    headers,
                    body: request.postDataBuffer(),
                  }),
                );
        } else return route.abort();
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      const page = await context.newPage();
      await page.goto(helper?.url ?? `${base}${path}`, {
        waitUntil: "networkidle",
      });
      await page.evaluate(() => document.fonts.ready);
      return {
        context,
        page,
        app,
        helper,
        close: async () => {
          await helper?.close();
          await context.close();
        },
      };
    }

    try {
      for (const [state, path, heading] of cases)
        for (const width of [1280, 390]) {
          await t.test(`${state} at ${width}px`, async () => {
            // The real single-use form's manual fallback is captured without JS;
            // automatic submission is proved separately below.
            const session = await visit(state, path, {
              width,
              javascript: state !== "signing-in",
            });
            try {
              const { page } = session;
              assert.equal(await page.locator("h1").innerText(), heading);
              // Header and footer keep the page's width, whatever the body holds.
              const bars = await page.evaluate(() => ({
                page: Math.min(1240, document.documentElement.clientWidth),
                widths: [
                  ...document.querySelectorAll(".page-header, .page-footer"),
                ].map((bar) => bar.getBoundingClientRect().width),
              }));
              assert.deepEqual(bars.widths, [bars.page, bars.page]);
              const pane = ["empty", "not-found", "desktop-missing"].includes(
                state,
              );
              if (pane) {
                // An absence in a pane: no card, a 16px fact, rows at most 32px,
                // and the block centred in the page on both axes.
                assert.equal(
                  await page.locator(".caps-trading-card").count(),
                  0,
                );
                const placed = await page.evaluate(() => {
                  const block = document
                    .querySelector(".pane-block")
                    .getBoundingClientRect();
                  const stage = document
                    .querySelector(".stage")
                    .getBoundingClientRect();
                  const rows = [...document.querySelectorAll(".pane-row")].map(
                    (row) => row.getBoundingClientRect().height,
                  );
                  return {
                    title: getComputedStyle(document.querySelector("h1"))
                      .fontSize,
                    rows,
                    horizontal: block.left + block.width / 2 - innerWidth / 2,
                    vertical:
                      block.top +
                      block.height / 2 -
                      (stage.top + stage.height / 2),
                  };
                });
                assert.equal(placed.title, "16px");
                assert.ok(placed.rows.length >= 1);
                assert.ok(placed.rows.every((height) => height <= 32));
                assert.ok(Math.abs(placed.horizontal) <= 2, "centred across");
                assert.ok(Math.abs(placed.vertical) <= 2, "centred down");
              } else {
                assert.ok(await page.locator(".caps-trading-card").isVisible());
                // The help card hugs its content instead of a fixed 5:7 plate.
                const card = await page
                  .locator(".caps-trading-card")
                  .evaluate((element) => ({
                    content: element.scrollHeight,
                    height: element.clientHeight,
                  }));
                assert.ok(
                  card.content <= card.height,
                  "the full card shows all of its content",
                );
                assert.equal(
                  await page.locator(".ability-steps li").count(),
                  3,
                );
              }
              assert.ok(
                await page
                  .locator(
                    state === "permissions"
                      ? "#oyster-consent a"
                      : pane
                        ? ".pane-row"
                        : ".actions a, .actions button",
                  )
                  .first()
                  .isVisible(),
              );
              if (state === "permissions") {
                // The editor stands a page gap clear of its heading and exit,
                // and the folded ids still open from the keyboard.
                await page.locator("#oyster-consent form").waitFor();
                const gaps = await page.evaluate(() => {
                  const box = (selector) =>
                    document.querySelector(selector).getBoundingClientRect();
                  const form = box("#oyster-consent form");
                  return [
                    form.top - box(".copy h2").bottom,
                    box("#oyster-consent a[href='/']").top - form.bottom,
                  ];
                });
                assert.ok(
                  gaps.every((gap) => gap >= 24),
                  `gaps ${gaps.join(", ")}`,
                );
                await page.locator("details.detail > summary").focus();
                await page.keyboard.press("Enter");
                assert.ok(
                  await page.locator("details.detail code").isVisible(),
                );
                await page.keyboard.press("Enter");
              }
              if (pane) {
                // No decorative art on a pane.
              } else if (state !== "signing-in")
                await page.locator(".ink-art[data-ready]").waitFor();
              else
                assert.ok(
                  await page
                    .locator(".ink-fallback")
                    .evaluate((img) => img.complete && img.naturalWidth > 0),
                );
              const metrics = await page.evaluate(() => ({
                headingFont: getComputedStyle(document.querySelector("h1"))
                  .fontFamily,
                monoFont: getComputedStyle(
                  document.querySelector(".eyebrow, .pane-meta, code") ??
                    document.body,
                ).fontFamily,
                background: getComputedStyle(document.body).backgroundColor,
                overflow: document.documentElement.scrollWidth > innerWidth,
              }));
              assert.match(metrics.headingFont, /Nunito/u);
              assert.match(metrics.monoFont, pane ? /./u : /Maple Mono/u);
              assert.notEqual(metrics.background, "rgba(0, 0, 0, 0)");
              assert.equal(metrics.overflow, false);
              const file = `${state}-${width === 390 ? "mobile" : "desktop"}.png`;
              const bytes = await page.screenshot({
                path: join(shots, file),
                fullPage: true,
                animations: "disabled",
              });
              receipt.push({
                state,
                width,
                file,
                sha256: createHash("sha256").update(bytes).digest("hex"),
                javascript: state !== "signing-in",
                ...metrics,
              });
            } finally {
              await session.close();
            }
          });
        }

      for (const scheme of ["dark", "light"])
        await t.test(
          `Shell privilege stays explicit without JS in ${scheme}`,
          async () => {
            const session = await visit(
              "shell-permissions",
              "/api/installations/desktop/grants",
              {
                width: 390,
                javascript: false,
                scheme,
              },
            );
            try {
              const { page } = session;
              assert.ok(
                await page
                  .getByText("Full access to your Team and every App", {
                    exact: true,
                  })
                  .isVisible(),
              );
              assert.ok(
                await page
                  .getByText("Only pick a shell you trust.", { exact: false })
                  .isVisible(),
              );
              assert.ok(
                await page
                  .getByText("Run as your Team's shell · Needs review", {
                    exact: true,
                  })
                  .isVisible(),
              );
              assert.ok(
                await page
                  .getByRole("link", { name: "Back to Apps", exact: true })
                  .isVisible(),
              );
              await page.screenshot({
                path: join(shots, `shell-permissions-no-js-${scheme}.png`),
                fullPage: true,
              });
            } finally {
              await session.close();
            }
          },
        );

      for (const mode of ["normal", "no-js", "css", "art"])
        await t.test(
          `permissions keep a keyboard exit and no grant mutation with ${mode}`,
          async () => {
            const path = "/api/installations/context-probe/grants";
            const session = await visit("permissions", path, {
              width: 390,
              javascript: mode !== "no-js",
              fail: mode,
            });
            try {
              const { page, app } = session;
              const before = await (
                await app.request(path, {
                  headers: { Accept: "application/json" },
                })
              ).json();
              const leave = page.getByRole("link", {
                name: "Back to Apps",
                exact: true,
              });
              await leave.waitFor();
              let focused = false;
              for (let tabs = 0; tabs < 80; tabs++) {
                await page.keyboard.press("Tab");
                focused = await leave.evaluate(
                  (element) => element === document.activeElement,
                );
                if (focused) break;
              }
              assert.ok(focused, "the exit is reachable by keyboard");
              await page.screenshot({
                path: join(shots, `permissions-${mode}.png`),
                fullPage: true,
              });
              await page.keyboard.press("Enter");
              await page.waitForURL(base + "/");
              const after = await (
                await app.request(path, {
                  headers: { Accept: "application/json" },
                })
              ).json();
              assert.deepEqual(
                after.permissions.authority,
                before.permissions.authority,
              );
            } finally {
              await session.close();
            }
          },
        );

      for (const mode of ["no-js", "css", "art"])
        await t.test(`login remains operable with ${mode}`, async () => {
          const session = await visit("login", "/login", {
            width: 390,
            javascript: mode !== "no-js",
            fail: mode,
          });
          try {
            const { page } = session;
            await page
              .getByLabel("Owner key", { exact: true })
              .fill("wrong-key");
            await page
              .getByRole("button", { name: "Sign in", exact: true })
              .click();
            await page.getByRole("alert").waitFor();
            assert.equal(
              await page.getByLabel("Owner key", { exact: true }).inputValue(),
              "",
            );
            await page.screenshot({
              path: join(shots, `login-invalid-${mode}.png`),
              fullPage: true,
            });
          } finally {
            await session.close();
          }
        });

      for (const state of ["key-help", "desktop-missing", "not-found"])
        for (const scheme of ["dark", "light"])
          await t.test(
            state === "key-help"
              ? `${state} keeps its ${scheme} plate without JS`
              : `${state} renders as plain text in ${scheme} without JS`,
            async () => {
              const entry = cases.find((item) => item[0] === state);
              const session = await visit(state, entry[1], {
                width: 390,
                javascript: false,
                scheme,
              });
              try {
                assert.equal(
                  await session.page.locator("h1").innerText(),
                  entry[2],
                );
                const image = session.page.locator(".ink-fallback");
                if (state === "key-help") {
                  assert.ok(
                    await image.evaluate(
                      (img) => img.complete && img.naturalWidth > 0,
                    ),
                  );
                  assert.match(
                    await image.evaluate((img) => img.currentSrc),
                    new RegExp(`-${scheme}\\.avif$`, "u"),
                  );
                } else {
                  assert.equal(await image.count(), 0, "no mascot plate");
                }
                await session.page.screenshot({
                  path: join(shots, `${state}-no-js-${scheme}.png`),
                  fullPage: true,
                });
              } finally {
                await session.close();
              }
            },
          );

      await t.test(
        "failed trace loading retains the static plate through a theme change",
        async () => {
          const session = await visit("key-help", "/login/key-help", {
            width: 390,
            fail: "trace",
          });
          try {
            assert.ok(await session.page.locator(".ink-fallback").isVisible());
            await session.page.evaluate(() => {
              document.documentElement.dataset.theme = "latte";
            });
            await session.page.waitForFunction(() =>
              document
                .querySelector(".ink-fallback")
                .currentSrc.endsWith("-light.avif"),
            );
            await session.page.screenshot({
              path: join(shots, "key-help-trace-failed-light.png"),
              fullPage: true,
            });
          } finally {
            await session.close();
          }
        },
      );

      for (const [width, javascript, scheme] of [
        [1440, true, "light"],
        [1440, true, "dark"],
        [390, true, "light"],
        [390, true, "dark"],
        [390, false, "dark"],
      ])
        await t.test(
          `owner sessions at ${width}px ${scheme} with JS ${javascript ? "on" : "off"}`,
          async () => {
            const app = createOyster(authHost);
            const server = createServer(async (request, response) => {
              const chunks = [];
              for await (const chunk of request) chunks.push(chunk);
              const headers = new Headers();
              for (const [name, value] of Object.entries(request.headers))
                if (value !== undefined)
                  headers.set(
                    name,
                    Array.isArray(value) ? value.join(", ") : value,
                  );
              const body = chunks.length ? Buffer.concat(chunks) : null;
              const result = await app.fetch(
                new Request(`http://${request.headers.host}${request.url}`, {
                  method: request.method,
                  headers,
                  body,
                }),
              );
              // Sign-in sets two cookies; a header object would keep one.
              const outgoing = Object.fromEntries(result.headers);
              const cookies = result.headers.getSetCookie();
              if (cookies.length > 0) outgoing["set-cookie"] = cookies;
              response.writeHead(result.status, outgoing);
              response.end(Buffer.from(await result.arrayBuffer()));
            });
            await new Promise((done) => server.listen(0, "127.0.0.1", done));
            const { port } = z
              .object({ port: z.number() })
              .parse(server.address());
            const origin = `http://127.0.0.1:${port}`;
            const helper = await startSignInLink({ oysterUrl: origin, key });
            const realBrowser = await launchIsolatedChromium(
              chromium,
              [port, Number(new URL(helper.url).port)],
              { headless: true },
            );
            try {
              const context = await realBrowser.newContext({
                javaScriptEnabled: javascript,
                viewport: { width, height: 900 },
                deviceScaleFactor: 1,
                colorScheme: scheme,
                reducedMotion: "reduce",
              });
              const page = await context.newPage();
              await page.goto(helper.url);
              if (!javascript)
                await page
                  .getByRole("button", { name: "Continue to Oyster" })
                  .click();
              await page
                .getByRole("heading", { name: "Your Apps, all together." })
                .waitFor();
              assert.equal(new URL(page.url()).pathname, "/");
              const cookie = (await context.cookies()).find(
                (item) => item.name === "oyster_session",
              );
              assert.ok(cookie?.httpOnly);
              assert.equal(cookie.value.includes(key), false);
              const everywhere = page.getByRole("button", {
                name: "Sign out everywhere",
                exact: true,
              });
              assert.equal(
                await everywhere.count(),
                1,
                "the owner has a Caps sign-out-everywhere action",
              );
              const actionHeight = (await everywhere.boundingBox())?.height;
              assert.ok(
                actionHeight !== undefined && actionHeight <= 32,
                `the sign-out-everywhere row is at most 32px tall, got ${actionHeight}`,
              );
              const secondLogin = await fetch(`${origin}/login`, {
                method: "POST",
                body: new URLSearchParams({ key }),
                redirect: "manual",
              });
              assert.equal(secondLogin.status, 303);
              const secondCookie = secondLogin.headers
                .getSetCookie()
                .find((value) => value.startsWith("oyster_session="))
                ?.split(";")[0];
              assert.ok(secondCookie);
              if (javascript) {
                await page.evaluate(() => document.fonts.ready);
                await page.locator(".ink-art[data-ready]").waitFor();
                assert.equal(
                  await page.evaluate(
                    () => document.documentElement.scrollWidth > innerWidth,
                  ),
                  false,
                );
                await page.screenshot({
                  path: join(shots, `owner-sessions-${width}-${scheme}.png`),
                  fullPage: true,
                  animations: "disabled",
                });
                for (const [status, body, message, name] of [
                  [
                    403,
                    '{"error":"origin_mismatch"}',
                    "This request didn't come from your Oyster's page.",
                    "same-origin",
                  ],
                  [
                    403,
                    '{"error":"owner_removed"}',
                    "You are no longer this Oyster's owner.",
                    "removed",
                  ],
                  [
                    403,
                    '{"error":"forbidden"}',
                    "Your Oyster refused to end the sessions (403), so they may still be active.",
                    "unknown-403",
                  ],
                  [
                    403,
                    "Owner only",
                    "Your Oyster refused to end the sessions (403), so they may still be active.",
                    "unparseable-403",
                  ],
                  [
                    418,
                    "Private storage failure",
                    "Your Oyster refused to end the sessions (status 418), so they may still be active.",
                    "other",
                  ],
                  [
                    503,
                    "Private storage failure",
                    "Your Oyster couldn't end the sessions (server error 503), so they may still be active.",
                    "server",
                  ],
                ]) {
                  await page.route(`${origin}/logout/everywhere`, (route) =>
                    route.fulfill({
                      status,
                      contentType: "text/plain",
                      body,
                    }),
                  );
                  await everywhere.click();
                  await page
                    .getByText(message, { exact: true })
                    .first()
                    .waitFor();
                  assert.equal(new URL(page.url()).pathname, "/");
                  assert.equal(
                    (await page.locator("body").innerText()).includes(
                      "Private storage failure",
                    ),
                    false,
                  );
                  await page.screenshot({
                    path: join(
                      shots,
                      `owner-sessions-error-${name}-${width}-${scheme}.png`,
                    ),
                    fullPage: true,
                    animations: "disabled",
                  });
                  await page.unroute(`${origin}/logout/everywhere`);
                }
              }
              const nativeReply = javascript
                ? null
                : page.waitForResponse(
                    (response) =>
                      response.url() === `${origin}/logout/everywhere` &&
                      response.request().method() === "POST",
                  );
              await everywhere.click();
              if (nativeReply) {
                const response = await nativeReply;
                assert.equal(
                  response.status(),
                  303,
                  "the native owner form signs out successfully",
                );
              }
              await page.waitForURL(`${origin}/login`);
              await page.screenshot({
                path: join(
                  shots,
                  `owner-sessions-signed-out-${width}-${scheme}${javascript ? "" : "-nojs"}.png`,
                ),
                fullPage: true,
                animations: "disabled",
              });
              assert.equal(
                (await context.cookies()).some(
                  (item) => item.name === "oyster_session",
                ),
                false,
              );
              for (const held of [
                `oyster_session=${cookie.value}`,
                secondCookie,
              ]) {
                const replay = await fetch(`${origin}/`, {
                  headers: { Cookie: held, Accept: "text/html" },
                  redirect: "manual",
                });
                assert.equal(replay.status, 302);
                assert.equal(replay.headers.get("Location"), "/login");
              }
            } finally {
              await helper.close();
              await realBrowser.close();
              server.closeAllConnections();
              await new Promise((done) => server.close(done));
            }
          },
        );
      await writeFile(
        join(shots, "checks.json"),
        `${JSON.stringify({ browser: browser.version(), captures: receipt }, null, 2)}\n`,
      );
    } finally {
      await browser.close();
    }
  },
);
