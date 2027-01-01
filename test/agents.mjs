import { AppFailureCodec } from "@fungi.computer/agar/failure";
import { oysterAppCapabilities } from "../dist/page/mount.js";
import {
  agentExtensions,
  agentToolPolicy,
  agentRename,
  agentAvatar,
  agentInstructions,
} from "@fungi.computer/agar/agents";
import { RpcStub } from "@fungi.computer/capnweb";
/* global Request, URL, Headers, console, fetch */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { agentCapabilities } from "../dist/agents.js";
import { capabilityFixture } from "../dist/testing/index.js";
import { seededAvatar } from "@fungi.computer/sprite/avatar";

const owner = { actor: { kind: "member", memberId: "owner" }, role: "owner" };
const agents = [];
const createdByRequest = new Map();
const archived = new Set();
const forwarded = [];
const forwardedMemberHeaders = [];
let approvalWrites = 0;
let renameWrites = 0;
let instructionWrites = 0;
let instructionFailure;
// Installation ids the stand-in host knows as Agent extensions, and which of
// them are attached to agent_1.
const extensionNames = new Map([
  ["notes", "Notes"],
  ["garden", "Garden"],
]);
const attachedExtensions = new Set();
const instructionsOf = new Map();
const noHome = "agent_nohome";
let avatarWrites = 0;
// Simulates an Agent already pending from before owner-direct creation, or an
// auto-approval that failed open; the "Allow App tools" control recovers it.
let approvedPolicy = { status: "pending", revision: "agent_1:requested" };
let starterOffers = 0;
let inboxReads = 0;
let revisionReads = 0;
let inboxRevision = 3;
let inboxItems = [];
const adapter = {
  list: async (options) =>
    agents.filter((agent) =>
      options?.archived === true
        ? archived.has(agent.agentId)
        : !archived.has(agent.agentId),
    ),
  offerStarter: async (principal) => {
    assert.deepEqual(principal, owner);
    starterOffers += 1;
    return "already-offered";
  },
  setArchived: async (agentId, value, principal) => {
    assert.deepEqual(principal, owner);
    if (!agents.some((agent) => agent.agentId === agentId))
      return { error: "not_found" };
    if (value) archived.add(agentId);
    else archived.delete(agentId);
    return { archived: value, revision: 1 };
  },
  create: async (name, requestId, principal, actor, avatar) => {
    assert.equal(actor, "owner-direct");
    assert.deepEqual(principal, owner);
    const found = createdByRequest.get(requestId);
    if (found) return found;
    const agent = {
      agentId: `agent_${agents.length + 1}`,
      name,
      avatar: avatar ?? seededAvatar(`agent_${agents.length + 1}`),
      hosting: "hosted",
      sessionOperations: ["agent.read", "agent.send", "agent.manage"],
    };
    createdByRequest.set(requestId, agent);
    agents.push(agent);
    return agent;
  },
  rename: async (agentId, name, principal) => {
    assert.deepEqual(principal, owner);
    const agent = agents.find((item) => item.agentId === agentId);
    if (!agent) return { error: "not_found" };
    if (agents.some((item) => item.agentId !== agentId && item.name === name))
      return { error: "name_taken" };
    renameWrites += 1;
    agent.name = name;
    return agent;
  },
  setAvatar: async (agentId, avatar, principal) => {
    assert.deepEqual(principal, owner);
    const agent = agents.find((item) => item.agentId === agentId);
    if (!agent) return { error: "not_found" };
    avatarWrites += 1;
    agent.avatar = avatar;
    return agent;
  },
  readInstructions: async (agentId, principal) => {
    assert.deepEqual(principal, owner);
    if (instructionFailure !== undefined) throw instructionFailure;
    if (agentId !== noHome && !agents.some((item) => item.agentId === agentId))
      return { error: "not_found" };
    const content = instructionsOf.get(agentId) ?? null;
    return {
      agentId,
      home: agentId === noHome ? null : { name: "garden" },
      content: agentId === noHome ? null : content,
      bytes: content === null ? 0 : content.length,
      limit: 32_000,
    };
  },
  setInstructions: async (agentId, edit, principal) => {
    assert.deepEqual(principal, owner);
    if (instructionFailure !== undefined) throw instructionFailure;
    if (agentId !== noHome && !agents.some((item) => item.agentId === agentId))
      return { error: "not_found" };
    if (agentId === noHome) return { error: "no_home" };
    if (edit.content.length > 32_000) return { error: "too_large" };
    if ((instructionsOf.get(agentId) ?? null) !== edit.expectedContent)
      return { error: "conflict" };
    instructionWrites += 1;
    instructionsOf.set(agentId, edit.content);
    return {
      agentId,
      home: { name: "garden" },
      content: edit.content,
      bytes: edit.content.length,
      limit: 32_000,
    };
  },
  extensionChoices: async (agentId) => {
    if (!agents.some((agent) => agent.agentId === agentId)) return null;
    const named = (id) => ({
      installationId: id,
      name: extensionNames.get(id),
    });
    return {
      agentId,
      attached: [...attachedExtensions].map(named),
      available: [...extensionNames.keys()]
        .filter((id) => !attachedExtensions.has(id))
        .map(named),
    };
  },
  attachExtension: async (agentId, installationId, principal) => {
    if (principal.role !== "owner") return { error: "not_granted" };
    if (!agents.some((agent) => agent.agentId === agentId))
      return { error: "not_found" };
    if (!extensionNames.has(installationId)) return { error: "not_extension" };
    attachedExtensions.add(installationId);
    return { installationId, attachedBy: principal.actor.memberId };
  },
  detachExtension: async (agentId, installationId, principal) => {
    if (principal.role !== "owner") return { error: "not_granted" };
    if (!agents.some((agent) => agent.agentId === agentId))
      return { error: "not_found" };
    return attachedExtensions.delete(installationId) ? "detached" : "absent";
  },
  policyStatus: async (agentId) => {
    if (!agents.some((agent) => agent.agentId === agentId)) return null;
    return { status: approvedPolicy.status, revision: approvedPolicy.revision };
  },
  appToolPolicy: async () => null,
  policyRevision: async () => approvedPolicy?.revision ?? null,
  approveAppToolPolicy: async (
    agentId,
    principal,
    level,
    expectedRevision,
    actor,
  ) => {
    if ((approvedPolicy?.revision ?? null) !== expectedRevision)
      return { error: "revision_conflict" };
    approvalWrites += 1;
    assert.deepEqual(principal, owner);
    assert.equal(actor, "owner-direct");
    approvedPolicy = {
      status: "approved",
      level,
      grantedBy: principal.actor.memberId,
      revision: `${agentId}:approved`,
    };
    return {
      level,
      grantedBy: principal.actor.memberId,
      revision: approvedPolicy.revision,
    };
  },
  fetch: async (agentId, request) => {
    if (!agents.some((agent) => agent.agentId === agentId)) return null;
    forwarded.push(new URL(request.url).pathname);
    forwardedMemberHeaders.push(Object.fromEntries(request.headers));
    // A Durable Object stub answers like fetch: its headers are immutable.
    return fetch('data:application/json,{"ok":true}');
  },
  inbox: async () => {
    inboxReads += 1;
    return { items: inboxItems, revision: inboxRevision };
  },
  revision: async () => {
    revisionReads += 1;
    return inboxRevision;
  },
  visit: async (agentId) => agents.some((agent) => agent.agentId === agentId),
};
/** The fixture's admitted principals; any other caller is anonymous. */
const principalOf = (who) => {
  switch (who) {
    case "owner":
      return { actor: { kind: "member", memberId: "owner" }, role: "owner" };
    case "member":
      return { actor: { kind: "member", memberId: "other" }, role: "member" };
    case "agent":
      return {
        actor: { kind: "agent", agentId: "agent_1", sessionId: "main" },
      };
    case "key":
      return { actor: { kind: "team-key", keyId: "key" } };
    default:
      return null;
  }
};
let agentGrants = [];
const liveKey = async (keyId) =>
  keyId === "key"
    ? {
        keyId,
        owner: "owner",
        grantVersion: 1,
        grants: [
          {
            capability: "apps.use",
            targets: { kind: "selected", ids: ["capability-fixture"] },
          },
          ...agentGrants,
        ],
      }
    : null;
