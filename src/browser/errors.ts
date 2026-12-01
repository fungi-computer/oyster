import * as Data from "effect/Data";

/**
 * The cloud-browser backend's closed, typed failure channel. Every backend
 * (Cloudflare Browser Run or on-box Chromium) throws from this union;
 * `agent-cloud-browser-source.ts` is the one place that maps it onto
 * Mycelium's `CapabilityFailed`, so the model only ever sees a bounded,
 * owner-admitted message (never a raw provider error body or stack).
 */

/** The target URL failed policy before any provider call was made. */
export class CloudBrowserUrlDenied extends Data.TaggedError(
  "CloudBrowserUrlDenied",
)<{
  readonly reason:
    | "invalid_url"
    | "unsupported_scheme"
    | "credentials_in_url"
    | "not_public"
    | "dns_unavailable";
  readonly message: string;
}> {}

/** The configured provider answered with a failure or is unreachable. */
export class CloudBrowserUpstreamError extends Data.TaggedError(
  "CloudBrowserUpstreamError",
)<{
  readonly op: string;
  readonly status: number | null;
  readonly message: string;
  /** Original transport failure retained for host diagnostics. */
  readonly cause?: unknown;
}> {}

/** A call did not complete within its deadline. */
export class CloudBrowserTimeout extends Data.TaggedError(
  "CloudBrowserTimeout",
)<{
  readonly op: string;
  readonly timeoutMs: number;
}> {}

/** The named lease is not held by this (teamId, agentId, sessionId). */
export class CloudBrowserLeaseNotFound extends Data.TaggedError(
  "CloudBrowserLeaseNotFound",
)<{
  readonly leaseId: string;
}> {}

/** A member was asked to take over; the Agent cannot drive it until "Done". */
export class CloudBrowserLeasePaused extends Data.TaggedError(
  "CloudBrowserLeasePaused",
)<{
  readonly leaseId: string;
}> {}

/** The Team has no more concurrent leases available right now. */
export class CloudBrowserCapacityExceeded extends Data.TaggedError(
  "CloudBrowserCapacityExceeded",
)<{
  readonly teamId: string;
  readonly limit: number;
}> {
  /** Plain refusal naming the exhausted budget and the retry condition. */
  override get message(): string {
    return "This Team's cloud browser budget is full; retry after closing one browser.";
  }
}

/** Shared Browser Run capacity refused before asking the provider. */
export class CloudBrowserBudgetFull extends Data.TaggedError(
  "CloudBrowserBudgetFull",
)<{
  readonly budget: "account" | "agent" | "boot";
  readonly retryAfterMs: number;
}> {
  /** Plain refusal naming the exhausted budget and the retry condition. */
  override get message(): string {
    const name =
      this.budget === "boot"
        ? "App boot-check"
        : this.budget === "agent"
          ? "Agent browsing"
          : "account";
    return `The Browser Run ${name} budget is full. Retry in ${String(Math.ceil(this.retryAfterMs / 1000))} seconds; an active browser must finish first.`;
  }
}

/** The Team has no credit to start or continue a lease. */
export class CloudBrowserCreditDenied extends Data.TaggedError(
  "CloudBrowserCreditDenied",
)<{
  readonly teamId: string;
}> {}

/** No backend is configured (credentials absent, or the feature is paused). */
export class CloudBrowserUnavailable extends Data.TaggedError(
  "CloudBrowserUnavailable",
)<{
  readonly reason: "unconfigured" | "paused";
}> {}

/** Every typed failure the browser module throws; nothing else escapes it. */
export type CloudBrowserFailure =
  | CloudBrowserUrlDenied
  | CloudBrowserUpstreamError
  | CloudBrowserTimeout
  | CloudBrowserLeaseNotFound
  | CloudBrowserLeasePaused
  | CloudBrowserBudgetFull
  | CloudBrowserCapacityExceeded
  | CloudBrowserCreditDenied
  | CloudBrowserUnavailable;
