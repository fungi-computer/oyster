import type {
  SettingsAction,
  SettingsRequest,
} from "@fungi.computer/agar/settings";
import * as z from "zod";

/** One of this Oyster's own routes. Only `oysterPath` makes one, so every id in it is checked. */
export class OysterPath {
  readonly #route: string;
  constructor(route: string) {
    this.#route = route;
  }
  get path(): string {
    return this.#route;
  }
}

/** An id as one path part: never empty, and never a step up or in place. */
function pathId(id: string): string {
  if (id === "" || id === "." || id === "..")
    throw new TypeError("That is not an id");
  return encodeURIComponent(id);
}

/** A route with its ids escaped: oysterPath`/api/keys/${keyId}`. */
export const oysterPath = (
  route: TemplateStringsArray,
  ...ids: readonly string[]
): OysterPath =>
  new OysterPath(
    route.reduce(
      (path, part, index) => path + pathId(ids[index - 1] ?? "") + part,
    ),
  );

/** One of this Oyster's routes refused; `message` is for the person. */
export class OysterRouteRefusal extends Error {
  override readonly name = "OysterRouteRefusal";
  constructor(
    readonly status: number,
    message: string,
    /** The route's own closed reason. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** What a refusal's status means to the person. */
export function refusalCause(status: number): string {
  const code = `(${String(status)})`;
  if (status === 401) return `You're signed out ${code}. Sign in again.`;
  if (status === 403) return `Only the owner can do that ${code}.`;
  if (status === 404) return `This Oyster couldn't find it ${code}.`;
  if (status === 409)
    return `It changed in the meantime ${code}. Reload and try again.`;
  if (status >= 500)
    return `This Oyster couldn't answer ${code}. Try again in a moment.`;
  return `This Oyster refused the request ${code}.`;
}

const refusalBody = z.object({
  error: z.string(),
  message: z.string().optional(),
  /** Some routes explain themselves here, others name a closed reason. */
  reason: z.string().optional(),
});
const jsonText = z.string().transform((value, context) => {
  try {
    return z.json().parse(JSON.parse(value));
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    context.addIssue({ code: "custom", message: "Not JSON" });
    return z.NEVER;
  }
});

/**
 * What one owner route answered. A refusal the caller has a schema for is its
 * answer; any other becomes an `OysterRouteRefusal` in the route's own words, such
 * as a provider's answer to a key, else the caller's, else what its status means.
 */
export async function readRoute<Output>(
  response: Response,
  schema: z.ZodType<Output>,
  {
    reasons = {},
    refusal,
  }: Pick<OysterCallOptions<Output>, "reasons" | "refusal"> = {},
): Promise<Output> {
  if (response.ok)
    return schema.parse(response.status === 204 ? null : await response.json());
  const said = jsonText.safeParse(await response.text()).data;
  const answered = refusal?.safeParse(said);
  if (answered?.success === true) return answered.data;
  const { data } = refusalBody.safeParse(said);
  throw new OysterRouteRefusal(
    response.status,
    (data === undefined
      ? undefined
      : (data.message ??
        new Map(Object.entries(reasons)).get(data.error) ??
        // A reason with spaces is a sentence; one without is a code.
        (data.reason?.includes(" ") ? data.reason : undefined))) ??
      refusalCause(response.status),
    data?.error,
  );
}

/** How one route is called, and what its refusals mean. */
export type OysterCallOptions<Output> = Readonly<{
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Readonly<Record<string, string>>;
  body?: unknown;
  /** What the route's reason codes mean, in the page's own words. */
  reasons?: Readonly<Record<string, string>>;
  /** A refusal the action answers with, instead of failing. */
  refusal?: z.ZodType<Output>;
}>;

/** This Oyster's own owner routes, called as the owner using the App. */
export type OysterCalls = Readonly<{
  /** Call one route; throws `OysterRouteRefusal` when it refuses. */
  request<Output>(
    path: OysterPath,
    schema: z.ZodType<Output>,
    options?: OysterCallOptions<Output>,
  ): Promise<Output>;
}>;

export type OysterAnswerContext<Input> = Readonly<{
  input: Input;
  oyster: OysterCalls;
  /** One per change, so a repeat changes nothing twice. */
  requestId: string;
  /** The App that asks. */
  caller: Readonly<{ installationId: string }>;
}>;

/** A change the page needs no more from than that it happened. */
export async function settled(change: Promise<unknown>) {
  await change;
  return {};
}

const json = z.json();

/** How this Oyster answers one Settings action. */
export type OysterAnswer = Readonly<{
  action: SettingsAction;
  /** Checks the input, runs the action, and keeps only what its output names. */
  run: (
    context: OysterAnswerContext<SettingsRequest["input"]>,
  ) => Promise<z.output<typeof json>>;
}>;

/**
 * Answer one action through this Oyster's ordinary owner routes, so each route
 * keeps deciding what may change.
 */
export const answer = <Input, Output>(
  action: SettingsAction<Input, Output>,
  run: (context: OysterAnswerContext<Input>) => Promise<Output>,
): OysterAnswer => ({
  action,
  run: async ({ input, ...context }) => {
    const output = action.output.parse(
      await run({ ...context, input: action.input.parse(input) }),
    );
    // Through text, so an absent field stays absent.
    return json.parse(JSON.parse(JSON.stringify(output)));
  },
});
