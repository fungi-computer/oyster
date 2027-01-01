import { repositoryScopeUnsupportedMessage } from "./authorization.js";
/** One admitted path for external and installation-authored repository writes. */
import {
  appGitPushFactSchema,
  gitPushQuestionSchema,
  gitPushVerdictSchema,
  gitWriterSchema,
  type AppGitPushFact,
  type GitBinding,
  type GitExchangeRequest,
  type GitExchangeResponse,
  type GitPushQuestion,
  type GitPushVerdict,
  type GitRefUpdate,
  type GitWriter,
} from "@fungi.computer/agar/git";
import { gitRepositoryNameSchema } from "@fungi.computer/puffball/git-representation";
import {
  readReceivePackReport,
  parseReceivePack,
  refusalReport,
} from "@fungi.computer/agar/git-wire";
import type { HostActor } from "@fungi.computer/puffball/app-method-runtime";
import { defineIdFamily } from "@fungi.computer/cairn/id";

import type { AppDeclaration } from "@fungi.computer/puffball/app";
import type { Installation } from "@fungi.computer/nacre/app-permissions";

/** Installation-scoped storage; transport and credentials stay with its provider adapter. */
export type GitStore = GitBinding &
  Readonly<{
    /** Native HTTP reads can stream; this host-only channel never enters App RPC. */
    readHttp?(
      repository: string,
      request: GitExchangeRequest,
      assertAdmitted: () => Promise<void>,
    ): Promise<Response>;
  }>;
/** Live host authority, reopened before every provider call. */
export type GitGrants = Readonly<{
  /** Reopen the host authority for this repository and requested scope. */
  admits(
    writer: GitWriter,
    repository: string,
    scope: "read" | "write",
  ): Promise<boolean>;
}>;
/** Reuse the live installation/verified Release rule without opening provider storage. */
export function createInstallationGitAdmission(
  ports: Readonly<{
    currentInstallation(): Promise<Installation | null>;
    declaration(current: Installation): Promise<AppDeclaration | null>;
  }>,
): GitGrants["admits"] {
  return async () => {
    const current = await ports.currentInstallation();
    if (current === null) return false;
    const declaration = await ports.declaration(current);
    return declaration?.capabilities.includes("git.repository") === true;
  };
}

/** Repository rules owned by the selected App; a missing or malformed answer refuses. */
export type GitPolicy = Readonly<{
  /** Ask the selected App to decide every ref update in the whole push. */
  authorize(question: GitPushQuestion): Promise<GitPushVerdict>;
}>;
/** Durable accepted-ref journal; record commits before the provider result is acknowledged. */
export type GitJournal = Readonly<{
  /** Read the last durably accepted hash for a ref, or null if unknown. */
  tip(repository: string, ref: string): Promise<string | null>;
  /** Persist accepted refs and their fact before acknowledging the push. */
  record(fact: AppGitPushFact): Promise<void>;
}>;
/** Host-held read/write path; Apps receive only its installation-authored binding. */
export type AdmittedGit = Readonly<{
  /** Admit an external writer through host authority, App policy and the journal. */
  push(
    writer: Extract<GitWriter, { kind: "actor" }>,
    repository: string,
    request: GitExchangeRequest,
  ): Promise<GitExchangeResponse>;
  /** Recheck host read authority before exchanging provider bytes. */
  read(
    writer: Extract<GitWriter, { kind: "actor" }>,
    repository: string,
    request: GitExchangeRequest,
  ): Promise<Response>;
  /** Bind installation-authored operations; null attribution is lifecycle-only. */
  binding(onBehalfOf: HostActor | null): GitBinding;
}>;
const ids = defineIdFamily({
  family: "oyster-git-push",
  version: 1,
  kinds: { event: { prefix: "gitpush" } },
});
const ZERO = "0".repeat(40);
const MAX_BYTES = 64 * 1024 * 1024;

/** A live grant refusal, distinct from provider and execution failures. */
export class GitGrantRefused extends Error {
  constructor(readonly reason?: "unsupported_release") {
    super(
      reason === "unsupported_release"
        ? repositoryScopeUnsupportedMessage
        : "Git host grant refused",
    );
    this.name = "GitGrantRefused";
  }
}

