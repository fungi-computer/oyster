import { hangLimits } from "../../tooling/repository/scripts/test-limits.mjs";
import { defineConfig } from "vitest/config";
import { URL } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL(
        "./dist/testing/workers-runtime.js",
        import.meta.url,
      ).pathname,
    },
  },
  test: {
    ...hangLimits,
    include: [
      "test/page/*.test.ts",
      "test/storage-claim.test.mjs",
      "test/apps-*.test.ts",
      "test/git-journal.test.ts",
      "test/git-webhook-signing.test.ts",
      "test/webhook-delivery.test.ts",
      "test/event-recipients.test.ts",
      "test/build-jobs.test.ts",
      "test/template-repository.test.ts",
      "test/app-sources.test.ts",
      "test/template-push.test.ts",
      "test/template-seed-commit.test.ts",
      "test/turnstile.test.ts",
      "test/app-builds.test.ts",
      "test/instance-input-limit.test.ts",
      "test/release-cache.test.ts",
      "test/edge-verified-cache.test.ts",
      "test/invocation-timing.test.ts",
      "test/file-revision.test.ts",
      "test/app-build-manifest.test.ts",
      "test/install-release-cli.test.ts",
      "test/artifact-writer.test.ts",
      "test/workspace-build-script.test.ts",
      "test/build/candidate-builder.test.ts",
      "test/build/candidate-diagnostic.test.ts",
      "test/build/build-memory.test.ts",
      "test/build/build-scratch.test.ts",
      "test/build/shared-workspace.test.ts",
      "test/build/shell-chunks.test.ts",
      "test/build/job-log-scan.test.ts",
      "test/build/recipe-npm.test.ts",
      "test/node-runtime.test.ts",
    ],
  },
});
