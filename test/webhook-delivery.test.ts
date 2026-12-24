import { afterEach, expect, it, vi } from "vitest";
import { attemptWebhook } from "../src/webhook-delivery.js";

afterEach(() => vi.unstubAllGlobals());

it("never carries a signed delivery past the address its owner typed", async () => {
  const seen: RequestInit[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      seen.push(init);
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest" },
        }),
      );
    }),
  );
  expect(
    await attemptWebhook(
      { url: "https://hooks.example/in", secret: "a-synthetic-secret" },
      { id: "id_1", type: "push", body: "{}" },
    ),
  ).toEqual({ kind: "response", status: 302 });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.redirect).toBe("manual");
});
