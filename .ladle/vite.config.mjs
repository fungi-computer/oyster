import { fileURLToPath, URL } from "node:url";

export default {
  publicDir: fileURLToPath(
    new URL("../.botanical/host-page-workbench/public/", import.meta.url),
  ),
  resolve: { dedupe: ["react", "react-dom"] },
};
