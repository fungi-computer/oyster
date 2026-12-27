import {
  workbenchComputerDirectorySchema,
  workbenchDirectorySchema,
} from "@fungi.computer/nacre/workbench-directory";
import * as z from "zod";
import { oysterPath, OysterRouteRefusal, type OysterCalls } from "./answer.js";

/** Something a key or a secret can be limited to. */
export type Named = Readonly<{ id: string; name: string }>;

const directoryOf = (oyster: OysterCalls) =>
  oyster.request(
    oysterPath`/api/workbench/directory`,
    workbenchDirectorySchema,
  );

/** The owner's Computers, or the one Computer a host without a fleet serves. */
export async function computersOf(oyster: OysterCalls): Promise<Named[]> {
  const { computer, computerContext } = await directoryOf(oyster);
  if (computerContext !== "owner-fleet")
    return computer === undefined
      ? []
      : [{ id: computer.computerId, name: computer.name }];
  const found: Named[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: z.output<typeof workbenchComputerDirectorySchema> =
      await oyster.request(
        oysterPath`/api/workbench/computers`,
        workbenchComputerDirectorySchema,
        { query: { limit: "100", offset: String(offset) } },
      );
    found.push(
      ...page.computers.map(({ computerId, name }) => ({
        id: computerId,
        name,
      })),
    );
    offset = page.nextOffset;
  }
  return found;
}

/** The installed Apps a key can be limited to. */
export async function appsOf(oyster: OysterCalls): Promise<Named[]> {
  return (await directoryOf(oyster)).apps.flatMap(
    ({ installationId, displayName, appId }) =>
      installationId === null
        ? []
        : [{ id: installationId, name: displayName ?? appId }],
  );
}

const repositories = z.object({
  repos: z.array(z.object({ name: z.string().min(1) })),
});

/**
 * The repositories of every App that enforces a key's scope itself, read as
 * the owner through its `repos.list`. An App that can't answer is reported by
 * name; the others are still offered.
 */
export async function repositoriesOf(oyster: OysterCalls) {
  const found: Named[] = [];
  const failed: Readonly<{ app: string; reason: string }>[] = [];
  for (const app of (await directoryOf(oyster)).apps) {
    if (
      app.repositoryScopedKeys !== true ||
      app.installationId === null ||
      app.availability !== "available"
    )
      continue;
    const { installationId } = app;
    try {
      const { repos } = await oyster.request(
        oysterPath`/apps/${installationId}/methods/repos.list`,
        repositories,
        { method: "POST", body: {} },
      );
      found.push(
        ...repos.map(({ name }) => ({
          id: `${installationId}/${name}`,
          name: `${installationId} / ${name}`,
        })),
      );
    } catch (cause) {
      const refusal = cause instanceof OysterRouteRefusal ? cause : null;
      // An App may scope keys and have no repository list to offer.
      if (refusal?.code === "not_declared") continue;
      console.error(
        "App repositories could not be listed",
        installationId,
        cause,
      );
      failed.push({
        app: app.displayName ?? app.appId,
        reason: refusal?.message ?? "Its repository list couldn't be read.",
      });
    }
  }
  return { repositories: found, failed };
}
