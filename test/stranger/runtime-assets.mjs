import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
const { positionals } = parseArgs({ allowPositionals: true, strict: true });
assert.equal(positionals.length, 1, "Pass the installed Oyster package root.");
const packageRoot = resolve(positionals[0]);
const published = JSON.parse(
  await readFile(join(packageRoot, "package.json"), "utf8"),
);
assert.equal(
  published.bin["fungi-local-computer"],
  "./dist/local-computer/dist/computer-cli.js",
  "The packed Computer must remain a callable Oyster command.",
);
// The trial disables runtime bundling: both prebuilt files must survive the
// same public-package staging/bundling path as the CLI and Computer assets.
await access(join(packageRoot, "dist/standalone/prebuilt/worker.js"));
await access(join(packageRoot, "dist/standalone/prebuilt/worker.js.map"));
const computer = JSON.parse(
  await readFile(join(packageRoot, "dist/local-computer/package.json"), "utf8"),
);
assert.deepEqual(
  published.optionalDependencies,
  computer.optionalDependencies,
  "The final Computer and Oyster must pin the same native release.",
);
assert.equal(Object.keys(published.optionalDependencies).length, 4);
// Exercise the unchanged variable-import loaders without login/model calls.
// Their sibling targets share the SDK graph's stream constructors and state.
const pi = (resource) =>
  import(pathToFileURL(join(packageRoot, "dist/pi-ai", resource)).href);
const bedrockLoader = await pi("api/bedrock-converse-stream.lazy.js");
let reachedPayload = false;
const sentinel = "packed-resource-probe";
const bedrockResult = await bedrockLoader
  .bedrockConverseStreamApi()
  .stream(
    {
      id: "proof",
      name: "Proof",
      api: "bedrock-converse-stream",
      provider: "amazon-bedrock",
      baseUrl: "https://example.invalid",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16,
    },
    { messages: [] },
    {
      apiKey: "proof",
      region: "us-east-1",
      onPayload() {
        reachedPayload = true;
        throw new Error(sentinel);
      },
    },
  )
  .result();
assert.equal(
  reachedPayload,
  true,
  "The original Bedrock variable import must reach its implementation.",
);
assert.match(bedrockResult.errorMessage, /packed-resource-probe/u);
assert.ok((await pi("api/bedrock-converse-stream.js")).stream);
const oauth = await pi("auth/oauth/load.js");
for (const [load, resource, factory] of [
  [oauth.loadAnthropicOAuth, "anthropic", "anthropicOAuth"],
  [oauth.loadOpenAICodexOAuth, "openai-codex", "openaiCodexOAuth"],
  [oauth.loadOpenAIChatGPTOAuth, "openai-chatgpt", "openaiChatGPTOAuth"],
  [oauth.loadGitHubCopilotOAuth, "github-copilot", "githubCopilotOAuth"],
  [oauth.loadOpenRouterOAuth, "openrouter", "openRouterOAuth"],
  [oauth.loadKimiCodingOAuth, "kimi-coding", "kimiCodingOAuth"],
  [oauth.loadMetaOAuth, "meta", "metaOAuth"],
  [oauth.loadXaiOAuth, "xai", "xaiOAuth"],
]) {
  const target = await pi(`auth/oauth/${resource}.js`);
  assert.equal(await load(), target[factory]);
}
const radius = await oauth.loadRadiusOAuth({
  name: "proof",
  gateway: "https://example.invalid",
});
assert.equal(radius.name, "proof");
assert.ok(radius.login);
assert.ok(radius.refresh);
assert.ok((await pi("auth/oauth/radius.js")).createRadiusOAuth);
