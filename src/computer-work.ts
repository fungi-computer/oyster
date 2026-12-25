import type { AgentComputerPorts } from "./agent-computer-source.js";

/** Counts an Agent's own work on its Computers: each edit and each command. */
export type ComputerWork = Readonly<{
  count: () => number;
  /** The same ports; an edit or a command counts when it starts and when it ends. */
  watch: (ports: AgentComputerPorts) => AgentComputerPorts;
}>;

export function createComputerWork(): ComputerWork {
  let count = 0;
  /** A command may write anything, so its text is not read for file names. */
  const counted = async <Result>(run: () => Promise<Result>) => {
    count += 1;
    try {
      return await run();
    } finally {
      count += 1;
    }
  };
  return {
    count: () => count,
    watch: ({ files, computer }) => {
      const { patch } = files;
      return {
        files: {
          ...files,
          replace: (...input) => counted(() => files.replace(...input)),
          ...(patch !== undefined && {
            patch: (...input: Parameters<typeof patch>) =>
              counted(() => patch(...input)),
          }),
        },
        computer: {
          getCapabilities: (signal) => computer.getCapabilities(signal),
          call: (...input) => counted(() => computer.call(...input)),
        },
      };
    },
  };
}
