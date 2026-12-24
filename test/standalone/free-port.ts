import { createServer } from "node:net";
import * as z from "zod";
import { TrialWorkerPortError } from "../../src/standalone/try-worker.js";

/** Listen on a free loopback port until disposed. */
export async function holdPort() {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      resolve();
    }),
  );
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return {
    port,
    async [Symbol.asyncDispose]() {
      await new Promise<void>((resolve, reject) =>
        server.close((cause) => {
          if (cause) reject(cause);
          else resolve();
        }),
      );
    },
  };
}

export async function freePort() {
  await using held = await holdPort();
  return held.port;
}

/**
 * A trial needs its port before it starts, so the port must be released first.
 * Another process can take it in between; only that case starts again.
 */
export async function startOnFreePort<T>(
  start: (port: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start(await freePort());
    } catch (cause) {
      if (!(cause instanceof TrialWorkerPortError) || attempt === 3)
        throw cause;
    }
  }
}
