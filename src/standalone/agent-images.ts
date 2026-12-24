import type { StandaloneAgentComputerRpc } from "./computer.js";
import { fitAgentImageForView } from "./agent-image-fit.js";
import { computerByteReadReplySchema } from "@fungi.computer/computer-contract";
import { Base64 } from "effect/encoding";
import { Result } from "effect";
import { MediaSettingsError } from "@fungi.computer/darkroom";
import {
  createImagesViewFitter,
  type MediaImagePort,
} from "@fungi.computer/darkroom/cloudflare";
import {
  checkComputerGrant,
  FleetGrantRefused,
} from "@fungi.computer/computer/fleet";
import {
  createAgentImageSource,
  createAgentImageSurface,
  encodeBase64,
} from "../agent-image-source.js";
import type { AgentComputerSnapshot } from "../agent-computer-source.js";
import type { StandaloneAgentComputerAccess } from "./agent-computers.js";

/** Read with the directory's current grant; image bytes stay outside guest values. */
export function standaloneAgentImageSource(options: {
  images: MediaImagePort | undefined;
  read: () => Promise<AgentComputerSnapshot | null>;
  subscribe: (invalidate: () => void) => () => void;
  access: {
    admit: StandaloneAgentComputerAccess["admit"];
    computer: (computerId: string) => Pick<StandaloneAgentComputerRpc, "tool">;
  };
}) {
  if (options.images === undefined) return createAgentImageSurface();
  const fit = createImagesViewFitter(options.images);
  return createAgentImageSource({
    read: options.read,
    subscribe: options.subscribe,
    view: async (snapshot, input) => {
      const attachment = snapshot.projection.attachments.find(
        (candidate) => candidate.computerId === input.computerId,
      );
      if (attachment === undefined) return { kind: "rejected", code: "denied" };
      if (!input.path.startsWith("/") || input.path.includes("\0"))
        return { kind: "rejected", code: "invalid" };
      try {
        const grant = await options.access.admit({
          scopeId: snapshot.scopeId,
          agentId: snapshot.agentId,
          attachment,
          admission: () => attachment.admission,
        });
        if (
          checkComputerGrant(grant, {
            computerId: input.computerId,
            action: "files.readBytes",
            now: Date.now(),
          }).kind !== "admitted"
        )
          throw new FleetGrantRefused();
        const reply = computerByteReadReplySchema.parse(
          await options.access
            .computer(input.computerId)
            .tool(grant, "files.readBytes", { path: input.path }),
        );
        if (reply.truncated) return { kind: "rejected", code: "invalid" };
        const bytes = Result.getOrThrow(Base64.decode(reply.content));
        const fitted = await fitAgentImageForView(fit, bytes);
        if (
          fitted.format !== "jpeg" &&
          fitted.format !== "png" &&
          fitted.format !== "webp"
        )
          return { kind: "rejected", code: "invalid" };
        return {
          kind: "viewed",
          path: input.path,
          bytes: fitted.bytes.byteLength,
          data: encodeBase64(fitted.bytes),
          mimeType: `image/${fitted.format}`,
          shrunk: fitted.shrunk,
        };
      } catch (error) {
        console.warn("Agent image view refused", error);
        return {
          kind: "rejected",
          code:
            error instanceof FleetGrantRefused
              ? "denied"
              : error instanceof MediaSettingsError
                ? "invalid"
                : "unavailable",
        };
      }
    },
  });
}
