import { describe, expect, it, vi } from "vitest";
import {
  originMismatchRefusal,
  ownerRemovedRefusal,
  signOutRefusalSchema,
} from "../../src/owner-sign-out.js";
import { ownerKey } from "../../src/tenancy/owner-key.js";
import { memoryRegistry } from "../../src/tenancy/registry.js";
import { ownerKeyAuth } from "@fungi.computer/oyster/auth";
import { memoryOwnerSessions } from "../owner-sessions.fixture.js";

const key = "tenant-owner-secret-at-least-24-characters";
async function fixture() {
  const registry = memoryRegistry();
  const tenant = await registry.create({
    handle: "alpha",
    origin: "https://alpha.example.test",
    domains: ["alpha.example.test"],
    owner: { provider: "fixture", subject: "owner" },
  });
  const memberId = present(tenant.owners[0]);
  const get = vi.fn(() => Promise.resolve({ key, memberId }));
  const sessions = memoryOwnerSessions();
  return {
    tenant,
    memberId,
    get,
    sessions,
    adapter: ownerKey({ keys: { get }, registry, sessions: () => sessions }),
  };
}

describe("owner key admission", () => {
  it.each([
    ["Bearer", `Bearer ${key}`],
    ["Git Basic", `Basic ${btoa(`oyster:${key}`)}`],
  ])(
    "uses the stored canonical owner identity for %s",
    async (_scheme, authorization) => {
      const { tenant, adapter, memberId, get } = await fixture();
      await expect(
        adapter.authenticate(
          new Request(tenant.origin, {
            headers: { Authorization: authorization },
          }),
          tenant,
        ),
      ).resolves.toEqual({
        kind: "principal",
        principal: {
          actor: { kind: "member", memberId },
          role: "owner",
        },
      });
      expect(get).toHaveBeenCalledWith(tenant.id);
    },
  );
});

