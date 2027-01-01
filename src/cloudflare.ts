import { AppGitBlobTooLargeError } from "@fungi.computer/agar/git-blob-refusal";
import { appCallInputMaxBytes } from "@fungi.computer/agar/apps";
import { appMethodReplySchema } from "@fungi.computer/agar/backend";
import { MAX_APP_REPLY_BYTES } from "@fungi.computer/agar/backend-definition";
export { MAX_APP_REPLY_BYTES } from "@fungi.computer/agar/backend-definition";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import { nativeGitFrameMethods } from "@fungi.computer/agar/git-rpc";
import { rpcHandleSchema, rpcMethod } from "@fungi.computer/agar/rpc";
import {
  facetInvocationModule,
  siteInvocationModule,
  facetFrameBindingModule,
} from "./facet-invocation.js";
import {
  createFrameBindingWire,
  type FrameBindingReply,
} from "./frame-binding-wire.js";
export type {
  FrameBindingReply,
  FrameBindingWire,
} from "./frame-binding-wire.js";
import {
  backgroundSyncRefusalSchema,
  claimedJobAdmissionSchema,
  type ClaimedJobAdmission,
} from "@fungi.computer/puffball/background-replay";
export type { BackgroundFrameState } from "./invocation.js";
import { causeClass, failureDiagnostic, guestFailure } from "./cause-class.js";
import { appBackendFailure } from "./instance-failure.js";
import { loadPatternRedactor } from "@fungi.computer/veil/redaction";
import {
  appGitPushFactSchema,
  appGitPushOutcomeSchema,
  gitPushVerdictSchema,
} from "@fungi.computer/agar/git";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  siteHttpRequestSchema,
  siteHttpReplySchema,
  type SiteHttpRequest,
  type SiteHttpReply,
  type DurableBackend,
  appRegionReplySchema,
} from "@fungi.computer/puffball/backend";
import { APP_INVOCATION_CEILING_MS } from "./invocation.js";
import { guestLimits, type GuestLimits } from "./guest-policy.js";
export type { GuestLimits } from "./guest-policy.js";
import { headContentObject } from "./build/content-objects.js";
import { redactionWithheld } from "./build/job-log.js";
import type {
  ArtifactHeads,
  ArtifactDeletes,
  ArtifactStore,
  ArtifactStreams,
  VerifiedObjectCache,
} from "./release.js";
import {
  appBackendBindingKinds,
  type AppBackendBindingName,
  type AppMethodCallContext,
} from "@fungi.computer/puffball/app";
import {
  isAppApiMethodName,
  parseAppMethodCallContext,
} from "@fungi.computer/puffball/app-method-runtime";
import { appMethodSchemas } from "@fungi.computer/forage";
import {
  createInvocationGate,
  invocationFrameIdSchema,
  type InvocationFrame,
  type InvocationGate,
} from "./invocation.js";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { z } from "zod";
import type { ResourceRef } from "@fungi.computer/nacre/app-permissions";
import type { Release, AppApi } from "@fungi.computer/puffball";
import {
  BACKEND_CONSTRUCTION_FACET,
  checkBackendConstruction,
} from "./boot-construction.js";
import {
  BOOT_DEADLINE_MS,
  BootGateError,
  type UiBootCheckOutcome,
} from "./boot-gate.js";
import { appFacetRequest, appFacetResponse } from "./backend-request.js";
import {
  createAppTestCopies,
  type AppTestCopy,
  type AppTestCopyAuthority,
  type AppTestCopyPorts,
} from "./app-test-copies.js";
export { checkBackendConstruction } from "./boot-construction.js";
export {
  createAppRegion,
  createDurableAppRegion,
  durableAppRegionNative,
  isAppRegionSocket,
  type AppRegion,
  type AppRegionDeliver,
  type AppRegionDurableState,
  type AppRegionNative,
  type AppRegionSocket,
} from "./app-region.js";
import type { WatchdogSqliteOwner } from "@fungi.computer/watchdog";
import {
  createAppInstance,
  AppInstanceError,
  instanceSchema,
  appInstanceErrorCodeSchema,
  type AppInstance,
  type Backend,
  type Instance,
  type InstancePorts,
} from "./index.js";
import { instanceIdSchema } from "@fungi.computer/nacre/app-permissions";

const bindingWire = createFrameBindingWire(appInstanceErrorCodeSchema.literals);
// What the guest says it threw: logged as its claim, never as the host's code.
const reportedInstanceCode = z.object({
  name: z.literal("AppInstanceError"),
  code: z.enum(appInstanceErrorCodeSchema.literals),
});

/** App-written text for the host's log; withheld where the rules cannot load. */
const maskedAppText = (text: string): Promise<string> =>
  loadPatternRedactor().then(
    (redactor) => redactor.redact(text).text,
    () => redactionWithheld,
  );

/**
 * Logs a recycled-guest failure with its message masked by Veil's pattern
 * rules. A rule table that cannot load withholds the message, never logs it raw.
 */
async function logAppInstanceFailure(
  stage: string,
  cause: unknown,
  /** The ref the person sees; absent for a cancelled frame's late failure. */
  ref?: string,
): Promise<void> {
  const diagnostic = failureDiagnostic(cause);
  const reported = reportedInstanceCode.safeParse(cause);
  const { message, ...rest } = diagnostic;
  const masked =
    message === undefined
      ? rest
      : {
          ...rest,
          message: await maskedAppText(message),
        };
  console.error("AppInstance failure", {
    stage,
    ...(ref !== undefined && { ref }),
    reason: "backend_error",
    code: cause instanceof AppInstanceError ? cause.code : "failed",
    ...(reported.success &&
      !(cause instanceof AppInstanceError) && {
        reportedCode: reported.data.code,
      }),
    ...masked,
    recycled: true,
  });
}

