import type { SigilName } from "@fungi.computer/sigils";
import type { OysterCalls } from "./answer.js";
import { appsOf, computersOf, repositoriesOf, type Named } from "./targets.js";

/** One thing an Oyster key may do, in this Oyster's words. */
export type OysterKeyPermission = Readonly<{
  capability: string;
  label: string;
  icon: SigilName;
  hint: string;
  targets: readonly Named[];
}>;

/** Everything a key can do here, with what it can be limited to right now. */
export async function keyPermissions(
  oyster: OysterCalls,
): Promise<readonly OysterKeyPermission[]> {
  const [apps, repositories, computers] = await Promise.all([
    appsOf(oyster),
    repositoriesOf(oyster),
    computersOf(oyster),
  ]);
  return [
    {
      capability: "apps.read",
      label: "Read Apps",
      icon: "read",
      hint: "See Apps and their data",
      targets: apps,
    },
    {
      capability: "apps.use",
      label: "Use Apps and run Workflows",
      icon: "allApps",
      hint: "Act through Apps",
      targets: apps,
    },
    {
      capability: "repos.use",
      label: "Limit repositories",
      icon: "read",
      hint: "Only the repositories you choose, and this key's own copies of them. It also needs access to Bonsai.",
      targets: repositories,
    },
    {
      capability: "computer.use",
      label: "Use Computers",
      icon: "computer",
      hint: "Work with files and run commands. With all Computers allowed, it works on the one you have selected.",
      targets: computers,
    },
  ];
}
