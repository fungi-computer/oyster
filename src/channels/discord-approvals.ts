import {
  approvalWithdrawalText,
  approvalPriceWords,
} from "@fungi.computer/approvals";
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
  approvalInputFields,
  approvalOperationName,
  approvalTooLong,
  visibleApprovalText,
  type ApprovalAnswerer,
  type ApprovalRecord,
  type ApprovalRefusal,
  type ApprovalReviewCopy,
} from "@fungi.computer/approvals";
import {
  DISCORD_MESSAGE_LIMIT,
  approvalCustomId,
  approvalButtons,
  type DiscordButtonRow,
  isPrivateMessage,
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
  /** Where the owner reads and answers this request in Fungi. */
  openUrl: string;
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
  "owner" | "binding" | "guildLimiter" | "openUrl"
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
  /**
   * The request changed after the pressed message was posted. Nothing ran, and
   * both forms of the message name the request as it is now.
   */
  | Readonly<{
      kind: "refused";
      reason: "stale-revision";
      card: Readonly<{
        content: string;
        components: readonly DiscordButtonRow[];
      }>;
      review: Readonly<{
        content: string;
        components: readonly DiscordButtonRow[];
      }>;
    }>
  | DiscordApprovalRateRefusal
  /** The request in full, for the linked owner's eyes only. */
  | Readonly<{
      kind: "review";
      content: string;
      components: readonly DiscordButtonRow[];
    }>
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
/**
 * One owner for both hosts: live identity, exact channel provenance, then the
 * native ledger. Reading and deciding pass the same checks; a decision also has
 * to carry the fingerprint of the request its message was built from.
 */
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
  const current = await ledger.review(action.recordId, actor);
  // A cancellation or rebind during authority lookup cannot answer a different channel's card.
  if (
    (await ports.owner(input.userId)) !== memberId ||
    !(await bindingMatches(ports, record, input))
  )
    return { kind: "refused", reason: "not-eligible" };
  if (current.kind === "refused") return current;
  if (action.kind === "review") return reviewMessage(current, ports.openUrl);
  if (current.fingerprint !== action.fingerprint)
    return changedRequest(current, ports.openUrl);
  const decided = await ledger.answer(
    {
      recordId: action.recordId,
      decision: action.kind,
      expectedRevision: current.record.revision,
      fingerprint: action.fingerprint,
    },
    actor,
  );
  if (decided.kind === "refused" && decided.reason === "stale-revision") {
    const latest = await ledger.review(action.recordId, actor);
    return latest.kind === "refused"
      ? latest
      : changedRequest(latest, ports.openUrl);
  }
  if (decided.kind === "refused") return decided;
  try {
    await ports.wake(record.recordId);
  } catch (cause) {
    ports.report("discord-approval.wake", cause);
    return {
      kind: "answered",
      decision: action.kind,
      scheduling: "delayed",
    };
  }
  return {
    kind: "answered",
    decision: action.kind,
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
  return literalText(
    approvalDisplayText(Array.from(text).slice(0, limit).join("")),
  );
}

/** One line of text with no Discord markup left in it. */
function literalText(text: string): string {
  const escaped = escapeMarkdown(text, {
    heading: true,
    bulletedList: true,
    numberedList: true,
    maskedLink: true,
  });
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

/**
 * The whole input as readable lines, `To: team`, in a Discord code block, where
 * markup means nothing. A hidden character is spelled out, and so is a
 * backtick, which could close the block.
 */
function inputBlock(inputJson: string, room: number): string {
  const text = approvalInputFields(inputJson)
    .map(({ label, value }) => {
      // An indented new line cannot pass for a field of its own.
      const lines = value.replaceAll("\n", "\n  ");
      return label === "" ? lines : `${label}: ${lines}`;
    })
    .join("\n")
    .replaceAll("`", "\\u{60}");
  return [
    "```",
    text.length <= room ? text : `${text.slice(0, Math.max(0, room - 1))}…`,
    "```",
  ].join("\n");
}

/** One line of a review, cut with an ellipsis and never inside an escape. */
function reviewLine(text: string, room: number): string {
  const line = literalText(visibleApprovalText(text));
  return line.length <= room
    ? line
    : `${line.slice(0, room - 1).replace(/\\+$/u, "")}…`;
}

/**
 * What an Agent wants, as the rest of a sentence. A short label reads as a
 * verb; prose stays a label. A host-written subject names the Agent itself.
 */
function wantsWords(
  record: ApprovalRecord,
  subject: ApprovalRecord["description"]["subject"],
  shown: (text: string) => string,
): string {
  const label =
    subject?.operationLabel ?? approvalOperationName(record.operation);
  const action = label.trim().replace(/\.$/u, "");
  const app =
    subject === undefined
      ? record.module
      : subject.origin === "host"
        ? undefined
        : subject.displayName;
  if (action === "" || /[.!?\n]/u.test(action))
    return `wants to use ${shown(app ?? record.module)}: ${shown(label)}`;
  const words = shown(`${action.charAt(0).toLowerCase()}${action.slice(1)}`);
  return `wants to ${words}${app === undefined ? "" : ` with ${shown(app)}`}.`;
}

/**
 * What only the linked owner sees after Show all: who, what, and the input. A
 * request that does not fit is cut, with a link to all of it in Fungi. Approve
 * stays: the answer carries the fingerprint of the whole request either way.
 */
function reviewMessage(
  { record, inputJson, fingerprint }: ApprovalReviewCopy,
  openUrl: string,
  notice?: string,
): Extract<DiscordApprovalResult, { kind: "review" }> {
  const { subject, summary, source, fields } = record.description;
  const asks = [
    ...(notice === undefined ? [] : [notice]),
    `${reviewLine(record.requester.displayName, 200)} ${wantsWords(record, subject, (text) => reviewLine(text, 200))}`,
    // The label is the App's own words; this line is ours.
    `-# Operation: ${reviewLine(record.operation, 200)}`,
  ];
  const more = [
    ...(summary === undefined ? [] : [reviewLine(summary, 400)]),
    // Host-written facts can say more than the input; an App's only repeat it.
    ...(subject?.origin === "host" ? (fields ?? []) : []).map(
      ({ label, value }) => reviewLine(`${label}: ${value}`, 400),
    ),
    ...(source?.kind === "session"
      ? ["Asked in an Agent Session."]
      : source?.kind === "channel"
        ? [`Asked in a ${reviewLine(source.provider, 80)} channel.`]
        : []),
  ];
  const ends = `This request ends <t:${String(Math.floor(record.expiresAt / 1000))}:R>.`;
  const input = inputBlock(inputJson, Number.POSITIVE_INFINITY);
  const whole = [...asks, ...more, input, ends].join("\n");
  const complete =
    whole.length <= DISCORD_MESSAGE_LIMIT &&
    ![...asks, ...more].some((line) => line.endsWith("…")) &&
    (record.evidence ?? []).length === 0;
  const kept = [...asks];
  // Half the message at most, so the input always has room.
  for (const line of more)
    if ([...kept, line].join("\n").length <= DISCORD_MESSAGE_LIMIT / 2)
      kept.push(line);
  const tooLong = approvalTooLong(record.description.inputBytes);
  const roomBeside = (lines: readonly string[]) =>
    DISCORD_MESSAGE_LIMIT -
    [...lines, inputBlock("{}", 0), ends].join("\n").length;
  // Other lines can be what did not fit; then the input is still shown whole.
  if (inputBlock(inputJson, roomBeside(kept)) !== input) kept.push(tooLong);
  return {
    kind: "review",
    content: complete
      ? whole
      : [...kept, inputBlock(inputJson, roomBeside(kept)), ends].join("\n"),
    components: approvalButtons(
      record.recordId,
      fingerprint,
      complete ? null : { url: openUrl },
    ),
  };
}

const changedNotice =
  "This request changed, so nothing ran. Check it and press again.";
/** The public card names no input, so it says where the request can be read. */
const changedCardNotice =
  "This request changed, so nothing ran. Press Show all to check it, then press again.";

function changedRequest(
  current: ApprovalReviewCopy,
  openUrl: string,
): Extract<DiscordApprovalResult, Readonly<{ card: unknown }>> {
  const card = discordApprovalCard(current.record, current.fingerprint);
  const review = reviewMessage(current, openUrl, changedNotice);
  return {
    kind: "refused",
    reason: "stale-revision",
    card: {
      content: `${changedCardNotice}\n${card.content}`,
      components: card.components,
    },
    review: { content: review.content, components: review.components },
  };
}

/** Public rooms receive only the Agent, operation label and price. Input and detailed fields stay in Fungi. */
export function discordApprovalCard(
  record: ApprovalRecord,
  fingerprint: string,
) {
  const agent = publicText(record.requester.displayName, 100);
  // An App's write names the App and the action. Host-written copy (a
  // publication or build) may name a private Site or repository, and a record
  // that does not say who wrote it is treated the same, so both name only the
  // operation.
  const subject =
    record.description.subject?.origin === "app"
      ? record.description.subject
      : undefined;
  // The one detail a public card adds: what Approve would charge.
  const price = approvalPriceWords(record.description);
  return {
    content: [
      `${agent} ${wantsWords(record, subject, (text) => publicText(text, 160))}`,
      ...(price === undefined ? [] : [price]),
      "Only the owner can answer.",
    ].join("\n"),
    components: approvalButtons(record.recordId, fingerprint, "show-all"),
    withReply: false,
    mentionUserId: null,
    // Discord drops a repeated nonce, and a card that came back is a new card.
    nonce:
      record.revision === 1
        ? "a" + record.recordId.slice(0, 24)
        : `a${record.recordId.slice(0, 19)}r${String(record.revision)}`.slice(
            0,
            25,
          ),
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
    "Only the Team’s owner can answer this. Owners: link your Discord account in Fungi.",
  "already-answered": "This request has already been answered.",
  "stale-revision":
    "This card is out of date. Nothing ran. Open Fungi to see the current request.",
  expired: "This request expired. Nothing new was approved.",
  declined: "This request was denied.",
  fenced: "The request's permissions changed. Review it in Fungi.",
  "not-granted":
    "This operation is no longer allowed. Review its permissions in Fungi.",
  "read-only": "This operation is read-only and cannot be approved here.",
  "not-executed": "It didn't run. Open Fungi to see why.",
  unfinished: "It didn't finish. Open Fungi to see why.",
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
/** Refusals a second press on the same private message could still get past. */
const retryable: ReadonlySet<string> = new Set([
  "user-rate-limited",
  "guild-rate-limited",
  "rate-limit-unavailable",
  "outcome-unknown",
]);
/**
 * A decision replaces the message it was made on and takes its buttons away.
 * A request that changed replaces it with the current one, buttons and all, so
 * the owner's next press answers it. Everything else is answered privately and leaves the public card as it is:
 * anyone in the room can press its buttons, and a refusal is only for them.
 */
export function discordApprovalResponse(
  result: DiscordApprovalResult,
  from: "public-card" | "private-review",
) {
  if (result.kind === "review") {
    const response = ephemeralResponse(result.content);
    return {
      ...response,
      data: { ...response.data, components: result.components },
    };
  }
  if (result.kind === "refused" && "card" in result) {
    const next = from === "public-card" ? result.card : result.review;
    const response = updateMessageResponse(next.content);
    return {
      ...response,
      data: { ...response.data, components: next.components },
    };
  }
  if (result.kind === "refused") {
    const stands = "stands" in result ? result.stands : undefined;
    const said =
      stands === "withdrawn"
        ? "This request was withdrawn because the work that asked for it ended or restarted. Nothing ran."
        : stands !== undefined
          ? `Already ${stands}, from another tab or person. That decision stands.`
          : refusalText[result.reason];
    return from === "private-review" && !retryable.has(result.reason)
      ? updateMessageResponse(said)
      : ephemeralResponse(said);
  }
  const content =
    result.decision === "deny"
      ? "Denied. Nothing ran."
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
    from: Parameters<typeof discordApprovalResponse>[1];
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
      const response = discordApprovalResponse(result, options.from);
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
          : record.reason === "unfinished"
            ? "The operation did not finish. Open Fungi for details."
            : record.state === "denied"
              ? record.reason === "declined"
                ? "Denied by the owner. Nothing ran."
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
  phase:
    | Readonly<{ kind: "request"; fingerprint: string }>
    | Readonly<{ kind: "outcome" }>,
): Promise<void> {
  const { report: reportCatchFailure } = port;
  const operation =
    phase.kind === "request"
      ? "discord-approval.announce"
      : "discord-approval.outcome";
  try {
    if (phase.kind === "request" && !(await port.linked())) return;
    const message =
      phase.kind === "request"
        ? discordApprovalCard(record, phase.fingerprint)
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
  if (interaction.type !== 3) return null;
  // A card from before fingerprints does not say which request it showed.
  if (approvalCustomId.retired(interaction.data.custom_id))
    return ephemeralResponse(refusalText["stale-revision"]);
  const action = approvalCustomId.parse(interaction.data.custom_id);
  if (action === null) return null;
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
    from: isPrivateMessage(interaction)
      ? ("private-review" as const)
      : ("public-card" as const),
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