/**
 * The zone's edge cache as a {@link VerifiedObjectCache}: each verified object
 * under a digest-named key on `origin` that no route serves. A failed write is
 * logged and answers `unstored`; the next reader verifies from the store again.
 */
export function edgeVerifiedObjectCache(
  cache: Pick<Cache, "match" | "put">,
  origin: string,
): VerifiedObjectCache {
  const key = (digest: string) =>
    new Request(new URL(`/_oyster/verified/${digest}`, origin));
  return {
    match: async (digest) => (await cache.match(key(digest)))?.body ?? null,
    put: async (digest, bytes) => {
      try {
        await cache.put(
          key(digest),
          new Response(new Uint8Array(bytes), {
            headers: { "Cache-Control": "public, max-age=31536000, immutable" },
          }),
        );
        return "stored";
      } catch (cause) {
        console.error("Verified object cache write failed", {
          digest,
          failure: cause instanceof Error ? cause.name : "non-error rejection",
        });
        return "unstored";
      }
    },
  };
}

/** Store Release artifacts without loading the Worker ownership barrel. */
export function r2ArtifactStore(
  bucket: R2Bucket,
): ArtifactStore & ArtifactHeads & ArtifactStreams & ArtifactDeletes {
  const abortError = (signal: AbortSignal): Error => {
    const reason: unknown = signal.reason;
    return reason instanceof Error
      ? reason
      : new Error("Artifact stream aborted", { cause: reason });
  };
  const cancelAfterOpen = (
    opening: Promise<R2ObjectBody | null>,
    reason: Error,
  ): void => {
    void opening
      .then(
        async (object) => {
          if (object !== null) await object.body.cancel(reason);
        },
        () => undefined,
      )
      .catch((cause: unknown) => {
        const failureKind =
          cause instanceof Error ? cause.name : "non-error rejection";
        console.error("R2 artifact body cancellation failed", failureKind);
      });
  };
  return {
    head: (artifactRef) => headContentObject(bucket, artifactRef),
    async stream(artifactRef, signal) {
      const opening = bucket.get(artifactRef);
      if (signal === undefined) {
        const object = await opening;
        return object?.body ?? null;
      }
      if (signal.aborted) {
        const failure = abortError(signal);
        cancelAfterOpen(opening, failure);
        throw failure;
      }
      let abort: (() => void) | undefined;
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => {
          reject(abortError(signal));
        };
        signal.addEventListener("abort", abort, { once: true });
      });
      try {
        const object = await Promise.race([opening, cancelled]);
        return object?.body ?? null;
      } catch (cause) {
        cancelAfterOpen(
          opening,
          cause instanceof Error
            ? cause
            : new Error("Artifact stream failed", { cause }),
        );
        throw cause;
      } finally {
        if (abort !== undefined) signal.removeEventListener("abort", abort);
      }
    },
    async get(artifactRef) {
      const object = await bucket.get(artifactRef);
      return object === null
        ? null
        : new Uint8Array(await object.arrayBuffer());
    },
    async put(artifactRef, bytes) {
      await bucket.put(artifactRef, bytes);
    },
    async delete(artifactRef) {
      await bucket.delete(artifactRef);
    },
  };
}

/** Encode supervisor refusals before native RPC can discard Error properties. */
export async function captureFrameBindingReply<Value>(
  run: () => Promise<Value>,
): Promise<FrameBindingReply<Value>> {
  try {
    return { kind: "result", value: await run() };
  } catch (cause) {
    if (cause instanceof AppInstanceError)
      return { kind: "local_refusal", code: cause.code };
    if (cause instanceof AppGitBlobTooLargeError)
      return { kind: "blob_too_large", byteLength: cause.byteLength };
    throw cause;
  }
}

type HttpBodyCeiling = Readonly<{ bytes: number; message: string }>;
// An anonymous Site visitor's body; the Hub's Site bridge takes little more.
const siteRequestBodyCeiling: HttpBodyCeiling = {
  bytes: 64 * 1024,
  message: "App request too large",
};
// Match the retained signed shard request and reply body ceilings.
const requestBodyCeiling: HttpBodyCeiling = {
  bytes: appCallInputMaxBytes,
  message: "App request too large",
};
const replyBodyCeiling: HttpBodyCeiling = {
  bytes: MAX_APP_REPLY_BYTES,
  message: "App result too large",
};

