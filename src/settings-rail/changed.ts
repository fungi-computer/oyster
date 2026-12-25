import * as z from "zod";

/**
 * Beside the App's reply: whether the action could change something, so the
 * page around the App reads its own lists again. The App never sees it.
 */
export const settingsChangeMark = z.object({
  changed: z.boolean().default(false),
});
