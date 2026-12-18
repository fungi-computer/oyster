#!/usr/bin/env node
import { createRequire } from "node:module";
import {
  requireSupportedNode,
  UnsupportedNodeRuntime,
  supportedNodeRange,
} from "../build/node-runtime.js";

// Older Node releases cannot load Lantern or parse JSON import attributes.
try {
  requireSupportedNode(
    process.versions.node,
    supportedNodeRange(createRequire(import.meta.url)("../../package.json")),
  );
} catch (cause) {
  if (!(cause instanceof UnsupportedNodeRuntime)) throw cause;
  process.stderr.write(
    `${cause.message} Install a current Node from https://nodejs.org and try again.\n`,
  );
  process.exitCode = 1;
}
if (!process.exitCode) {
  const { runInstallAppsCli } = await import("./install-apps-cli.js");
  await runInstallAppsCli();
}