async function readHttpBody(
  body: ReadableStream<unknown> | null,
  ceiling: HttpBodyCeiling,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (body === null) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = z.instanceof(Uint8Array).parse(next.value);
      if (chunk.byteLength === 0) continue;
      size += chunk.byteLength;
      if (size > ceiling.bytes) throw new Error(ceiling.message);
      chunks.push(chunk);
    }
  } catch (cause) {
    await reader.cancel(cause);
    throw cause;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Host-minted caller-frame routing props; never supplied by the App. */
export type FrameBindingProps = Readonly<{
  instanceId: string;
  binding: AppBackendBindingName;
  frameId: string;
}>;

/** The host's maintained positional argument/result codecs and operation policy. */
export type FrameBindingMethod<Result> = Readonly<{
  /** Decode the guest's positional arguments with the maintained method grammar. */
  decodeArgs: (raw: readonly unknown[]) => readonly unknown[];
  /** Decode the host's reply; the frame owner calls it once, where the reply first arrives. */
  decodeResult: z.ZodType<Result>["parse"];
  /** Determine the declared operations needed for these decoded arguments. */
  requiredOperations: (args: readonly unknown[]) => readonly string[];
  /** Select a concrete host resource after decoding, before provider dispatch. */
  requestedResource?: (args: readonly unknown[]) => ResourceRef;
}>;

export {
  createFrameFailureSlot,
  createFrameRefusalSlot,
  recordedFrameFailure,
  type FrameRefusalSlot,
  bindingApprovalFailure,
  decodeBindingReply,
  rejectedFieldPath,
  type FrameFailure,
  type FrameFailureSlot,
} from "./frame-failure.js";

/** Method descriptors for the closed App binding vocabulary. */
export type FrameBindingMethods<Result> = Readonly<
  Partial<
    Record<
      AppBackendBindingName,
      Readonly<Record<string, FrameBindingMethod<Result>>>
    >
  >
>;

/**
 * What the binding entrypoint needs of a method: its argument grammar and
 * operation policy. It never decodes a reply; the frame owner does, with the
 * full {@link FrameBindingMethod}.
 */
export type FrameBindingEntrypointMethod = Omit<
  FrameBindingMethod<unknown>,
  "decodeResult"
>;

/** The entrypoint's view of {@link FrameBindingMethods}: no reply decoders. */
export type FrameBindingEntrypointMethods = Readonly<
  Partial<
    Record<
      AppBackendBindingName,
      Readonly<Record<string, FrameBindingEntrypointMethod>>
    >
  >
>;

/** Shared replay-only port codecs. Origin input is verified by the host and fails with a typed refusal. */
export const backgroundFrameMethods = {
  BACKGROUND: {
    admit: {
      /** Malformed arity supplies invalid origin evidence for the host's typed refusal. */
      decodeArgs: (raw: readonly unknown[]) => {
        const parsed = z.tuple([z.unknown()]).safeParse(raw);
        return parsed.success ? parsed.data : [undefined];
      },
      /** Preserve the host's closed admitted/refused result. */
      decodeResult: (raw: unknown) => claimedJobAdmissionSchema.parse(raw),
      /** Only the host-minted replay grant supplies this operation. */
      requiredOperations: () => ["admit"],
    },
  },
} satisfies FrameBindingMethods<ClaimedJobAdmission>;

/** The shared RPC boundary decoder for host-minted invocation binding props. */
export const frameBindingPropsSchema = Schema.Struct({
  instanceId: instanceIdSchema,
  frameId: invocationFrameIdSchema,
  binding: Schema.String.pipe(
    Schema.refine((value): value is AppBackendBindingName =>
      Object.hasOwn(appBackendBindingKinds, value),
    ),
  ),
});

/** Decode a host routing packet or refuse it before any Instance lookup. */
export function decodeFrameBindingProps(raw: unknown): FrameBindingProps {
  try {
    return Schema.decodeUnknownSync(frameBindingPropsSchema, {
      onExcessProperty: "error",
    })(raw);
  } catch (cause) {
    throw new AppInstanceError("revoked", { cause });
  }
}

/** One native binding factory for both Hub and standalone, preserving RPC values. */
export function frameBindingEntrypoint<Env, Result>(
  methods: FrameBindingEntrypointMethods,
  dispatch: (
    env: Env,
    props: FrameBindingProps,
    method: string,
    args: readonly unknown[],
  ) => Promise<FrameBindingReply<Result>>,
): typeof WorkerEntrypoint<Env, FrameBindingProps> {
  return class FrameBinding extends WorkerEntrypoint<Env, FrameBindingProps> {
    static {
      const names = new Set([
        ...Object.values(methods).flatMap((binding) => Object.keys(binding)),
        ...Object.values(appBackendBindingKinds).flatMap((binding) =>
          Object.keys(binding.operations),
        ),
        ...Object.keys(nativeGitFrameMethods),
      ]);
      for (const method of names) {
        Object.defineProperty(this.prototype, method, {
          value: async function (
            this: FrameBinding,
            ...raw: readonly unknown[]
          ): Promise<FrameBindingReply<Result>> {
            const checked = await captureFrameBindingReply(async () => {
              const props = decodeFrameBindingProps(this.ctx.props);
              const descriptor = methods[props.binding]?.[method];
              let args: readonly unknown[];
              try {
                args =
                  descriptor === undefined ? raw : descriptor.decodeArgs(raw);
              } catch (cause) {
                throw new AppInstanceError("invalid_invocation_facts", {
                  cause,
                });
              }
              return {
                descriptor,
                reply: await dispatch(this.env, props, method, args),
              };
            });
            if (checked.kind !== "result") return checked;
            const { descriptor, reply } = checked.value;
            const decoded = bindingWire.decode(reply);
            if (decoded.kind !== "result") return decoded;
            if (descriptor === undefined)
              throw new AppInstanceError("invalid_invocation_facts");
            // The frame owner already decoded this reply with the method's
            // `decodeResult`; decoding it again here would hide a bad reply from
            // the frame it belongs to.
            return reply;
          },
        });
      }
    }
  };
}

/** Native facet handle; method RPCs are decoded at the invocation boundary. */
export type AppFacetStub = Readonly<{
  /** Issue an HTTP request through the native facet handle. */
  fetch: (request: Request) => Promise<Response>;
}>;

const facetHttpReplySchema = z.lazy(() =>
  z.strictObject({
    status: z.number().int(),
    statusText: z.string(),
    headers: z.array(z.tuple([z.string(), z.string()])),
    body: z.instanceof(ReadableStream).nullable(),
  }),
);
// App methods return JSON; HTTP carries binary bytes and lifecycle hooks return void.
// Binding operation results keep their separate, operation-specific decoders.
const facetHttpInputSchema = z.lazy(() =>
  z.strictObject({
    url: z.string(),
    method: z.string(),
    headers: z.array(z.tuple([z.string(), z.string()])),
    body: z.instanceof(Uint8Array).nullable(),
  }),
);
const facetInvocationSchema = rpcHandleSchema({
  invoke: rpcMethod(z.union([z.json(), z.undefined()])).input(
    z.tuple([z.string(), z.array(z.unknown()), z.unknown()]),
  ),
  http: rpcMethod(facetHttpReplySchema).input(
    z.tuple([facetHttpInputSchema, z.unknown()]),
  ),
});

/**
 * Only the native storage and facet capabilities used by an App Instance.
 * `FacetClass` is the host's Durable Object class type (`DurableObjectClass`
 * on workerd, celld and Cloudflare); Oyster passes it through unopened.
 */
export type AppInstanceContext<FacetClass> = Readonly<{
  /** The Durable Object's ID; its `name` is the Instance ID. */
  id: Readonly<{ name?: string | undefined }>;
  /** The Durable Object's SQLite storage, used for supervisor state only. */
  storage: WatchdogSqliteOwner;
  /** The Durable Object's facets; the App backend runs in the `app` facet. */
  facets: Readonly<{
    /** Get or create the named facet from the class `prepare` returns. */
    get: (name: string, prepare: () => { class: FacetClass }) => AppFacetStub;
    /** Abort the named facet's in-flight work with `reason`. */
    abort: (name: string, reason: Error) => void;
    /** Delete the named facet and its storage. */
    delete: (name: string) => void;
    /** Native same-supervisor copy; absence refuses initialized-state probes. */
    clone?: (source: string, destination: string) => void;
  }>;
}>;

/** The module set the Worker Loader runs for one App backend. */
export type AppWorkerCode = Readonly<{
  compatibilityDate: string;
  mainModule: string;
  modules: Readonly<Record<string, string>>;
  env: object;
  globalOutbound: null;
  /** Per-invocation guest budgets, enforced by the Worker Loader. */
  limits: GuestLimits;
}>;

/** Loader memoization and class lookup; entrypoint access is not required. */
export type AppInstanceLoader<FacetClass> = Readonly<{
  /** Get or load the Worker for `id`, calling `configure` only on a cache miss. */
  get: (
    id: string,
    configure: () => AppWorkerCode,
  ) => Readonly<{
    /** Look up the Durable Object class the backend exports as `exportName`. */
    getDurableObjectClass: (exportName: string) => FacetClass;
  }>;
}>;

/** Verified code and its declaration travel together at the copy boundary. */
export type AppTestCopyBackend = Backend & Readonly<{ api: AppApi | null }>;

/**
 * Disposable App-data siblings use the same native facade and wire decoder as
 * live invocation, but no invocation frame, binding factory or live host env.
 * The surrounding Instance owns current authority and shared alarm scheduling.
 */
export function createCloudflareAppTestCopies<FacetClass>(
  ctx: AppInstanceContext<FacetClass>,
  loader: AppInstanceLoader<FacetClass> | undefined,
  ports: Pick<AppTestCopyPorts, "source" | "wake"> &
    Readonly<{
      limits?: () => GuestLimits;
      resolve: (
        releaseId: AppTestCopy["selection"]["releaseId"],
      ) => Effect.Effect<AppTestCopyBackend, Error>;
    }>,
  limits?: Partial<GuestLimits>,
) {
  const name = "test-copy";
  const instanceId = ctx.id.name;
  if (!instanceId) throw new Error("Named Instance required");
  const copies = createAppTestCopies({
    owner: ctx.storage,
    now: Date.now,
    source: () =>
      ports
        .source()
        .pipe(
          Effect.flatMap((source) =>
            source !== null && source.instance.instanceId !== instanceId
              ? Effect.fail(new AppInstanceError("instance_identity_mismatch"))
              : Effect.succeed(source),
          ),
        ),
    wake: ports.wake,
    clone: () =>
      Effect.try({
        try: () => {
          if (loader === undefined)
            throw new AppInstanceError("boot_runner_unavailable");
          if (ctx.facets.clone === undefined)
            throw new AppInstanceError("boot_clone_unavailable");
          ctx.facets.clone("app", name);
        },
        catch: (cause) =>
          cause instanceof AppInstanceError
            ? cause
            : new AppInstanceError("boot_clone_unavailable", { cause }),
      }),
    purge: () =>
      Effect.try({
        try: () => {
          try {
            ctx.facets.abort(name, new AppInstanceError("revoked"));
          } finally {
            ctx.facets.delete(name);
          }
        },
        catch: (cause) =>
          new AppInstanceError("boot_cleanup_failed", { cause }),
      }),
  });
  const bounded = <A>(program: Effect.Effect<A, Error>) =>
    program.pipe(
      Effect.timeoutOrElse({
        duration: BOOT_DEADLINE_MS,
        orElse: () => Effect.fail(new AppInstanceError("expired")),
      }),
    );
  const closeOnFailure = <A>(
    authority: AppTestCopyAuthority,
    copyId: string,
    program: Effect.Effect<A, Error>,
  ) =>
    bounded(program).pipe(
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? copies.discard(authority, copyId).pipe(Effect.asVoid)
          : Effect.void,
      ),
    );
  const execute = <A>(
    authority: AppTestCopyAuthority,
    copyId: string,
    invoke: (
      stub: z.output<typeof facetInvocationSchema>,
      artifact: AppTestCopyBackend,
    ) => Promise<A>,
  ) =>
    closeOnFailure(
      authority,
      copyId,
      copies.withCopy(authority, copyId, (copy) =>
        Effect.gen(function* () {
          const artifact = yield* ports.resolve(copy.selection.releaseId);
          const budget = guestLimits(ports.limits?.() ?? limits);
          if (
            artifact.release.appId !== copy.selection.appId ||
            artifact.release.releaseId !== copy.selection.releaseId
          )
            return yield* Effect.fail(
              new AppInstanceError("instance_release_mismatch"),
            );
          return yield* Effect.tryPromise({
            try: async () => {
              if (loader === undefined)
                throw new AppInstanceError("boot_runner_unavailable");
              // Native get also memoizes the child class. End prior execution
              // before selecting the current budget; abort preserves copied SQLite.
              ctx.facets.abort(name, new AppInstanceError("revoked"));
              using stub = facetInvocationSchema.parse(
                ctx.facets.get(name, () => ({
                  class: loader
                    .get(
                      `copy:${instanceId}:${copy.copyId}:${artifact.digest}:${String(budget.cpuMs)}:${String(budget.subRequests)}`,
                      () => ({
                        compatibilityDate: artifact.backend.compatibilityDate,
                        mainModule: "invocation.js",
                        modules: {
                          "backend.js": artifact.backend.code,
                          "invocation.js": facetInvocationModule(
                            artifact.backend.exportName,
                          ),
                          "frame-binding-wire.js": facetFrameBindingModule,
                        },
                        env: {},
                        globalOutbound: null,
                        limits: budget,
                      }),
                    )
                    .getDurableObjectClass("AppInvocation"),
                })),
              );
              return await invoke(stub, artifact);
            },
            catch: (cause) =>
              cause instanceof AppInstanceError
                ? cause
                : cause instanceof Error
                  ? guestFailure(cause)
                  : new Error("Test copy execution failed"),
          });
        }),
      ),
    );
  return {
    /** Clone current App data once under the retained request and fixed deadline. */
    open: (authority: AppTestCopyAuthority, requestId: string) =>
      bounded(copies.open(authority, requestId)),
    /** Observe the sibling, retiring expired or unavailable source selections. */
    inspect: (authority: AppTestCopyAuthority) =>
      bounded(copies.inspect(authority)),
    /** Discard only this resource, retaining its latest request receipt. */
    discard: copies.discard,
    /** Shared native alarm cleanup; incomplete phases need no source service. */
    expire: copies.expire,
    /** The retained copy deadline, including cleanup interrupted before expiry. */
    nextWake: copies.nextWake,
    /** Retire the sibling when its owning installation loses authority. */
    revoke: copies.revoke,
    /** Run ordinary backend HTTP with bounded bodies and no live bindings. */
    fetch: (
      authority: AppTestCopyAuthority,
      copyId: string,
      request: Request,
    ) =>
      execute(authority, copyId, async (stub) => {
        const safe = appFacetRequest(request);
        const reply = facetHttpReplySchema.parse(
          await stub.http(
            {
              url: safe.url,
              method: safe.method,
              headers: [...safe.headers],
              body: await readHttpBody(safe.body, requestBodyCeiling),
            },
            {},
          ),
        );
        const body = await readHttpBody(reply.body, replyBodyCeiling);
        return appFacetResponse(
          new Response(body, {
            status: reply.status,
            statusText: reply.statusText,
            headers: reply.headers.map(([name, value]): [string, string] => [
              name,
              value,
            ]),
          }),
        );
      }),
    /** Use the ordinary typed facade and verified method codecs, without live grants. */
    call: (
      authority: AppTestCopyAuthority,
      copyId: string,
      method: string,
      input: Schema.Json,
      caller: AppMethodCallContext,
    ) =>
      execute(authority, copyId, async (stub, artifact) => {
        const decoded = parseAppMethodCallContext(caller, true);
        if (
          decoded.actor.kind !== "member" ||
          decoded.role !== "owner" ||
          artifact.api === null ||
          !isAppApiMethodName(method) ||
          !Object.hasOwn(artifact.api.methods, method)
        )
          throw new AppInstanceError("invalid_invocation_facts");
        const codec = appMethodSchemas(artifact.api)[method];
        if (codec === undefined)
          throw new AppInstanceError("invalid_invocation_facts");
        // Attribution is not a live call frame: no Computer, workflow or durable lane.
        const context = parseAppMethodCallContext(
          {
            scope: decoded.scope,
            actor: decoded.actor,
            role: "owner",
            computerId: null,
          },
          true,
        );
        const reply = Schema.decodeUnknownSync(Schema.Json)(
          await stub.invoke(method, [codec.input.parse(input), context], {}),
        );
        if (
          new TextEncoder().encode(JSON.stringify(reply)).byteLength >
          MAX_APP_REPLY_BYTES
        )
          throw new Error("App result too large");
        const parsed = appMethodReplySchema.parse(reply);
        if (parsed.kind === "ok") codec.output.parse(parsed.value);
        return parsed;
      }),
  };
}

