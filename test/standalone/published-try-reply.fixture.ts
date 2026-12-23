import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { contentText } from "@earendil-works/pi-ai/utils/text";
import { fauxModel } from "@fungi.computer/mule/testing";
import type { StandaloneModelSource } from "../../src/standalone/agents.js";
import { StandaloneAgent } from "../../src/standalone/worker.js";

export * from "../../src/standalone/worker.js";
export { default } from "../../src/standalone/worker.js";

/** Only the supplier is controlled; the Session, routes and Apps are real. */
export class PublishedTryReplyAgent extends StandaloneAgent {
  protected override modelSource(): StandaloneModelSource {
    const supplier = fauxModel([]);
    return {
      acquire: () =>
        Promise.resolve({
          retryable: () => false,
          model: supplier.model,
          stream: (model, context, options) => {
            const last = context.messages.findLast(
              ({ role }) => role === "user",
            );
            const content = last?.role === "user" ? last.content : "";
            const text = contentText(content);
            const prefix = "Reply with exactly: ";
            console.log("controlled-reply-model", {
              receivedProbe: text.includes("Oyster reply "),
              startsWithInstruction: text.startsWith(prefix),
            });
            supplier.setResponses([
              fauxAssistantMessage(
                text.startsWith(prefix)
                  ? text.slice(prefix.length)
                  : "Controlled Oyster reply.",
              ),
            ]);
            return supplier.stream(model, context, options);
          },
          release: () => Promise.resolve(),
        }),
    };
  }
}
