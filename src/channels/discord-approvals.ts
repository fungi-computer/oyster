import { approvalWithdrawalText } from "@fungi.computer/approvals";
import {
  admitDiscordApprovalClick,
  type DiscordApprovalLimiter,
  type DiscordApprovalRateRefusal,
} from "./discord-approval-rate.js";
import type { DiscordAdmission } from "./discord-interactions.js";
import { discordBindingPlaceAllowed } from "./discord-binding.js";
import { escapeMarkdown } from "@discordjs/formatters";
import {
  ApprovalLedger,
  approvalDisplayText,
  type ApprovalAnswerer,
  type ApprovalRecord,
  type ApprovalRefusal,
} from "@fungi.computer/approvals";
import {
  approvalCustomId,
  approvalButtons,
  ephemeralResponse,
  updateMessageResponse,
} from "./discord-interactions.js";

/** Verified routing facts, supplied only after the provider's signature and place admission. */
export type DiscordApprovalInput = Readonly<{
  bindingId: string;
  userId: string;
  customId: string;
  applicationId: string;
  guildId: string;
  channelId: string;
}>;
/** Current host-owned binding facts; credentials never cross this port. */
export type DiscordApprovalBinding = Readonly<{
  applicationId: string;
  agentId: string;
  lifecycle: "active" | "suspended";
  guildIds: readonly string[];
  channelIds: readonly string[];
}>;
export type DiscordApprovalAddress = Pick<
  DiscordApprovalInput,
  "bindingId" | "applicationId" | "guildId" | "channelId"
>;
/** Host bindings hide identity/storage differences; Discord policy lives here. */
export type DiscordApprovalPorts = Readonly<{
  guildLimiter: DiscordApprovalLimiter | null;
  owner: (discordUserId: string) => Promise<string | null>;
  provenance: (recordId: string) => string | null;
  binding: (bindingId: string) => Promise<DiscordApprovalBinding | null>;
  answerer: (
    memberId: string,
    record: ApprovalRecord,
  ) => Promise<ApprovalAnswerer | null>;
  wake: (recordId: string) => Promise<void>;
  report: (operation: string, cause: unknown) => void;
}>;
/** Native approval homes adapt their directory, identity and transport here. */
export type DiscordApprovalHomePort = Pick<
  DiscordApprovalPorts,
  "owner" | "binding" | "guildLimiter"
> &
  Readonly<{
    channel: (
      agentId: string,
      sessionId: string,
    ) => Promise<DiscordApprovalAddress | null>;
    linked: () => Promise<boolean>;
    send: (
      address: DiscordApprovalAddress,
      message:
        | ReturnType<typeof discordApprovalCard>
        | NonNullable<ReturnType<typeof discordApprovalOutcome>>,
    ) => Promise<"delivered" | "gone" | "retry">;
    report: DiscordApprovalPorts["report"];
  }>;
/** Recording a decision and dispatching its effect are separate facts. */
export type DiscordApprovalResult =
  | ApprovalRefusal
  | DiscordApprovalRateRefusal
  | Readonly<{
      kind: "answered";
      decision: "approve" | "deny";
      scheduling: "requested" | "delayed";
    }>;

async function bindingMatches(
  ports: DiscordApprovalPorts,
  record: ApprovalRecord,
  input: DiscordApprovalInput,
): Promise<boolean> {
  const binding = await ports.binding(input.bindingId);
  return (
    ports.provenance(record.recordId) === input.bindingId &&
    binding !== null &&
    binding.agentId === record.requester.agentId &&
    discordBindingPlaceAllowed(binding, binding.lifecycle, input)
  );
}
/** One owner for both hosts: live identity, exact channel provenance, then the native ledger. */
export async function answerDiscordApproval(
  ledger: ApprovalLedger,
  ports: DiscordApprovalPorts,
  input: DiscordApprovalInput,
): Promise<DiscordApprovalResult> {
  const action = approvalCustomId.parse(input.customId);
  if (action === null) return { kind: "refused", reason: "not-eligible" };
  const memberId = await ports.owner(input.userId);
  if (memberId === null) return { kind: "refused", reason: "not-eligible" };
  const quota = await admitDiscordApprovalClick(
    input,
    "guild",
    ports.guildLimiter,
    ports.report,
  );
  if (quota !== null) return quota;
  const record = ledger.get(action.recordId);
  if (record === null) return { kind: "refused", reason: "not-found" };
  if (!(await bindingMatches(ports, record, input)))
    return { kind: "refused", reason: "not-eligible" };
  const actor = await ports.answerer(memberId, record);
  if (
    actor?.kind !== "human" ||
    actor.role !== "owner" ||
    actor.memberId !== memberId ||
    actor.actingForAgent
  )
    return { kind: "refused", reason: "not-eligible" };
  // A cancellation or rebind during authority lookup cannot answer a different channel's card.
  if (
    (await ports.owner(input.userId)) !== memberId ||
    !(await bindingMatches(ports, record, input))
  )
    return { kind: "refused", reason: "not-eligible" };
  const decided = ledger.answer(
    {
      recordId: action.recordId,
      decision: action.decision,
      expectedRevision: action.revision,
    },
    actor,
  );
  if (decided.kind === "refused") return decided;
  try {
    await ports.wake(record.recordId);
  } catch (cause) {
    ports.report("discord-approval.wake", cause);
    return {
      kind: "answered",
      decision: action.decision,
      scheduling: "delayed",
    };
  }
  return {
    kind: "answered",
    decision: action.decision,
    scheduling: "requested",
  };
}

