/** App source seed receipts, seed claims and the fork algorithm, owned
 * generically here; the Publisher supplies D1 adapters and the retained Git
 * admission transport. The operator's Node-only template push (it runs the
 * `git` executable) is deliberately not re-exported here, so Worker bundles
 * never import it: use `@fungi.computer/oyster/source/template-push`. */
export {
  hostedTemplateNaming,
  selfHostTemplateNaming,
  templateRepositoryForApp,
  type TemplateNaming,
} from "./template-repository.js";
export {
  seedReceiptInputSchema,
  sameReceipt,
  type PublisherTemplateSeedReceipt,
  type PublisherTemplateSeedReceipts,
} from "./seed-receipt.js";
export {
  readTeamAppBuildSource,
  privateTeamBuildSource,
  RepositoryAppInvalidError,
  TeamAppSourceError,
  type TeamAppBuildSource,
} from "./team-source.js";
export {
  readRepositoryApp,
  withinHostSizes,
  type RepositoryApp,
  type RepositoryCommitFiles,
} from "./repository-app.js";
export {
  parseTemplateSeedClaim,
  recordTemplateSeed,
  templateSeedClaimSchema,
  TemplateSeedUnavailableError,
  TEMPLATE_SEED_CLAIM_MAX_BYTES,
  type TemplateSeedClaim,
} from "./template-seed.js";
export {
  isTemplateSeedHistory,
  type TemplateSeedCommit,
} from "./template-seed-commit.js";
export {
  forkAppSource,
  forkableAppIds,
  AppSourceForkError,
  appSourceForkRefusals,
  type AppSourceForkRefusal,
  type AppSourceForkResult,
} from "./fork.js";

export {
  createAppSourceForkRequests,
  readAppSourceForkParent,
  appSourceForkSchemaStatements,
  type AppSourceForkRequest,
  type InstalledForkSource,
} from "./requests.js";