/**
 * One Durable Object's shared native App guest. A guest isolate whose call
 * failed or was cancelled mid-call may stay unusable inside the Loader's
 * per-isolate memo, so retiring it aborts the facet and names a fresh loader
 * generation for the next facet. A healthy guest keeps its generation.
 */
export type CloudflareAppGuest = Readonly<{
  /** Abort the `app` facet and load the next one from a fresh isolate. */
  retire: () => void;
  /**
   * Let the calls inside finish, then retire. The invocation gate admits no
   * frame beside them and retires the guest before the next one enters, so a
   * failed call never cancels its neighbours.
   */
  spend: () => void;
  /** Whether the current guest waits to be retired. */
  spent: () => boolean;
  /** Loader id suffix of the current isolate generation; empty until a retirement. */
  generation: () => string;
}>;

const guestGenerations = defineIdFamily({
  family: "app-guest-generation",
  version: 1,
  kinds: { generation: { prefix: "app_guest" } },
});

/** The guest the invocation gate and every App Instance of one Durable Object share. */
export function cloudflareAppGuest(
  facets: Pick<AppInstanceContext<unknown>["facets"], "abort">,
): CloudflareAppGuest {
  let generation = "";
  let spent = false;
  return {
    spend: () => {
      spent = true;
    },
    spent: () => spent,
    retire: () => {
      spent = false;
      generation = `:${guestGenerations.generation.generate()}`;
      facets.abort("app", new AppInstanceError("revoked"));
    },
    generation: () => generation,
  };
}