it("uses Oyster's session cookie, refuses rotation and invalid recognized cookies", async () => {
  const { tenant, adapter, memberId, get, sessions } = await fixture();
  const login = await present(ownerKeyAuth(key, memberId, sessions).login)(
    new Request(`${tenant.origin}/login`, {
      method: "POST",
      body: new URLSearchParams({ key }),
    }),
  );
  const cookie = present(
    present(login.headers.get("Set-Cookie")).split(";")[0],
  );
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, { headers: { Cookie: cookie } }),
      tenant,
    ),
  ).resolves.toMatchObject({ kind: "principal" });
  get.mockResolvedValue({
    key: "rotated-owner-secret-at-least-24-characters", //gitleaks:allow
    memberId,
  });
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, { headers: { Cookie: cookie } }),
      tenant,
    ),
  ).resolves.toEqual({ kind: "refused", status: 401 });
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, {
        headers: { Cookie: "oyster_session=invalid" },
      }),
      tenant,
    ),
  ).resolves.toEqual({ kind: "refused", status: 401 });
});
it.each(["Bearer", "Basic"])(
  "does not turn a stored non-owner member into an owner via %s",
  async (scheme) => {
    const { tenant, adapter, get } = await fixture();
    get.mockResolvedValue({ key, memberId: "not-a-current-owner" });
    await expect(
      adapter.authenticate(
        new Request(tenant.origin, {
          headers: {
            Authorization:
              scheme === "Basic"
                ? `Basic ${btoa(`oyster:${key}`)}`
                : `Bearer ${key}`,
          },
        }),
        tenant,
      ),
    ).resolves.toEqual({ kind: "refused", status: 403 });
  },
);
it("passes absent and unrelated credentials but stops an invalid owner cookie", async () => {
  const { tenant, adapter, get } = await fixture();
  await expect(
    adapter.authenticate(new Request(tenant.origin), tenant),
  ).resolves.toEqual({ kind: "pass" });
  expect(get).not.toHaveBeenCalled();
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, {
        headers: { Authorization: "Bearer other-adapter-token" },
      }),
      tenant,
    ),
  ).resolves.toEqual({ kind: "pass" });
  for (const authorization of [
    `Basic ${btoa("oyster:other-adapter-token")}`,
    "Basic %%%",
  ])
    await expect(
      adapter.authenticate(
        new Request(tenant.origin, {
          headers: { Authorization: authorization },
        }),
        tenant,
      ),
    ).resolves.toEqual({ kind: "pass" });
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, { headers: { Cookie: "oyster_session=" } }),
      tenant,
    ),
  ).resolves.toEqual({ kind: "refused", status: 401 });
});
it("rechecks current owners after asynchronous verification-material lookup", async () => {
  const { tenant, memberId } = await fixture();
  const current = { ...tenant, owners: [] };
  const adapter = ownerKey({
    keys: { get: () => Promise.resolve({ key, memberId }) },
    registry: { get: () => Promise.resolve(current) },
    sessions: () => memoryOwnerSessions(),
  });
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, {
        headers: { Authorization: `Bearer ${key}` },
      }),
      tenant,
    ),
  ).resolves.toEqual({ kind: "refused", status: 403 });
});
it("routes login through Oyster for the host-selected current owner", async () => {
  const { tenant, memberId, get, sessions } = await fixture();
  const registry = { get: () => Promise.resolve(tenant) };
  const adapter = ownerKey({
    keys: { get },
    registry,
    sessions: () => sessions,
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const response = await present(adapter.routes).request(
    `${tenant.origin}/login`,
    {
      method: "POST",
      body: new URLSearchParams({ key }),
    },
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("Set-Cookie")).toContain("oyster_session=");
  expect(response.headers.get("Set-Cookie")).not.toContain(key);
  const cookie = present(
    present(response.headers.get("Set-Cookie")).split(";")[0],
  );
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, { headers: { Cookie: cookie } }),
      tenant,
    ),
  ).resolves.toEqual({
    kind: "principal",
    principal: { actor: { kind: "member", memberId }, role: "owner" },
  });
});
it("never selects a tenant or owner from login form fields", async () => {
  const { tenant, get, memberId } = await fixture();
  const adapter = ownerKey({
    keys: { get },
    registry: { get: () => Promise.resolve(tenant) },
    sessions: () => memoryOwnerSessions(),
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const response = await present(adapter.routes).request(
    `${tenant.origin}/login`,
    {
      method: "POST",
      body: new URLSearchParams({
        key,
        tenantId: "beta",
        memberId: "attacker",
      }),
    },
  );
  expect(response.status).toBe(303);
  expect(get).toHaveBeenCalledWith(tenant.id);
  expect(memberId).not.toBe("attacker");
});
it("does not issue an owner cookie or store a session after owner removal", async () => {
  const { tenant, get } = await fixture();
  const opened: unknown[] = [];
  const sessions = memoryOwnerSessions();
  const adapter = ownerKey({
    keys: { get },
    registry: { get: () => Promise.resolve({ ...tenant, owners: [] }) },
    sessions: () => ({
      ...sessions,
      open: (...session) => {
        opened.push(session);
        return sessions.open(...session);
      },
    }),
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const response = await present(adapter.routes).request(
    `${tenant.origin}/login`,
    {
      method: "POST",
      body: new URLSearchParams({ key }),
    },
  );
  expect(response.status).toBe(403);
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expect(opened).toEqual([]);
});

it("logs out through the adapter's route, revoking the session", async () => {
  const { tenant, memberId, get, sessions } = await fixture();
  const adapter = ownerKey({
    keys: { get },
    registry: { get: () => Promise.resolve(tenant) },
    sessions: () => sessions,
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const routes = present(adapter.routes);
  const login = await routes.request(`${tenant.origin}/login`, {
    method: "POST",
    body: new URLSearchParams({ key }),
  });
  const cookie = present(
    present(login.headers.get("Set-Cookie")).split(";")[0],
  );
  const request = () =>
    new Request(tenant.origin, { headers: { Cookie: cookie } });
  await expect(adapter.authenticate(request(), tenant)).resolves.toEqual({
    kind: "principal",
    principal: { actor: { kind: "member", memberId }, role: "owner" },
  });
  const crossSite = await routes.request(`${tenant.origin}/logout`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://attacker.example" },
  });
  expect(crossSite.status).toBe(403);
  const logout = await routes.request(`${tenant.origin}/logout`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: tenant.origin },
  });
  expect(logout.status).toBe(303);
  expect(logout.headers.get("Location")).toBe("/login");
  await expect(adapter.authenticate(request(), tenant)).resolves.toEqual({
    kind: "refused",
    status: 401,
  });
});

it("a refused login preserves the held session when owner membership returns", async () => {
  const { tenant, memberId, get, sessions } = await fixture();
  const current = { ...tenant };
  const adapter = ownerKey({
    keys: { get },
    registry: { get: () => Promise.resolve(current) },
    sessions: () => sessions,
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const routes = present(adapter.routes);
  const signedIn = await routes.request(`${tenant.origin}/login`, {
    method: "POST",
    body: new URLSearchParams({ key }),
  });
  expect(signedIn.status).toBe(303);
  const cookie = present(
    present(signedIn.headers.get("Set-Cookie")).split(";")[0],
  );
  current.owners = [];
  const refused = await routes.request(`${tenant.origin}/login`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: new URLSearchParams({ key }),
  });
  expect(refused.status).toBe(403);
  expect(refused.headers.get("Set-Cookie")).toBeNull();
  current.owners = tenant.owners;
  await expect(
    adapter.authenticate(
      new Request(tenant.origin, { headers: { Cookie: cookie } }),
      tenant,
    ),
  ).resolves.toMatchObject({
    kind: "principal",
    principal: { actor: { kind: "member", memberId } },
  });
});

it("signs out all current-owner browsers through the tenancy route", async () => {
  const { tenant, get, sessions } = await fixture();
  const current = { ...tenant };
  const adapter = ownerKey({
    keys: { get },
    registry: { get: () => Promise.resolve(current) },
    sessions: () => sessions,
    login: { resolveTenant: () => Promise.resolve(tenant) },
  });
  const routes = present(adapter.routes);
  const cookies: string[] = [];
  for (let browser = 0; browser < 2; browser += 1) {
    const response = await routes.request(`${tenant.origin}/login`, {
      method: "POST",
      body: new URLSearchParams({ key }),
    });
    expect(response.status).toBe(303);
    cookies.push(
      present(present(response.headers.get("Set-Cookie")).split(";")[0]),
    );
  }
  const heldCookie = present(cookies[0]);
  const signOut = (origin = tenant.origin) =>
    routes.request(`${tenant.origin}/logout/everywhere`, {
      method: "POST",
      headers: { Cookie: heldCookie, Origin: origin },
    });
  current.owners = [];
  const removed = await signOut();
  expect(removed.status).toBe(403);
  expect(signOutRefusalSchema.parse(await removed.json())).toEqual(
    ownerRemovedRefusal,
  );
  current.owners = tenant.owners;
  const crossSite = await signOut("https://attacker.example");
  expect(crossSite.status).toBe(403);
  const refusal: unknown = await crossSite.json();
  expect(refusal).toEqual(originMismatchRefusal);
  expect(signOutRefusalSchema.parse(refusal).error).toBe("origin_mismatch");
  expect(
    (
      await adapter.authenticate(
        new Request(tenant.origin, {
          headers: { Cookie: heldCookie },
        }),
        tenant,
      )
    ).kind,
  ).toBe("principal");
  expect((await signOut()).status).toBe(303);
  for (const cookie of cookies) {
    await expect(
      adapter.authenticate(
        new Request(tenant.origin, {
          headers: { Cookie: cookie },
        }),
        tenant,
      ),
    ).resolves.toEqual({ kind: "refused", status: 401 });
  }
});

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Expected fixture value");
  return value;
}
