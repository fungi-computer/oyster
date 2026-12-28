import {
  type ImageViewFitter,
  type FittedReferenceImage,
  MediaSettingsError,
} from "@fungi.computer/darkroom";
import {
  shrunkImageText,
  type ShrinkImage,
} from "@fungi.computer/knapsack/files-read";
import * as Option from "effect/Option";
import { imageSize } from "image-size";

const AGENT_IMAGE_VIEW_MAX_BYTES = 256 * 1024;
const AGENT_IMAGE_VIEW_DIMENSIONS = [1024, 768, 512, 384, 256] as const;
const readHeader = Option.liftThrowable(imageSize);

/** An image to look at and, when it shows less than the file, a line saying so. */
export type FittedAgentImage = FittedReferenceImage &
  Readonly<{ shrunk?: string | undefined }>;

/**
 * Fit one image for a model to look at: at most 1024 px on the long edge, where
 * small text in a screenshot stays readable, stepping down to a 256 px floor
 * until the lossy re-encode meets the byte budget. The fitter honors each
 * step's dimension on Workers (the Images binding) and on celld (hub-edge
 * `images.fit-view`). An image still over budget at the floor is refused, never
 * sent oversized.
 */
export async function fitAgentImageForView(
  fit: ImageViewFitter,
  bytes: Uint8Array,
): Promise<FittedAgentImage> {
  for (const dimension of AGENT_IMAGE_VIEW_DIMENSIONS) {
    const fitted = await fit(bytes, dimension);
    if (fitted.bytes.byteLength > AGENT_IMAGE_VIEW_MAX_BYTES) continue;
    const shrunk = Option.match(readHeader(bytes), {
      onNone: () => undefined,
      onSome: (header) => shrunkImageText(fitted, header),
    });
    return { ...fitted, shrunk };
  }
  throw new MediaSettingsError("too_large", "image is too large to view");
}

/** Shrink a large image that a hosted Files read returns, the same way. */
export function agentImageShrinker(
  fit: ImageViewFitter,
): (
  bytes: Uint8Array,
) => Promise<NonNullable<Awaited<ReturnType<ShrinkImage>>>> {
  return async (bytes) => {
    const fitted = await fitAgentImageForView(fit, bytes);
    return {
      bytes: fitted.bytes,
      mimeType: `image/${fitted.format}`,
      shrunk: fitted.shrunk,
    };
  };
}
