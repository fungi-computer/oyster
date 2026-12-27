import { requestFailureResponse } from "./request-failure.js";
import type { TeamRole } from "@fungi.computer/cairn/team-role";
/**
 * Oyster's one authorization owner. Every Oyster HTTP route is registered
 * through {@link routes} with a typed {@link Requirement}; a table's `serve`
 * is the only place those declarations become a Hono router, so an undeclared
 * route cannot be served and a declared one cannot skip its decision.
 *
 * Who may reach what is decided here once, from one {@link Authority}: the
 * owner reaches everything; a named key reaches exactly its Ear Tag grants
 * (Apps, Agents, Computers); an Agent reaches its App tool policy. An
 * anonymous request reaches only the public routes: sign-in, robots.txt and
 * digest-pinned assets. The App gate
 * (`apps/gate.ts`) still owns App-declaration rules; it asks this module for a
 * principal's App reach.
 */
import { Hono, type Context, type Env, type ErrorHandler } from "hono";
import { timing } from "hono/timing";
import type { MiddlewareHandler } from "hono/types";
import * as Schema from "effect/Schema";
import type {
  HostActor,
  AppMethodCallContext,
  AppDeclaration,
} from "@fungi.computer/puffball/app";
import type { ApprovedGrant } from "@fungi.computer/nacre/app-permissions";
import type { AppToolPolicy } from "./apps/tools.js";
import { oysterKeyVocabulary, type LiveOysterKey } from "./keys.js";
import type { CapabilityEnv, OysterAuthResult, OysterHost } from "./host.js";
import type { TenantPrincipal } from "./tenant.js";
import { sameOriginChange } from "./request-origin.js";
import {
  confirmationRefusal,
  originMismatchRefusal,
} from "./owner-sign-out.js";

/**
 * One live key's access to one installation: `write` when its grants admit
 * `apps.use` there, `read` when they admit `apps.read`, otherwise `null` --
 * including for an installation added after the key was issued, unless the
 * key holds "All Apps" (`targets: {kind: "all"}`). The same shape as an
 * Agent's stored {@link AppToolPolicy}; its caller adds `bindingName` (which
 * varies by caller: the plain installation id for the gate, the uppercased
 * binding name for MCP) to reach the full `AppToolAccess`.
 */
export function keyAppAccess(
  key: LiveOysterKey,
  installationId: string,
): AppToolPolicy | null {
  const level = oysterKeyVocabulary.grantsAllow(
    key.grants,
    "apps.use",
    installationId,
  )
    ? "write"
    : oysterKeyVocabulary.grantsAllow(key.grants, "apps.read", installationId)
      ? "read"
      : null;
  if (level === null) return null;
  return {
    level,
    revision: `key:${key.keyId}:${String(key.grantVersion)}`,
    grantedBy: key.owner,
  };
}

/** A Workflow borrows only its live key issuer's member ceiling. */
export function keyGrantedBy(
  key: LiveOysterKey | null,
  memberId: string,
): key is LiveOysterKey {
  return key !== null && key.owner === memberId;
}

/** Repository grants only narrow App access; absence retains unscoped behavior. */
export function keyRepositoryScope(
  key: Pick<LiveOysterKey, "grants">,
): AppMethodCallContext["repositoryScope"] {
  const grants = key.grants.filter((grant) => grant.capability === "repos.use");
  if (grants.length === 0) return undefined;
  if (grants.some((grant) => grant.targets.kind === "all"))
    return { kind: "all" };
  return {
    kind: "selected",
    ids: [
      ...new Set(
        grants.flatMap((grant) =>
          grant.targets.kind === "selected" ? grant.targets.ids : [],
        ),
      ),
    ],
  };
}

/** Plain cause shared by App and Git admission for a Release without scoped-key support. */
export const repositoryScopeUnsupportedMessage =
  "This App's release doesn't support scoped keys yet; update the App or use an unscoped key.";

/** Why an App method call from a host-admitted caller was refused. */
export class AppMethodRefused extends Error {
  override readonly name = "AppMethodRefused";
  /** `detail` is the App's own caller-facing refusal message, when it gave one. */
  constructor(
    readonly code: string,
    detail?: string,
  ) {
    super(
      code === "repository_scope_unsupported"
        ? repositoryScopeUnsupportedMessage
        : detail === undefined
          ? `App method refused: ${code}`
          : `App method refused: ${code}: ${detail}`,
    );
  }
}

/**
 * A scoped key may enter a Release that holds repositories only when the
 * Release declares that it enforces the key's scope itself. Decided from the
 * declaration alone, never from which App it is.
 */
export function repositoryScopeSupport(
  declaration: AppDeclaration | null | undefined,
  scope: AppMethodCallContext["repositoryScope"],
): "supported" | "unsupported" | undefined {
  if (scope === undefined) return undefined;
  if (declaration?.repositoryScopedKeys === true) return "supported";
  return declaration?.backend?.bindings.some(({ name }) => name === "GIT")
    ? "unsupported"
    : undefined;
}

