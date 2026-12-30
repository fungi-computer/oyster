import type {
  UiConnection,
  UiConnectionOptions,
} from "@fungi.computer/knapsack";
import { messageWorkOrigin } from "@fungi.computer/agar/agents";

/** Host facts and the maintained UI factory, supplied without eager tool imports. */
export type MemberUiConnectionOptions = UiConnectionOptions &
  Readonly<{
    /** The maintained factory, supplied by its owning host. */
    create: (options: UiConnectionOptions) => UiConnection;
    /** Durable channel ownership; never infer it from ids or display names. */
    isChannelSession: (sessionId: string) => boolean | Promise<boolean>;
  }>;

/** The UI module below refuses all work that is not a member's own, itself. */
export const memberUiModuleId = "knapsack-ui";

/** Keep outside-channel runs and browsers off a member's open Apps. */
export function createMemberUiConnection(
  options: MemberUiConnectionOptions,
): UiConnection {
  const isMemberSession = async (sessionId: string) =>
    !(await options.isChannelSession(sessionId));
  const connection = options.create({
    id: options.id,
    hasSession: async (sessionId) =>
      (await isMemberSession(sessionId)) &&
      (await options.hasSession(sessionId)),
  });
  return Object.freeze({
    ...connection,
    source: {
      ...connection.source,
      acquire: async (context) => {
        const session = context.session;
        const member =
          session === undefined ||
          ((await isMemberSession(session.sessionId)) &&
            messageWorkOrigin(session.meta) === undefined);
        // The maintained borrow observes teardown during the classification.
        // Checking stored existence here would re-enter Agent initialization.
        const lease = await connection.source.acquire(context);
        try {
          const gate =
            member && session !== undefined
              ? (await import("@fungi.computer/mycelium")).Mycelium.gate
              : undefined;
          context.signal.throwIfAborted();
          if (session === undefined) return lease;
          return gate !== undefined
            ? {
                ...lease,
                snapshot: {
                  ...lease.snapshot,
                  modules: lease.snapshot.modules.map((module) =>
                    gate(module, () =>
                      messageWorkOrigin(session.meta) === undefined
                        ? { kind: "allow" }
                        : {
                            kind: "refuse",
                            value: {
                              refused: true,
                              tool: "browser",
                              reason: "outside-work",
                            },
                          },
                    ),
                  ),
                },
              }
            : {
                snapshot: {
                  version: `channel-session:${session.sessionId}`,
                  modules: [],
                },
                release: lease.release,
              };
        } catch (cause) {
          await lease.release();
          throw cause;
        }
      },
    },
  });
}
