import * as z from "zod/mini";

/** Why a sign-out-everywhere request was refused with 403, as the server names it. */
export const signOutRefusalSchema = z.object({
  error: z.enum(["origin_mismatch", "owner_removed"]),
});

/**
 * The request did not come from the Oyster's own page. The one body every
 * route answers, and the plain sentence the page shows as its toast.
 */
export const originMismatchRefusal = {
  error: "origin_mismatch",
  message: "This request didn't come from your Oyster's page.",
} as const;

/** A request that needs the person's own click arrived without it. */
export const confirmationRefusal = {
  error: "confirmation_required",
  message:
    "This request didn't include your confirmation. Choose Open preview in your Oyster.",
} as const;

/** The signed-in member is no longer this Oyster's owner. */
export const ownerRemovedRefusal = { error: "owner_removed" } as const;
