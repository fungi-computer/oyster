/** The commit format only `pushTemplateSource` writes. It is fixed, so a retry
 * of the same tree is the same commit, and a host that lost its own records can
 * recognise a template it seeded from the repository alone. */

/** The author and committer of every seed commit, dated at the epoch. */
export const templateSeedIdentity = Object.freeze({
  name: "Botanical App Source",
  email: "app-source@botanical.invalid",
});

/** The whole message of the commit that seeds `appId` from `sourceRevision`. */
export function templateSeedMessage(
  appId: string,
  sourceRevision: string,
): string {
  return `Seed ${appId} from ${sourceRevision}`;
}

/** The provider commit fields the proof reads. */
export type TemplateSeedCommit = Readonly<{
  hash: string;
  message: string;
  author: Readonly<{ name: string; email: string }>;
  committer: Readonly<{ name: string; email: string }>;
  parents: readonly string[];
  authoredAt: number;
  committedAt: number;
}>;

const gitRevision = /^git:[0-9a-f]{40}$/u;

function isSeedCommit(appId: string, commit: TemplateSeedCommit): boolean {
  // Git ends a message with one newline; some readers drop it.
  const message = commit.message.replace(/\n$/u, "");
  const sourceRevision = message.slice(templateSeedMessage(appId, "").length);
  return (
    gitRevision.test(sourceRevision) &&
    message === templateSeedMessage(appId, sourceRevision) &&
    [commit.author, commit.committer].every(
      ({ name, email }) =>
        name === templateSeedIdentity.name &&
        email === templateSeedIdentity.email,
    ) &&
    commit.authoredAt === 0 &&
    commit.committedAt === 0
  );
}

/**
 * Whether `history` (newest first) is complete and wholly this App's seeds: one
 * line from the head down to a commit without parents, every commit in the
 * seed format. One foreign, missing or merged commit makes it false.
 */
export function isTemplateSeedHistory(
  appId: string,
  history: readonly TemplateSeedCommit[],
): boolean {
  return (
    history.length > 0 &&
    history.every((commit, at) => {
      const parent = history[at + 1];
      return (
        isSeedCommit(appId, commit) &&
        (parent === undefined
          ? commit.parents.length === 0
          : commit.parents.length === 1 && commit.parents[0] === parent.hash)
      );
    })
  );
}
