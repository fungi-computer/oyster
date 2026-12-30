/**
 * The owner answers website visitors from an App such as Grove. Two App
 * permissions open these routes, as on Hub: reading the conversations, and
 * taking one over. Every call must also come from the owner, using such an
 * App: a call without one names no permission and is refused.
 */
import type { Context } from "hono";
import { z } from "zod";
import {
  appWebsiteConversationPageSchema,
  appWebsiteDismissSchema,
  appWebsiteHoldSchema,
  appWebsitePageSchema,
  appWebsiteReplySchema,
  channelsPersonalManage,
  channelsRead,
} from "@fungi.computer/agar/channels";
import { owner, routes, type OwnerPrincipal } from "../authorization.js";
import {
  projectWebsiteConversation,
  type AddressedConversation,
} from "../channels/operator.js";
import type { CapabilityEnv, OysterCapability } from "../host.js";
import type { WebsiteBinding } from "../channels/web-binding.js";
import type { StandaloneAgentsEnv } from "./agents.js";
import type { WebsiteRefusal } from "./website-channels.js";

const changeSchema = appWebsiteHoldSchema.omit({
  bindingId: true,
  sessionId: true,
});
const dismissSchema = appWebsiteDismissSchema.omit({
  bindingId: true,
  sessionId: true,
});
const replySchema = appWebsiteReplySchema.omit({
  bindingId: true,
  sessionId: true,
});
const refusalStatus = {
  not_found: 404,
  not_holder: 403,
  not_held: 409,
  closed: 409,
} as const;

/** The website conversation permissions, served to an App the owner approved. */
export function standaloneWebsiteCapabilities(
  env: Pick<StandaloneAgentsEnv, "AGENTS">,
  directoryOf: () => Readonly<{
    websiteList: (
      principal: OwnerPrincipal,
    ) => Promise<readonly WebsiteBinding[] | WebsiteRefusal>;
  }>,
): readonly OysterCapability[] {
  const websites = async (principal: OwnerPrincipal) => {
    const listed = await directoryOf().websiteList(principal);
    return "error" in listed ? [] : listed;
  };
  /** Only a website the directory lists names an Agent to act on. */
  const agentOf = async (principal: OwnerPrincipal, bindingId: string) => {
    const binding = (await websites(principal)).find(
      (item) => item.bindingId === bindingId,
    );
    return binding === undefined ? null : env.AGENTS.getByName(binding.agentId);
  };
  // Only the owner gets here, and an Oyster has no other name for them.
  const personOf = ({ actor }: OwnerPrincipal) => ({
    id: actor.memberId,
    name: "Owner",
  });
  /** Decode one action and find its Agent. */
  const act = async <Input>(
    context: Context<CapabilityEnv>,
    principal: OwnerPrincipal,
    address: AddressedConversation,
    schema: z.ZodType<Input>,
    run: (
      agent: ReturnType<StandaloneAgentsEnv["AGENTS"]["getByName"]>,
      input: Input,
    ) => Promise<Response>,
  ) => {
    const input = schema.safeParse(
      await context.req.json().catch((cause: unknown) => {
        if (cause instanceof SyntaxError) return null;
        throw cause;
      }),
    );
    if (!input.success) return context.json({ error: "invalid_input" }, 400);
    const agent = await agentOf(principal, address.bindingId);
    return agent === null
      ? context.json({ error: "not_found" }, 404)
      : run(agent, input.data);
  };
  const table = routes<CapabilityEnv>()
    .get("/websites", owner("direct-or-app"), async (context, { principal }) =>
      context.json(
        appWebsitePageSchema.parse({
          websites: (await websites(principal))
            .slice(0, 1000)
            .map(({ bindingId, agentId, selector, lifecycle }) => ({
              bindingId,
              agentId,
              origins: selector.origins,
              lifecycle,
            })),
        }),
      ),
    )
    .get(
      "/websites/:bindingId/conversations",
      owner("direct-or-app"),
      async (context, { principal }) => {
        const bindingId = context.req.param("bindingId");
        const agent = await agentOf(principal, bindingId);
        if (agent === null) return context.json({ error: "not_found" }, 404);
        return context.json(
          appWebsiteConversationPageSchema.parse({
            conversations: (await agent.bindingConversations(bindingId))
              .slice(0, 100)
              .map((conversation) =>
                projectWebsiteConversation(
                  conversation,
                  principal.actor.memberId,
                ),
              ),
          }),
        );
      },
    );
  for (const [kind, schema] of [
    ["hold", changeSchema],
    ["release", changeSchema],
    ["dismiss", dismissSchema],
  ] as const)
    table.post(
      `/websites/:bindingId/conversations/:sessionId/${kind}`,
      owner("direct-or-app"),
      (context, { principal }) => {
        const address = {
          bindingId: context.req.param("bindingId"),
          sessionId: context.req.param("sessionId"),
        };
        return act(
          context,
          principal,
          address,
          schema,
          async (agent, input) => {
            const result = await agent.changeConversation(personOf(principal), {
              kind,
              confirm: false,
              ...address,
              ...input,
            });
            return result.kind === "ok"
              ? context.json(
                  // The answer is the method's own result: the page hands it on as is.
                  projectWebsiteConversation(
                    result.conversation,
                    principal.actor.memberId,
                  ),
                )
              : context.json(
                  { error: result.kind },
                  result.kind === "not_found" || result.kind === "not_holder"
                    ? refusalStatus[result.kind]
                    : 409,
                );
          },
        );
      },
    );
  table.post(
    "/websites/:bindingId/conversations/:sessionId/replies",
    owner("direct-or-app"),
    (context, { principal }) => {
      const address = {
        bindingId: context.req.param("bindingId"),
        sessionId: context.req.param("sessionId"),
      };
      return act(
        context,
        principal,
        address,
        replySchema,
        async (agent, input) => {
          const result = await agent.replyToConversation(personOf(principal), {
            ...address,
            ...input,
          });
          return result.kind === "sent"
            ? context.json({ status: "sent" }, 202)
            : context.json({ error: result.kind }, refusalStatus[result.kind]);
        },
      );
    },
  );
  const conversation = "websites/:bindingId/conversations/:sessionId";
  const shared = { base: "/channels/", routes: table };
  return [
    {
      ...shared,
      id: channelsRead.id,
      permission: "channels.read",
      version: channelsRead.version,
      methods: {
        list: { kind: "json", method: "GET", path: "websites" },
        conversations: {
          kind: "json",
          method: "GET",
          path: "websites/:bindingId/conversations",
        },
      },
    },
    {
      ...shared,
      id: channelsPersonalManage.id,
      permission: "channels.personal.manage",
      version: channelsPersonalManage.version,
      methods: {
        hold: { kind: "json", method: "POST", path: `${conversation}/hold` },
        release: {
          kind: "json",
          method: "POST",
          path: `${conversation}/release`,
        },
        dismiss: {
          kind: "json",
          method: "POST",
          path: `${conversation}/dismiss`,
        },
        reply: {
          kind: "json",
          method: "POST",
          path: `${conversation}/replies`,
        },
      },
    },
  ];
}