/** Agent access is scoped to the granted Agent ids, never inferred from App grants. */
export function keyAgentAccess(key: LiveOysterKey, agentId: string): boolean {
  return oysterKeyVocabulary.grantsAllow(key.grants, "agents.use", agentId);
}

/**
 * Whether a live key's `computer.use` grant reaches this Computer: every
 * Computer (`all`), or one its selected ids name. Off by default. A host with
 * no Computer id (`null`) is reached only by an `all` grant.
 */
export function keyComputer(
  key: LiveOysterKey,
  computerId: string | null,
): boolean {
  return oysterKeyVocabulary.grantsAllow(
    key.grants,
    "computer.use",
    computerId ?? undefined,
  );
}

/**
 * How an App call a key made re-admits the Computer its frame captured. A key
 * with no `computer.use` grant never chose a Computer: its App reaches the
 * owner's Computer through the App's own approved permissions, exactly as
 * before keys could target Computers (`owner-computer`). A key with a
 * `computer.use` grant reaches only a Computer that grant names, still held by
 * the key's owner (`granted`); any other Computer is `refused`.
 */
export type KeyFrameComputer =
  | Readonly<{ kind: "owner-computer" }>
  | Readonly<{ kind: "granted"; owner: string }>
  | Readonly<{ kind: "refused"; reason: "revoked" | "wrong_computer" }>;

/** Decide {@link KeyFrameComputer} for one live key; a dead key is refused. */
export function keyFrameComputer(
  key: LiveOysterKey | null,
  computerId: string,
): KeyFrameComputer {
  if (key === null) return { kind: "refused", reason: "revoked" };
  if (!key.grants.some((grant) => grant.capability === "computer.use"))
    return { kind: "owner-computer" };
  return keyComputer(key, computerId)
    ? { kind: "granted", owner: key.owner }
    : { kind: "refused", reason: "wrong_computer" };
}

/**
 * Which Computer one key request uses. A key with no `computer.use` grant,
 * or one over all Computers, follows the owner's current selection as it
 * always has, and only the owner names another. A key granted selected
 * Computers uses its own, so the owner switching Computers never moves it:
 * its one Computer, or among several the one `requested` names.
 */
export type KeyComputerChoice =
  | Readonly<{ kind: "owner-selection" }>
  | Readonly<{
      kind: "granted";
      computerId: string;
      /** The key's owner, who must still hold that Computer. */
      owner: string;
    }>
  | Readonly<{ kind: "refused"; status: 400 | 403; error: string }>;

/** Decide {@link KeyComputerChoice} from a key's live grants; a dead key names nothing. */
export function keyComputerChoice(
  key: LiveOysterKey | null,
  requested: string | null,
): KeyComputerChoice {
  const grants = (key?.grants ?? []).filter(
    (grant) => grant.capability === "computer.use",
  );
  const everyComputer = grants.some((grant) => grant.targets.kind === "all");
  const granted = [
    ...new Set(
      grants.flatMap((grant) =>
        grant.targets.kind === "selected" ? grant.targets.ids : [],
      ),
    ),
  ];
  if (requested !== null) {
    if (everyComputer || key === null)
      return { kind: "refused", status: 403, error: "Owner only" };
    return granted.includes(requested)
      ? { kind: "granted", computerId: requested, owner: key.owner }
      : {
          kind: "refused",
          status: 403,
          error: "This key can't use that Computer",
        };
  }
  const [only, ...others] = granted;
  if (key === null || everyComputer || only === undefined)
    return { kind: "owner-selection" };
  if (others.length === 0)
    return { kind: "granted", computerId: only, owner: key.owner };
  return {
    kind: "refused",
    status: 400,
    error: "This key reaches several Computers; name one with ?computerId=",
  };
}

/** The owner, as every owner route receives it. */
export type OwnerPrincipal = Readonly<{
  actor: Extract<HostActor, { kind: "member" }>;
  role: "owner";
}>;

/** True only for a member admitted with the owner role. */
export function oysterPrincipalIsOwner(
  principal: TenantPrincipal,
): principal is OwnerPrincipal {
  return "role" in principal && principal.role === "owner";
}

/** A member, owner or not, as member routes receive it. */
export type MemberPrincipal = Extract<TenantPrincipal, { role: TeamRole }>;

/** The live facts this module reads to decide; every host supplies the same ports. */
export type AuthorityPorts = Readonly<{
  /** One key's live grants; `null` for an unknown, revoked, expired or suspended key. */
  liveKey: (keyId: string) => Promise<LiveOysterKey | null>;
  /** An Agent's host-attested App tool policy; `null` grants no App reach. */
  appToolPolicy: (
    actor: Extract<HostActor, { kind: "agent" }>,
  ) => AppToolPolicy | null | Promise<AppToolPolicy | null>;
  /**
   * The Computer this host's requests reach. A host with none omits it, and
   * then only a key granted every Computer passes a Computer requirement.
   */
  computerId?: string | null;
  /** The Oyster's configured public origin, when it has one: a proxy may rewrite the Host the Worker sees. */
  publicOrigin?: string | null;
}>;

