import { z } from "zod";

const siteverifyUrl =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const environmentSchema = z.object({
  TURNSTILE: z.literal("off").optional(),
  TURNSTILE_SITE_KEY: z.string().trim().min(1).optional(),
  TURNSTILE_SECRET_KEY: z.string().trim().min(1).optional(),
});
/**
 * Whatever Cloudflare sends reads as something. Its error codes are short fixed
 * words; anything else is not repeated.
 */
const noAnswer = { success: undefined, "error-codes": [] };
const answerSchema = z
  .object({
    success: z.boolean().optional().catch(undefined),
    "error-codes": z
      .array(z.string().regex(/^[a-z0-9-]{1,40}$/u))
      .max(10)
      .catch([]),
  })
  .catch(noAnswer);
type SiteverifyRequest = {
  secret: string;
  response: string;
  remoteip?: string;
};

/** Host-owned configuration inputs, decoded before any challenge is opened. */
export type TurnstileEnvironment = Readonly<{
  TURNSTILE?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}>;

/** Explicit opt-out, complete verification credentials, or a closed door. */
export type TurnstileConfiguration =
  | Readonly<{ kind: "disabled" }>
  | Readonly<{ kind: "enabled"; siteKey: string; secretKey: string }>
  | Readonly<{ kind: "misconfigured" }>;

/** What Cloudflare answered when it did not pass a token; no token, no address. */
export type TurnstileRefusal = Readonly<{
  status: number;
  errorCodes: readonly string[];
}>;

/** Retain the development default; HTTPS hosts without keys fail closed. */
export function readTurnstileConfiguration(
  environment: TurnstileEnvironment,
  origin: string | undefined,
): TurnstileConfiguration {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) return { kind: "misconfigured" };
  if (parsed.data.TURNSTILE === "off") return { kind: "disabled" };
  const { TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secretKey } =
    parsed.data;
  if (siteKey === undefined && secretKey === undefined)
    return URL.parse(origin ?? "")?.protocol === "https:"
      ? { kind: "misconfigured" }
      : { kind: "disabled" };
  if (siteKey === undefined || secretKey === undefined)
    return { kind: "misconfigured" };
  return { kind: "enabled", siteKey, secretKey };
}

/** Verify with Cloudflare; timeout policy and safe failure reporting belong to the host. */
export async function verifyTurnstileToken(
  input: {
    secretKey: string;
    token: string;
    remoteIp?: string;
  },
  options: {
    timeoutMs: number;
    onError(cause: unknown): void;
    /** Cloudflare answered, and the token did not pass. */
    onRefusal?(refusal: TurnstileRefusal): void;
  },
): Promise<"passed" | "failed" | "unavailable"> {
  try {
    const body: SiteverifyRequest = {
      secret: input.secretKey,
      response: input.token,
    };
    if (input.remoteIp !== undefined) body.remoteip = input.remoteIp;
    const response = await fetch(siteverifyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const answer = await response.json().then(
      (body) => answerSchema.parse(body),
      (cause: unknown) => {
        options.onError(cause);
        return noAnswer;
      },
    );
    if (response.ok && answer.success === true) return "passed";
    options.onRefusal?.({
      status: response.status,
      errorCodes: answer["error-codes"],
    });
    return response.ok && answer.success === false ? "failed" : "unavailable";
  } catch (cause) {
    options.onError(cause);
    return "unavailable";
  }
}
