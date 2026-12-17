/** Require the request's own Origin and refuse cross-site provenance. */
export function sameOriginRequest(request: Request): boolean {
  return request.headers.has("origin") && sameOriginReadRequest(request);
}

/** Channel reads allow absent Origin but never conflicting or cross-site provenance. */
export function sameOriginReadRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  return (
    request.headers.get("sec-fetch-site") !== "cross-site" &&
    (origin === null || origin === new URL(request.url).origin)
  );
}

/**
 * Whether a browser may change something through this request. Browsers set
 * `Sec-Fetch-Site` and a page cannot forge it, and it does not depend on the
 * Host the request arrived with, so it decides first: only `same-origin`
 * passes, and `none` (the person typing the address) passes only with no Origin.
 * Without it (a command-line call, an older browser) no Origin is not a page,
 * and an Origin must be the request's own or the Oyster's configured public one.
 */
export function sameOriginChange(
  request: Request,
  publicOrigin: string | null | undefined,
  rule: Readonly<{ requireOrigin?: boolean }> = {},
): boolean {
  const origin = request.headers.get("origin");
  if (rule.requireOrigin === true && origin === null) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) {
    if (site === "same-origin") return true;
    return site === "none" && origin === null;
  }
  return (
    origin === null ||
    origin === new URL(request.url).origin ||
    (publicOrigin !== null &&
      publicOrigin !== undefined &&
      origin === publicOrigin)
  );
}
