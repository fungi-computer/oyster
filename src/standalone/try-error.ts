import * as z from "zod";
import type { Cli } from "@fungi.computer/lantern";

export type TryErrorCode =
  | "package_metadata_failed"
  | "package_spec_invalid"
  | "package_launch_failed"
  | "package_integrity_failed"
  | "invalid_arguments"
  | "filesystem_error"
  | "credential_custody_failed"
  | "worker_missing"
  | "server_start_failed"
  | "unsupported_node"
  | "unsupported_platform"
  | "git_unavailable"
  | "project_occupied"
  | "project_missing"
  | "project_address_changed"
  | "project_newer"
  | "port_unavailable"
  | "server_exited"
  | "hello_install_failed"
  | "desktop_setup_failed"
  | "sign_in_failed"
  | "starter_unavailable"
  | "backup_failed"
  | "backup_invalid"
  | "cleanup_failed"
  | "startup_failed"
  | "unknown_failure";

const systemFailureSchema = z.object({ code: z.string() });

const filesystemCodes = new Set([
  "EACCES",
  "EPERM",
  "ELOOP",
  "ENOTDIR",
  "EISDIR",
  "ENOENT",
  "EROFS",
  "ENOSPC",
  "EMFILE",
  "ENFILE",
  "EIO",
]);
const networkCodes = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
]);

/** A stable domain code, actionable explanation and original collaborator cause. */
export class TryError extends Error {
  readonly code: TryErrorCode;
  readonly title: string;
  readonly next: string;
  readonly systemCode: string | undefined;
  constructor(
    code: TryErrorCode,
    title: string,
    next = "",
    options: ErrorOptions & {
      systemCode?: string;
    } = {},
  ) {
    super(next === "" ? title : `${title} ${next}`, options);
    this.name = "TryError";
    this.code = code;
    this.title = title;
    this.next = next;
    this.systemCode = options.systemCode;
  }
  static from(cause: unknown, next = ""): TryError {
    if (cause instanceof TryError) return cause;
    const code = cause instanceof Error ? systemFailureCode(cause) : undefined;
    return new TryError(
      code !== undefined && filesystemCodes.has(code)
        ? "filesystem_error"
        : "startup_failed",
      failureReason(cause),
      next,
      { cause },
    );
  }
}

/** Follow only Error causes, preserving aggregate summaries and bounding cycles. */
export function innermostError(cause: unknown): Error {
  let current =
    cause instanceof Error
      ? cause
      : new TryError("unknown_failure", String(cause), "", { cause });
  for (let depth = 0; depth < 10; depth += 1) {
    if (current instanceof AggregateError || !(current.cause instanceof Error))
      break;
    current = current.cause;
  }
  return current;
}

/** Syntax diagnostics can quote a saved credential file; never render its input. */
export function failureReason(cause: unknown): string {
  const failure = innermostError(cause);
  return failure instanceof SyntaxError
    ? "a saved file is not valid JSON"
    : failure.message;
}

export function systemFailureCode(cause: unknown): string | undefined {
  if (cause instanceof TryError) return cause.systemCode;
  const parsed = systemFailureSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : undefined;
}

export function isNetworkFailure(error: Error): boolean {
  const code = systemFailureCode(error);
  return code !== undefined && networkCodes.has(code);
}

/** The one command boundary renders a failure and its cause exactly once. */
export function reportTryFailure(cause: unknown, ui: Cli): void {
  const failure = TryError.from(
    cause,
    "Run `npx @fungi.computer/oyster try --help` for the options, or add --verbose to see the full output.",
  );
  const reason =
    failure.cause === undefined ? undefined : failureReason(failure.cause);
  ui.problem(
    reason === undefined || failure.title.includes(reason)
      ? failure.title
      : `${failure.title} Reason: ${reason}`,
    failure.next,
  );
}
