import { OUTSIDE_INSTRUCTIONS_NOTICE } from "@fungi.computer/agar/settings";
import { failureMessage } from "@fungi.computer/agar/errors";
import type { SettingsAnswer } from "@fungi.computer/agar/settings";
import {
  channelsActions,
  settingsChannelSchema,
  settingsDiscordApplicationSchema,
} from "@fungi.computer/agar/settings/channels";
import { LoadingState } from "@fungi.computer/caps/blocks/loading-state";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import { apiKeySchema } from "@fungi.computer/agar/settings/keys";
import {
  AddConnection,
  AddDiscord,
  AddModelKey,
  AddSecret,
  ChannelOutsideAccessForm,
  ConnectionNameTaken,
  NewKeyForm,
  ReplaceValue,
  SitesForm,
  VaultRefusal,
  connectionAddedSchema,
  vaultViewSchema,
  type KeyIssueDraft,
} from "@fungi.computer/nacre/settings-forms";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as z from "zod";
import {
  oysterPath,
  OysterRouteRefusal,
  type OysterCalls,
  type OysterPath,
} from "../settings-rail/answer.js";
import { keyPermissions } from "../settings-rail/key-permissions.js";
import {
  discordReasons,
  newKeyReasons,
  secretReasons,
} from "../settings-rail/reasons.js";
import { ownerCalls } from "./owner-calls.js";

// Windows that take a value: a key, a token, a secret. This page draws them,
// so the value never reaches the App that asked.

/** What every window here gets from the question it answers. */
export type FormWindowProps = Readonly<{
  container: HTMLElement | null;
  onDone: (answer: SettingsAnswer) => void;
}>;

/** What a form needs before it can be shown. */
type Loaded<Value> =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "failed"; problem: string }>
  | Readonly<{ state: "ready"; value: Value }>;

