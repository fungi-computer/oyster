import assert from "node:assert/strict";
import { URL } from "node:url";

/**
 * One page/HTTP contract; each host supplies its real admitted App page. The
 * App's own method code throws: the person must read that cause once, in a
 * toast, with its log reference, never a generic host line or the throw's text.
 */
export async function runAppFailureConformance(host) {
  const results = [];
  for (const [label, viewport] of [
    ["1440", { width: 1440, height: 900 }],
    ["390", { width: 390, height: 844 }],
  ]) {
    const page = await host.browser.newPage({ viewport });
    try {
      await host.signIn(page);
      const response = page.waitForResponse(
        (reply) => new URL(reply.url()).pathname === host.methodPath,
      );
      await page.goto(host.pageUrl);
      const app = page.frameLocator("#oyster-app");
      await app
        .locator('#failure[data-settled="failed"]')
        .waitFor({ state: "attached" });
      const http = await response;
      const body = await http.json();
      const toast = app.locator("[data-sonner-toast]");
      await toast.first().waitFor();
      await page.waitForTimeout(400);
      await host.screenshot?.(page, label);
      assert.equal(await toast.count(), 1, `${host.name}: one toast`);
      const text = await toast.innerText();
      results.push({ viewport: label, text, status: http.status(), body });
      // Shown once: the sentence is on the page only inside the toast.
      assert.equal(await app.locator("#failure").textContent(), "");
      assert.equal(
        (await app.locator("body").innerText()).split(text).length - 1,
        1,
        `${host.name}: the failure is shown once`,
      );
      assert.doesNotMatch(
        text ?? "",
        /host stopped answering|App execution failed|Something went wrong|answered HTTP/iu,
      );
      assert.equal(http.status(), 502);
      assert.equal(body.reason, "backend_error");
      assert.match(
        text ?? "",
        /^The App's own code failed on this request \(ref [\w-]+\)\.$/u,
      );
      assert.doesNotMatch(JSON.stringify(body), /probe-private-crash-detail/u);
      assert.doesNotMatch(text ?? "", /probe-private-crash-detail/u);
    } finally {
      await page.close();
    }
  }
  await host.record({ host: host.name, results });
}