/** A host's own ports: its key store's liveness, its Agents' tool policy and its Computer. */
export function hostAuthorityPorts(
  host: Pick<
    OysterHost,
    "keys" | "appToolPolicy" | "computerId" | "publicOrigin"
  >,
): AuthorityPorts {
  return {
    liveKey: async (keyId) => (await host.keys?.live(keyId)) ?? null,
    appToolPolicy: async (actor) => (await host.appToolPolicy?.(actor)) ?? null,
    computerId: host.computerId ?? null,
    publicOrigin: host.publicOrigin ?? null,
  };
}

/**
 * One request's authority, resolved once from its principal. A key carries
 * its live grants, or `null` once it is no longer live, which reaches nothing.
 */
export type Authority =
  | Readonly<{ kind: "owner"; principal: OwnerPrincipal }>
  | Readonly<{ kind: "member"; principal: MemberPrincipal }>
  | Readonly<{
      kind: "key";
      principal: TenantPrincipal;
      key: LiveOysterKey | null;
    }>
  | Readonly<{
      kind: "agent";
      principal: TenantPrincipal;
      actor: Extract<HostActor, { kind: "agent" }>;
    }>;

/** Resolve one principal's authority through the live key port. */
export async function authorityOf(
  principal: TenantPrincipal,
  ports: AuthorityPorts,
): Promise<Authority> {
  if (oysterPrincipalIsOwner(principal)) return { kind: "owner", principal };
  if ("role" in principal) return { kind: "member", principal };
  const { actor } = principal;
  switch (actor.kind) {
    case "team-key":
      return {
        kind: "key",
        principal,
        key: await ports.liveKey(actor.keyId),
      };
    case "agent":
      return { kind: "agent", principal, actor };
  }
}

/** Whether this authority reaches one Agent and its Sessions. Only the owner and granted keys do. */
export function reachesAgent(authority: Authority, agentId: string): boolean {
  switch (authority.kind) {
    case "owner":
      return true;
    case "key":
      return authority.key !== null && keyAgentAccess(authority.key, agentId);
    case "member":
    case "agent":
      return false;
  }
}

/**
 * Whether this authority reaches one Computer, its workspace files and the
 * media written there. Members do; a key only with `computer.use` naming that
 * Computer or all of them; Agents reach a Computer only through their own
 * attachment owner.
 */
export function reachesComputer(
  authority: Authority,
  computerId: string | null,
): boolean {
  switch (authority.kind) {
    case "owner":
    case "member":
      return true;
    case "key":
      return authority.key !== null && keyComputer(authority.key, computerId);
    case "agent":
      return false;
  }
}

/**
 * A key's or Agent's tool access to one installation, in the App gate's
 * policy shape; `null` when it reaches none. Members and the owner hold
 * no tool policy: the App gate decides them by role.
 */
export async function appToolAccess(
  authority: Authority,
  installationId: string,
  ports: AuthorityPorts,
): Promise<AppToolPolicy | null> {
  switch (authority.kind) {
    case "key":
      return authority.key === null
        ? null
        : keyAppAccess(authority.key, installationId);
    case "agent":
      return ports.appToolPolicy(authority.actor);
    case "owner":
    case "member":
      return null;
  }
}

/** One installation as reach decisions see it. */
export type ReachableInstallation = Readonly<{ installationId: string }>;

/**
 * Whether this authority may see or open one installation at all (the home
 * list, Git). A key needs `apps.read` there; `use` needs `apps.use`.
 * Nothing anonymous reaches one.
 */
export async function reachesInstallation(
  authority: Authority,
  installation: ReachableInstallation,
  access: "read" | "use",
  ports: AuthorityPorts,
): Promise<boolean> {
  switch (authority.kind) {
    case "owner":
    case "member":
      return true;
    case "key":
    case "agent": {
      const policy = await appToolAccess(
        authority,
        installation.installationId,
        ports,
      );
      return policy !== null && (access === "read" || policy.level === "write");
    }
  }
}

/** Whether a live key's grants permit a one-use device enrollment. */
export function allowsMachineEnrollment(key: LiveOysterKey): boolean {
  return (
    key.grants.length === 1 &&
    key.grants[0]?.capability === "machine.enroll" &&
    oysterKeyVocabulary.grantsAllow(key.grants, "machine.enroll")
  );
}

/** The request facts a requirement reads. */
export type RequestFacts = Readonly<{
  /** The incoming request. */
  request: Request;
  /** One path parameter of the matched route. */
  param: (name: string) => string | undefined;
  /** Decode the JSON body (shared with the handler's own read); `null` when it does not match. */
  body: <T>(schema: Schema.Decoder<T>) => Promise<T | null>;
  /** The request's principal, authenticated once by the serving table. */
  principal: () => Promise<OysterAuthResult>;
  /** Whether an App sent this request (the page bridge, or any capability call). */
  mediated: boolean;
  /** The Agents this request's delegated App grant selects. */
  agents: AgentCeiling;
  ports: AuthorityPorts;
}>;

