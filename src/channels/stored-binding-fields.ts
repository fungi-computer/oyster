import { z } from "zod";
import { channelRetentionDaysSchema } from "./retention-days.js";
import { storedOutsideAccessSchema } from "./outside-access.js";

/** Stored owner choices shared by website and Discord application bindings. */
export const storedBindingFields = {
  lifecycle: z.enum(["active", "suspended"]),
  /** Increments on every owner edit of this binding. */
  authorityVersion: z.number().int().positive(),
  /** Owner persona text, placed after the fixed channel preamble. */
  persona: z.string().max(4_000),
  /** Days its conversations are kept; absent keeps them. */
  retentionDays: channelRetentionDaysSchema.optional(),
  /** Absent: stored before the owner could choose. */
  outsideAccess: storedOutsideAccessSchema.optional(),
};
