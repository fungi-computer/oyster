import * as Schema from "effect/Schema";

/** One page multiplexes many agent event streams; browsers cap HTTP/1.1 hosts at six connections. */
export const maxMuxWatches = 24;

/** How much of a refused watch's answer travels in its open frame. */
export const maxMuxRefusalBody = 4096;

/**
 * One event stream the page asks the host to carry for it: the path and query
 * the page would have requested itself, the installation the request is made
 * for, and where to resume.
 */
export const muxWatchSchema = Schema.Struct({
  url: Schema.String,
  installation: Schema.optional(Schema.String),
  lastEventId: Schema.optional(Schema.String),
});
export type MuxWatch = typeof muxWatchSchema.Type;

/**
 * What the multiplexed stream says about one watch, by its position in the
 * request: the stream answered (its status and type), a piece of its body, or
 * its end. A body is text because every stream carried is server-sent events.
 */
export const muxFrameSchema = Schema.Union([
  Schema.Struct({
    watch: Schema.Number,
    kind: Schema.Literal("open"),
    status: Schema.Number,
    contentType: Schema.String,
    /** What the host said when it refused this watch, so its real cause survives. */
    body: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    watch: Schema.Number,
    kind: Schema.Literal("chunk"),
    text: Schema.String,
  }),
  Schema.Struct({ watch: Schema.Number, kind: Schema.Literal("end") }),
]);
export type MuxFrame = typeof muxFrameSchema.Type;

/**
 * Only event streams are carried: a path ending in `/events`, relative to this
 * host. Whatever such a request is allowed to do, the host decides when it
 * answers it, exactly as for the page's own request.
 */
export function muxUrlAllowed(url: string): boolean {
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("\\"))
    return false;
  const path = url.split("?")[0] ?? "";
  return path.endsWith("/events") && !path.includes("..");
}