const capabilities = agentCapabilities(adapter);
const declared = [
  "agent.list",
  "agent.manage",
  "agent.rename",
  "agent.avatar",
  "agent.instructions",
  "agent.toolPolicy",
  "agent.extensions",
  "agent.read",
  "agent.send",
];
const host = await capabilityFixture({
  capabilities: declared,
  adapters: capabilities,
  agents: adapter,
  liveKey,
  authenticate: async (request) => {
    const principal = principalOf(request.headers.get("x-who"));
    return principal === null
      ? { kind: "refused", status: 401 }
      : { kind: "admitted", principal };
  },
});
const call = (path, init = {}, who = "owner", app = host.app) => {
  const headers = new Headers(init.headers);
  if (who !== null) headers.set("x-who", who);
  headers.set("X-Oyster-Installation", "capability-fixture");
  return app.fetch(
    new Request(`https://oyster.test${path}`, { ...init, headers }),
  );
};
const create = (who, requestId = "r1") =>
  call(
    "/agents",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Koi keeper", requestId }),
    },
    who,
  );

assert.equal((await host.app.request("/agents")).status, 401);
assert.equal((await call("/agents", {}, "anonymous")).status, 401);
assert.equal((await create("key")).status, 403);
const created = await (await create("owner")).json();
assert.equal(created.agentId, "agent_1");
assert.equal("requestId" in created, false);
assert.equal((await (await create("owner")).json()).agentId, "agent_1");
assert.deepEqual(await (await call("/agents", {}, "key")).json(), []);
assert.equal(starterOffers, 0, "a key's read never offers the starter Agent");
await (await call("/archived-agents")).json();
assert.equal(starterOffers, 0, "the archived view never offers it");
await (await call("/agents")).json();
assert.equal(starterOffers, 1, "the owner's own read offers it");
for (const path of [
  "/agents/agent_1/sessions",
  "/agents/agent_1/sessions/s/prompt",
  "/agents/agent_1/sessions/s/events",
  "/agents/agent_1/browser/sessions/s/browser/events",
]) {
  assert.equal((await call(path, {}, "key")).status, 403, path);
}
assert.equal((await call("/agents/agent_1/sessions?limit=5")).status, 200);
assert.deepEqual(forwarded, ["/sessions"]);
assert.equal(
  forwardedMemberHeaders.at(-1)["x-fungi-agent-input-source"],
  "person",
);
assert.deepEqual(
  JSON.parse(forwardedMemberHeaders.at(-1)["x-fungi-agent-member-meta"]).author,
  { kind: "member", id: "owner", name: "Member" },
);
assert.equal(
  (
    await call("/agents/agent_1/sessions/s/extensions/loop/commands/resume", {
      method: "POST",
    })
  ).status,
  200,
);
assert.deepEqual(
  JSON.parse(forwardedMemberHeaders.at(-1)["x-fungi-agent-member-meta"]).author
    .authority,
  { kind: "team", role: "owner" },
);
assert.equal(
  (
    await call("/agents/agent_1/sessions", {
      headers: {
        "x-fungi-agent-input-source": "agent",
        "x-fungi-agent-member-meta": JSON.stringify({
          author: { kind: "member", id: "forged", name: "Forged" },
        }),
        "x-fungi-agent-extra-authority": "forged",
      },
    })
  ).status,
  200,
);
const sanitized = forwardedMemberHeaders.at(-1);
assert.equal(sanitized["x-fungi-agent-input-source"], "person");
assert.equal(sanitized["x-fungi-agent-extra-authority"], undefined);
assert.notEqual(
  JSON.parse(sanitized["x-fungi-agent-member-meta"]).author.id,
  "forged",
);
// Starting a conversation forwards to the Agent's own immutable response;
// the timing middleware still names the request's waits on a copy of it.
const started = await call("/agents/agent_1/sessions", { method: "POST" });
assert.equal(started.status, 200);
assert.deepEqual(await started.json(), { ok: true });
assert.match(started.headers.get("Server-Timing") ?? "", /total;dur=/u);
assert.equal(forwarded.at(-1), "/sessions");
assert.equal(
  (await call("/agents/agent_1/browser/sessions/s/browser/events")).status,
  200,
);
assert.equal(forwarded.at(-1), "/browser/sessions/s/browser/events");
assert.equal((await call("/agents/agent_1/extensions")).status, 404);
assert.equal((await call("/agents/agent_9/sessions")).status, 404);
assert.deepEqual(await (await call("/member/inbox")).json(), {
  items: [],
  next: null,
  cursor: 3,
});
const visit = (agentId) =>
  call("/member/inbox/visits", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId, sessionId: "s" }),
  });
