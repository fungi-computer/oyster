import {
  defineAppBackend,
  defineAppMethod,
} from "@fungi.computer/agar/backend-definition";
import { z } from "zod";

/** The actual failing caller: the App's own method code throws. */
export const appBackend = defineAppBackend({
  methods: {
    provoke: defineAppMethod({
      description: "Run App code that throws",
      effect: "read",
      requires: [],
      input: z.strictObject({}),
      output: z.json(),
      handler: () => {
        throw new Error("probe-private-crash-detail");
      },
    }),
  },
});
