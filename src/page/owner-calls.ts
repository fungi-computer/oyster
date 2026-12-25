import { readRoute, type OysterCalls } from "../settings-rail/answer.js";

/**
 * This Oyster's owner routes, called from its own page. `requestId` names a
 * change that may be sent twice, so it happens once.
 */
export const ownerCalls = (requestId?: string): OysterCalls => ({
  request: async (
    { path },
    schema,
    { method = "GET", query = {}, body, ...answers } = {},
  ) => {
    const url = new URL(path, window.location.origin);
    for (const [name, value] of Object.entries(query))
      url.searchParams.set(name, value);
    const headers = new Headers({ Accept: "application/json" });
    if (requestId !== undefined) headers.set("X-Request-Id", requestId);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    const response = await fetch(url, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    return readRoute(response, schema, answers);
  },
});
