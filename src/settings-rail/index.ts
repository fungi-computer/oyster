/**
 * Settings for an App the owner approved for it. The App asks for named
 * actions; this Oyster answers them through the same owner routes its own
 * pages use, as the owner whose browser made the request.
 */
import {
  describeSettings,
  settingsRequestSchema,
  teamSettings,
  type SettingsDescription,
  type SettingsReply,
} from "@fungi.computer/agar/settings";
import { bodyLimit } from "hono/body-limit";
import type * as z from "zod";
import { owner, routes, type ServedTable } from "../authorization.js";
import type { CapabilityEnv, OysterCapability, OysterEnv } from "../host.js";
import {
  OysterRouteRefusal,
  readRoute,
  refusalCause,
  type OysterCalls,
} from "./answer.js";
import { installationCommandIds } from "../installation-operations.js";
import { loadLazily } from "../lazy-import.js";
import { cloudflareAccessAssertionHeader } from "../tenancy/cloudflare-access.js";
import type { settingsChangeMark } from "./changed.js";

/**
 * What an inner request keeps of the owner's own: who and from where. The
 * owner is signed in again there, so every way to sign in must be listed.
 */
const kept = [
  "Cookie",
  cloudflareAccessAssertionHeader,
  "Origin",
  "Sec-Fetch-Site",
  "Sec-Fetch-Mode",
  "Sec-Fetch-Dest",
  "CF-Connecting-IP",
] as const;

/** The owner routes for one call. The App's own headers never reach them. */
function callsFor(
  incoming: Request,
  serve: (request: Request) => Promise<Response>,
  requestId: string,
): OysterCalls {
  return {
    request: async (
      { path },
      schema,
      { method = "GET", query = {}, body, ...answers } = {},
    ) => {
      const headers = new Headers({ Accept: "application/json" });
      for (const name of kept) {
        const value = incoming.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      if (method !== "GET") {
        headers.set("Idempotency-Key", requestId);
        headers.set("X-Request-Id", requestId);
      }
      const init: RequestInit = { method, headers, signal: incoming.signal };
      if (body !== undefined) {
        headers.set("Content-Type", "application/json");
        init.body = JSON.stringify(body);
      }
      const url = new URL(path, incoming.url);
      // A path a URL would rewrite is not the path that was checked.
      if (url.pathname !== path) throw new TypeError("Not an Oyster route");
      for (const [name, value] of Object.entries(query))
        url.searchParams.set(name, value);
      return readRoute(await serve(new Request(url, init)), schema, answers);
    },
  };
}

/** One answer for the App, never kept by a cache. */
const reply = (
  value: SettingsReply,
  mark: z.input<typeof settingsChangeMark> = {},
) =>
  Response.json(
    { ...value, ...mark },
    { headers: { "Cache-Control": "no-store" } },
  );

const refused = (
  status: number,
  message: string,
  code?: string,
): SettingsReply => ({
  ok: false,
  status,
  message: message.slice(0, 4_000),
  cause: refusalCause(status),
  ...(code !== undefined && { code: code.slice(0, 256) }),
});

/** Settings, served to an App the owner approved. */
export function settingsCapability(
  host: () => Promise<Pick<ServedTable<OysterEnv>, "fetch">>,
): OysterCapability {
  const table = routes<CapabilityEnv>().post(
    "/perform",
    owner("direct-or-app"),
    async (context) => {
      // The owner's own browser session only: a key never gets further.
      if (context.req.header("Authorization") !== undefined)
        return reply(refused(403, "Keys can't use Settings through an App."));
      const input = settingsRequestSchema.safeParse(
        await context.req.json().catch((cause: unknown) => {
          if (cause instanceof SyntaxError) return null;
          throw cause;
        }),
      );
      if (!input.success)
        return reply(refused(400, "The request isn't valid."));
      const {
        action: name,
        requestId = installationCommandIds.request.generate(),
      } = input.data;
      // Every page's schemas; an idle Oyster holds none of them.
      const { answers, questions } = await loadLazily(
        () => import("./offered.js"),
        "Settings answers",
      );
      if (name === describeSettings.name)
        return reply({
          ok: true,
          output: {
            identity: { name: "Oyster", scope: "oyster", role: null },
            actions: [...answers.keys()],
            questions: [...questions],
          } satisfies SettingsDescription,
        });
      const listed = answers.get(name);
      if (listed === undefined)
        return reply(refused(404, "This Oyster doesn't offer that setting."));
      const { action } = listed;
      if (!action.input.safeParse(input.data.input).success)
        return reply(refused(400, "The request isn't valid."));
      const { installation } = context.env;
      const log = (status: number) => {
        if (action.changes)
          console.info("settings_changed_through_app", {
            appId: installation.release.appId,
            installationId: installation.installationId,
            release: installation.release.releaseId,
            effect: action.name,
            status,
          });
      };
      const served = await host();
      try {
        const output = await listed.run({
          input: input.data.input,
          oyster: callsFor(
            context.req.raw,
            (request) => served.fetch(request),
            requestId,
          ),
          requestId,
          caller: { installationId: installation.installationId },
        });
        log(200);
        return reply({ ok: true, output }, { changed: action.changes });
      } catch (cause) {
        if (cause instanceof OysterRouteRefusal) {
          log(cause.status);
          return reply(refused(cause.status, cause.message, cause.code));
        }
        log(503);
        console.error("settings_answer_failed", { action: name, cause });
        return reply(
          refused(
            503,
            action.changes
              ? "Oyster didn't finish answering, so this may already be saved. Reload to check."
              : "Settings can't be read right now. Try again.",
          ),
        );
      }
    },
    {
      middleware: [
        bodyLimit({
          // An API description is the largest thing Settings sends.
          maxSize: 4 * 1024 * 1024,
          onError: () => reply(refused(413, "That is too large to save.")),
        }),
      ],
    },
  );
  return {
    id: teamSettings.id,
    version: teamSettings.version,
    permission: "team.settings",
    base: "/settings/",
    routes: table,
    methods: { perform: { kind: "json", method: "POST", path: "perform" } },
  };
}