/**
 * The Agents an App's admitted capability grant reaches: every Agent its
 * principal reaches, or exactly the selected ones. A request no App
 * capability narrowed carries `"all"`; principal reach still decides.
 */
export type AgentCeiling = "all" | ReadonlySet<string>;

/** An admitted grant's resources as an Agent ceiling; a non-Agent selection reaches no Agent. */
export function agentCeiling(
  resources: ApprovedGrant["resources"],
): AgentCeiling {
  return resources === "tenant-scope"
    ? "all"
    : new Set(
        resources.flatMap((resource) =>
          resource.kind === "agent" ? [resource.id] : [],
        ),
      );
}

/** Whether a ceiling holds this Agent. */
export function withinCeiling(ceiling: AgentCeiling, agentId: string): boolean {
  return ceiling === "all" || ceiling.has(agentId);
}

/** A refusal this module returns before any handler runs. */
function refused(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

/** Every requirement kind; the law test proves each has both outcomes. */
export type RequirementKind =
  | "public"
  | "door"
  | "owner"
  | "member"
  | "app"
  | "apps"
  | "agent"
  | "agents"
  | "computer";

/** How the law and the host table read one route's requirement. */
export type DeclaredRequirement = Readonly<{
  kind: RequirementKind;
  /** An owner route's reach: `direct` refuses App-mediated requests. */
  via?: "direct" | "direct-or-app";
  /** Why a route needs no Oyster principal (`public`, `door`). */
  reason?: string;
}>;

/** The token only this module holds; a requirement cannot be minted without it. */
const mint = Symbol("oyster.requirement.mint");

/** A requirement's label and decision, readable only inside this module. */
type MintRecord<Admitted> = Readonly<{
  declared: DeclaredRequirement;
  admit: (facts: RequestFacts) => Promise<Admitted | Response>;
}>;

/** Module-private reader of a requirement's mint record; set once below. */
let mintRecordOf: <Admitted>(
  value: Requirement<Admitted>,
) => MintRecord<Admitted> | undefined;

/**
 * One route's declared requirement: an opaque, frozen value only this module
 * mints. Its label and decision live in private fields that only this module
 * reads, so a copy, a look-alike, an overridden method or a relabelled field
 * changes nothing a route serves, and registering a non-minted value throws.
 */
export class Requirement<Admitted> {
  /** Type-only: what the requirement admits. Never present at run time. */
  declare readonly admitted?: Admitted;
  readonly #declared: DeclaredRequirement;
  readonly #admit: (facts: RequestFacts) => Promise<Admitted | Response>;

  static {
    mintRecordOf = (value) =>
      #declared in value
        ? { declared: value.#declared, admit: value.#admit }
        : undefined;
  }

  /** Module-private: use the requirement constructors below. */
  constructor(
    token: symbol,
    declared: DeclaredRequirement,
    admit: (facts: RequestFacts) => Promise<Admitted | Response>,
  ) {
    if (token !== mint)
      throw new Error("Only authorization.ts mints route requirements");
    this.#declared = Object.freeze({ ...declared });
    this.#admit = admit;
    Object.freeze(this);
  }
}

function requirement<Admitted>(
  declared: DeclaredRequirement,
  admit: (facts: RequestFacts) => Promise<Admitted | Response>,
): Requirement<Admitted> {
  return new Requirement(mint, declared, admit);
}

/** Authenticate, or answer the table's own unauthenticated refusal. */
async function signedIn(
  facts: RequestFacts,
): Promise<TenantPrincipal | Response> {
  const result = await facts.principal();
  return result.kind === "admitted"
    ? result.principal
    : unauthenticated(facts.request, result);
}

/** A browser page asks to sign in; every other refused request gets its status. */
export function unauthenticated(
  request: Request,
  result: Extract<OysterAuthResult, { kind: "refused" }>,
): Response {
  if (
    (result.status === 401 || result.status === 403) &&
    request.method === "GET" &&
    (request.headers.get("Accept") ?? "").includes("text/html")
  )
    return new Response(null, { status: 302, headers: { Location: "/login" } });
  const headers = new Headers();
  if (result.retryAfter !== undefined)
    headers.set("Retry-After", String(result.retryAfter));
  return Response.json(
    { error: "Sign in to use this Oyster" },
    { status: result.status, headers },
  );
}

/** Served without any principal: sandboxed App bytes, page assets, sign-in. */
export function publicRoute(reason: string): Requirement<null> {
  return requirement({ kind: "public", reason }, () => Promise.resolve(null));
}

/**
 * The route verifies its own credential (MCP, Git, signed webhook delivery,
 * device enrollment); `reason` names that credential. A door that reads an
 * Oyster principal decides its reach through this module's functions.
 */
export function door(reason: string): Requirement<null> {
  return requirement({ kind: "door", reason }, () => Promise.resolve(null));
}

/** Where an owner request came from: the owner directly, or an App acting through the shell. */
export type OwnerOrigin = "owner-direct" | "app";

/** What an owner route receives. */
export type OwnerAdmission = Readonly<{
  principal: OwnerPrincipal;
  origin: OwnerOrigin;
  /** Whether the App grant that carried this request selects this Agent. */
  delegatesAgent: (agentId: string) => boolean;
}>;

/**
 * The owner only. `direct` also refuses an App-mediated request (one the
 * page bridge sends with `X-Oyster-Installation`, and every request a
 * capability table serves): consent and secrets never ride an App.
 * The one App-asked path in is Settings: `settings-rail/offered.ts` lists the
 * actions that call `direct` routes as the owner, after its own access checks.
 * Add nothing there that takes a secret or gives an App more access.
 */
export function owner(
  via: "direct" | "direct-or-app",
): Requirement<OwnerAdmission> {
  return requirement({ kind: "owner", via }, async (facts) => {
    const principal = await signedIn(facts);
    if (principal instanceof Response) return principal;
    if (!oysterPrincipalIsOwner(principal)) return refused(403, "Owner only");
    const origin: OwnerOrigin = facts.mediated ? "app" : "owner-direct";
    if (via === "direct" && origin === "app")
      return refused(403, "Owner direct only");
    return {
      principal,
      origin,
      delegatesAgent: (agentId) => withinCeiling(facts.agents, agentId),
    };
  });
}

/**
 * Any member, owner or not; never a key or Agent. `deny` shapes the
 * refusal for a contract whose wire already names one.
 */
export function member(
  deny: () => Response = () => refused(403, "Members only"),
): Requirement<Readonly<{ principal: MemberPrincipal }>> {
  return requirement({ kind: "member" }, async (facts) => {
    const principal = await signedIn(facts);
    if (principal instanceof Response) return principal;
    return "role" in principal ? { principal } : deny();
  });
}

/**
 * An App route: any signed-in principal, decided per call by the App gate,
 * which reads this module's {@link appToolAccess}.
 */
export function app(): Requirement<Readonly<{ principal: TenantPrincipal }>> {
  return requirement({ kind: "app" }, async (facts) => {
    const principal = await signedIn(facts);
    return principal instanceof Response ? principal : { principal };
  });
}

/** What a collection route receives: the authority and its reach over each item. */
export type CollectionAdmission<Item> = Readonly<{
  authority: Authority;
  /** Whether this authority may see one item of the collection. */
  reaches: (item: Item) => Promise<boolean>;
}>;

/** The installation list (the home page): the owner sees all, keys their granted ones. */
export function apps(): Requirement<
  CollectionAdmission<ReachableInstallation>
> {
  return requirement({ kind: "apps" }, async (facts) => {
    const authority = await signedInAuthority(facts);
    if (authority instanceof Response) return authority;
    return {
      authority,
      reaches: (installation) =>
        reachesInstallation(authority, installation, "read", facts.ports),
    };
  });
}

/** Resolve a signed-in principal's authority, refusing an anonymous request. */
async function signedInAuthority(
  facts: RequestFacts,
): Promise<Authority | Response> {
  const principal = await signedIn(facts);
  if (principal instanceof Response) return principal;
  return authorityOf(principal, facts.ports);
}

/** What an Agent route receives. */
export type AgentAdmission = Readonly<{
  authority: Authority;
  principal: TenantPrincipal;
  agentId: string;
}>;

/**
 * One Agent, named by the route's `:agentId` (or by `id` from the request):
 * the owner, or a key granted `agents.use` for that Agent id.
 */
export function agent(
  id: (facts: RequestFacts) => Promise<string | null> = (facts) =>
    Promise.resolve(facts.param("agentId") ?? null),
): Requirement<AgentAdmission> {
  return requirement({ kind: "agent" }, async (facts) => {
    const authority = await signedInAuthority(facts);
    if (authority instanceof Response) return authority;
    const agentId = await id(facts);
    if (agentId === null) return refused(400, "Name the Agent");
    if (
      !reachesAgent(authority, agentId) ||
      !withinCeiling(facts.agents, agentId)
    )
      return refused(403, "Agent access denied");
    return { authority, principal: authority.principal, agentId };
  });
}

/** What an Agent collection route receives. */
export type AgentCollectionAdmission = CollectionAdmission<string> &
  Readonly<{
    /** Whether `reaches` admits every Agent, so nothing needs filtering. */
    everyAgent: boolean;
  }>;

/**
 * Agents (and their inbox rows): the owner sees all, a key its granted
 * Agents, and either only within the App grant that carried the request.
 */
export function agents(): Requirement<AgentCollectionAdmission> {
  return requirement({ kind: "agents" }, async (facts) => {
    const authority = await signedInAuthority(facts);
    if (authority instanceof Response) return authority;
    return {
      authority,
      everyAgent: authority.kind === "owner" && facts.agents === "all",
      reaches: (agentId) =>
        Promise.resolve(
          reachesAgent(authority, agentId) &&
            withinCeiling(facts.agents, agentId),
        ),
    };
  });
}

/** The host's Computer, its workspace files and media: see {@link reachesComputer}. */
export function computer(): Requirement<
  Readonly<{ principal: TenantPrincipal }>
> {
  return requirement({ kind: "computer" }, async (facts) => {
    const authority = await signedInAuthority(facts);
    if (authority instanceof Response) return authority;
    if (!reachesComputer(authority, facts.ports.computerId ?? null))
      return refused(403, "Computer access requires an owner or key");
    return { principal: authority.principal };
  });
}

/** An HTTP method a route may declare. */
export type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/** One declared route, as the law test and the host's table read it. */
export type RouteDeclaration = Readonly<{
  methods: readonly Method[] | "ALL";
  path: string;
  requirement: DeclaredRequirement;
}>;

/** How a served table reads one request's principal. */
type PrincipalSource<E extends Env> = (
  context: Context<E>,
) => Promise<OysterAuthResult>;

/** A handler receives the request and exactly what its requirement admitted. */
export type Handler<E extends Env, P extends string, Admitted> = (
  context: Context<E, P>,
  admitted: Admitted,
) => Response | Promise<Response>;

/** Per-route options; middleware runs after the requirement admits. */
export type RouteOptions<E extends Env, P extends string> = Readonly<{
  middleware?: readonly MiddlewareHandler<E, P>[];
  /**
   * Stricter provenance for this route's changes. Every route that is not
   * `publicRoute` or `door` already refuses a change another page sent; these
   * ask for more.
   */
  origin?: Readonly<{
    /** Refuse a change that names no Origin (only a page may make it). */
    requireOrigin?: boolean;
    /** Also refuse a change the person did not make with their own click. */
    requireUserActivation?: boolean;
  }>;
}>;

const noStore = { "Cache-Control": "no-store" } as const;

/**
 * The one provenance rule for changes. A route answers a request that is not a
 * read only if it came from the page this Oyster served; a route that verifies
 * its own credential (`publicRoute`, `door`) decides that itself.
 */
function foreignChange(
  request: Request,
  kind: string,
  publicOrigin: string | null | undefined,
  options: RouteOptions<Env, string>["origin"],
): Response | null {
  const method = request.method;
  if (
    method === "GET" ||
    method === "HEAD" ||
    method === "OPTIONS" ||
    kind === "public" ||
    kind === "door"
  )
    return null;
  if (!sameOriginChange(request, publicOrigin, options))
    return Response.json(originMismatchRefusal, {
      status: 403,
      headers: noStore,
    });
  if (
    options?.requireUserActivation === true &&
    request.headers.get("sec-fetch-user") !== "?1"
  )
    return Response.json(confirmationRefusal, {
      status: 403,
      headers: noStore,
    });
  return null;
}

type Entry<E extends Env> =
  | Readonly<{
      kind: "route";
      declaration: RouteDeclaration;
      /** Register requirement, then middleware, then handler on one router. */
      mount: (
        hono: Hono<E>,
        principal: PrincipalSource<E>,
        ports: AuthorityPorts,
        delegation: DelegationSource<E>,
      ) => void;
    }>
  | Readonly<{ kind: "table"; table: Routes<E> }>;

/** A table's routes and error handler, readable only inside this module. */
type TableRecord<E extends Env> = Readonly<{
  entries: readonly Entry<E>[];
  errorHandler: () => ErrorHandler<E> | undefined;
}>;

/** Module-private reader of a table's record; set once below. */
let tableRecordOf: <E extends Env>(
  table: Routes<E>,
) => TableRecord<E> | undefined;

/** A table's record, or a refusal for anything `routes()` did not build. */
function recordOf<E extends Env>(table: Routes<E>): TableRecord<E> {
  const record = tableRecordOf(table);
  if (record === undefined)
    throw new Error("routes() did not build this route table");
  return record;
}

/**
 * A declared route table: a frozen, opaque value only {@link routes} builds.
 * Its routes live in a private record; including or serving reads only that
 * record, never a method a copy could override. A table cannot serve itself:
 * only {@link serveHost}, {@link serveDoors} and {@link serveCapability} do,
 * each with the principal its composition root admits. There is no `use`: a
 * path-wide middleware could serve a path no route declares.
 */
export class Routes<E extends Env> {
  readonly #entries: Entry<E>[] = [];
  #errorHandler: ErrorHandler<E> | undefined = undefined;

  static {
    tableRecordOf = (table) =>
      #entries in table
        ? {
            entries: table.#entries,
            errorHandler: () => table.#errorHandler,
          }
        : undefined;
  }

  /** Module-private: use {@link routes}. */
  constructor(token: symbol) {
    if (token !== mint)
      throw new Error("Only authorization.ts builds route tables");
    Object.freeze(this);
  }

  /** Register one GET route. */
  get<P extends string, A>(
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register(["GET"], path, requirement, handler, options);
  }

  /** Register one POST route. */
  post<P extends string, A>(
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register(["POST"], path, requirement, handler, options);
  }

  /** Register one PUT route. */
  put<P extends string, A>(
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register(["PUT"], path, requirement, handler, options);
  }

  /** Register one DELETE route. */
  delete<P extends string, A>(
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register(["DELETE"], path, requirement, handler, options);
  }

  /** Register one route for every method. */
  all<P extends string, A>(
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register("ALL", path, requirement, handler, options);
  }

  /** Register one route for several methods. */
  on<P extends string, A>(
    methods: readonly Method[],
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options?: RouteOptions<E, NoInfer<P>>,
  ): this {
    return this.#register(methods, path, requirement, handler, options);
  }

  /** Serve another table's routes at this position, keeping its own error handler. */
  include(other: Routes<E>): this {
    recordOf(other);
    this.#entries.push({ kind: "table", table: other });
    return this;
  }

  /** Answer an error thrown by this table's own handlers. */
  onError(handler: ErrorHandler<E>): this {
    this.#errorHandler = handler;
    return this;
  }

  /** Every route this table and its included tables declare, in serving order. */
  declarations(): readonly RouteDeclaration[] {
    return declarationsOf(this);
  }

  #register<P extends string, A>(
    methods: readonly Method[] | "ALL",
    path: P,
    requirement: Requirement<A>,
    handler: Handler<E, P, A>,
    options: RouteOptions<E, P> = {},
  ): this {
    // Only the mint record decides: a copy or look-alike has none, and a
    // minted value's own properties are never read.
    const record = mintRecordOf(requirement);
    if (record === undefined)
      throw new Error(
        `${path} names a requirement authorization.ts did not mint`,
      );
    this.#entries.push({
      kind: "route",
      declaration: { methods, path, requirement: record.declared },
      mount: (hono, principal, ports, delegation) => {
        // One admission per request, shared down the middleware chain.
        const admittedFor = new WeakMap<object, Readonly<{ value: A }>>();
        const gate: MiddlewareHandler<E, P> = async (context, next) => {
          const foreign = foreignChange(
            context.req.raw,
            record.declared.kind,
            ports.publicOrigin,
            options.origin,
          );
          if (foreign !== null) return foreign;
          const admitted = await record.admit({
            request: context.req.raw,
            param: (name) => context.req.param(name),
            body: async (schema) => {
              const decoded = Schema.decodeUnknownOption(
                Schema.fromJsonString(schema),
              )(await context.req.text());
              return decoded._tag === "Some" ? decoded.value : null;
            },
            principal: () => principal(context),
            ...delegation(context),
            ports,
          });
          if (admitted instanceof Response) return admitted;
          admittedFor.set(context, { value: admitted });
          await next();
          return undefined;
        };
        const finish: Handler<E, P, null> = async (context) => {
          const admitted = admittedFor.get(context);
          if (admitted === undefined)
            throw new Error("A route handler ran without its admission");
          return handler(context, admitted.value);
        };
        // Hono runs same-path handlers in registration order.
        const chain = [gate, ...(options.middleware ?? [])];
        for (const step of chain)
          if (methods === "ALL") hono.all(path, step);
          else hono.on([...methods], path, step);
        if (methods === "ALL")
          hono.all(path, (context) => finish(context, null));
        else hono.on([...methods], path, (context) => finish(context, null));
      },
    });
    return this;
  }
}

