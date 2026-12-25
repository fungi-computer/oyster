import { z } from "zod";
import { readAppForkResponse } from "@fungi.computer/agar/apps/fork";
import { expect, it, vi } from "vitest";
import { serveHost, type AuthorityPorts } from "../../src/authorization.js";
import type { OysterAuthResult } from "../../src/host.js";
import { defaultTenant, tenantScope } from "../../src/tenant.js";
import { memberAppForkRoutes } from "../../src/standalone/member-app-forks.js";

const source = { platformAppId: "app_thirdparty", requestId: "request-one" };
const ports: AuthorityPorts = {
  liveKey: () => Promise.resolve(null),
  appToolPolicy: () => null,
};
function fixture() {
  const fork = vi.fn(() =>
    Promise.resolve({
      kind: "forked" as const,
      appId: "app_copy",
      repository: "request-one",
    }),
  );
  const forkable = vi.fn(() => Promise.resolve(["app_thirdparty"]));
  const host = serveHost(
    memberAppForkRoutes({
      scope: tenantScope(defaultTenant, "https://oyster.test"),
      installationId: "tourtois",
      fork,
      forkable,
    }),
    (request): Promise<OysterAuthResult> =>
      Promise.resolve({
        kind: "admitted",
        principal: {
          actor: { kind: "member", memberId: "member-one" },
          role: request.headers.get("x-role") === "member" ? "member" : "owner",
        },
      }),
    ports,
  );
  return {
    fork,
    forkable,
    listForkable: (role: "owner" | "member") =>
      host.request("https://oyster.test/api/apps/forkable", {
        headers: { "x-role": role },
      }),
    request: (
      body = JSON.stringify(source),
      headers: Record<string, string> = {},
    ) =>
      host.request("https://oyster.test/api/apps/forks", {
        method: "POST",
        headers: {
          Origin: "https://oyster.test",
          "Content-Type": "application/json",
          ...headers,
        },
        body,
      }),
  };
}

it("uses the tenant owner and configured shell source namespace for each stable retry", async () => {
  const f = fixture();
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await f.request();
    expect(reply.status).toBe(200);
    expect(reply.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await reply.json()).toMatchObject({
      kind: "forked",
      appId: "app_copy",
    });
  }
  expect(f.fork.mock.calls[0]).toEqual(f.fork.mock.calls[1]);
  expect(f.fork).toHaveBeenLastCalledWith({
    teamId: "default",
    memberId: "member-one",
    platformAppId: "app_thirdparty",
    installationId: "tourtois",
    repositoryPrefix: "tourtois--",
    name: "request-one",
  });
});

it("lists the forkable Apps for the owner and refuses another member", async () => {
  const f = fixture();
  const asOwner = await f.listForkable("owner");
  expect(await asOwner.json()).toEqual({ appIds: ["app_thirdparty"] });
  expect(asOwner.headers.get("Cache-Control")).toBe("private, no-store");
  expect(f.forkable).toHaveBeenCalledExactlyOnceWith("default");
  const asMember = await f.listForkable("member");
  expect(asMember.status).toBe(403);
  expect(f.forkable).toHaveBeenCalledOnce();
});

it.each([
  ["member", JSON.stringify(source), { "x-role": "member" }, 403],
  [
    "foreign origin",
    JSON.stringify(source),
    { Origin: "https://foreign.test" },
    403,
  ],
  ["form body", JSON.stringify(source), { "Content-Type": "text/plain" }, 415],
  ["invalid JSON", "{", {}, 400],
  [
    "caller-supplied Team or installation",
    JSON.stringify({ ...source, teamId: "foreign", installationId: "other" }),
    {},
    400,
  ],
  [
    "oversized request",
    JSON.stringify({ ...source, requestId: "x".repeat(64) }),
    {},
    400,
  ],
  ["oversized body", "x".repeat(4097), {}, 413],
] as const)(
  "refuses %s before the fork owner",
  async (_name, body, headers, status) => {
    const f = fixture();
    expect((await f.request(body, headers)).status).toBe(status);
    expect(f.fork).not.toHaveBeenCalled();
  },
);

it("preserves the real owner-admission refusal through the SDK HTTP boundary", async () => {
  const f = fixture();
  const response = await f.request(JSON.stringify(source), {
    "x-role": "member",
  });
  expect(response.status).toBe(403);
  const body = z
    .object({ error: z.string() })
    .parse(await response.clone().json());
  await expect(readAppForkResponse(response)).rejects.toMatchObject({
    code: "request_failed",
    retryable: false,
    message: body.error,
    cause: { status: 403 },
  });
  expect(f.fork).not.toHaveBeenCalled();
});
