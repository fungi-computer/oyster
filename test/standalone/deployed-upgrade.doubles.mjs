// The only things deployed-upgrade.native.mjs replaces in a shipped Oyster:
// the outside services. Both versions run with the same doubles.
//
// - AI: a scripted text model, and an image model that draws one fixed image,
//   or nothing when the deploy sets PROOF_MODEL to "offline", so a saved
//   result cannot be drawn again.
// - Discord: the proof's own server answers for discord.com.
// - Artifacts: the REST API and its Git remotes are served by the proof's own
//   Git provider, which Oyster reaches through its ordinary fetch.
// - Time: a schedule keeps its five-minute cron, and the clock skips each wait.
import { env, WorkerEntrypoint } from "cloudflare:workers";

const { Request, Response, URL } = globalThis;

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const hosted = {
  "api.cloudflare.com": "GIT_ORIGIN",
  "workflow-proof.artifacts.cloudflare.net": "GIT_ORIGIN",
  "discord.com": "DISCORD_ORIGIN",
};
const real = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const double = hosted[url.hostname];
  return double === undefined
    ? real(request)
    : real(
        new Request(new URL(url.pathname + url.search, env[double]), request),
      );
};

/** What the scripted model says to everything since it last spoke. */
function answer(messages) {
  if (messages.at(-1)?.role === "tool") return { content: "Done." };
  const spoke = messages.findLastIndex(({ role }) => role === "assistant");
  const heard = JSON.stringify(messages.slice(spoke + 1));
  if (heard.includes("Schedule the watering"))
    return {
      tool_calls: [
        {
          index: 0,
          id: "call_watering",
          type: "function",
          function: {
            name: "execute",
            arguments: JSON.stringify({
              code: 'return await schedule.create({ prompt: "Water the fern", when: { kind: "cron", expression: "* * * * *" } });',
            }),
          },
        },
      ],
    };
  if (heard.includes("Water the fern")) return { content: "Watered the fern." };
  const [mushroom] = /mushroom-\d/u.exec(heard) ?? [];
  return { content: mushroom ? `Noted ${mushroom}.` : "Noted." };
}

export class ProofAi extends WorkerEntrypoint {
  /** An Agent's turn asks for its text model over HTTP, as a chat stream. */
  async fetch(request) {
    const { model, messages } = await request.json();
    const delta = { role: "assistant", ...answer(messages) };
    const chunk = (choice, rest) =>
      `data: ${JSON.stringify({
        id: "proof",
        object: "chat.completion.chunk",
        created: 0,
        model,
        choices: [{ index: 0, ...choice }],
        ...rest,
      })}\n\n`;
    const finish = delta.tool_calls ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    return new Response(
      chunk({ delta, finish_reason: null }) +
        chunk({ delta: {}, finish_reason: finish }, { usage }) +
        "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  }
  run(model) {
    if (this.env.PROOF_MODEL === "offline" || !model.includes("flux"))
      throw new Error(`The proof has no model for ${model}`);
    return { image: png };
  }
}

export const skippingClock = (Native) =>
  class extends Native {
    offset() {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS proof_schedule_clock (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), offset_ms INTEGER NOT NULL) STRICT",
      );
      const [row] = this.ctx.storage.sql
        .exec("SELECT offset_ms FROM proof_schedule_clock")
        .toArray();
      return row?.offset_ms ?? 0;
    }
    scheduleClock = {
      now: () => Date.now() + this.offset(),
      alarmAt: (due) => {
        const skip = due - (Date.now() + 1000);
        if (skip > this.offset())
          this.ctx.storage.sql.exec(
            "INSERT INTO proof_schedule_clock(singleton,offset_ms) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET offset_ms=excluded.offset_ms",
            skip,
          );
        return due - this.offset();
      },
    };
  };