/** Start a declared route table. */
export function routes<E extends Env>(): Routes<E> {
  return new Routes<E>(mint);
}

/** A table's declarations, read from its record and its included records. */
function declarationsOf<E extends Env>(
  table: Routes<E>,
): readonly RouteDeclaration[] {
  return recordOf(table).entries.flatMap((entry) =>
    entry.kind === "route" ? [entry.declaration] : declarationsOf(entry.table),
  );
}

/** What a header hook may read of a finished response: never its body or request. */
export type ResponseView = Readonly<{
  status: number;
  /** A copy: changing it changes nothing served. */
  headers: Headers;
}>;

/** One header hook: the headers to add to a finished response, if any. */
export type ResponseHeaders = (
  response: ResponseView,
) => Readonly<Record<string, string>> | null;

/** How the host table is served beyond its principal and ports. */
export type HostServeOptions = Readonly<{
  /**
   * Headers to add to every finished response (never an upgraded socket).
   * Each hook sees only a read-only view of the response the route answered
   * with, after its requirement decided, and can only add headers.
   */
  headers?: readonly ResponseHeaders[];
  /** Record Server-Timing through Hono's own `timing` middleware. */
  serverTiming?: Readonly<{ totalDescription: string }>;
}>;

/** Whether an App carried one request, and the Agents its grant selects. */
type DelegationSource<E extends Env> = (
  context: Context<E>,
) => Pick<RequestFacts, "mediated" | "agents">;