assert.equal((await visit("agent_1")).status, 204);
assert.equal((await visit("agent_9")).status, 404);

const rename = (name, agentId = "agent_1", who = "owner") =>
  call(
    `/agent-names/${agentId}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    },
    who,
  );
assert.equal((await rename("Gardener", "agent_1", "key")).status, 403);
assert.equal(renameWrites, 0, "a non-owner never reaches the directory");
const renamed = await (await rename("Gardener")).json();
assert.equal(renamed.name, "Gardener");
assert.equal(renamed.agentId, "agent_1");
assert.equal(renameWrites, 1);
assert.deepEqual(
  (await (await call("/agents")).json()).map((agent) => agent.name),
  ["Gardener"],
  "the renamed Agent reads back everywhere the directory is listed",
);
assert.equal((await rename("")).status, 400, "an empty name is refused");
assert.equal(
  (await rename("x".repeat(257))).status,
  400,
  "an oversized name is refused",
);
for (const hidden of [
  "Gar\u202Edener",
  "Gar\u200Bdener",
  "Gar\u2066dener",
  "Gar\ndener",
])
  assert.equal(
    (await rename(hidden)).status,
    400,
    "a control, bidi or zero-width character in a name is refused",
  );
assert.equal(renameWrites, 1, "a refused name never reaches the directory");
assert.equal((await rename("Gardener", "agent_9")).status, 404);
const second = await (await create("owner", "r2")).json();
agentGrants = [
  { capability: "agents.use", targets: { kind: "selected", ids: ["agent_1"] } },
];
assert.deepEqual(
  (await (await call("/agents", {}, "key")).json()).map(
    (agent) => agent.agentId,
  ),
  ["agent_1"],
);
assert.equal((await call("/agents/agent_1/sessions", {}, "key")).status, 200);
assert.equal(
  (await call("/agents/agent_1/sessions/s/prompt", { method: "POST" }, "key"))
    .status,
  200,
);
assert.equal(
  (await call("/agents/agent_1/sessions/s/events", {}, "key")).status,
  200,
);
assert.equal(
  (await call(`/agents/${second.agentId}/sessions`, {}, "key")).status,
  403,
);
inboxItems = [
  { agentId: "agent_1", sessionId: "one", state: "unavailable" },
  { agentId: second.agentId, sessionId: "private", state: "unavailable" },
];
assert.deepEqual(
  await (await call("/member/inbox", {}, "key")).json(),
  { items: [inboxItems[0]], next: null, cursor: 0 },
  "a key sees only granted Sessions and no Oyster-wide revision",
);
inboxItems = [];
assert.deepEqual(
  (await (await call("/agents")).json()).map((agent) => agent.agentId),
  ["agent_1", second.agentId],
);
assert.equal((await rename("Gardener", second.agentId)).status, 409);
assert.equal(renameWrites, 1, "a name conflict never writes");

const cat = {
  v: 1,
  character: "cat",
  appearance: { body: "#9bd47a", stripes: "#e6f8d8" },
  expression: "normal",
  renderStyle: "plain",
};
const setAvatar = (avatar, agentId = "agent_1", who = "owner") =>
  call(
    `/agent-avatars/${agentId}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, avatar }),
    },
    who,
  );
