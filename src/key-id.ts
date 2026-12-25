import { sha256 } from "./release.js";

const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/u;

/**
 * The id behind a key's name. People type any name; the id is what Bonsai,
 * approvals and revocation use, so it stays lowercase letters, digits and
 * hyphens, and never looks like an Agent id (`agent_…`). A name that already
 * has that shape is its own id. The same name always gives the same id, so a
 * used name is refused.
 */
export async function keyIdFor(name: string): Promise<string> {
  if (idPattern.test(name)) return name;
  const plain = name.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();
  const words = plain.replaceAll(/[^a-z0-9]+/gu, "-").replaceAll(/^-|-$/gu, "");
  // Letters of another script, symbols alone or a long name would lose what
  // tells two names apart.
  if (idPattern.test(words) && !/[^\P{L}a-z]|[^\P{N}0-9]/u.test(plain))
    return words;
  const digest = await sha256(new TextEncoder().encode(name.normalize("NFC")));
  const mark = digest.replace("sha256:", "").slice(0, 12);
  const start = words.slice(0, 27).replace(/-$/u, "");
  return `${start === "" ? "key" : start}-${mark}`;
}