/** What `serveTable` needs; never built from caller-supplied fields. */
type ServeRules<E extends Env> = Readonly<{
  headers: readonly ResponseHeaders[];
  serverTiming: Readonly<{ totalDescription: string }> | null;
  delegation: DelegationSource<E>;
}>;

/**
 * The page bridge names the installation an App call comes from. A host
 * route it reaches is no capability, so no capability grant narrows it.
 */
const bridged = (context: Context) => ({
  mediated: context.req.raw.headers.has("X-Oyster-Installation"),
  agents: "all" as const,
});

/**
 * Serve one table: the only `Hono` the Oyster host builds. Each route runs
 * its requirement first, then its middleware, then its handler. Nothing a
 * caller supplies runs before a route's requirement: timing is Hono's own
 * middleware, and header hooks run on the finished response.
 */
function serveTable<E extends Env>(
  table: Routes<E>,
  principal: PrincipalSource<E>,
  ports: AuthorityPorts,
  rules: ServeRules<E>,
): Hono<E> {
  const { entries, errorHandler } = recordOf(table);
  const hono = new Hono<E>();
  if (rules.serverTiming !== null) {
    const { totalDescription } = rules.serverTiming;
    hono.use(
      timing({
        totalDescription,
        enabled: (context) => context.res.status !== 101,
      }),
    );
  }
  const hooks = rules.headers;
  hono.use(async (context, next) => {
    await next();
    const response = context.res;
    // An upgraded socket keeps the runtime's own response.
    if (response.status === 101) return;
    const headers = new Headers(response.headers);
    for (const hook of hooks) {
      const added = hook({
        status: response.status,
        headers: new Headers(response.headers),
      });
      if (added !== null)
        for (const [name, value] of Object.entries(added))
          headers.set(name, value);
    }
    // A fresh response with mutable headers, the route's status and body.
    context.res = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });
  for (const entry of entries)
    if (entry.kind === "table")
      hono.route(
        "/",
        serveTable(entry.table, principal, ports, {
          headers: [],
          serverTiming: null,
          delegation: rules.delegation,
        }),
      );
    else entry.mount(hono, principal, ports, rules.delegation);
  const handler = errorHandler();
  if (handler !== undefined) hono.onError(handler);
  return hono;
}

