import {
  type ImageViewFitter,
  type FittedReferenceImage,
  MediaSettingsError,
} from "@fungi.computer/darkroom";

const AGENT_IMAGE_VIEW_MAX_BYTES = 100 * 1024;
const AGENT_IMAGE_VIEW_DIMENSIONS = [512, 384, 256] as const;

/**
 * Fit one image for `images.view`, as the retained `read_image` did: at most
 * 512 px on the long edge, stepping down to a 256 px floor until the lossy
 * re-encode meets the 100 KB budget. The fitter honors each step's dimension
 * on Workers (the Images binding) and on celld (hub-edge `images.fit-view`).
 * An image still over budget at the floor is refused, never sent oversized.
 */
export async function fitAgentImageForView(
  fit: ImageViewFitter,
  bytes: Uint8Array,
): Promise<FittedReferenceImage> {
  for (const dimension of AGENT_IMAGE_VIEW_DIMENSIONS) {
    const fitted = await fit(bytes, dimension);
    if (fitted.bytes.byteLength <= AGENT_IMAGE_VIEW_MAX_BYTES) return fitted;
  }
  throw new MediaSettingsError("image is too large to view");
}
