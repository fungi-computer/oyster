import type { AppFileWrite } from "@fungi.computer/agar/files";
import { RpcTarget } from "@fungi.computer/capnweb";
import * as Schema from "effect/Schema";
import { AppError, type CapabilityContract } from "@fungi.computer/agar";
import {
  computerInstrumentSnapshotSchema,
  computerRuntimeStateSchema,
  computerUsageSchema,
  computerInternetAccessSchema,
  computerListingSchema,
  computerProcessStartSchema,
  readComputerFailure,
  type computerList,
  type ComputerFileChangesHandle,
  type computerWriteFile,
  type ComputerFileReplacementInput,
  type ComputerFileReplacementOutcome,
  computerPortExposureSchema,
  computerPortRemovalSchema,
  computerPortsResultSchema,
  computerProcessKillSchema,
  computerProcessLogsSchema,
  computerProcessSchema,
  computerProcessesSchema,
  type ComputerProcessStart,
  type computerPorts,
  type computerProcesses,
  type computerInstrumentRead,
  type computerInstrumentControl,
  type computerFleetCreate,
} from "@fungi.computer/agar/computer";

import {
  computerCreateInputSchema,
  computerCreateOutcomeSchema,
  computerSizeOfferSchema,
  type ComputerCreateInput,
  type ComputerCreditNeed,
} from "@fungi.computer/agar/computer-contracts";
import { z } from "zod";
import { parseJsonValue } from "@fungi.computer/whistle/wire";

import {
  replaceInputSchema,
  replaceOutputSchema,
} from "@fungi.computer/computer-contract";
import * as Redacted from "effect/Redacted";
import {
  appComputerPolicy,
  boundAppComputerBytes,
} from "./computer-transfer.js";

function reportUploadFailure(cause: unknown): void {
  console.warn("app_upload_body_cancel_failed", Redacted.make(cause));
}

/** Host-local native request. Authority and route selection stay in the host. */
export type ComputerRequest = (
  method: string,
  input?: Schema.Json,
  options?: {
    signal?: AbortSignal;
    headers?: HeadersInit;
    body?: Blob;
  },
) => Promise<Response>;

const fileConflictSchema = z.lazy(() =>
  z.strictObject({ error: z.literal("conflict") }),
);

/** Decode a Computer's native response once, after preserving typed refusals. */
function computerJsonCaller(request: ComputerRequest) {
  return async (
    method: string,
    input?: Schema.Json,
    options?: { signal?: AbortSignal; headers?: HeadersInit },
  ) => {
    const response = await request(method, input, options);
    if (!response.ok) throw await readComputerFailure(response);
    if (response.status === 204) return undefined;
    return parseJsonValue(await response.json());
  };
}
type ComputerJsonCaller = ReturnType<typeof computerJsonCaller>;

/** The App-facing handle a capability contract describes. */
export type HandleOf<Contract> =
  Contract extends CapabilityContract<infer Handle> ? Handle : never;

/**
 * Agar's `computer.ports` handle over the host's wire. The App passes a bare
 * port; Hub's routes and the Computer owner take `{ port }` as the body, so
 * this handle is the one place that maps between the two.
 */
export class ComputerPortsHandle
  extends RpcTarget
  implements HandleOf<typeof computerPorts>
{
  readonly #call: ComputerJsonCaller;

  constructor(request: ComputerRequest) {
    super();
    this.#call = computerJsonCaller(request);
  }

  /** Read the selected Computer inventory. */
  async list() {
    return Schema.decodeUnknownSync(computerPortsResultSchema)(
      await this.#call("list"),
    );
  }

  /** Expose a port for preview on the selected Computer. */
  async expose(port: number) {
    return Schema.decodeUnknownSync(computerPortExposureSchema)(
      await this.#call("expose", { port }),
    );
  }

  /** Remove an exposed preview port. */
  async unexpose(port: number) {
    return Schema.decodeUnknownSync(computerPortRemovalSchema)(
      await this.#call("unexpose", { port }),
    );
  }
}

/**
 * Agar's `computer.processes` handle over the host's wire. The App passes a
 * bare process ID to `kill`; the host route takes `{ id }` as the body.
 */
export class ComputerProcessesHandle
  extends RpcTarget
  implements HandleOf<typeof computerProcesses>
{
  readonly #call: ComputerJsonCaller;
  readonly #request: ComputerRequest;

  constructor(request: ComputerRequest) {
    super();
    this.#call = computerJsonCaller(request);
    this.#request = request;
  }

  /** Send requestId only as Idempotency-Key; reject fields outside the App contract. */
  async start(input: ComputerProcessStart) {
    const { requestId, ...command } = Schema.decodeUnknownSync(
      computerProcessStartSchema,
      { onExcessProperty: "error" },
    )(input);
    const response = await this.#request("start", command, {
      headers: { "Idempotency-Key": requestId },
    });
    if (response.status === 409)
      throw new AppError("The Computer could not start this process", {
        code: "CONFLICT",
        retryable: false,
      });
    if (!response.ok) throw await readComputerFailure(response);
    return Schema.decodeUnknownSync(computerProcessSchema)(
      await response.json(),
    );
  }

  /** Read the selected Computer inventory. */
  async list() {
    return Schema.decodeUnknownSync(computerProcessesSchema)(
      await this.#call("list"),
    );
  }

  /** Signal the named process on the selected Computer. */
  async kill(id: string) {
    return Schema.decodeUnknownSync(computerProcessKillSchema)(
      await this.#call("kill", { id }),
    );
  }

  /** Read the retained output of the named process. */
  async logs(id: string, lines?: number) {
    return Schema.decodeUnknownSync(computerProcessLogsSchema)(
      await this.#call("logs", lines === undefined ? { id } : { id, lines }),
    );
  }
}