/**
 * Stop the shared native App facet at cohort drain or revocation. A stop that
 * cancelled live calls, or follows a failed one, retires the guest before any
 * later frame connects.
 */
export function createCloudflareInvocationGate<Host, FacetClass>(
  ctx: Pick<AppInstanceContext<FacetClass>, "facets">,
  close: (frame: InvocationFrame<Host>) => Promise<void>,
  guest: CloudflareAppGuest,
): InvocationGate<Host> {
  return createInvocationGate({
    guestSpent: guest.spent,
    abortGuest: (unusable) => {
      if (unusable) guest.retire();
      else ctx.facets.abort("app", new AppInstanceError("revoked"));
      return Promise.resolve();
    },
    close,
  });
}

/**
 * Run an App Instance inside a SQLite-backed Durable Object on workerd, celld
 * or Cloudflare. Supervisor state lives in the Durable Object's own SQLite; the
 * App backend runs in a named `app` facet loaded through the Worker Loader, so
 * its database survives Release replacement and stays separate from the
 * supervisor. Guest code gets only host gatekeeper bindings and no ambient outbound access.
 *
 * @param ctx - The Durable Object's name, storage and facets.
 * @param loader - The Worker Loader binding; without it backend execution is unavailable.
 * @param resolve - Resolves a Release ID to its verified durable backend.
 * @param guestEnv - Mints loopbacks bound to the captured invocation frame.
 * @param bootUi - Host-owned UI check, or `null` when this executor deliberately skips it (for example, after the signed host already checked).
 * @param limits - Guest CPU and subrequest budgets; omitted fields use safe defaults.
 * @param onAbort - Close the host's existing invocation frame after its state is fenced.
 * @param guest - The `app` facet guest this Durable Object's invocation gate also stops.
 */