/** A served table: it answers requests and names what it serves, and is never a router. */
export type ServedTable<E extends Env> = Readonly<{
  /** Answer one request. */
  fetch: (...request: Parameters<Hono<E>["fetch"]>) => Promise<Response>;
  /** Answer one request built from a path or URL (tests and composition). */
  request: (...request: Parameters<Hono<E>["request"]>) => Promise<Response>;
  /** Every path the router answers, for the law test. */
  servedPaths: () => readonly string[];
}>;

function servedView<E extends Env>(
  table: Routes<E>,
  hono: Hono<E>,
): ServedTable<E> {
  if (recordOf(table).errorHandler() === undefined)
    hono.onError((cause) => requestFailureResponse(cause));
  return Object.freeze({
    fetch: async (...request: Parameters<Hono<E>["fetch"]>) =>
      hono.fetch(...request),
    request: async (...request: Parameters<Hono<E>["request"]>) =>
      hono.request(...request),
    servedPaths: () => hono.routes.map((route) => route.path),
  });
}

const hostServeOptionNames = new Set<PropertyKey>(["headers", "serverTiming"]);

/**
 * Serve a tenant host's table: the composition root (`oysterRouteTable`)
 * supplies how a request authenticates. An option this function does not
 * know is refused rather than ignored.
 */
