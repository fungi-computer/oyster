import {
  Mycelium,
  type CapabilitySource,
  type ExecutionImages,
} from "@fungi.computer/mycelium";
import { selectComputer } from "@fungi.computer/knapsack";
import { z } from "zod";
import type { AgentComputerSnapshot } from "./agent-computer-source.js";
export const AGENT_IMAGE_VIEW_REJECTION_CODES = [
  "denied",
  "invalid",
  "unavailable",
] as const;
export type AgentImageViewRejectionCode =
  (typeof AGENT_IMAGE_VIEW_REJECTION_CODES)[number];
export type AgentImageViewResult =
  | Readonly<{
      kind: "viewed";
      path: string;
      bytes: number;
      data: string;
      mimeType: "image/jpeg" | "image/png" | "image/webp";
      shrunk?: string | undefined;
    }>
  | Readonly<{
      kind: "rejected";
      code: AgentImageViewRejectionCode;
      /** The cause in plain words, so the Agent can act on it. */
      reason?: string | undefined;
    }>;

/** A Computer in any form the Agent is shown it, and an absolute path. */
export type AgentImageViewInput = Readonly<{ computer: string; path: string }>;
/** The sandbox receives a reference; only the execution collector holds bytes. */
export type AgentImageToolResult =
  | Readonly<{
      kind: "viewed";
      imageRef: string;
      path: string;
      bytes: number;
      shrunk?: string;
    }>
  | Readonly<{
      kind: "rejected";
      code: AgentImageViewRejectionCode;
      reason?: string;
    }>
  /** No single attached Computer has that name; the reason lists them. */
  | Readonly<{ kind: "rejected"; code: "unknown_computer"; reason: string }>;

/** A name selects only a Computer already in this Agent's Team projection. */
const computerFileSchema = z.strictObject({
  computer: z.string().min(1).max(200),
  path: z.string().min(1).max(1_024),
});
const viewOutputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("viewed"),
    /** The execution's own image reference (`img_0`, ...). */
    imageRef: z.string().min(1).max(64),
    path: z.string().min(1).max(1_024),
    bytes: z.number().int().nonnegative(),
    /** Present when the image shows less detail than the file. */
    shrunk: z.string().min(1).max(300).exactOptional(),
  }),
  z.strictObject({
    kind: z.literal("rejected"),
    code: z.enum([...AGENT_IMAGE_VIEW_REJECTION_CODES, "unknown_computer"]),
    reason: z.string().min(1).exactOptional(),
  }),
]);

export type ViewAgentImage = (
  input: Readonly<{ computerId: string; path: string }>,
) => Promise<AgentImageViewResult>;

/** Viewing is independent of Prints; generation uses ordinary installed App tools. */
export function createAgentImageTools(options: {
  readonly attachments: AgentComputerSnapshot["projection"]["attachments"];
  readonly view: ViewAgentImage;
}) {
  return Object.freeze({
    async view(
      input: AgentImageViewInput,
      images: ExecutionImages | undefined,
    ): Promise<AgentImageToolResult> {
      const parsed = computerFileSchema.parse(input);
      // Outside `execute` no tool result would carry the image.
      if (images === undefined)
        return { kind: "rejected", code: "unavailable" };
      const selection = selectComputer(options.attachments, parsed.computer);
      if (selection.kind === "refused")
        return {
          kind: "rejected",
          code: "unknown_computer",
          reason: selection.reason,
        };
      const viewed = await options.view({
        computerId: selection.computer.computerId,
        path: parsed.path,
      });
      if (viewed.kind === "rejected") {
        const { reason, ...rejected } = viewed;
        return reason === undefined ? rejected : { ...rejected, reason };
      }
      const imageRef = images.push({
        data: viewed.data,
        mimeType: viewed.mimeType,
        path: viewed.path,
        bytes: viewed.bytes,
      });
      const shown = {
        kind: "viewed" as const,
        imageRef,
        path: viewed.path,
        bytes: viewed.bytes,
      };
      return viewed.shrunk === undefined
        ? shown
        : { ...shown, shrunk: viewed.shrunk };
    },
  });
}

type ImageTools = ReturnType<typeof createAgentImageTools>;

/** Tool descriptions stay within Forage's public description limit. */
export const AGENT_IMAGE_DESCRIPTIONS = {
  module:
    "Look at saved images on attached Computers. Generate images, videos and music through installed App tools such as Prints, discovered with forage.search/list/describe.",
  view: "Look at one image ({ computer, path }) on a Computer you are attached to. The image is fitted (at most 1024 px and 256 KB) and attached to this execute call's result for you to see; the call returns { imageRef, path, bytes, shrunk? }; shrunk names the original size when the image was made smaller. At most 8 images per execute call.",
} as const;

function imagesModule(tools: ImageTools) {
  return Mycelium.module({
    id: "agent-images",
    name: "images",
    description: AGENT_IMAGE_DESCRIPTIONS.module,
    operations: {
      view: Mycelium.operation({
        replay: "safe",
        description: AGENT_IMAGE_DESCRIPTIONS.view,
        input: computerFileSchema,
        output: viewOutputSchema,
        execute: (input, context) => tools.view(input, context.images),
      }),
    },
  });
}

const refusedTools: ImageTools = {
  view: () => Promise.resolve({ kind: "rejected", code: "denied" }),
};

/** Capture the same live Computer projection as Files, using host-owned reads. */
export function createAgentImageSource(options: {
  readonly read: () =>
    AgentComputerSnapshot | null | Promise<AgentComputerSnapshot | null>;
  readonly subscribe: (invalidate: () => void) => () => void;
  readonly view: (
    snapshot: AgentComputerSnapshot,
    input: Parameters<ViewAgentImage>[0],
  ) => Promise<AgentImageViewResult>;
}): CapabilitySource {
  return {
    id: "agent-images",
    acquire: async (context) => {
      context.signal.throwIfAborted();
      const release = options.subscribe(() => {
        context.invalidate();
      });
      try {
        const captured = await options.read();
        const tools =
          captured === null
            ? refusedTools
            : createAgentImageTools({
                attachments: captured.projection.attachments,
                view: (input) => options.view(captured, input),
              });
        return {
          snapshot: {
            version:
              captured === null
                ? "denied"
                : String(captured.projection.revision),
            modules: [imagesModule(tools)],
          },
          release: () => {
            release();
            return Promise.resolve();
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },
  };
}

/** A denied Session receives only the viewing operation's no-data surface. */
export function createAgentImageSurface(): CapabilitySource {
  const module = imagesModule(refusedTools);
  return {
    id: "agent-images-surface",
    acquire: () =>
      Promise.resolve({
        snapshot: { version: "surface", modules: [module] },
        release: () => Promise.resolve(),
      }),
  };
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