export function createCloudflareAppInstance<FacetClass, Host>(
  ctx: AppInstanceContext<FacetClass>,
  loader: AppInstanceLoader<FacetClass> | undefined,
  resolve: InstancePorts<Host>["resolve"],
  guestEnv: (frame: InvocationFrame<Host>) => object,
  bootUi: (release: Release) => Promise<UiBootCheckOutcome | null>,
  /** Read again at each guest start, so a host may change its budgets between. */
  limits: Partial<GuestLimits> | undefined,
  onAbort: ((reason: AppInstanceError) => Promise<void>) | undefined,
  guest: CloudflareAppGuest,
  /**
   * Whether the frame's host owns this escaped failure: a refusal it recorded
   * for the guest, or its own storage limit. The host names it; this facet
   * must not seal it as the App's own code.
   */
  hostOwned: (frame: InvocationFrame<Host>, cause: unknown) => boolean = () =>
    false,
): AppInstance<Host> {
  const currentBudget = () => guestLimits(limits);
  const sql = ctx.storage.sql;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS app_instance (id INTEGER PRIMARY KEY CHECK(id=1), record TEXT NOT NULL)",
  );
  const attempt = <A>(run: () => A) =>
    Effect.try({
      try: run,
      catch: (error) =>
        error instanceof Error ? error : new Error("Instance storage failure"),
    });
  const instanceId = ctx.id.name;
  if (!instanceId) throw new Error("Named Instance required");
  /**
   * A failure that came back through the App facet keeps its identity, spends
   * the guest, and its possibly guest-authored text never reaches host logs.
   * Host refusal codes stay host-owned and keep the guest.
   */
  const facetFailure = (
    frame: InvocationFrame<Host>,
    stage:
      "backend_execution" | "git_push" | "background_refusal" | "region_event",
    cause: unknown,
  ): Error => {
    // The gate ended this frame, so it has already replaced the shared guest
    // (revocation, or a write preempting replay) or will before the next frame
    // enters (expiry). A late failure must not spend a successor's guest.
    if (frame.signal.aborted) {
      if (!(cause instanceof AppInstanceError))
        void logAppInstanceFailure(stage, cause);
      const reason: unknown = frame.signal.reason;
      return reason instanceof Error ? reason : new AppInstanceError("revoked");
    }
    if (cause instanceof AppInstanceError) {
      if (stage === "backend_execution")
        console.error("AppInstance failure", {
          stage,
          code: cause.code,
          causeClass: causeClass(cause),
        });
      return cause;
    }
    guest.spend();
    // The host classifies and reports what it owns, after this facet.
    if (cause instanceof Error && hostOwned(frame, cause))
      return guestFailure(cause);
    // The guest's own exception: its class is logged once under the ref the
    // person sees, its possibly guest-authored text masked.
    return appBackendFailure(
      cause instanceof Error ? guestFailure(cause) : cause,
      stage,
      (ref) => void logAppInstanceFailure(stage, cause, ref),
    );
  };
  return createAppInstance<Host>({
    instanceId,
    read: () =>
      attempt(() => {
        const stored = sql
          .exec("SELECT record FROM app_instance WHERE id=1")
          .toArray()[0];
        const row =
          stored === undefined
            ? null
            : Schema.decodeUnknownSync(
                Schema.Struct({ record: Schema.String }),
              )(stored);
        return row
          ? Schema.decodeUnknownSync(Schema.fromJsonString(instanceSchema))(
              row.record,
            )
          : null;
      }),
    write: (value) =>
      attempt(() => {
        sql.exec(
          "INSERT INTO app_instance(id,record) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
          Schema.encodeUnknownSync(Schema.fromJsonString(instanceSchema))(
            value,
          ),
        );
      }),
    resolve,
    boot: (
      artifact: Backend,
      priorStateSchema: Instance["stateSchema"],
      uiCheck: "run" | "reuse",
    ) =>
      Effect.tryPromise({
        try: async () => {
          await checkBackendConstruction(
            ctx,
            loader,
            artifact,
            currentBudget(),
            priorStateSchema,
          );
          // Apply reuses prepare's recorded UI result: no second browser.
          return uiCheck === "run" ? await bootUi(artifact.release) : null;
        },
        catch: (cause) =>
          cause instanceof BootGateError
            ? new AppInstanceError(cause.code, { cause })
            : cause instanceof Error
              ? cause
              : new Error("Host boot gate failed"),
      }),
    abort: (reason) =>
      Effect.tryPromise({
        try: async () => {
          try {
            await onAbort?.(reason);
          } finally {
            ctx.facets.abort("app", reason);
          }
        },
        catch: (cause) =>
          cause instanceof Error
            ? cause
            : new Error("Instance abort failed", { cause }),
      }),
    purge: () =>
      attempt(() => {
        try {
          ctx.facets.delete(BACKEND_CONSTRUCTION_FACET);
        } finally {
          ctx.facets.delete("app");
        }
      }),
    connect: (artifact, frame) =>
      attempt(() => {
        if (!loader) throw new Error("App backend execution unavailable");
        let stub: z.infer<typeof facetInvocationSchema>;
        try {
          const budget = currentBudget();
          // The suffix names a retired guest's successor (see cloudflareAppGuest).
          const key = `${String(budget.cpuMs)}:${String(budget.subRequests)}${guest.generation()}`;
          const loaderId = `${instanceId}:${artifact.digest}:${key}`;
          stub = facetInvocationSchema.parse(
            ctx.facets.get("app", () => ({
              // Worker Loader memoizes `get(id)` per host isolate, and Instances
              // of every Team share host isolates. A digest-only id would hand
              // one Instance's guest module scope to another Instance of the
              // same Release, so the id is scoped to this Instance.
              class: loader
                .get(loaderId, () => ({
                  compatibilityDate: artifact.backend.compatibilityDate,
                  mainModule: "invocation.js",
                  modules: {
                    "backend.js": artifact.backend.code,
                    "invocation.js": facetInvocationModule(
                      artifact.backend.exportName,
                    ),
                    "frame-binding-wire.js": facetFrameBindingModule,
                  },
                  env: {},
                  globalOutbound: null,
                  limits: budget,
                }))
                .getDurableObjectClass("AppInvocation"),
            })),
          );
        } catch (error) {
          // The Loader and facet are host platform: the Instance operation's
          // owner reports this once as our own failure.
          guest.spend();
          throw error;
        }
        // A host that cannot mint its binding stubs refuses the frame by code;
        // it never hands the guest a partial env or an untyped failure.
        let bindings: object;
        try {
          bindings = guestEnv(frame);
        } catch (cause) {
          if (cause instanceof AppInstanceError) throw cause;
          throw new AppInstanceError("binding_unavailable", { cause });
        }
        // A Gill enters through its one reserved generated entry; every
        // other entry is a declared method answering with an AppMethodReply.
        const invokeEntry = (entry: string, input: Schema.Json) =>
          Effect.tryPromise({
            try: async () => {
              if (frame.facts.subject.kind !== "call")
                throw new AppInstanceError("invalid_invocation_facts");
              if (entry !== "gill" && !isAppApiMethodName(entry))
                throw new AppInstanceError("invalid_invocation_facts");
              const result = Schema.decodeUnknownSync(Schema.Json)(
                await stub.invoke(
                  entry,
                  [input, frame.facts.subject.context],
                  bindings,
                ),
              );
              if (
                new TextEncoder().encode(JSON.stringify(result)).byteLength >
                MAX_APP_REPLY_BYTES
              )
                throw new Error("App result too large");
              if (frame.signal.aborted) throw new AppInstanceError("revoked");
              return result;
            },
            catch: (cause) => facetFailure(frame, "backend_execution", cause),
          });
        return {
          fetch: (request: Request) =>
            Effect.tryPromise({
              try: async () => {
                const reply = facetHttpReplySchema.parse(
                  await stub.http(
                    {
                      url: request.url,
                      method: request.method,
                      headers: [...request.headers],
                      body: await readHttpBody(
                        request.body,
                        requestBodyCeiling,
                      ),
                    },
                    bindings,
                  ),
                );
                const body = await readHttpBody(reply.body, replyBodyCeiling);
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
                return new Response(body, {
                  status: reply.status,
                  statusText: reply.statusText,
                  headers: reply.headers.map(
                    ([name, value]): [string, string] => [name, value],
                  ),
                });
              },
              catch: (error) => facetFailure(frame, "backend_execution", error),
            }),
          authorizeGitRepository: (question) =>
            Effect.tryPromise({
              try: async () => {
                const result = await stub.invoke(
                  "authorizeGitRepository",
                  [question],
                  bindings,
                );
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
                return result === true;
              },
              catch: (cause) => facetFailure(frame, "git_push", cause),
            }),
          authorizeGitPush: (question) =>
            Effect.tryPromise({
              try: async () => {
                const verdict = gitPushVerdictSchema.parse(
                  await stub.invoke("authorizeGitPush", [question], bindings),
                );
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
                return verdict;
              },
              catch: (cause) => facetFailure(frame, "git_push", cause),
            }),
          syncRefused: (refusal) =>
            Effect.tryPromise({
              try: async () => {
                z.void().parse(
                  await stub.invoke(
                    "syncRefused",
                    [backgroundSyncRefusalSchema.parse(refusal)],
                    bindings,
                  ),
                );
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
              },
              catch: (cause) =>
                facetFailure(frame, "background_refusal", cause),
            }),
          onGitPush: (fact) =>
            Effect.tryPromise({
              try: async () => {
                const outcome = appGitPushOutcomeSchema.parse(
                  await stub.invoke(
                    "onGitPush",
                    [appGitPushFactSchema.parse(fact)],
                    bindings,
                  ),
                );
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
                // An answer, not a fault: the guest and the calls in it stay.
                if (outcome !== undefined) {
                  console.warn("AppInstance push deferred", {
                    eventId: fact.eventId,
                    // The App wrote it, so it is masked like its error texts.
                    reason: await maskedAppText(outcome.reason),
                  });
                  throw new AppInstanceError("push_deferred");
                }
              },
              catch: (cause) => facetFailure(frame, "git_push", cause),
            }),
          region: (event) =>
            Effect.tryPromise({
              try: async () => {
                const reply = appRegionReplySchema.parse(
                  await stub.invoke("onRegion", [event], bindings),
                );
                if (frame.signal.aborted) throw new AppInstanceError("revoked");
                return reply;
              },
              catch: (cause) => facetFailure(frame, "region_event", cause),
            }),
          call: (name: string, input: Schema.Json) =>
            invokeEntry(name, input).pipe(
              Effect.flatMap((raw) =>
                Effect.try({
                  try: () => appMethodReplySchema.parse(raw),
                  catch: (cause) =>
                    new Error("App method reply invalid", { cause }),
                }),
              ),
            ),
          gill: (cargo: Schema.Json) => invokeEntry("gill", cargo),
        };
      }),
  });
}

