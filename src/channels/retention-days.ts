import { z } from "zod";

/** The days an owner may choose to keep a channel's conversations. */
export const channelRetentionDaysSchema = z.union([
  z.literal(7),
  z.literal(30),
  z.literal(90),
]);
/** One retention period, in days. */
export type ChannelRetentionDays = z.infer<typeof channelRetentionDaysSchema>;
