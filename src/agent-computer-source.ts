import {
  Knapsack,
  type ComputerConnectionOptions,
  type FilesPort,
  type KnapsackComputer,
} from "@fungi.computer/knapsack";
import {} from "@fungi.computer/computer-contract";
import type { CapabilitySource } from "@fungi.computer/mycelium";
import { advertisedComputerCapabilities } from "./standalone/computer-capabilities.js";
import type {
  AgentComputerAdmission,
  AgentComputerProjection,
} from "./agent-computers.js";

/**
 * How a member's own file reaches an Agent. The chat composer takes pictures
 * only, so every host tells the Agent the route that does work.
 */
export const memberFileGuidance = [
  "The chat's attach button takes pictures only (PNG, JPEG, GIF, WebP). Never ask someone to attach or send any other file, such as a PDF, in the chat.",
  "For a short document, ask them to paste the text or attach screenshots of the pages. Otherwise offer to open Inkcap for them (ui.open_app with role files).",
  "There they pick your Computer, tap or click a folder, then its ⋯ button, and choose Upload…; on a phone the file list is behind the Files button at the top left, and on a computer they can also drag the file onto the file list.",
  "Then ask for the file's name and find it on your Computer before saying you have it. You cannot read a PDF directly; once it is on your Computer, extract its text with a command.",
].join(" ");

/** The host's captured authority namespace, Agent and attachment projection. */
export type AgentComputerSnapshot = Readonly<{
  scopeId: string;
  agentId: string;
  projection: AgentComputerProjection;
}>;

/** Host adapters supply transport, not a second attachment owner. */
export type AgentComputerPorts = Readonly<{
  files: FilesPort;
  computer: KnapsackComputer;
}>;

export type AgentComputerConnection = Readonly<{
  scopeId: string;
  agentId: string;
  attachment: AgentComputerProjection["attachments"][number];
  /** Re-read on every operation; captured handles cannot follow a reattachment. */
  admission: () => AgentComputerAdmission | null;
}>;

/** A host-owned projection reader and the transport for its captured attachments. */
export type AgentComputerSourceOptions = Readonly<{
  read: () => AgentComputerSnapshot | null;
  subscribe: (invalidate: () => void) => () => void;
  connect: (connection: AgentComputerConnection) => AgentComputerPorts;
  onUnavailable?: (detail: { computerId: string; reason: unknown }) => void;
}>;

/** Capture each named Computer and its Files port under the same authority. */
export function readAgentComputerConnections(
  options: Pick<AgentComputerSourceOptions, "read" | "connect">,
): readonly (ComputerConnectionOptions & {
  attachmentId: string;
  files: { port: FilesPort };
})[] {
  return capturedConnections(options, options.read());
}

/** Capture one attachment for a host-only file operation under the same live admission as its tools. */
export function captureAgentComputerConnection(
  options: Pick<AgentComputerSourceOptions, "read">,
  attachmentId: string,
): AgentComputerConnection | null {
  const captured = options.read();
  const attachment = captured?.projection.attachments.find(
    (entry) => entry.attachmentId === attachmentId,
  );
  return captured === null || attachment === undefined
    ? null
    : capturedConnection(options, captured, attachment);
}

function capturedConnection(
  options: Pick<AgentComputerSourceOptions, "read">,
  captured: AgentComputerSnapshot,
  attachment: AgentComputerSnapshot["projection"]["attachments"][number],
): AgentComputerConnection {
  return {
    scopeId: captured.scopeId,
    agentId: captured.agentId,
    attachment,
    admission: () => {
      const current = options.read();
      if (
        current?.scopeId !== captured.scopeId ||
        current.agentId !== captured.agentId
      )
        return null;
      return (
        current.projection.attachments.find(
          (candidate) =>
            candidate.attachmentId === attachment.attachmentId &&
            candidate.computerId === attachment.computerId &&
            candidate.version === attachment.version,
        )?.admission ?? null
      );
    },
  };
}

function capturedConnections(
  options: Pick<AgentComputerSourceOptions, "read" | "connect">,
  captured: AgentComputerSnapshot | null,
) {
  if (captured === null) return [];
  return captured.projection.attachments.map((attachment) => {
    const ports = options.connect(
      capturedConnection(options, captured, attachment),
    );
    return {
      id: `computer:${attachment.attachmentId}`,
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      namespace: ["computers"],
      files: {
        port: ports.files,
        pathInstructions:
          'Start with files.list({path: "."}) to discover the working folder. Use relative file paths from that listing, such as "AGENTS.md"; a leading slash names the filesystem root, not the working folder. For AGENTS.md, the listing is the existence check: read it only when listed; otherwise continue without a read.',
      },
      computer: ports.computer,
    };
  });
}

/** Discover the captured connections; current admission remains a per-call host check. */
export function createAgentComputerSource(
  options: AgentComputerSourceOptions,
): CapabilitySource {
  return Knapsack.computers({
    id: "agent-computers",
    subscribe: options.subscribe,
    onUnavailable: (detail) => {
      console.warn("Agent Computer unavailable", detail);
      options.onUnavailable?.(detail);
    },
    read: () => {
      const captured = options.read();
      return {
        version: JSON.stringify([
          captured?.scopeId ?? null,
          captured?.agentId ?? null,
          captured?.projection.revision ?? 0,
        ]),
        connections: capturedConnections(options, captured),
      };
    },
  });
}

const refusedBeforeRun = () =>
  Promise.reject(new Error("The tool gate refuses this call before it runs"));

/** Advertise only the denied shape; no attachment lookup or Computer wake. */
export function createAgentComputerSurface(): CapabilitySource {
  return Knapsack.computers({
    id: "agent-computers-surface",
    subscribe: () => () => undefined,
    onUnavailable: () => undefined,
    read: () => ({
      version: "surface",
      connections: [
        {
          id: "computer:surface",
          name: "computer",
          namespace: ["computers"],
          files: {
            port: {
              read: refusedBeforeRun,
              list: refusedBeforeRun,
              glob: refusedBeforeRun,
              grep: refusedBeforeRun,
              replace: refusedBeforeRun,
            },
          },
          computer: {
            getCapabilities: () =>
              Promise.resolve(advertisedComputerCapabilities()),
            call: refusedBeforeRun,
          },
        },
      ],
    }),
  });
}

export { createComputerWork, type ComputerWork } from "./computer-work.js";
export {
  computerSkillsEmpty,
  createComputerSkillSource,
  type PlatformSkillName,
  type SkillComputer,
} from "./standalone/computer-skill-source.js";