assert.deepEqual(
  created.avatar,
  seededAvatar("agent_1"),
  "an Agent created without a choice wears its seeded avatar",
);
assert.equal((await setAvatar(cat, "agent_1", "key")).status, 403);
assert.equal(avatarWrites, 0, "a non-owner never changes an avatar");
assert.equal(
  (await setAvatar({ ...cat, appearance: { cap: "#ffffff" } })).status,
  400,
  "an avatar outside its character's catalog is refused",
);
assert.equal((await setAvatar({ ...cat, v: 2 })).status, 400);
assert.equal((await setAvatar(cat, "agent_9")).status, 404);
assert.deepEqual((await (await setAvatar(cat)).json()).avatar, cat);
assert.equal(avatarWrites, 1);

const putInstructions = (
  content,
  expectedContent = null,
  agentId = "agent_1",
  who = "owner",
) =>
  call(
    `/agent-instructions/${agentId}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedContent, content }),
    },
    who,
  );
assert.equal(
  (await putInstructions("Be brief.", null, "agent_1", "key")).status,
  403,
);
assert.equal(instructionWrites, 0, "a non-owner never changes instructions");
assert.equal(
  (await putInstructions("x".repeat(32_001))).status,
  413,
  "a file over the limit is refused",
);
assert.equal((await putInstructions("Be brief.", null, "agent_9")).status, 404);
assert.equal(
  (await putInstructions("Be brief.", null, noHome)).status,
  409,
  "an Agent with no Home has nowhere to save",
);
assert.equal(instructionWrites, 0);
const saved = {
  agentId: "agent_1",
  home: { name: "garden" },
  content: "Be brief.",
  bytes: 9,
  limit: 32_000,
};
assert.deepEqual(await (await putInstructions("Be brief.")).json(), saved);
assert.deepEqual(
  await (await call("/agent-instructions/agent_1")).json(),
  saved,
  "the owner reads back what they wrote",
);
assert.equal(
  (await putInstructions("Be rude.", null)).status,
  409,
  "a file that already exists is not created again",
);
assert.equal(
  (await putInstructions("Be kind.", "Be brief.")).status,
  200,
  "an edit against what the owner last read is saved",
);
assert.equal(
  (await putInstructions("Be rude.", "Be brief.")).status,
  409,
  "an edit made over a changed file is a conflict",
);
assert.equal(
  (await call("/agent-instructions/agent_1", {}, "key")).status,
  403,
  "a key cannot read an Agent's AGENTS.md",
);
const putExtension = (installationId, method = "PUT", who = "owner") =>
  call(`/agent-extensions/agent_1/${installationId}`, { method }, who);
assert.deepEqual(await (await call("/agent-extensions/agent_1")).json(), {
  agentId: "agent_1",
  attached: [],
  available: [
    { installationId: "notes", name: "Notes" },
    { installationId: "garden", name: "Garden" },
  ],
});
assert.equal((await call("/agent-extensions/agent_9")).status, 404);
assert.equal(
  (await call("/agent-extensions/agent_1", {}, "key")).status,
  403,
  "a key cannot read what an Agent has attached",
);
assert.equal((await putExtension("notes", "PUT", "key")).status, 403);
assert.equal(attachedExtensions.size, 0, "a non-owner never attaches");
// A domain refusal is data with its closed cause, so the App can say why.
assert.deepEqual(await (await putExtension("missing")).json(), {
  error: "not_extension",
});
assert.deepEqual(
  await (
    await call("/agent-extensions/agent_9/notes", { method: "PUT" })
  ).json(),
  { error: "not_found" },
);
assert.equal(attachedExtensions.size, 0);
assert.deepEqual(await (await putExtension("notes")).json(), {
  agentId: "agent_1",
  attached: [{ installationId: "notes", name: "Notes" }],
  available: [{ installationId: "garden", name: "Garden" }],
});
assert.deepEqual(
  (await (await putExtension("notes", "DELETE")).json()).attached,
  [],
  "detaching returns the list after",
);
assert.deepEqual(
  (await (await putExtension("notes", "DELETE")).json()).attached,
  [],
  "detaching what is not attached changes nothing",
);
assert.deepEqual(
  (await (await call("/agents")).json()).find(
    (agent) => agent.agentId === "agent_1",
  ).avatar,
  cat,
  "the chosen avatar reads back wherever the Agent is listed",
);
const chosen = await (
  await call(
    "/agents",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Burger", requestId: "r3", avatar: cat }),
    },
    "owner",
  )
).json();
assert.deepEqual(chosen.avatar, cat, "creation stores a chosen avatar");
assert.equal(
  (
    await call(
      "/agents",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Broken",
          requestId: "r4",
          avatar: { v: 1 },
        }),
      },
      "owner",
    )
  ).status,
  400,
  "creation refuses an invalid avatar",
);

assert.deepEqual(await (await call("/agent-policies/agent_1")).json(), {
  status: "pending",
  revision: "agent_1:requested",
});
assert.equal((await call("/agent-policies/agent_9")).status, 404);

const readOnly = await capabilityFixture({
  capabilities: ["agent.read"],
  adapters: capabilities,
  agents: adapter,
});
assert.equal(
  (await call("/agents/agent_1/capabilities", {}, "owner", readOnly.app))
    .status,
  200,
);
assert.equal(forwarded.at(-1), "/capabilities");
assert.equal(
  (await call("/agents/agent_1/capabilities", { method: "POST" })).status,
  404,
);
assert.equal((await call("/agents/agent_9/capabilities")).status, 404);
const modelSendOnly = await capabilityFixture({
  capabilities: ["agent.send"],
  adapters: capabilities,
  agents: adapter,
});
const beforeModelReads = forwarded.length;
const modelRefusal = await call(
  "/agents/agent_1/models",
  {},
  "owner",
  modelSendOnly.app,
);
assert.equal(modelRefusal.status, 403);
assert.deepEqual(
  await modelRefusal.json(),
  { error: "Capability permission denied" },
  "agent.send alone cannot read this Agent's model catalog",
);
assert.equal(forwarded.length, beforeModelReads);
assert.equal(
  (await call("/agents/agent_1/models", {}, "owner", readOnly.app)).status,
  200,
  "an App with agent.read can read this Agent's model catalog",
);
assert.equal(
  (await call("/agents/agent_1/models")).status,
  200,
  "the owner can read the same catalog",
);
assert.deepEqual(forwarded.slice(-2), ["/models", "/models"]);
assert.equal(
  (
    await call(
      "/agents/agent_1/browser/sessions/s/browser/events",
      {},
      "owner",
      readOnly.app,
    )
  ).status,
  200,
);
for (const operation of ["claims", "results"])
  assert.equal(
    (
      await call(
        `/agents/agent_1/browser/sessions/s/browser/${operation}`,
        { method: "POST" },
        "owner",
        readOnly.app,
      )
    ).status,
    403,
  );
assert.equal(
  (await call("/agents/agent_1/sessions", {}, "owner", readOnly.app)).status,
  200,
);
assert.equal(
  (
    await call(
      "/agents/agent_1/sessions/s/command",
      { method: "POST" },
      "owner",
      readOnly.app,
    )
  ).status,
  403,
);
assert.equal(
  (
    await call(
      "/member/inbox/visits",
      { method: "POST" },
      "owner",
      readOnly.app,
    )
  ).status,
  403,
);
const denied = await capabilityFixture({
  capabilities: declared,
  adapters: agentCapabilities(adapter),
  admitted: false,
});
assert.equal((await call("/agents", {}, "owner", denied.app)).status, 403);
const sendOnly = await capabilityFixture({
  capabilities: ["agent.send"],
  adapters: agentCapabilities(adapter),
});
assert.equal(
  (
    await call(
      "/agent-policies/agent_1",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level: "write", expectedRevision: null }),
      },
      "owner",
      sendOnly.app,
    )
  ).status,
  403,
);
const directApproval = (path, init, who = "owner") => {
  const headers = new Headers(init.headers);
  headers.set("x-who", who ?? "anonymous");
  return host.app.fetch(
    new Request(`https://oyster.test${path}`, { ...init, headers }),
  );
};
// A stale (here, absent) expectedRevision is refused as a conflict.
assert.equal(
  (
    await call("/agent-policies/agent_1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ level: "write", expectedRevision: null }),
    })
  ).status,
  409,
);
assert.equal(approvedPolicy.grantedBy, undefined);
// The App capability route approves directly too: the owner's own
// authentication is the grant, the same as direct approval, no second path.
const approvedViaApp = await call("/agent-policies/agent_1", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    level: "write",
    expectedRevision: "agent_1:requested",
  }),
});
assert.equal(approvedViaApp.status, 200);
assert.deepEqual(await approvedViaApp.json(), {
  level: "write",
  grantedBy: "owner",
  revision: "agent_1:approved",
});
assert.deepEqual(await (await call("/agent-policies/agent_1")).json(), {
  status: "approved",
  revision: "agent_1:approved",
});
// Approval identity comes from authentication, never the policy request body.
assert.deepEqual(
  await (
    await directApproval("/api/agent-policies/agent_1", { method: "GET" })
  ).json(),
  { expectedRevision: "agent_1:approved" },
);
const approval = await directApproval("/api/agent-policies/agent_1", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    level: "read",
    expectedRevision: "agent_1:approved",
  }),
});
assert.equal(approval.status, 200);
assert.deepEqual(await approval.json(), {
  level: "read",
  grantedBy: "owner",
  revision: "agent_1:approved",
});
assert.equal(
  (
    await directApproval("/api/agent-policies/agent_1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ level: "write", expectedRevision: "stale" }),
    })
  ).status,
  409,
);
for (const who of ["key", null])
  assert.equal(
    (
      await directApproval(
        "/api/agent-policies/agent_1",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            level: "write",
            expectedRevision: "agent_1:approved",
          }),
        },
        who,
      )
    ).status,
    who === null ? 401 : 403,
    `approval refusal for ${String(who)}`,
  );