/** Strip ambient browser credentials before the signed stateless dispatch boundary. */
export async function captureSiteHttpRequest(
  request: Request,
): Promise<SiteHttpRequest> {
  const clean = appFacetRequest(request);
  const body = await readHttpBody(clean.body, siteRequestBodyCeiling);
  return Schema.decodeUnknownSync(siteHttpRequestSchema)({
    url: clean.url,
    method: clean.method,
    contentType: clean.headers.get("Content-Type"),
    bodyBase64: Schema.encodeSync(Schema.Uint8ArrayFromBase64)(
      body ?? new Uint8Array(),
    ),
  });
}
/** Reconstruct only bounded content metadata; guest cookies and origin policy never cross. */
export function siteHttpResponse(raw: unknown): Response {
  const reply = Schema.decodeUnknownSync(siteHttpReplySchema)(raw);
  const body = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64)(
    reply.bodyBase64,
  );
  if (body.byteLength > replyBodyCeiling.bytes)
    throw new Error(replyBodyCeiling.message);
  return appFacetResponse(
    new Response(
      [204, 205, 304].includes(reply.status) ? null : new Uint8Array(body),
      {
        status: reply.status,
        headers: reply.headers.map(([name, value]): [string, string] => [
          name,
          value,
        ]),
      },
    ),
  );
}
/** One admitted Site request, no native state, bindings or ambient outbound access. */
export async function runStatelessSiteBackend(
  loader: WorkerLoader,
  id: string,
  backend: DurableBackend,
  raw: SiteHttpRequest,
  limits?: Partial<GuestLimits>,
): Promise<SiteHttpReply> {
  const request = siteHttpRequest(raw);
  const stub = loader
    .get(id, () => ({
      compatibilityDate: backend.compatibilityDate,
      mainModule: "invocation.js",
      modules: {
        "invocation.js": siteInvocationModule(backend.exportName),
        "backend.js": backend.code,
      },
      env: {},
      globalOutbound: null,
      limits: guestLimits(limits),
    }))
    .getEntrypoint();
  const response = appFacetResponse(await stub.fetch(request));
  return captureSiteHttpReply(response);
}

