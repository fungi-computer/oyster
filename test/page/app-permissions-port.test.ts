import { expect, it, vi } from "vitest";
import { createOysterAppPermissionsPort } from "../../src/page/app-permissions-port.js";
import { appPermissionPageSchema } from "@fungi.computer/nacre/app-permissions";

it("a missing canonical permission read is unavailable, not an unconfirmed write", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 404 })),
  );
  try {
    expect(await createOysterAppPermissionsPort().read("retired")).toBe(
      "unavailable",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  { status: 200, expected: "accepted" },
  { status: 409, expected: "stale" },
  { status: 400, expected: "refused" },
  { status: 403, expected: "owner_required" },
  { status: 404, expected: "unavailable" },
  { status: 503, expected: "unconfirmed" },
])(
  "$status permission writes are $expected (server failure is not definitive refusal)",
  async ({ status, expected }) => {
    const http = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal("fetch", http);
    try {
      const result = await createOysterAppPermissionsPort().submit(
        "probe",
        {
          storeGeneration: "generation",
          authorityVersion: 1,
          artifactDigest: appPermissionPageSchema.shape.artifactDigest.parse(
            `sha256:${"a".repeat(64)}`,
          ),
          declaredOperationsDigest:
            appPermissionPageSchema.shape.artifactDigest.parse(
              `sha256:${"b".repeat(64)}`,
            ),
        },
        [{ capability: "agent.send", grant: null }],
      );
      expect(http).toHaveBeenCalledOnce();
      expect(result).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("answers a held update on its own route, fenced to what was read, and passes on the host's reason", async () => {
  const digest = appPermissionPageSchema.shape.artifactDigest.parse(
    `sha256:${"a".repeat(64)}`,
  );
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { error: "installation_not_applied", message: "It did not start." },
        { status: 503 },
      ),
    );
  http.mockResolvedValueOnce(
    Response.json({ error: "stale_authority" }, { status: 409 }),
  );
  http.mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", http);
  try {
    const answer = () =>
      createOysterAppPermissionsPort().decide(
        "notes",
        {
          storeGeneration: "generation",
          authorityVersion: 4,
          artifactDigest: digest,
          declaredOperationsDigest: digest,
        },
        {
          decision: "accept",
          releaseId: "rel_next",
          state: "waiting",
          declaredOperationsDigest: digest,
          asksDigest: digest,
        },
      );
    expect(await answer()).toEqual({
      result: "unconfirmed",
      reason: "It did not start.",
    });
    expect(await answer()).toEqual({ result: "stale", reason: null });
    expect(await answer()).toEqual({ result: "accepted", reason: null });
    const [url, init] = http.mock.calls[0] ?? [];
    expect(url).toBe("/api/installations/notes/update");
    expect(await new Response(init?.body).json()).toEqual({
      storeGeneration: "generation",
      authorityVersion: 4,
      decision: "accept",
      releaseId: "rel_next",
      state: "waiting",
      declaredOperationsDigest: digest,
      asksDigest: digest,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