assert.equal(
  (
    await directApproval("/api/agent-policies/agent_1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        level: "write",
        expectedRevision: "agent_1:approved",
        grantedBy: "forged-member",
      }),
    })
  ).status,
  400,
);

for (const [path, body, status] of [
  ["/api/agent-policies/agent_1", "{", 400],
  [
    "/api/agent-policies/agent_missing",
    JSON.stringify({ level: "read", expectedRevision: null }),
    404,
  ],
]) {
  assert.equal(
    (
      await directApproval(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body,
      })
    ).status,
    status,
  );
}
const writesBeforePathTricks = approvalWrites;
for (const path of [
  "/agents/agent_1/%2Fagent-policies/agent_1",
  "/agents/agent_1/../../agent-policies/agent_1",
  "/agent-policies/agent_1/",
  "/AGENT-POLICIES/agent_1",
  "/api/agent-policies/agent_1",
]) {
  const response = await call(
    path,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        level: "write",
        expectedRevision: "agent_1:approved",
      }),
    },
    "owner",
    sendOnly.app,
  );
  assert.ok(response.status === 403 || response.status === 404);
}
assert.equal(
  approvalWrites,
  writesBeforePathTricks,
  "send-only path tricks never reach approval",
);
assert.equal(
  approvalWrites,
  2,
  "only the App request and direct owner approval write policy state",
);
// An idle feed checks clocks, never the full inbox. A reset leaves the row
// read to the client's ordinary GET /member/inbox.
inboxReads = 0;
revisionReads = 0;
const abort = new globalThis.AbortController();
mock.timers.enable({ apis: ["setTimeout"] });
try {
  const response = await call("/member/inbox/events?after=3", {
    signal: abort.signal,
  });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body.getReader();
  const decode = new globalThis.TextDecoder();
  assert.equal(decode.decode((await reader.read()).value), ": open\n\n");
  assert.equal(decode.decode((await reader.read()).value), ": keep-alive\n\n");
  assert.equal(inboxReads, 0, "an unchanged SSE tick must not enumerate rows");
  assert.equal(revisionReads, 1);
  inboxRevision = 4;
  mock.timers.tick(2_000);
  assert.equal(
    decode.decode((await reader.read()).value),
    "event: reset\ndata: {}\n\n",
  );
  assert.equal(
    inboxReads,
    0,
    "even a changed tick leaves the row read to the client",
  );
  assert.equal(revisionReads, 2);
  assert.deepEqual(await (await call("/member/inbox")).json(), {
    items: [],
    next: null,
    cursor: 4,
  });
  assert.equal(inboxReads, 1);
  abort.abort();
  mock.timers.tick(2_000);
  assert.equal((await reader.read()).done, true);
} finally {
  abort.abort();
  mock.timers.tick(2_000);
  mock.timers.reset();
}

