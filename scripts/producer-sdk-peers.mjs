// Identity peers reached by the packed producer's /build and /pack imports.
// Other SDK peers serve different consumers and must not enter this install.
export const producerSdkPeers = Object.freeze([
  "@fungi.computer/puffball",
  "@fungi.computer/cairn",
  "effect",
  "zod",
]);

/**
 * @param {import("esbuild").Metafile} metafile
 * @param {readonly string[]} sdkPeerNames
 */
export function assertProducerSdkPeers(metafile, sdkPeerNames) {
  // Inputs can mention peers that tree shaking removes. Only emitted imports
  // determine which peers the installed producer must supply at runtime.
  const imports = Object.values(metafile.outputs)
    .flatMap((output) => output.imports)
    .filter((entry) => entry.external);
  const actual = sdkPeerNames.filter((name) =>
    imports.some(
      (entry) => entry.path === name || entry.path.startsWith(`${name}/`),
    ),
  );
  const missing = actual.filter((name) => !producerSdkPeers.includes(name));
  const stale = producerSdkPeers.filter((name) => !actual.includes(name));
  const causes = [];
  if (missing.length)
    causes.push(
      `missing from the producer install list: ${missing.sort().join(", ")}`,
    );
  if (stale.length)
    causes.push(`no longer imported as SDK peers: ${stale.sort().join(", ")}`);
  if (causes.length)
    throw new Error(
      `Tourtois producer SDK peer drift: ${causes.join("; ")}. Update packages/oyster/scripts/producer-sdk-peers.mjs to match the desktop-producer bundle.`,
    );
}
