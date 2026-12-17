import { fileURLToPath, URL } from "node:url";

export default {
  stories: ["packages/oyster/workbench/host-pages.stories.tsx"],
  defaultStory: "oyster--host-pages--login",
  storyOrder: [],
  viteConfig: fileURLToPath(new URL("./vite.config.mjs", import.meta.url)),
  outDir: ".botanical/oyster-host-pages",
  addons: { theme: { enabled: true }, msw: { enabled: false } },
};
