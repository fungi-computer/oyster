import { RpcTarget } from "@fungi.computer/capnweb";
import {
  createSettingsClient,
  describeSettings,
  settingsAskSchema,
  settingsDescriptionSchema,
  settingsReplySchema,
  settingsRequestSchema,
  type AppSettingsHandle,
  type SettingsAnswer,
  type SettingsAsk,
  type SettingsReply,
  type SettingsRequest,
} from "@fungi.computer/agar/settings";
import type { WorkbenchDesktopSettings } from "@fungi.computer/nacre/workbench";
import {
  desktopActionNames,
  desktopReply,
} from "@fungi.computer/nacre/workbench-settings-actions";
import { settingsChangeMark } from "../settings-rail/changed.js";
import type { CapabilityJsonCaller } from "./capabilities.js";

/** The questions this page can put to the owner, in its own window. */
export type SettingsQuestions = Readonly<{
  /** Whether this page can ask it. */
  offers: (question: string) => boolean;
  /** Ask the owner; the answer says what they chose. */
  ask: (asked: SettingsAsk, signal: AbortSignal) => Promise<SettingsAnswer>;
}>;

/** What the page around an App window does for Settings itself. */
export type SettingsWindowHost = Readonly<{
  questions: SettingsQuestions;
  /** The owner's own desktop; it says so when none is open. */
  desktop: Pick<
    WorkbenchDesktopSettings,
    "readGill" | "addGill" | "removeGill"
  >;
  /** A setting changed; whatever shows it reads it again. */
  changed: () => void;
}>;

/** Settings for one App window; the host admits it again on every call. */
export class OysterSettingsHandle
  extends RpcTarget
  implements AppSettingsHandle
{
  readonly #call: CapabilityJsonCaller;
  readonly #signal: AbortSignal;
  readonly #host: SettingsWindowHost | undefined;
  constructor(
    call: CapabilityJsonCaller,
    signal: AbortSignal,
    host: SettingsWindowHost | undefined,
  ) {
    super();
    this.#call = call;
    this.#signal = signal;
    this.#host = host;
  }

  async perform(input: SettingsRequest): Promise<SettingsReply> {
    const request = settingsRequestSchema.parse(input);
    this.#signal.throwIfAborted();
    const host = this.#host;
    if (host !== undefined && desktopActionNames.has(request.action)) {
      // The Oyster says first whether this App may still use Settings.
      await this.#describe();
      return desktopReply(host.desktop, request, (cause) => {
        console.error("The desktop refused a settings change", cause);
      });
    }
    const answered = await this.#call("perform", request, {
      signal: this.#signal,
    });
    if (settingsChangeMark.parse(answered).changed) host?.changed();
    const reply = settingsReplySchema.parse(answered);
    if (!reply.ok || request.action !== describeSettings.name) return reply;
    // Only what this page can draw: an App's own page has no windows for these.
    const description = settingsDescriptionSchema.parse(reply.output);
    return {
      ok: true,
      output: {
        ...description,
        actions: [
          ...description.actions,
          ...(host === undefined ? [] : desktopActionNames),
        ],
        questions: description.questions.filter(
          (name) => host?.questions.offers(name) === true,
        ),
      },
    };
  }

  #describe() {
    return createSettingsClient(() => this).run(
      describeSettings,
      {},
      { signal: this.#signal },
    );
  }

  async ask(input: SettingsAsk): Promise<SettingsAnswer> {
    const asked = settingsAskSchema.parse(input);
    // Asked for what this window may do now, not when it opened.
    const { questions } = await this.#describe();
    const host = this.#host;
    if (host === undefined || !questions.includes(asked.question))
      return {
        outcome: "refused",
        reason: "Open Settings from your desktop to do this.",
      };
    const answer = await host.questions.ask(asked, this.#signal);
    if (answer.outcome !== "cancelled") host.changed();
    return answer;
  }
}
