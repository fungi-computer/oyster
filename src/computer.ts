import {
  computerList,
  computerReadFile,
  computerWriteFile,
  computerPorts,
  computerInstrumentRead,
  computerInstrumentControl,
  computerFleetCreate,
  computerProcesses,
  computerTerminal,
} from "@fungi.computer/agar/computer";
import type { CapabilityDescriptor } from "@fungi.computer/nacre/app-permissions";

export {
  ComputerTerminalHost,
  type ComputerTerminalAccess,
  type ComputerTerminalConnect,
  type ComputerTerminalHostOptions,
  type ComputerTerminalSelection,
} from "./computer-terminal.js";

/**
 * The instrument controls that change what a Computer may reach. An App needs
 * its own `computer.manage` permission for these; "Run commands" covers the rest.
 */
const manageMethods = {
  setInternetAccess: {
    kind: "json",
    method: "PUT",
    path: "instrument/internet-access",
  },
  detachLocal: {
    kind: "json",
    method: "POST",
    path: "instrument/detach-local",
  },
} as const satisfies CapabilityDescriptor["methods"];

/** Whether this method of the Computer controls needs `computer.manage`. */
export const isComputerManageMethod = (
  method: string,
): method is keyof typeof manageMethods => Object.hasOwn(manageMethods, method);

/** What a host answers when the App lacks `computer.manage`; Agar words it. */
export const computerManageRefusal = (): Response =>
  Response.json(
    { error: "manage_not_allowed" },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );

/** Computer routes supplied by the host; execution stays in the Computer runtime. */
export const computerSlots = {
  list: {
    id: computerList.id,
    version: computerList.version,
    base: "/files/",
    methods: {
      list: { kind: "json", method: "GET", path: "list" },
      changes: { kind: "transport", method: "GET", path: "changes" },
    },
  },
  readFile: {
    id: computerReadFile.id,
    version: computerReadFile.version,
    base: "/files/",
    methods: { open: { kind: "read", method: "GET", path: "content" } },
  },
  writeFile: {
    id: computerWriteFile.id,
    version: computerWriteFile.version,
    base: "/files/",
    methods: {
      open: { kind: "write", method: "PUT", path: "content" },
      mkdir: { kind: "json", method: "POST", path: "mkdir" },
      replace: { kind: "json", method: "POST", path: "replace" },
    },
  },
  instrumentRead: {
    id: computerInstrumentRead.id,
    version: computerInstrumentRead.version,
    base: "/computer/",
    methods: {
      read: { kind: "json", method: "GET", path: "instrument" },
      usage: { kind: "json", method: "GET", path: "instrument/usage" },
    },
  },
  instrumentControl: {
    id: computerInstrumentControl.id,
    version: computerInstrumentControl.version,
    base: "/computer/",
    methods: {
      start: { kind: "json", method: "POST", path: "instrument/start" },
      stop: { kind: "json", method: "POST", path: "instrument/stop" },
      ...manageMethods,
    },
  },
  fleetCreate: {
    id: computerFleetCreate.id,
    version: computerFleetCreate.version,
    base: "/computer/",
    methods: {
      offers: { kind: "json", method: "GET", path: "fleet/offers" },
      create: { kind: "json", method: "POST", path: "fleet/create" },
    },
  },
  ports: {
    id: computerPorts.id,
    version: computerPorts.version,
    base: "/computer/",
    methods: {
      list: { kind: "json", method: "GET", path: "ports" },
      expose: { kind: "json", method: "POST", path: "ports/expose" },
      unexpose: { kind: "json", method: "POST", path: "ports/unexpose" },
    },
  },
  processes: {
    id: computerProcesses.id,
    version: computerProcesses.version,
    base: "/computer/",
    methods: {
      start: { kind: "json", method: "POST", path: "processes/start" },
      list: { kind: "json", method: "GET", path: "processes" },
      kill: { kind: "json", method: "POST", path: "processes/kill" },
      logs: { kind: "json", method: "GET", path: "processes/logs" },
    },
  },
  terminal: {
    id: computerTerminal.id,
    version: computerTerminal.version,
    base: "/computer/",
    methods: {
      open: { kind: "transport", method: "GET", path: "terminal" },
    },
  },
} as const satisfies Readonly<Record<string, CapabilityDescriptor>>;

export {
  ComputerListHandle,
  ComputerWriteFileHandle,
  ComputerFileWrite,
  ComputerPortsHandle,
  ComputerProcessesHandle,
  ComputerInstrumentHandle,
  ComputerFleetHandle,
  type ComputerRequest,
  type HandleOf,
} from "./computer-handles.js";
export {
  appComputerPolicy,
  boundAppComputerBytes,
  maximumUploadBytes,
} from "./computer-transfer.js";