/** The selected Computer's real fleet read and controls over Oyster's admitted routes. */
export class ComputerInstrumentHandle
  extends RpcTarget
  implements
    HandleOf<typeof computerInstrumentRead>,
    HandleOf<typeof computerInstrumentControl>
{
  readonly #call: ComputerJsonCaller;
  constructor(request: ComputerRequest) {
    super();
    this.#call = computerJsonCaller(request);
  }
  /** Read the selected Computer instrument snapshot. */
  async read() {
    return Schema.decodeUnknownSync(computerInstrumentSnapshotSchema)(
      await this.#call("read"),
    );
  }
  /** Read recorded usage or the explicit unmetered outcome. */
  async usage() {
    return Schema.decodeUnknownSync(computerUsageSchema)(
      await this.#call("usage"),
    );
  }
  /** Start the selected Computer operation under its admitted authority. */
  async start() {
    return Schema.decodeUnknownSync(computerRuntimeStateSchema)(
      await this.#call("start"),
    );
  }
  /** Stop the selected Computer runtime. */
  async stop() {
    return Schema.decodeUnknownSync(computerRuntimeStateSchema)(
      await this.#call("stop"),
    );
  }
  /** Change the selected Computer internet setting. */
  async setInternetAccess(enabled: boolean) {
    return Schema.decodeUnknownSync(computerInternetAccessSchema)(
      await this.#call("setInternetAccess", {
        enabled: z.boolean().parse(enabled),
      }),
    );
  }
  /** Detach the named local execution backend. */
  async detachLocal(backendId: string) {
    return Schema.decodeUnknownSync(
      Schema.Struct({ detached: Schema.Boolean }),
    )(
      await this.#call("detachLocal", {
        backendId: z
          .string()
          .regex(/^local-[a-z2-7]{16}$/)
          .parse(backendId),
      }),
    );
  }
}

/**
 * Agar's `computer.fleet.create` handle over the host's wire. The owner's own
 * host admits and creates; once a Computer exists the shell is told, so it
 * opens in this window.
 */
