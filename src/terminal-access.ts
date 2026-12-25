/** Why a signed-in caller's open terminal is no longer allowed. */
export type TerminalRefusal =
  "signed_out" | "key_revoked" | "key_scope" | "app_access";

/** The sentence the person reads; each fits a WebSocket close reason. */
export const terminalRefusalReasons = {
  signed_out: "Your sign-in ended. Sign in again.",
  key_revoked: "This key was revoked or has expired.",
  key_scope: "This key no longer reaches this Computer.",
  app_access: "This App no longer has access to the Computer.",
} as const satisfies Record<TerminalRefusal, string>;