function FormWindow<Value>({
  title,
  description,
  more,
  read,
  busy = false,
  container,
  onDone,
  children,
}: FormWindowProps &
  Readonly<{
    title: string;
    description: string;
    /** A sentence more, which only what was read can tell. */
    more?: (value: Value) => string;
    /** Read once; hand in a function that does not change. */
    read: (oyster: OysterCalls) => Promise<Value>;
    busy?: boolean;
    children: (value: Value, problem: (words: string) => void) => ReactNode;
  }>) {
  const [loaded, setLoaded] = useState<Loaded<Value>>({ state: "loading" });
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    read(ownerCalls()).then(
      (value) => {
        if (shown) setLoaded({ state: "ready", value });
      },
      (cause: unknown) => {
        if (shown)
          setLoaded({
            state: "failed",
            problem: failureMessage("This couldn't be loaded", cause),
          });
      },
    );
    return () => {
      shown = false;
    };
  }, [read]);
  const cancel = () => {
    if (!busy) onDone({ outcome: "cancelled" });
  };
  // The window opens while it loads, so it can't hand the keyboard on itself.
  const form = useRef<HTMLDivElement>(null);
  const { state } = loaded;
  useEffect(() => {
    const first = form.current?.querySelector<HTMLElement>(
      "input, textarea, select, [role=combobox]",
    );
    if (state === "ready" && !form.current?.contains(document.activeElement))
      first?.focus();
  }, [state]);
  const said = loaded.state === "failed" ? loaded.problem : problem;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        className="tourtois-settings-question max-h-[90dvh] max-w-2xl overflow-y-auto"
        {...(container !== null && { container })}
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {description}
          {loaded.state === "ready" && more ? ` ${more(loaded.value)}` : null}
        </DialogDescription>
        {said === null ? null : <Alert tone="error" title={said} />}
        {loaded.state === "loading" ? (
          <LoadingState message="Loading…" />
        ) : null}
        {loaded.state === "ready" ? (
          <div ref={form} className="contents">
            {children(loaded.value, setProblem)}
          </div>
        ) : null}
        {loaded.state === "failed" ? (
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={cancel}>
              Close
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
const nothing = () => Promise.resolve(null);

/** Only this host window, not the App that opened it, supplies the choice. */
export function OutsideAccessWindow({
  input,
  ...props
}: FormWindowProps & {
  input: z.output<typeof channelsActions.outsideAccess.input>;
}) {
  const schema = z.object({
    binding: z.union([
      settingsChannelSchema.shape.binding,
      settingsDiscordApplicationSchema,
    ]),
  });
  const path =
    input.provider === "web"
      ? oysterPath`/api/websites/${input.bindingId}`
      : oysterPath`/api/discord/${input.bindingId}`;
  const [read] = useState(() => async (oyster: OysterCalls) => {
    if (input.provider === "event")
      throw new Error("Incoming events are not available on this Oyster.");
    const saved = await oyster.request(path, schema);
    if (saved.binding.selector.provider !== input.provider)
      throw new Error("That channel is no longer available.");
    return saved.binding;
  });
  return (
    <FormWindow
      {...props}
      title="Outside access"
      description="Choose what people outside your Team can get this Agent to do."
      more={(binding) => {
        const selector = binding.selector;
        const place =
          selector.provider === "web" ? selector.origins.join(", ") : "Discord";
        return `${place} · Agent ${binding.agentId}`;
      }}
      read={read}
    >
      {(binding) => (
        <ChannelOutsideAccessForm
          guestRoomsAvailable={false}
          connectionsAvailable
          current={binding.outsideAccess}
          onSave={(outsideAccess) =>
            make(
              {
                path,
                schema,
                method: "PUT",
                body: {
                  expectedVersion: binding.authorityVersion,
                  outsideAccess,
                },
              },
              props.onDone,
            )
          }
        />
      )}
    </FormWindow>
  );
}

/**
 * Make one change. A refusal goes back to the form in Oyster's words; without
 * a clear answer the change may be saved, so the window closes and says so.
 */
async function make<Output>(
  {
    path,
    schema,
    method = "POST",
    body,
    reasons = {},
    requestId,
  }: Readonly<{
    path: OysterPath;
    schema: z.ZodType<Output>;
    method?: "POST" | "PUT";
    body: object;
    /** What a refusal's code means; a code named here saved nothing. */
    reasons?: Readonly<Record<string, string>>;
    requestId?: string;
  }>,
  onDone: FormWindowProps["onDone"],
  made: (output: Output) => void = () => {
    onDone({ outcome: "done" });
  },
): Promise<void> {
  let output: Output;
  try {
    output = await ownerCalls(requestId).request(path, schema, {
      method,
      body,
      reasons,
    });
  } catch (cause) {
    if (
      cause instanceof OysterRouteRefusal &&
      (cause.status < 500 || Object.hasOwn(reasons, cause.code ?? ""))
    )
      throw new VaultRefusal(cause.message, { cause });
    console.error("A settings window got no clear answer", cause);
    onDone({
      outcome: "unconfirmed",
      reason: "Oyster didn't finish answering, so check the list first.",
    });
    return;
  }
  made(output);
}

const modelSourcesSchema = z.object({
  providers: z.array(
    z.object({ id: z.string(), label: z.string(), accountId: z.boolean() }),
  ),
  /** Whether Agents can run already, and on what: Oyster decides the order. */
  models: z.enum(["ready", "missing"]),
  defaultChoice: z.object({
    keySource: z.enum(["workers-ai", "ai-gateway", "byok"]),
    keyId: z.string().optional(),
  }),
});
const storedKeysSchema = z.object({
  keys: z.array(z.object({ keyId: z.string(), label: z.string() })),
});

/** The providers to choose from, and what Agents run on before a new key. */
async function modelSources(oyster: OysterCalls) {
  const { providers, models, defaultChoice } = await oyster.request(
    oysterPath`/api/agent-models`,
    modelSourcesSchema,
  );
  return {
    providers: providers.map((provider) => ({ ...provider, baseUrl: false })),
    runsOn:
      models === "missing" ? null : await sourceName(oyster, defaultChoice),
  };
}
async function sourceName(
  oyster: OysterCalls,
  { keySource, keyId }: z.output<typeof modelSourcesSchema>["defaultChoice"],
): Promise<string> {
  if (keySource === "ai-gateway") return "this Oyster's AI Gateway";
  if (keySource === "workers-ai") return "Cloudflare Workers AI";
  const { keys } = await oyster.request(
    oysterPath`/api/model-keys`,
    storedKeysSchema,
  );
  const label = keys.find((key) => key.keyId === keyId)?.label;
  return label === undefined
    ? "a key you stored earlier"
    : `your stored key “${label}”`;
}

/** Whether Agents will run on a key once it is connected. */
const connectedNext = ({
  runsOn,
}: Awaited<ReturnType<typeof modelSources>>): string =>
  runsOn === null
    ? "Your Agents run on it from now on, except those set to a model of their own."
    : `Agents without a model of their own stay on ${runsOn}. This key is saved too; choose it for an Agent under Agent models in Settings.`;

/** Store a model key; its provider checks it first. */
export function ModelKeyWindow({
  purpose = "store",
  ...props
}: FormWindowProps & Readonly<{ purpose?: "store" | "connect" }>) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title={purpose === "connect" ? "Connect a model" : "Add model key"}
      description={
        purpose === "connect"
          ? "Paste a key from your own model provider, who then bills you."
          : "It is checked with its provider, then never shown again."
      }
      {...(purpose === "connect" && { more: connectedNext })}
      read={modelSources}
    >
      {({ providers }, problem) => (
        <AddModelKey
          purpose={purpose}
          providers={providers}
          offered={["team"]}
          scopes={["team"]}
          notice={{ error: problem, done: () => undefined }}
          onCancel={() => {
            onDone({ outcome: "cancelled" });
          }}
          onAdd={({ provider, label, apiKey, accountId }) =>
            make(
              {
                path: oysterPath`/api/model-keys`,
                schema: z.unknown(),
                // JSON drops an account id that was not asked for.
                body: { provider, label, apiKey, accountId },
                reasons: newKeyReasons,
              },
              onDone,
            )
          }
        />
      )}
    </FormWindow>
  );
}

