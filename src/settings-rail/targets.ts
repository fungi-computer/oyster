import {
  workbenchComputerDirectorySchema,
  workbenchDirectorySchema,
} from "@fungi.computer/nacre/workbench-directory";
import * as z from "zod";
import { oysterPath, type OysterCalls } from "./answer.js";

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

/** The repositories of every installed Bonsai, read as the owner. */
export async function repositoriesOf(oyster: OysterCalls): Promise<Named[]> {
  const found: Named[] = [];
  for (const app of (await directoryOf(oyster)).apps) {
    if (
      app.appId !== "app_bonsai" ||
      app.installationId === null ||
      app.availability !== "available"
    )
      continue;
    const { installationId } = app;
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
  }
  return found;
}