const archiveRoute = (operation, who = "owner", agentId = "agent_1") =>
  call(`/agents/${agentId}/${operation}`, { method: "POST" }, who);
assert.equal((await archiveRoute("archive", "key")).status, 403);
assert.equal((await archiveRoute("archive", "owner", "agent_9")).status, 404);
assert.equal(
  (await (await call("/agents")).json())[0].mayArchive,
  true,
  "the owner hears that they may archive",
);
assert.equal(
  (await (await call("/agents", {}, "key")).json()).some(
    (agent) => "mayArchive" in agent,
  ),
  false,
  "a key never does",
);
assert.equal((await archiveRoute("archive")).status, 200);
assert.equal(
  (await (await call("/agents")).json()).some(
    (agent) => agent.agentId === "agent_1",
  ),
  false,
);
assert.deepEqual(
  (await (await call("/archived-agents", {}, "key")).json()).map(
    (agent) => agent.agentId,
  ),
  ["agent_1"],
  "a key can read only granted archived Agents",
);
assert.equal(
  (await directApproval("/api/agent-policies/agent_1", { method: "GET" }))
    .status,
  200,
  "owner-addressed policy remains readable while archived",
);
assert.equal((await archiveRoute("unarchive", "key")).status, 403);
assert.equal((await archiveRoute("unarchive")).status, 200);
assert.equal(
  (await (await call("/agents")).json()).some(
    (agent) => agent.agentId === "agent_1",
  ),
  true,
);