/** Store a secret with the sites it may be sent to. */
export function SecretWindow(props: FormWindowProps) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title="Add secret"
      description="It is sent only to the sites you name. Choose who may use it afterwards."
      read={nothing}
    >
      {(_, problem) => (
        <AddSecret
          notice={{ error: problem, done: () => undefined }}
          onCancel={() => {
            onDone({ outcome: "cancelled" });
          }}
          onAdd={(draft) =>
            make(
              {
                path: oysterPath`/api/vault/secrets`,
                schema: z.unknown(),
                body: draft,
                reasons: secretReasons,
              },
              onDone,
            )
          }
        />
      )}
    </FormWindow>
  );
}

const heldCredentials = async (oyster: OysterCalls) =>
  (
    await oyster.request(
      oysterPath`/api/vault`,
      z.object({ credentials: vaultViewSchema.shape.credentials }),
    )
  ).credentials;

/** Give a stored secret, or what a Connection was given, a new value. */
export function ReplaceWindow({
  connectionId,
  ...props
}: FormWindowProps & Readonly<{ connectionId: string }>) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title="Replace value"
      description="The new value is never shown again."
      read={heldCredentials}
    >
      {(credentials, problem) => {
        const held = credentials.find(
          (credential) =>
            credential.connectionId === connectionId &&
            credential.credential === "value",
        );
        if (held === undefined)
          return <Alert tone="error" title={secretReasons.not_found} />;
        return (
          <>
            <p className="break-words">{held.label}</p>
            <ReplaceValue
              name={held.label}
              hint={
                held.kind === "secret"
                  ? "Who may use it and where it is sent stay the same. The old value stops working here at once."
                  : "The Connection and its Agents stay the same. The old value stops working here at once."
              }
              notice={{ error: problem, done: () => undefined }}
              onCancel={() => {
                onDone({ outcome: "cancelled" });
              }}
              onRotate={(secret) =>
                make(
                  {
                    path: oysterPath`/api/vault/credentials/${connectionId}`,
                    schema: z.unknown(),
                    method: "PUT",
                    body: { expectedVersion: held.version, secret },
                    reasons: secretReasons,
                  },
                  onDone,
                )
              }
            />
          </>
        );
      }}
    </FormWindow>
  );
}

/** Change the sites a stored secret may be sent to. */
export function SitesWindow({
  connectionId,
  ...props
}: FormWindowProps & Readonly<{ connectionId: string }>) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title="Change sites"
      description="This Oyster sends the secret to these sites and nowhere else."
      read={heldCredentials}
    >
      {(credentials, problem) => {
        const secret = credentials.find(
          (held) =>
            held.connectionId === connectionId && held.kind === "secret",
        );
        if (secret === undefined)
          return <Alert tone="error" title={secretReasons.not_found} />;
        return (
          <>
            <p className="break-words">{secret.label}</p>
            <SitesForm
              initial={secret.destinations ?? []}
              disabled={false}
              notice={{ error: problem, done: () => undefined }}
              onCancel={() => {
                onDone({ outcome: "cancelled" });
              }}
              onSave={(destinations) =>
                make(
                  {
                    path: oysterPath`/api/vault/credentials/${connectionId}`,
                    schema: z.unknown(),
                    method: "PUT",
                    body: { expectedVersion: secret.version, destinations },
                    reasons: secretReasons,
                  },
                  onDone,
                ).catch((cause: unknown) => {
                  problem(
                    failureMessage("The sites could not be saved", cause),
                  );
                })
              }
            />
          </>
        );
      }}
    </FormWindow>
  );
}

const issuedKey = z.object({ plaintext: z.string().min(1), key: apiKeySchema });

