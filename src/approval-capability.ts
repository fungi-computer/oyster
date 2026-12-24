import { member, routes as routesFor } from "./authorization.js";
import { bodyLimit } from "hono/body-limit";
import { causeClass } from "./cause-class.js";
import * as Schema from "effect/Schema";
import {
  ApprovalListInputSchema,
  ApprovalGetInputSchema,
  ApprovalAnswerInputSchema,
  AutoApproveInputSchema,
  FullAccessGetInputSchema,
  FullAccessSetInputSchema,
  type Approvals,
  approvalsForPage,
} from "@fungi.computer/approvals";
import type { HostActor } from "@fungi.computer/puffball/app";
import type { CapabilityEnv, OysterCapability } from "./host.js";

/** Ordinary capability routes; the outer App gate supplies consent, and only members answer. */
export function approvalCapability(
  control: (actor: HostActor) => Approvals,
): OysterCapability {
  const pages = (actor: HostActor) => approvalsForPage(control(actor));
  const strict = { onExcessProperty: "error" } as const;
  const eligible = member(() =>
    Response.json({ kind: "refused", reason: "not-eligible" }, { status: 403 }),
  );
  const options = { middleware: [bodyLimit({ maxSize: 4096 })] };
  const routes = routesFor<CapabilityEnv>()
    .post(
      "/list",
      eligible,
      async (c, { principal }) => {
        const input = Schema.decodeUnknownSync(
          ApprovalListInputSchema,
          strict,
        )(await c.req.json());
        return c.json(await pages(principal.actor).list(input));
      },
      options,
    )
    .post(
      "/get",
      eligible,
      async (c, { principal }) => {
        const input = Schema.decodeUnknownSync(
          ApprovalGetInputSchema,
          strict,
        )(await c.req.json());
        return c.json(await pages(principal.actor).get(input));
      },
      options,
    )
    .post(
      "/answer",
      eligible,
      async (c, { principal }) => {
        const input = Schema.decodeUnknownSync(
          ApprovalAnswerInputSchema,
          strict,
        )(await c.req.json());
        return c.json(await pages(principal.actor).answer(input));
      },
      options,
    )
    .post(
      "/set-auto-approve",
      eligible,
      async (c, { principal }) =>
        c.json(
          await pages(principal.actor).setAutoApprove(
            Schema.decodeUnknownSync(
              AutoApproveInputSchema,
              strict,
            )(await c.req.json()),
          ),
        ),
      options,
    )
    .post(
      "/get-full-access",
      eligible,
      async (c, { principal }) =>
        c.json(
          await pages(principal.actor).getFullAccess(
            Schema.decodeUnknownSync(
              FullAccessGetInputSchema,
              strict,
            )(await c.req.json()),
          ),
        ),
      options,
    )
    .post(
      "/set-full-access",
      eligible,
      async (c, { principal }) =>
        c.json(
          await pages(principal.actor).setFullAccess(
            Schema.decodeUnknownSync(
              FullAccessSetInputSchema,
              strict,
            )(await c.req.json()),
          ),
        ),
      options,
    )
    .onError((cause, context) => {
      if (cause instanceof SyntaxError || cause instanceof Schema.SchemaError)
        return context.json({ error: "Invalid approval request" }, 400);
      console.warn("Native approval control failed", {
        causeClass: causeClass(cause),
      });
      return context.json({ error: "Approval home unavailable" }, 503);
    });
  return {
    id: "approvals",
    version: 1,
    permission: "approvals",
    base: "/approvals/",
    routes,
    methods: {
      list: { kind: "json", method: "POST", path: "list" },
      get: { kind: "json", method: "POST", path: "get" },
      answer: { kind: "json", method: "POST", path: "answer" },
      setAutoApprove: {
        kind: "json",
        method: "POST",
        path: "set-auto-approve",
      },
      getFullAccess: {
        kind: "json",
        method: "POST",
        path: "get-full-access",
      },
      setFullAccess: {
        kind: "json",
        method: "POST",
        path: "set-full-access",
      },
    },
  };
}