const pageConfig = await (
  await host.app.request("https://oyster.test/apps/capability-fixture/", {
    headers: { Accept: "application/json", "x-who": "owner" },
  })
).json();
const pageSignal = new globalThis.AbortController();
const pageFetch = mock.method(globalThis, "fetch", async (path, init) => {
  assert.equal(
    new Headers(init.headers).get("X-Oyster-Installation"),
    "capability-fixture",
  );
  return call(path, init);
});
try {
  const page = await oysterAppCapabilities({
    config: pageConfig,
    signal: pageSignal.signal,
  });
  const capability = (contract) => {
    const granted = page.find((entry) => entry.id === contract.id);
    assert.ok(granted, contract.id);
    return contract.schema.parse(new RpcStub(granted.handle));
  };
  const subject = { agentId: "agent_1" };
  const policy = capability(agentToolPolicy);
  const current = await policy.status(subject);
  assert.equal(current.status, "approved");
  assert.deepEqual(
    await policy.approve({
      ...subject,
      level: "read",
      expectedRevision: "stale",
    }),
    { error: "revision_conflict" },
  );
  assert.deepEqual(
    await policy.approve({
      ...subject,
      level: "read",
      expectedRevision: current.revision,
    }),
    { status: "approved", revision: "agent_1:approved" },
  );
  const extensions = capability(agentExtensions);
  assert.equal(await extensions.list({ agentId: "agent_9" }), null);
  const extension = { ...subject, installationId: "notes" };
  assert.ok(
    (await extensions.attach(extension)).attached.some(
      (item) => item.installationId === "notes",
    ),
  );
  assert.ok(
    (await extensions.detach(extension)).available.some(
      (item) => item.installationId === "notes",
    ),
  );
  assert.equal(
    (await capability(agentRename).rename({ ...subject, name: "Page proof" }))
      .name,
    "Page proof",
  );
  assert.deepEqual(
    (await capability(agentAvatar).setAvatar({ ...subject, avatar: cat }))
      .avatar,
    cat,
  );
  const files = capability(agentInstructions);
  const previous = await files.read(subject);
  assert.equal(
    (
      await files.set({
        ...subject,
        expectedContent: previous.content,
        content: "Page edit",
      })
    ).content,
    "Page edit",
  );
  await assert.rejects(
    files.set({ ...subject, expectedContent: "stale", content: "Lost" }),
    { code: "CONFLICT" },
  );
  for (const failure of [
    {
      reason: "computer_refused",
      retryable: true,
      detail:
        "Your Agent's Computer is not ready. If it is waking, try again shortly; otherwise start or reconnect it in Computers.",
    },
    {
      reason: "computer_refused",
      retryable: true,
      detail:
        "Reading AGENTS.md from your Agent's Computer timed out. Try loading it again shortly.",
    },
    {
      reason: "computer_refused",
      retryable: true,
      detail:
        "Saving AGENTS.md to your Agent's Computer timed out. It may have saved; reload the file before trying again.",
    },
    { reason: "computer_storage_full", retryable: false },
  ]) {
    instructionFailure = AppFailureCodec.toRpcError(failure);
    for (const operation of [
      () => files.read(subject),
      () =>
        files.set({
          ...subject,
          expectedContent: "Page edit",
          content: "Keep my edit",
        }),
    ]) {
      await assert.rejects(operation, (error) => {
        const expected = AppFailureCodec.toAppError(failure);
        assert.equal(error.reason, expected.reason);
        assert.equal(error.message, expected.message);
        console.log("Home instructions: " + error.message);
        return true;
      });
    }
  }
  instructionFailure = undefined;
  assert.equal(
    (await files.read(subject)).content,
    "Page edit",
    "a refused write never replaced the saved file",
  );
  pageSignal.abort();
  const count = pageFetch.mock.calls.length;
  await assert.rejects(files.read(subject));
  assert.equal(pageFetch.mock.calls.length, count);
} finally {
  pageFetch.mock.restore();
}