/** Make a key, and show it once. */
export function KeyWindow(props: FormWindowProps) {
  const { container, onDone } = props;
  const [issued, setIssued] = useState<z.output<typeof issuedKey> | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  if (issued !== null) {
    const { plaintext, key } = issued;
    return (
      <Dialog open>
        <DialogContent
          className="tourtois-settings-question"
          {...(container !== null && { container })}
        >
          <DialogTitle>{`Your key “${key.name}”`}</DialogTitle>
          <DialogDescription>
            Copy this key now. It is shown once and cannot be retrieved later.
          </DialogDescription>
          <code className="tourtois-issued-key">{plaintext}</code>
          <p role="status">{copied}</p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onDone({
                  outcome: "done",
                  result: { keyId: key.keyId, name: key.name },
                });
              }}
            >
              I copied the key
            </Button>
            <Button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(plaintext).then(
                  () => {
                    setCopied("Key copied.");
                  },
                  (cause: unknown) => {
                    setCopied(
                      failureMessage("The key couldn't be copied", cause),
                    );
                  },
                );
              }}
            >
              Copy key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  const create = async (draft: KeyIssueDraft) => {
    setBusy(true);
    try {
      await make(
        {
          path: oysterPath`/api/keys`,
          schema: issuedKey,
          body: draft,
          reasons: {
            conflict:
              "Another key has this name, or had it before it was revoked. Choose another name.",
          },
        },
        onDone,
        setIssued,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormWindow
      {...props}
      busy={busy}
      title="New key"
      description="Anyone holding a key can act as you, within what you choose here, until it expires or you revoke it."
      read={keyPermissions}
    >
      {(options) => (
        <NewKeyForm
          expiry="optional"
          submitLabel="Create key"
          Preview={undefined}
          options={options}
          onIssue={create}
          onCancel={() => {
            onDone({ outcome: "cancelled" });
          }}
        />
      )}
    </FormWindow>
  );
}

const refusedFor = (cause: unknown, code: string) =>
  cause instanceof VaultRefusal &&
  cause.cause instanceof OysterRouteRefusal &&
  cause.cause.code === code;

const signsIn = async (oyster: OysterCalls) =>
  (
    await oyster.request(
      oysterPath`/api/connections`,
      z.object({ callbackUrl: z.string().nullable() }),
    )
  ).callbackUrl !== null;

/** Connect a remote service: its address, and its token or sign-in. */
export function ServiceWindow(props: FormWindowProps) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title="New remote service"
      description="A token is sealed by this Oyster, never given to an Agent, and never shown again."
      read={signsIn}
    >
      {(signIn) => (
        <AddConnection
          signIn={signIn}
          onCancel={() => {
            onDone({ outcome: "cancelled" });
          }}
          onAdd={(draft) =>
            make(
              {
                path: oysterPath`/api/connections`,
                schema: connectionAddedSchema,
                body: draft,
                reasons: {
                  invalid_endpoint: "Use the server's https:// address.",
                },
              },
              onDone,
              ({ authorizeUrl }) => {
                onDone({ outcome: "done" });
                // The sign-in finishes at that service, then returns here.
                if (authorizeUrl !== null) window.location.assign(authorizeUrl);
              },
            ).catch((cause: unknown) => {
              throw refusedFor(cause, "duplicate_name")
                ? new ConnectionNameTaken({ cause })
                : cause;
            })
          }
        />
      )}
    </FormWindow>
  );
}

const discordAgents = async (oyster: OysterCalls) =>
  (
    await oyster.request(
      oysterPath`/api/discord`,
      z.object({
        agents: z.array(z.object({ agentId: z.string(), name: z.string() })),
      }),
    )
  ).agents;
const addedDiscord = z.object({
  binding: settingsDiscordApplicationSchema,
});

/** Bind the owner's own Discord application, bot token included. */
export function DiscordWindow(props: FormWindowProps) {
  const { onDone } = props;
  return (
    <FormWindow
      {...props}
      title="Add a Discord application"
      description={`Its bot token is sealed by this Oyster and never shown again. ${OUTSIDE_INSTRUCTIONS_NOTICE}`}
      read={discordAgents}
    >
      {(agents) => (
        <AddDiscord
          agents={agents}
          create={(input, requestId) =>
            make(
              {
                path: oysterPath`/api/discord`,
                schema: addedDiscord,
                body: input,
                reasons: discordReasons,
                requestId,
              },
              onDone,
              ({ binding: { bindingId } }) => {
                onDone({ outcome: "done", result: { bindingId } });
              },
            )
          }
          onCancel={() => {
            onDone({ outcome: "cancelled" });
          }}
        />
      )}
    </FormWindow>
  );
}
