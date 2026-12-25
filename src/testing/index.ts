/**
 * Test kit for Oyster hosts and Apps: fixture installations, a capability
 * host, a digest-verifying release catalog and the frame binding wire.
 * The `cloudflare:workers` stand-in lives at `./testing/workers-runtime`.
 */
export { approvedInstallation } from "./installation.js";
export {
  capabilityFixture,
  type CapabilityFixtureOptions,
} from "./capabilities.js";
export { createFixtureCatalog, seedFixtureCatalog } from "./catalog.js";
export {
  createFrameBindingWire,
  type FrameBindingReply,
  type FrameBindingWire,
} from "../frame-binding-wire.js";
export {
  startNativeWorker,
  type NativeWorker,
  type NativeWorkerOptions,
} from "./native-worker.js";
export {
  assertReadFileContractHandle,
  readFileContractCases,
  readFileContractFetch,
  type ReadFileContractHarness,
  type ReadFileContractCase,
} from "./page-capability-contract.js";

export {
  assertComputerContractHandles,
  computerContractCases,
  computerContractReply,
  type ComputerContractHarness,
  type ComputerContractCase,
} from "./page-capability-contract.js";

export {
  assertApprovalContractHandle,
  approvalHostConformance,
  createApprovalHostState,
  runHostConformance,
  type ApprovalHostHarness,
  type ApprovalHostState,
  type HostConformanceCase,
} from "./approval-host-conformance.js";
export {
  createStorageHostState,
  createStorageHostTransport,
  storageHostConformance,
  storageHostResult,
  type StorageHostHarness,
  type StorageHostState,
} from "./storage-host-conformance.js";

export {
  appOpenHostConformance,
  type AppOpenHostHarness,
} from "./app-open-host-conformance.js";

export {
  appUpdateHostConformance,
  type AppUpdateHostHarness,
  type AppUpdateOutcome,
  type AppUpdateVersion,
} from "./app-update-host-conformance.js";
export {
  buildOnMergeHostConformance,
  type BuildOnMergeHostHarness,
  type BuildOnMergeOutcome,
} from "./build-on-merge-host-conformance.js";
export {
  agentPageFixture,
  assertAgentPageContract,
} from "./page-capability-contract.js";
export {
  appPageFixture,
  assertAppPageContract,
} from "./page-capability-contract.js";