export class ComputerFleetHandle
  extends RpcTarget
  implements Required<HandleOf<typeof computerFleetCreate>>
{
  readonly #call: ComputerJsonCaller;
  readonly #created: ((computerId: string) => Promise<void>) | undefined;

  constructor(
    request: ComputerRequest,
    created: ((computerId: string) => Promise<void>) | undefined,
  ) {
    super();
    this.#call = computerJsonCaller(request);
    this.#created = created;
  }

  /** List the sizes this host offers for new Computers. */
  async offers() {
    return computerSizeOfferSchema.array().parse(await this.#call("offers"));
  }

  /** Why the Team cannot pay for a Computer. This host does not bill. */
  creditNeeded(): Promise<ComputerCreditNeed | null> {
    return Promise.resolve(null);
  }

  /** Create a Computer and notify the embedding shell after success. */
  async create(input: ComputerCreateInput) {
    const outcome = computerCreateOutcomeSchema.parse(
      await this.#call("create", computerCreateInputSchema.parse(input)),
    );
    if (outcome.kind === "created")
      await this.#created?.(outcome.computer.computerId);
    return outcome;
  }
}

const listInput = z.object({
  path: z.string().min(1),
  limit: z.number().int().min(1).max(256),
  offset: z.number().int().nonnegative(),
});
/** Validate App pagination before passing its flat query to either host. */
export class ComputerListHandle
  extends RpcTarget
  implements HandleOf<typeof computerList>
{
  readonly #call: ComputerJsonCaller;
  readonly #openChanges: () => ComputerFileChangesHandle | null;
  constructor(
    request: ComputerRequest,
    openChanges: () => ComputerFileChangesHandle | null = () => null,
  ) {
    super();
    this.#call = computerJsonCaller(request);
    this.#openChanges = openChanges;
  }
  /** Open the selected Computer's file change stream (revisions only). */
  changes(): Promise<ComputerFileChangesHandle> {
    const transport = this.#openChanges();
    if (transport === null)
      throw new AppError("This host has no file change stream", {
        code: "CAPABILITY_DENIED",
        retryable: false,
      });
    return Promise.resolve(transport);
  }
  /** Read the selected Computer inventory. */
  async list(input: { path: string; limit: number; offset: number }) {
    return Schema.decodeUnknownSync(computerListingSchema)(
      await this.#call("list", listInput.parse(input)),
    );
  }
}

/** One owner for upload lifetime, bounded buffering, mkdir and conditional replace. */
export class ComputerWriteFileHandle
  extends RpcTarget
  implements HandleOf<typeof computerWriteFile>
{
  readonly #writes = new Set<ComputerFileWrite>();
  readonly #request: ComputerRequest;
  readonly #signal: AbortSignal | undefined;
  readonly #reportFailure: (cause: unknown) => void;
  constructor(
    request: ComputerRequest,
    signal?: AbortSignal,
    reportFailure: (cause: unknown) => void = reportUploadFailure,
  ) {
    super();
    this.#request = request;
    this.#signal = signal;
    this.#reportFailure = reportFailure;
  }
  /** Create a folder under the admitted write authority. */
  async mkdir(input: { path: string }): Promise<void> {
    const response = await this.#request(
      "mkdir",
      z.object({ path: z.string().min(1) }).parse(input),
      { signal: this.#signal },
    );
    if (!response.ok) throw await readComputerFailure(response, "file");
    await response.arrayBuffer();
  }
  /** Replace text conditionally; the native 409 conflict is a typed App outcome. */
  async replace(
    input: ComputerFileReplacementInput,
  ): Promise<ComputerFileReplacementOutcome> {
    const response = await this.#request(
      "replace",
      replaceInputSchema.parse(input),
      { signal: this.#signal },
    );
    if (
      response.status === 409 &&
      fileConflictSchema.safeParse(await response.clone().json()).success
    )
      return { kind: "conflict" };
    if (!response.ok) throw await readComputerFailure(response, "file");
    return {
      kind: "replaced",
      ...replaceOutputSchema.parse(await response.json()),
    };
  }
  /** Reserve one of two active upload slots; close or completed write releases it. */
  open(input: { path: string }): Promise<AppFileWrite> {
    return this.#reserve(input, false);
  }
  /** As `open`, but the write refuses with `FILE_EXISTS` if the path is taken. */
  create(input: { path: string }): Promise<AppFileWrite> {
    return this.#reserve(input, true);
  }
  #reserve(input: { path: string }, exclusive: boolean): Promise<AppFileWrite> {
    const { path } = z.object({ path: z.string() }).parse(input);
    if (this.#writes.size >= appComputerPolicy.maximumOpenWrites)
      throw new AppError("Too many active App uploads", {
        code: "HOST_FAILURE",
        retryable: false,
      });
    const write = new ComputerFileWrite(
      this.#request,
      exclusive ? { path, exclusive: true } : { path },
      this.#signal,
      () => this.#writes.delete(write),
      this.#reportFailure,
    );
    this.#writes.add(write);
    return Promise.resolve(write);
  }
}
/** An upload may commit once; closing aborts and releases its parent's slot. */
export class ComputerFileWrite extends RpcTarget implements AppFileWrite {
  readonly #request: ComputerRequest;
  readonly #target: { path: string; exclusive?: true };
  readonly #mountSignal: AbortSignal | undefined;
  readonly #release: () => void;
  readonly #reportFailure: (cause: unknown) => void;
  readonly #controller = new AbortController();
  readonly #abort = () => {
    this.#controller.abort();
  };
  #completion: Promise<void> | undefined;
  constructor(
    request: ComputerRequest,
    target: { path: string; exclusive?: true },
    mountSignal: AbortSignal | undefined,
    release: () => void,
    reportFailure: (cause: unknown) => void = reportUploadFailure,
  ) {
    super();
    this.#request = request;
    this.#target = target;
    this.#mountSignal = mountSignal;
    this.#release = release;
    this.#reportFailure = reportFailure;
    mountSignal?.addEventListener("abort", this.#abort, { once: true });
    if (mountSignal?.aborted) this.#abort();
  }
  /** Commit one stream of at most 32 MiB; reject repeated writes on this handle. */
  write(content: ReadableStream<Uint8Array>): Promise<void> {
    const stream = Schema.decodeUnknownSync(Schema.instanceOf(ReadableStream))(
      content,
    );
    if (this.#completion) {
      void stream.cancel().catch(this.#reportFailure);
      return Promise.reject(new Error("Upload already used"));
    }
    this.#completion = this.#write(stream).finally(this.#release);
    return this.#completion;
  }
  async #write(content: ReadableStream<unknown>): Promise<void> {
    const body = await new Response(
      boundAppComputerBytes(content, this.#controller.signal),
    ).blob();
    const response = await this.#request("open", this.#target, {
      body,
      signal: this.#controller.signal,
    });
    if (!response.ok) throw await readComputerFailure(response, "file");
    if (response.status !== 204)
      throw new AppError("Computer upload was not acknowledged", {
        code: "HOST_FAILURE",
        retryable: false,
      });
  }
  /** Abort this upload and release any unused slot. */
  close(): Promise<void> {
    this[Symbol.dispose]();
    return Promise.resolve();
  }
  /** Abort the upload and release an unused slot during disposal. */
  [Symbol.dispose](): void {
    this.#abort();
    this.#mountSignal?.removeEventListener("abort", this.#abort);
    if (!this.#completion) this.#release();
  }
}