/** What a host additionally holds a Workflow writer's push to. */
export type WorkflowPushRules = Readonly<{
  /** The receive-pack advertisement a Workflow's client is answered with. */
  advertise(body: Uint8Array): Uint8Array;
  /** Refused refs with their reason; none admits the push to App policy. */
  refusals(
    store: GitStore,
    repository: string,
    push: Readonly<{
      updates: readonly GitRefUpdate[];
      pack: Uint8Array;
      branches: readonly string[];
    }>,
  ): Promise<readonly Readonly<{ ref: string; message: string }>[]>;
  /** The reason the provider's own failure gives, in words; null if none. */
  exchangeRefusal(cause: unknown, packBytes: number): string | null;
  /** Aborts the provider's part of one Workflow push that runs too long. */
  exchangeDeadline(): AbortSignal;
}>;

/** Fixed order: host grant, Workflow ceiling, App policy, provider exchange, durable journal. */
export function createAdmittedGit(
  ports: Readonly<{
    installationId: string;
    store: GitStore;
    /** Absent: a Workflow is held to its branch list alone. */
    workflowPush?: WorkflowPushRules;
    grants: GitGrants;
    policy: GitPolicy;
    journal: GitJournal;
    /** Host-held invocation closure, checked after asynchronous authority admission. */
    beforeProvider?: (() => void) | undefined;
  }>,
): AdmittedGit {
  const { store, grants, policy, journal } = ports;
  async function admit(
    writer: GitWriter,
    repository: string,
    scope: "read" | "write",
  ) {
    gitRepositoryNameSchema.parse(repository);
    gitWriterSchema.parse(writer);
    if (
      writer.kind === "installation" &&
      writer.installationId !== ports.installationId
    )
      throw new Error("Git installation authority mismatch");
    if (!(await grants.admits(writer, repository, scope)))
      throw new GitGrantRefused();
    ports.beforeProvider?.();
  }
  const refusal = (
    updates: readonly GitRefUpdate[],
    capabilities: readonly string[],
    verdict: GitPushVerdict & { allowed: false },
  ): GitExchangeResponse => ({
    status: 200,
    headers: {
      "content-type": "application/x-git-receive-pack-result",
      "cache-control": "no-store",
    },
    body: refusalReport(verdict, updates, capabilities),
  });
  async function exchange(
    writer: GitWriter,
    repository: string,
    request: GitExchangeRequest,
  ): Promise<GitExchangeResponse> {
    if (request.service !== "receive-pack") {
      await admit(writer, repository, "read");
      return store.exchange(repository, request);
    }
    const rules =
      writer.kind === "actor" && writer.workflow !== undefined
        ? ports.workflowPush
        : undefined;
    if (request.phase === "advertise") {
      await admit(writer, repository, "write");
      const advertised = await store.exchange(repository, request);
      return rules === undefined || advertised.status !== 200
        ? advertised
        : { ...advertised, body: rules.advertise(advertised.body) };
    }
    if (request.body === null || request.body.byteLength > MAX_BYTES)
      throw new Error("Invalid or oversized Git push");
    const parsed = parseReceivePack(request.body);
    if (parsed.kind === "invalid") {
      if (
        parsed.head !== undefined &&
        rules !== undefined &&
        writer.kind === "actor"
      ) {
        await admit(writer, repository, "write");
        const refused = await rules.refusals(store, repository, {
          updates: parsed.head.updates,
          pack: new Uint8Array(),
          branches: writer.workflow?.branches ?? [],
        });
        return refusal(parsed.head.updates, parsed.head.capabilities, {
          allowed: false,
          refused: [...refused],
        });
      }
      return {
        status: 400,
        headers: {},
        body: new TextEncoder().encode(`Invalid Git push: ${parsed.reason}`),
      };
    }
    if (parsed.kind === "probe") {
      // Git's pre-flight for a chunked push asks only whether a write would
      // be admitted; the pack follows in the next request.
      await admit(writer, repository, "write");
      return {
        status: 200,
        headers: {
          "content-type": "application/x-git-receive-pack-result",
          "cache-control": "no-store",
        },
        body: new Uint8Array(),
      };
    }
    const { updates, capabilities } = parsed;
    await admit(writer, repository, "write");
    if (writer.kind === "actor") {
      if (rules !== undefined) {
        const refused = await rules.refusals(store, repository, {
          updates,
          pack: parsed.pack,
          branches: writer.workflow?.branches ?? [],
        });
        if (refused.length > 0)
          return refusal(updates, capabilities, {
            allowed: false,
            refused: [...refused],
          });
      }
      const outside =
        writer.workflow === undefined
          ? []
          : updates.filter(
              ({ ref }) => !writer.workflow?.branches.includes(ref),
            );
      const allowed = (writer.workflow?.branches ?? [])
        .map((ref) => ref.replace(/^refs\/heads\//u, ""))
        .join(", ");
      if (outside.length > 0)
        return refusal(updates, capabilities, {
          allowed: false,
          refused: outside.map(({ ref }) => ({
            ref,
            message: `This step may push only to ${allowed}, not ${ref.replace(/^refs\/heads\//u, "")}. To change that, open the step in Trellis, add it under "Branches this step may push to" and publish the workflow again`,
          })),
        });
      const question = gitPushQuestionSchema.parse({
        repository,
        writer,
        updates,
      });
      const verdict = gitPushVerdictSchema.parse(
        await policy.authorize(question),
      );
      if (!verdict.allowed) return refusal(updates, capabilities, verdict);
    }
    const journaled = new Map<string, string | null>();
    for (const { ref } of updates)
      journaled.set(ref, await journal.tip(repository, ref));
    // Reopen the grant after asynchronous App/journal work, immediately before I/O.
    await admit(writer, repository, "write");
    let response;
    try {
      response = await store.exchange(
        repository,
        rules === undefined
          ? request
          : { ...request, signal: rules.exchangeDeadline() },
      );
    } catch (cause) {
      const message = rules?.exchangeRefusal(cause, parsed.pack.byteLength);
      if (message === undefined || message === null) throw cause;
      return refusal(updates, capabilities, {
        allowed: false,
        refused: updates.map(({ ref }) => ({ ref, message })),
      });
    }
    if (response.status < 200 || response.status >= 300) return response;
    const accepted = readReceivePackReport(
      response.body,
      capabilities.includes("side-band") ||
        capabilities.includes("side-band-64k"),
      capabilities.includes("report-status-v2"),
    );
    const moved = accepted.map((result): GitRefUpdate => {
      const command = updates.find(({ ref }) => ref === result.sourceRef);
      if (command === undefined)
        throw new Error("Git report names an unrequested command");
      return {
        ref: result.ref,
        before: result.previous ?? command.before,
        after: result.commit ?? command.after,
      };
    });
    const unexplained: { ref: string; journaled: string | null }[] = [];
    for (const { ref, before } of moved) {
      const tip = journaled.has(ref)
        ? (journaled.get(ref) ?? null)
        : await journal.tip(repository, ref);
      if ((before === ZERO ? null : before) !== tip)
        unexplained.push({ ref, journaled: tip });
    }
    if (moved.length > 0) {
      const fact = appGitPushFactSchema.parse({
        repository,
        writer,
        updates: moved,
        eventId: ids.event.generate(),
      });
      if (unexplained.length > 0) fact.unexplained = unexplained;
      await journal.record(fact);
    }
    return response;
  }
  return {
    push: exchange,
    async read(writer, repository, request) {
      if (request.service !== "upload-pack")
        throw new Error("Git read cannot push");
      await admit(writer, repository, "read");
      if (store.readHttp !== undefined)
        return store.readHttp(repository, request, () =>
          admit(writer, repository, "read"),
        );
      const response = await store.exchange(repository, request);
      return new Response(new Uint8Array(response.body), {
        status: response.status,
        headers: response.headers,
      });
    },
    binding(onBehalfOf) {
      const writer: GitWriter = {
        kind: "installation",
        installationId: ports.installationId,
        onBehalfOf,
      };
      return {
        async create(name, options) {
          await admit(writer, name, "write");
          return store.create(name, options);
        },
        async fork(source, target, options) {
          await admit(writer, source, "read");
          await admit(writer, target, "write");
          return store.fork(source, target, options);
        },
        async cloneUrl(name) {
          await admit(writer, name, "read");
          return store.cloneUrl(name);
        },
        async info(name) {
          await admit(writer, name, "read");
          return store.info(name);
        },
        async delete(name) {
          await admit(writer, name, "write");
          return store.delete(name);
        },
        async log(name, options) {
          await admit(writer, name, "read");
          return store.log(name, options);
        },
        async readCommit(name, hash) {
          await admit(writer, name, "read");
          return store.readCommit(name, hash);
        },
        async readTree(name, hash) {
          await admit(writer, name, "read");
          return store.readTree(name, hash);
        },
        async readBlob(name, hash) {
          await admit(writer, name, "read");
          return store.readBlob(name, hash);
        },
        async refs(name) {
          await admit(writer, name, "read");
          return store.refs(name);
        },
        exchange: (name, request) => exchange(writer, name, request),
      };
    },
  };
}