await host.removeDeclaration();
assert.equal((await call("/agents")).status, 403);
assert.equal((await call("/agents/agent_1/sessions")).status, 403);
assert.equal((await rename("Nope")).status, 403);
assert.equal((await call("/agent-policies/agent_1")).status, 403);
// Owner-direct calls are a narrow capability, not the App capability table.
// No installation header, even after all App declarations were removed.
const direct = (path, who = "owner", init = { method: "POST" }) =>
  host.app.request(path, {
    ...init,
    headers: { "x-who": who, "Content-Type": "application/json" },
  });
assert.deepEqual(
  capabilities.flatMap(
    (capability) => capability.ownerDirect?.declarations() ?? [],
  ),
  [
    ...[
      "/agents",
      "/agents/:agentId/archive",
      "/agents/:agentId/unarchive",
    ].map((path) => ({
      methods: ["POST"],
      path,
      requirement: { kind: "owner", via: "direct" },
    })),
    {
      methods: ["GET", "POST"],
      path: "/agents/:agentId/cloud-browser/*",
      requirement: { kind: "owner", via: "direct" },
    },
  ],
);
for (const who of ["key", "member", "agent", "anonymous"]) {
  assert.equal(
    (
      await direct("/agents/agent_1/cloud-browser/lease_1/view", who, {
        method: "GET",
      })
    ).status,
    who === "anonymous" ? 401 : 403,
    "only the owner, directly, opens a browser live view",
  );
  for (const operation of ["archive", "unarchive"]) {
    const response = await direct("/agents/agent_1/" + operation, who);
    assert.equal(response.status, who === "anonymous" ? 401 : 403, who);
    assert.equal(
      archived.has("agent_1"),
      false,
      "denial never mutates the Agent",
    );
  }
  assert.equal(
    (
      await direct("/agents", who, {
        method: "POST",
        body: JSON.stringify({ name: "Denied", requestId: "denied" }),
      })
    ).status,
    who === "anonymous" ? 401 : 403,
  );
}
assert.equal((await direct("/agents/agent_1/archive")).status, 200);
assert.equal(archived.has("agent_1"), true);
assert.equal((await direct("/agents/agent_1/unarchive")).status, 200);
assert.equal(archived.has("agent_1"), false);
assert.equal((await direct("/agents/agent_9/archive")).status, 404);
assert.equal(
  (
    await direct("/agents", "owner", {
      method: "POST",
      body: JSON.stringify({ name: "Direct", requestId: "owner-direct" }),
    })
  ).status,
  200,
);
assert.equal(
  (await direct("/agents/agent_1/sessions")).status,
  404,
  "direct owner archive authority does not grant the Session transport",
);
assert.equal(
  (await call("/agents/agent_1/archive", { method: "POST" })).status,
  403,
  "App-mediated calls still need their declared capability",
);
assert.equal(
  (
    await host.app.request("/agents/agent_1/archive", {
      method: "POST",
      headers: { "x-who": "owner", "X-Oyster-Installation": "missing" },
    })
  ).status,
  403,
  "an invalid installation is never treated as owner-direct",
);
// The real capability route uses the shared failure boundary, even before a
// storage adapter can return its directory. Native conformance proves RPC itself.
const brokenAdapter = {
  ...adapter,
  list: async () => {
    throw new Error("Agent directory read failed");
  },
};
const broken = await capabilityFixture({
  capabilities: ["agent.list"],
  adapters: agentCapabilities(brokenAdapter),
  agents: brokenAdapter,
});
const failureLog = mock.method(console, "error", () => undefined);
try {
  const response = await call("/agents", {}, "owner", broken.app);
  assert.equal(response.status, 500);
  assert.match(response.headers.get("content-type"), /application\/json/u);
  const body = await response.json();
  assert.equal(body.reason, "internal");
  assert.match(body.ref, /^[\da-f-]{36}$/u);
  assert.equal(failureLog.mock.calls.length, 1);
  assert.equal(JSON.parse(failureLog.mock.calls[0].arguments[0]).ref, body.ref);
} finally {
  failureLog.mock.restore();
}
console.log("oyster declared agent capabilities: ok");