/** Decode the bounded HTTP wire once before native Request construction. */
export function siteHttpRequest(raw: unknown): Request {
  const input = Schema.decodeUnknownSync(siteHttpRequestSchema)(raw);
  const bytes = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64)(
    input.bodyBase64,
  );
  if (bytes.byteLength > siteRequestBodyCeiling.bytes)
    throw new Error(siteRequestBodyCeiling.message);
  const init: RequestInit = {
    method: input.method,
    redirect: "manual",
    headers:
      input.contentType === null ? {} : { "Content-Type": input.contentType },
    signal: AbortSignal.timeout(APP_INVOCATION_CEILING_MS),
  };
  if (input.method !== "GET" && input.method !== "HEAD")
    init.body = new Uint8Array(bytes);
  return new Request(input.url, init);
}

/** Close a guest response into bounded content-only JSON, never HTML on the Hub bridge. */
export async function captureSiteHttpReply(
  response: Response,
): Promise<SiteHttpReply> {
  const clean = appFacetResponse(response);
  const body = await readHttpBody(clean.body, replyBodyCeiling);
  return {
    status: clean.status,
    headers: [...clean.headers],
    bodyBase64: Schema.encodeSync(Schema.Uint8ArrayFromBase64)(
      body ?? new Uint8Array(),
    ),
  };
}
