import { z } from "zod";

/**
 * What people outside the Team can get a channel's Agent to do, narrowest
 * first. Binding readers accept the field so that a later release may store it
 * and still be rolled back to this one; nothing here writes or applies it.
 */
export const outsideAccessSchema = z.enum([
  "chat",
  "read-notes",
  "write-notes",
  "everything",
]);
