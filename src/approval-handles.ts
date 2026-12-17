import { RpcTarget } from "@fungi.computer/capnweb";
import { AppError, readAppFailure } from "@fungi.computer/agar";
import {
  approvalPageSchema,
  approvalAnswerResultSchema,
  approvalPolicyResultSchema,
  fullAccessResultSchema,
} from "@fungi.computer/agar/approvals";
import {
  ApprovalListInputSchema,
  ApprovalGetInputSchema,
  ApprovalAnswerInputSchema,
  AutoApproveInputSchema,
  FullAccessGetInputSchema,
  FullAccessSetInputSchema,
  FullAccessStateSchema,
  ApprovalViewSchema,
  type Approvals,
} from "@fungi.computer/approvals";
import * as Schema from "effect/Schema";

/** An admitted native approval operation; the host retains actor and route authority. */
export type ApprovalRequestPort = (
  method: keyof Approvals,
  input: Schema.Json,
  options: { signal: AbortSignal },
) => Promise<Response>;
const strict = { onExcessProperty: "error" } as const;
function decode<A>(
  schema: Schema.Codec<A, unknown>,
  input: unknown,
  code: "INVALID_ARGUMENT" | "PROTOCOL",
): A {
  try {
    return Schema.decodeUnknownSync(schema, strict)(input);
  } catch (cause) {
    if (!(cause instanceof Schema.SchemaError)) throw cause;
    throw new AppError(
      code === "INVALID_ARGUMENT"
        ? "Invalid approval request"
        : "The approval host returned an invalid response",
      { code, retryable: false, cause },
    );
  }
}

/** One owner for approval input, response validation, cancellation and HTTP refusals on both pages. */
export class AppApprovalsHandle extends RpcTarget implements Approvals {
  readonly #request: ApprovalRequestPort;
  readonly #signal: AbortSignal | undefined;
  constructor(request: ApprovalRequestPort, signal?: AbortSignal) {
    super();
    this.#request = request;
    this.#signal = signal;
  }
  async #call<A>(
    method: keyof Approvals,
    input: Schema.Json,
    schema: Schema.Codec<A, unknown>,
  ): Promise<A> {
    const signal = this.#signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const response = await this.#request(method, input, { signal });
    signal.throwIfAborted();
    if (!response.ok) {
      const denied = response.status === 401 || response.status === 403;
      // Consume the failed response through Agar's maintained failure decoder.
      // Retain a body-read failure as the cause of the known HTTP refusal.
      const cause = await readAppFailure(response).catch(
        (cause: unknown) => cause,
      );
      signal.throwIfAborted();
      throw new AppError(
        `${denied ? "Approvals access is denied" : response.status >= 500 ? "The approvals service is unavailable" : "The approval host rejected the request"} (HTTP ${String(response.status)})`,
        {
          code: denied ? "CAPABILITY_DENIED" : "HOST_FAILURE",
          retryable:
            cause instanceof AppError
              ? cause.retryable
              : response.status >= 500,
          cause,
        },
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause;
      throw new AppError("The approval host returned invalid JSON", {
        code: "PROTOCOL",
        retryable: false,
        cause,
      });
    }
    signal.throwIfAborted();
    return decode(schema, body, "PROTOCOL");
  }
  /** List one bounded page for the current host-bound member. */
  async list(
    input: Parameters<Approvals["list"]>[0],
  ): ReturnType<Approvals["list"]> {
    return this.#call(
      "list",
      decode(ApprovalListInputSchema, input, "INVALID_ARGUMENT"),
      approvalPageSchema,
    );
  }
  /** Read one record without accepting actor identity from the App. */
  async get(
    input: Parameters<Approvals["get"]>[0],
  ): ReturnType<Approvals["get"]> {
    return this.#call(
      "get",
      decode(ApprovalGetInputSchema, input, "INVALID_ARGUMENT"),
      Schema.NullOr(ApprovalViewSchema),
    );
  }
  /** Record one revision-pinned decision; native policy refusals remain data. */
  async answer(
    input: Parameters<Approvals["answer"]>[0],
  ): ReturnType<Approvals["answer"]> {
    return this.#call(
      "answer",
      decode(ApprovalAnswerInputSchema, input, "INVALID_ARGUMENT"),
      approvalAnswerResultSchema,
    );
  }
  /** Change explicit family policy through the current host authority. */
  async setAutoApprove(
    input: Parameters<Approvals["setAutoApprove"]>[0],
  ): ReturnType<Approvals["setAutoApprove"]> {
    return this.#call(
      "setAutoApprove",
      decode(AutoApproveInputSchema, input, "INVALID_ARGUMENT"),
      approvalPolicyResultSchema,
    );
  }
  /** Read one Agent's Full access through the current host authority. */
  async getFullAccess(
    input: Parameters<Approvals["getFullAccess"]>[0],
  ): ReturnType<Approvals["getFullAccess"]> {
    return this.#call(
      "getFullAccess",
      decode(FullAccessGetInputSchema, input, "INVALID_ARGUMENT"),
      FullAccessStateSchema,
    );
  }
  /** Turn one Agent's Full access on or off; only the host decides who may. */
  async setFullAccess(
    input: Parameters<Approvals["setFullAccess"]>[0],
  ): ReturnType<Approvals["setFullAccess"]> {
    return this.#call(
      "setFullAccess",
      decode(FullAccessSetInputSchema, input, "INVALID_ARGUMENT"),
      fullAccessResultSchema,
    );
  }
}