/**
 * A name or label is data from an Agent or an App. Control, format and line or
 * paragraph separator characters become spaces, so it stays on one line and
 * cannot reorder what is read; the Discord markdown it could still open is
 * escaped.
 */
function publicText(text: string, limit: number): string {
  const escaped = escapeMarkdown(
    approvalDisplayText(Array.from(text).slice(0, limit).join("")),
    { heading: true, bulletedList: true, numberedList: true, maskedLink: true },
  );
  // Brackets, angle brackets and `#` open links, quotes, subtext, headings and
  // mention, channel or timestamp pills, including across the two names on one
  // card. Each must carry an odd number of backslashes, whatever escapeMarkdown
  // already added.
  return escaped.replace(
    /(\\*)([[\]<>#])/gu,
    (match, slashes: string, mark: string) =>
      slashes.length % 2 === 1 ? match : `${slashes}\\${mark}`,
  );
}

/** Public rooms receive only the Agent and operation label. Input and detailed fields stay in Fungi. */
export function discordApprovalCard(record: ApprovalRecord) {
  const agent = publicText(record.requester.displayName, 100);
  // An App's write names the App and the action. Host-written copy (a
  // publication or build) may name a private Site or repository, and a record
  // that does not say who wrote it is treated the same, so both keep the title.
  const subject =
    record.description.subject?.origin === "app"
      ? record.description.subject
      : undefined;
  const operation = publicText(
    subject === undefined
      ? record.description.title
      : `${subject.displayName}: ${subject.operationLabel}`,
    160,
  );
  return {
    content: `${agent} requests ${operation}.\nOnly the linked owner can answer. Open Fungi for details.`,
    components: approvalButtons(record.recordId, record.revision),
    withReply: false,
    mentionUserId: null,
    nonce: "a" + record.recordId.slice(0, 24),
  } as const;
}
const refusalText = {
  "user-rate-limited":
    "Your Discord account has sent too many approval clicks. Try again in a minute.",
  "guild-rate-limited":
    "This Discord server has sent too many approval clicks. Try again in a minute.",
  "rate-limit-unavailable":
    "Approval rate limits are unavailable right now. Use Fungi to answer this request.",
  "not-found":
    "This request no longer exists. Open Fungi for the current requests.",
  "not-eligible":
    "Only the linked current owner can answer this request. Check the owner’s Discord identity and review the request in Fungi.",
  "already-answered": "This request has already been answered.",
  "stale-revision":
    "This card is out of date. Open the current request in Fungi.",
  expired: "This request expired. Nothing new was approved.",
  declined: "This request was denied.",
  fenced: "The request's permissions changed. Review it in Fungi.",
  "not-granted":
    "This operation is no longer allowed. Review its permissions in Fungi.",
  "read-only": "This operation is read-only and cannot be approved here.",
  "not-executed": "This operation did not run. Open Fungi for the cause.",
  pending: "This request is still waiting for a decision.",
  "in-flight": "This request is already being processed.",
  "outcome-unknown":
    "Fungi could not confirm the decision. Open the request in Fungi before retrying.",
  "identity-conflict":
    "This request's identity changed. Open the current request in Fungi.",
} satisfies Record<
  ApprovalRefusal["reason"] | DiscordApprovalRateRefusal["reason"],
  string
>;
/** Refusals are ephemeral; only a committed decision changes the public card. */
export function discordApprovalResponse(result: DiscordApprovalResult) {
  if (result.kind === "refused")
    return ephemeralResponse(refusalText[result.reason]);
  const content =
    result.decision === "deny"
      ? "Denied. Nothing was run."
      : result.scheduling === "delayed"
        ? "Approved. Scheduling is delayed; open Fungi to check its status."
        : "Approved. Open Fungi to follow the request.";
  return updateMessageResponse(content);
}

/** Keep the three-second component acknowledgement independent of owner/storage latency. */
export function deferDiscordApproval(
  options: Readonly<{
    applicationId: string;
    interactionToken: string;
    decide: () => Promise<DiscordApprovalResult>;
    waitUntil: (work: Promise<void>) => void;
    report: DiscordApprovalPorts["report"];
    fetch?: typeof fetch;
  }>,
) {
  const { report: reportCatchFailure } = options;
  const work = Promise.resolve()
    .then(options.decide)
    .catch((cause: unknown) => {
      reportCatchFailure("discord-approval.decision", cause);
      return {
        kind: "refused",
        reason: "outcome-unknown",
      } satisfies ApprovalRefusal;
    })
    .then(async (result) => {
      const response = discordApprovalResponse(result);
      const endpoint = `https://discord.com/api/v10/webhooks/${options.applicationId}/${options.interactionToken}`;
      try {
        const sent = await (options.fetch ?? fetch)(
          response.type === 7 ? `${endpoint}/messages/@original` : endpoint,
          {
            method: response.type === 7 ? "PATCH" : "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(response.data),
            signal: AbortSignal.timeout(10_000),
          },
        );
        await sent.body?.cancel();
        if (!sent.ok)
          reportCatchFailure(
            "discord-approval.response",
            new Error(`Discord response status ${String(sent.status)}`),
          );
      } catch (cause) {
        reportCatchFailure("discord-approval.response", cause);
      }
    });
  options.waitUntil(work);
  return { type: 6 } as const;
}

/** A public status summary never includes the operation's input, output or private fields. */
export function discordApprovalOutcome(record: ApprovalRecord) {
  if (
    record.state !== "applied" &&
    record.state !== "denied" &&
    record.state !== "withdrawn" &&
    record.state !== "expired" &&
    record.state !== "outcome_unknown"
  )
    return null;
  // A policy approved this without asking anyone, so its success is not news
  // in the room; a failure or an unknown result still is.
  if (record.state === "applied" && record.by?.kind === "policy") return null;
  const content =
    record.state === "withdrawn"
      ? approvalWithdrawalText(record)
      : record.state === "outcome_unknown" ||
          record.reason === "outcome-unknown"
        ? "Fungi could not confirm the operation's result. Check it in Fungi before retrying."
        : record.state === "applied"
          ? "The approved operation completed. Open Fungi for details."
          : record.state === "denied"
            ? record.reason === "declined"
              ? "The request was denied. Nothing was run."
              : record.by === null
                ? "The request could not run. Nothing was run. Open Fungi for details."
                : "The request was approved, but could not run. Nothing was run. Open Fungi for details."
            : "The request expired. Nothing was run.";
  return {
    content,
    withReply: false,
    mentionUserId: null,
    nonce: "o" + record.recordId.slice(0, 24),
  } as const;
}

/** A host binds its existing channel transport; notification policy remains shared. */
export type DiscordApprovalNotificationPort = Readonly<{
  linked: () => Promise<boolean>;
  send: (
    message:
      | ReturnType<typeof discordApprovalCard>
      | NonNullable<ReturnType<typeof discordApprovalOutcome>>,
  ) => Promise<"delivered" | "gone" | "retry">;
  report: DiscordApprovalPorts["report"];
}>;
/** One best-effort attempt; failure never prevents the existing Fungi control or delivery. */
export async function notifyDiscordApproval(
  record: ApprovalRecord,
  port: DiscordApprovalNotificationPort,
  phase: "request" | "outcome",
): Promise<void> {
  const { report: reportCatchFailure } = port;
  const operation =
    phase === "request"
      ? "discord-approval.announce"
      : "discord-approval.outcome";
  try {
    if (phase === "request" && !(await port.linked())) return;
    const message =
      phase === "request"
        ? discordApprovalCard(record)
        : discordApprovalOutcome(record);
    if (message === null) return;
    if ((await port.send(message)) === "retry")
      reportCatchFailure(
        operation,
        new Error("Discord approval delivery was not confirmed"),
      );
  } catch (cause) {
    reportCatchFailure(operation, cause);
  }
}

/** Both signed edges use this component owner, including rate admission before native authority work. */
export function discordApprovalInteraction(
  admission: Extract<DiscordAdmission, { kind: "admitted" }>,
  options: Readonly<{
    bindingId: string;
    limiter: DiscordApprovalLimiter | null;
    decide: (input: DiscordApprovalInput) => Promise<DiscordApprovalResult>;
    waitUntil: (work: Promise<void>) => void;
    report: DiscordApprovalPorts["report"];
    fetch?: typeof fetch;
  }>,
) {
  const { interaction } = admission;
  if (
    interaction.type !== 3 ||
    approvalCustomId.parse(interaction.data.custom_id) === null
  )
    return null;
  const input = {
    bindingId: options.bindingId,
    customId: interaction.data.custom_id,
    applicationId: interaction.application_id,
    userId: admission.userId,
    guildId: admission.guildId,
    channelId: admission.channelId,
  };
  const deferred = {
    applicationId: interaction.application_id,
    interactionToken: interaction.token,
    waitUntil: options.waitUntil,
    report: options.report,
    decide: async () => {
      const refused = await admitDiscordApprovalClick(
        input,
        "user",
        options.limiter,
        options.report,
      );
      return refused ?? options.decide(input);
    },
  };
  return options.fetch === undefined
    ? deferDiscordApproval(deferred)
    : deferDiscordApproval({ ...deferred, fetch: options.fetch });
}
