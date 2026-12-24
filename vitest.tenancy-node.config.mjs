import { hangLimits } from "../../tooling/repository/scripts/test-limits.mjs";
import { defineConfig } from "vitest/config";
export default defineConfig({
  root: import.meta.dirname,
  test: {
    ...hangLimits,
    include: ["test/tenancy/*.test.ts"],
  },
});