export function serveHost<E extends Env>(
  table: Routes<E>,
  authenticate: (request: Request) => Promise<OysterAuthResult>,
  ports: AuthorityPorts,
  options: HostServeOptions = {},
): ServedTable<E> {
  for (const name of Reflect.ownKeys(options))
    if (!hostServeOptionNames.has(name))
      throw new Error(`serveHost has no option ${String(name)}`);
  return servedView(
    table,
    serveTable(table, (context) => authenticate(context.req.raw), ports, {
      headers: Object.hasOwn(options, "headers") ? (options.headers ?? []) : [],
      serverTiming: Object.hasOwn(options, "serverTiming")
        ? (options.serverTiming ?? null)
        : null,
      delegation: bridged,
    }),
  );
}

/**
 * Serve a table of doors and public routes only (a Worker's top-level
 * dispatch, before any tenant is selected): a route that needs an Oyster
 * principal is refused, never admitted.
 */
export function serveDoors<E extends Env>(table: Routes<E>): ServedTable<E> {
  return servedView(
    table,
    serveTable(
      table,
      () => Promise.resolve({ kind: "refused", status: 401 }),
      { liveKey: () => Promise.resolve(null), appToolPolicy: () => null },
      { headers: [], serverTiming: null, delegation: bridged },
    ),
  );
}

/**
 * Serve one capability's declared table under the host dispatcher's
 * admission, read from `c.env`: the App already holds the capability, and
 * each route still decides its own resource. Every request here is
 * App-mediated, however it was admitted (a header or a browser socket's
 * query), so `owner("direct")` always refuses inside a capability, and
 * every Agent decision stays within the admitted grant's selection.
 */
export function serveCapability(
  table: Routes<CapabilityEnv>,
  ports: AuthorityPorts,
): ServedTable<CapabilityEnv> {
  return servedView(
    table,
    serveTable(
      table,
      (context) =>
        Promise.resolve({ kind: "admitted", principal: context.env.principal }),
      ports,
      {
        headers: [],
        serverTiming: null,
        delegation: (context) => ({
          mediated: true,
          agents: agentCeiling(context.env.grant.resources),
        }),
      },
    ),
  );
}
