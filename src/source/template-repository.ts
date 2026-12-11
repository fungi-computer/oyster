import { parseAppId } from "@fungi.computer/puffball";
import { appIdSchema } from "@fungi.computer/puffball/effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** How a host names the repository that holds a first-party App's template.
 * The name is part of stored data (registrations, seed receipts), so a host
 * keeps one scheme for good: the scheme is passed to the source code, never
 * a global. */
export type TemplateNaming = Readonly<{
  /** The private editable source repository of a validated App identity. */
  repositoryForApp(appId: string): string;
  /** The App whose template `repository` is, or null when it names none. */
  appForRepository(repository: string): string | null;
}>;

function templateNaming(prefix: string): TemplateNaming {
  const repositoryForApp = (appId: string): string => {
    const parsed = parseAppId(appId);
    return `${prefix}${parsed.slice("app_".length)}`;
  };
  return Object.freeze({
    repositoryForApp,
    appForRepository(repository) {
      if (!repository.startsWith(prefix)) return null;
      const appId = Schema.decodeUnknownOption(appIdSchema)(
        `app_${repository.slice(prefix.length)}`,
      );
      return Option.isSome(appId) &&
        repositoryForApp(appId.value) === repository
        ? appId.value
        : null;
    },
  });
}

/** The self-host (npm Oyster) scheme: `template-<app>`. Stored stores hold
 * these names, so it never changes. */
export const selfHostTemplateNaming = templateNaming("template-");

/** The hosted Publisher's scheme: `template-v2-<app>`. Staging's hosted
 * `template-inkcap` answers ALREADY_EXISTS to create and NOT_FOUND to get, so
 * the hosted Artifacts namespace starts again under a new prefix. */
export const hostedTemplateNaming = templateNaming("template-v2-");

/** Derive the private editable source repository from its validated App identity
 * under the self-host scheme. */
export function templateRepositoryForApp(appId: string): string {
  return selfHostTemplateNaming.repositoryForApp(appId);
}

/** The App whose self-host template `repository` is, or null when it names none. */
export function appForTemplateRepository(repository: string): string | null {
  return selfHostTemplateNaming.appForRepository(repository);
}
