import { chromium } from "playwright";
import { expect, it } from "vitest";
import { z } from "zod";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { liveView, liveViewPaths } from "../../src/browser/live-view.js";
import {
  clickPage,
  pressPage,
  typePage,
  type Page,
} from "../../src/browser/page.js";

it.each([false, true])(
  "orders served-script input behind an applied text with a delayed response (failure=%s)",
  async (failFirst) => {
    const browser = await launchIsolatedChromium(chromium, []);
    let releaseFirst: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    try {
      const remote = await browser.newPage();
      await remote.setContent(
        '<label>Email<input id="email"></label><label>Password<input id="password" type="password"></label>',
      );
      await remote.locator("#email").focus();
      const cdp = await remote.context().newCDPSession(remote);
      const page: Page = {
        cdpSessionId: "direct",
        targetId: "direct",
        client: {
          call: async (method, params) =>
            z
              .json()
              .parse(
                await cdp.send(
                  z
                    .enum([
                      "Input.insertText",
                      "Input.dispatchKeyEvent",
                      "Input.dispatchMouseEvent",
                      "Page.captureScreenshot",
                    ])
                    .parse(method),
                  params,
                ),
              ),
          waitForEvent: () => Promise.resolve({}),
          on: () => () => undefined,
          onClose: () => undefined,
          close: () => undefined,
        },
      };
      let firstApplied: () => void = () => undefined;
      const applied = new Promise<void>((resolve) => {
        firstApplied = resolve;
      });
      const actions: string[] = [];
      const signal = new AbortController().signal;
      const view = liveView(
        async (action) => {
          if (action.kind === "type") {
            actions.push("type");
            await typePage(page, action.text, signal);
            if (actions.length === 1) {
              firstApplied();
              await held;
              if (failFirst) throw new Error("Unconfirmed input");
            }
          } else if (action.kind === "press") {
            actions.push("press");
            await pressPage(page, action.key, signal);
          } else if (action.kind === "click") {
            actions.push("click");
            await clickPage(page, action.x, action.y, signal);
          } else if (action.kind === "resume") actions.push("resume");
          else if (action.kind === "screenshot")
            return {
              // An inert same-size frame suffices for pointer-coordinate
              // mapping; verify field placement in the real remote document.
              leaseId: "lease",
              bytes: new TextEncoder().encode(
                '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"></svg>',
              ),
              contentType: "image/svg+xml",
              hideInput: true,
            };
          return null;
        },
        liveViewPaths("/browser"),
        () => undefined,
      );
      const ui = await browser.newPage();
      // Observe calls at the synchronous fetch boundary, not by sleeping and
      // hoping a second network request has reached the server.
      await ui.addInitScript(() => {
        let inputs = 0;
        Object.defineProperty(globalThis, "sentInputs", { get: () => inputs });
        const original = globalThis.fetch;
        globalThis.fetch = (input, init) => {
          if (init?.method === "POST") inputs++;
          return original(input, init);
        };
      });
      await ui.route("https://viewer.test/**", async (route) => {
        const request = route.request();
        const response = request.url().endsWith("/view")
          ? await view.page(signal)
          : request.url().endsWith("/frame")
            ? await view.frame(signal)
            : await view.input(
                new Request(request.url(), {
                  method: request.method(),
                  headers: request.headers(),
                  body: request.postDataBuffer(),
                }),
                signal,
              );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      });
      await ui.goto("https://viewer.test/browser/view");
      await ui.locator("#text").fill("synthetic-login");
      await ui.locator("#text").press("Tab");
      await applied;
      await ui.locator("#text").fill("synthetic-secret");
      await ui.locator("#text").press("Tab");
      await ui.locator("#frame").click({ position: { x: 10, y: 10 } });
      await ui.locator('[data-key="Shift+Tab"]').click();
      await ui.locator("#done-button").click();
      expect(z.number().parse(await ui.evaluate("globalThis.sentInputs"))).toBe(
        1,
      );
      releaseFirst();
      if (failFirst) {
        await ui
          .getByText("Input was not confirmed.", { exact: false })
          .waitFor();
        expect(actions).toEqual(["type"]);
      } else {
        await ui
          .getByText("Done. The Agent can drive the browser again.")
          .waitFor();
        expect(actions).toEqual([
          "type",
          "press",
          "type",
          "press",
          "click",
          "press",
          "resume",
        ]);
        expect(
          (await remote.locator("#email").inputValue()) === "synthetic-login",
        ).toBe(true);
        expect(
          (await remote.locator("#password").inputValue()) ===
            "synthetic-secret",
        ).toBe(true);
      }
    } finally {
      releaseFirst();
      await browser.close();
    }
  },
);
