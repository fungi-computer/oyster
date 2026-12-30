import { failureMessage } from "@fungi.computer/agar/errors";
import type {
  SettingsAnswer,
  SettingsAsk,
  SettingsQuestion,
} from "@fungi.computer/agar/settings";
import { channelsActions } from "@fungi.computer/agar/settings/channels";
import { connectionsActions } from "@fungi.computer/agar/settings/connections";
import { keysActions } from "@fungi.computer/agar/settings/keys";
import { vaultActions } from "@fungi.computer/agar/settings/vault";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import * as z from "zod";
import {
  deletedReachNote,
  grantReach,
  ownerRequiredMessage,
  permissionCatalog,
  quotedAppName,
  removalWords,
  returningPermissions,
  type AppPermissionsViewData,
  type GrantChange,
  type PermissionSubmission,
} from "@fungi.computer/nacre/app-permissions";
import { appPermissionActions } from "@fungi.computer/nacre/app-permissions/settings-actions";
import { AppUpdateCard } from "@fungi.computer/nacre/app-permissions/view";
import { createOysterAppPermissionsPort } from "./app-permissions-port.js";
import { shellDialogLayer, useApproveReady } from "./save-question.js";
import {
  DiscordWindow,
  KeyWindow,
  ModelKeyWindow,
  OutsideAccessWindow,
  ReplaceWindow,
  SecretWindow,
  ServiceWindow,
  SitesWindow,
} from "./settings-forms.js";
import type { SettingsQuestions } from "./settings-handle.js";

type Drawn = Readonly<{
  /** What the App may know once it is done; null tells it nothing. */
  result: SettingsQuestion["result"];
  /** Null when the App sent something the question does not take. */
  render: (
    input: SettingsAsk["input"],
    container: HTMLElement | null,
    onDone: (answer: SettingsAnswer) => void,
  ) => ReactNode;
  /** Why this may not even be asked, read before any window opens. */
  refusal: (input: SettingsAsk["input"]) => Promise<string | null>;
}>;

/**
 * Draw one question. This page reads what it needs itself and writes every
 * word, so an App can point at a change but never describe one.
 */
const draw = <Input,>(
  question: SettingsQuestion<Input>,
  view: (
    input: Input,
    container: HTMLElement | null,
    onDone: (answer: SettingsAnswer) => void,
  ) => ReactNode,
  refusal: (input: Input) => Promise<string | null> = () =>
    Promise.resolve(null),
): readonly [string, Drawn] => [
  question.name,
  {
    result: question.result,
    render: (input, container, onDone) => {
      const checked = question.input.safeParse(input);
      return checked.success ? view(checked.data, container, onDone) : null;
    },
    refusal: (input) => {
      const checked = question.input.safeParse(input);
      return checked.success
        ? refusal(checked.data)
        : Promise.resolve("The request isn't valid.");
    },
  },
];

const allows = ({ grant }: GrantChange) =>
  grant !== null && grant.operations.length > 0;

const refusals = {
  stale:
    "This App changed in the meantime. Close this window and look at its permissions again.",
  unavailable: "This App is no longer installed.",
  cancelled: "Nothing was changed.",
  unconfirmed:
    "Oyster didn't answer, so the change may not be saved. Close this window and check the App's permissions.",
  owner_required: ownerRequiredMessage,
  refused: "Oyster refused this change. Nothing was saved.",
} as const satisfies Record<Exclude<PermissionSubmission, "accepted">, string>;

/** Why Oyster refused, as its own routes say it. */
const refusalSchema = z.object({ error: z.string().min(1) });

/** What one question shows, and what its button does. */
type Question = Readonly<{
  title: string;
  description: string;
  body: ReactNode;
  /** Absent when the body carries its own choices. */
  confirm?: Readonly<{
    label: string;
    destructive?: true;
    change: () => Promise<Submitted>;
  }>;
}>;
type Submitted = Readonly<{
  result: PermissionSubmission;
  reason: string | null;
}>;
type AskAbout = (
  about: Readonly<{
    page: AppPermissionsViewData;
    port: ReturnType<typeof createOysterAppPermissionsPort>;
    installationId: string;
    /** Run a change from the body; nothing runs while another does. */
    save: (change: () => Promise<Submitted>) => void;
    disabled: boolean;
  }>,
) => Question | null;

const keyPrefix = "installation:";
const installationOf = (appKey: string) =>
  appKey.startsWith(keyPrefix) ? appKey.slice(keyPrefix.length) : null;

/** One question about one App, which this page reads for itself. */
function AppQuestion({
  appKey,
  about,
  container,
  onDone,
}: Readonly<{
  appKey: string;
  about: AskAbout;
  container: HTMLElement | null;
  onDone: (answer: SettingsAnswer) => void;
}>) {
  const [port] = useState(createOysterAppPermissionsPort);
  const [page, setPage] = useState<AppPermissionsViewData | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ready = useApproveReady();
  const cancel = useRef<HTMLButtonElement>(null);
  const installationId = installationOf(appKey);
  useEffect(() => {
    let shown = true;
    const read =
      installationId === null
        ? Promise.resolve("unavailable" as const)
        : port.read(installationId);
    read.then(
      (value) => {
        if (!shown) return;
        if (value === "unavailable") setFailure(refusals.unavailable);
        else setPage(value);
      },
      (cause: unknown) => {
        if (shown)
          setFailure(failureMessage("The App could not be loaded", cause));
      },
    );
    return () => {
      shown = false;
    };
  }, [installationId, port]);
  const save = (change: () => Promise<Submitted>) => {
    setPending(true);
    setFailure(null);
    change().then(
      ({ result, reason }) => {
        if (result === "accepted") {
          onDone({ outcome: "done" });
          return;
        }
        setPending(false);
        setFailure(reason ?? refusals[result]);
      },
      (cause: unknown) => {
        setPending(false);
        setFailure(failureMessage("The change could not be saved", cause));
      },
    );
  };
  const disabled = pending || !ready;
  const question =
    page === null || installationId === null
      ? null
      : about({ page, port, installationId, save, disabled });
  const problem =
    failure ?? (page !== null && question === null ? refusals.stale : null);
  const confirm = question?.confirm;
  const close = () => {
    if (!pending) onDone({ outcome: "cancelled" });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="tourtois-settings-question"
        initialFocus={cancel}
        {...(container !== null && { container })}
      >
        <DialogTitle className="break-words">
          {question?.title ??
            (problem === null
              ? "Loading the App…"
              : "This change can't be made now")}
        </DialogTitle>
        {question === null ? null : (
          <DialogDescription>{question.description}</DialogDescription>
        )}
        {question?.body}
        {problem === null ? null : <Alert tone="error" title={problem} />}
        <DialogFooter>
          <Button
            ref={cancel}
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={close}
          >
            {question === null ? "Close" : "Cancel"}
          </Button>
          {confirm === undefined ? null : (
            <Button
              type="button"
              {...(confirm.destructive && { variant: "destructive" })}
              disabled={disabled}
              onClick={() => {
                save(confirm.change);
              }}
            >
              {pending ? "Saving…" : confirm.label}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Which Computers or Agents an allowed change covers, in this Oyster's words. */
function reachText(
  { capability, grant }: GrantChange,
  names: readonly string[] | undefined,
): string {
  const { scope } = permissionCatalog[capability];
  if (grant === null || scope === null) return "";
  if (grant.resources === "tenant-scope")
    return ` For all ${scope === "computer" ? "Computers" : "Agents"}.`;
  return names === undefined ? "" : ` Only for: ${names.join(", ")}.`;
}

/** An App may only ask about Computers and Agents that this Oyster has. */
async function unknownReach(
  appKey: string,
  changes: readonly GrantChange[],
): Promise<string | null> {
  const installationId = installationOf(appKey);
  if (installationId === null) return refusals.unavailable;
  const page = await createOysterAppPermissionsPort().read(installationId);
  if (page === "unavailable") return refusals.unavailable;
  return grantReach(changes, page.resources) === null
    ? "This change names a Computer or Agent that this Oyster doesn't have. Nothing was changed."
    : null;
}

const pinsOf = (page: AppPermissionsViewData) => ({
  storeGeneration: page.storeGeneration,
  authorityVersion: page.permissions.authority.authorityVersion,
  artifactDigest: page.artifactDigest,
  declaredOperationsDigest: page.permissions.declaredOperations.digest,
});

/** Allow or stop what only the owner may: full access, approvals, Settings itself. */
const changePermissions =
  (changes: readonly GrantChange[]): AskAbout =>
  ({ page, port, installationId }) => {
    const reach = grantReach(changes, page.resources);
    if (reach === null) return null;
    const deleted = deletedReachNote(
      changes,
      page.permissions.authority,
      page.resources,
    );
    const name = quotedAppName(page.appName);
    const only = changes.length === 1 ? changes[0] : undefined;
    const many = {
      title: `Change what ${name} can do?`,
      label: "Save permissions",
    };
    const words =
      only === undefined
        ? many
        : {
            title: `${allows(only) ? "Allow" : "Stop"} ${name}: ${permissionCatalog[only.capability].label}?`,
            label: allows(only) ? "Confirm allow" : "Confirm revoke",
          };
    return {
      title: words.title,
      description: changes.some(allows)
        ? "It can do this as soon as you confirm."
        : "It stops as soon as you confirm.",
      body: (
        <>
          <ul className="list-disc ps-lg text-sm">
            {changes.map((change) => {
              const { label, description, warning } =
                permissionCatalog[change.capability];
              return (
                <li key={change.capability}>
                  {only === undefined &&
                    `${allows(change) ? "Allow" : "Stop"} ${label}. `}
                  {description}
                  {allows(change) && warning !== null ? ` ${warning}` : null}
                  {allows(change) &&
                    reachText(change, reach.get(change.capability))}
                </li>
              );
            })}
          </ul>
          {deleted === null ? null : <p className="text-sm">{deleted}</p>}
        </>
      ),
      confirm: {
        label: words.label,
        change: async () => ({
          result: await port.submit(installationId, pinsOf(page), changes),
          reason: null,
        }),
      },
    };
  };

/** Answer an update that asks for access only the owner may give. */
const answerUpdate =
  (releaseId: string): AskAbout =>
  ({ page, port, installationId, save, disabled }) => {
    const { update } = page;
    if (update?.releaseId !== releaseId) return null;
    return {
      title: `Update ${quotedAppName(page.appName)}?`,
      description: "The new version runs as soon as you allow it.",
      body: (
        <AppUpdateCard
          kind="held"
          appName={page.appName}
          update={update}
          canDecide={page.canEdit}
          disabled={disabled}
          onDecide={(decision) => {
            save(() =>
              port.decide(installationId, pinsOf(page), {
                decision,
                releaseId: update.releaseId,
                state: update.state,
                declaredOperationsDigest: update.declaredOperationsDigest,
                asksDigest: update.asksDigest,
              }),
            );
          }}
        />
      ),
    };
  };

/** Switch an App off or on again; a refusal says why in Oyster's own words. */
async function switchApp(
  installationId: string,
  status: "enabled" | "disabled",
): Promise<Submitted> {
  const response = await fetch(
    `/api/installations/${encodeURIComponent(installationId)}/status`,
    {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status }),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (response.ok) return { result: "accepted", reason: null };
  if (response.status >= 500) return { result: "unconfirmed", reason: null };
  if (response.status === 404) return { result: "unavailable", reason: null };
  const said = refusalSchema.safeParse(
    await response.json().catch((cause: unknown) => {
      if (cause instanceof SyntaxError) return null;
      throw cause;
    }),
  );
  return { result: "refused", reason: said.data?.error ?? null };
}

/** Remove an App: it stops, and its data and permissions stay. */
const removeApp: AskAbout = ({ page, installationId }) => {
  const name = quotedAppName(page.appName);
  return {
    title: `Remove ${name}?`,
    description: removalWords(name, {
      everyone: false,
      monthly: false,
      publicAddress: false,
    }),
    body: null,
    confirm: {
      label: "Remove",
      destructive: true,
      change: () => switchApp(installationId, "disabled"),
    },
  };
};

/** Bring a removed App back, naming what it may then do again. */
const addAppBack: AskAbout = ({ page, installationId }) => {
  const permissions = returningPermissions(
    page.permissions.authority.approvedGrants,
  );
  return {
    title: `Add ${quotedAppName(page.appName)} back?`,
    description:
      permissions.length === 0
        ? "It comes back with its data."
        : "It comes back with its data, and may do this again:",
    body:
      permissions.length === 0 ? null : (
        <ul className="list-disc ps-lg text-sm">
          {permissions.map(({ capability, label, description, warning }) => (
            <li key={capability}>
              {`${label}: ${description}${warning === null ? "" : ` ${warning}`}`}
            </li>
          ))}
        </ul>
      ),
    confirm: {
      label: "Add back",
      change: () => switchApp(installationId, "enabled"),
    },
  };
};

const drawn: ReadonlyMap<string, Drawn> = new Map([
  draw(
    appPermissionActions.confirmPermissions,
    ({ appKey, changes }, container, onDone) => (
      <AppQuestion
        appKey={appKey}
        about={changePermissions(changes)}
        container={container}
        onDone={onDone}
      />
    ),
    ({ appKey, changes }) => unknownReach(appKey, changes),
  ),
  draw(
    appPermissionActions.confirmUpdate,
    ({ appKey, releaseId }, container, onDone) => (
      <AppQuestion
        appKey={appKey}
        about={answerUpdate(releaseId)}
        container={container}
        onDone={onDone}
      />
    ),
  ),
  draw(appPermissionActions.remove, ({ appKey }, container, onDone) => (
    <AppQuestion
      appKey={appKey}
      about={removeApp}
      container={container}
      onDone={onDone}
    />
  )),
  draw(appPermissionActions.addBack, ({ appKey }, container, onDone) => (
    <AppQuestion
      appKey={appKey}
      about={addAppBack}
      container={container}
      onDone={onDone}
    />
  )),
  draw(channelsActions.addDiscordApplication, (_, container, onDone) => (
    <DiscordWindow container={container} onDone={onDone} />
  )),
  draw(channelsActions.outsideAccess, (input, container, onDone) => (
    <OutsideAccessWindow input={input} container={container} onDone={onDone} />
  )),
  draw(connectionsActions.addService, (_, container, onDone) => (
    <ServiceWindow container={container} onDone={onDone} />
  )),
  draw(vaultActions.addModelKey, (_, container, onDone) => (
    <ModelKeyWindow container={container} onDone={onDone} />
  )),
  draw(vaultActions.connectModel, (_, container, onDone) => (
    <ModelKeyWindow purpose="connect" container={container} onDone={onDone} />
  )),
  draw(vaultActions.addSecret, (_, container, onDone) => (
    <SecretWindow container={container} onDone={onDone} />
  )),
  draw(
    vaultActions.replaceCredential,
    ({ connectionId }, container, onDone) => (
      <ReplaceWindow
        connectionId={connectionId}
        container={container}
        onDone={onDone}
      />
    ),
  ),
  draw(vaultActions.changeSites, ({ connectionId }, container, onDone) => (
    <SitesWindow
      connectionId={connectionId}
      container={container}
      onDone={onDone}
    />
  )),
  draw(keysActions.create, (_, container, onDone) => (
    <KeyWindow container={container} onDone={onDone} />
  )),
]);

const json = z.json();
/** Only what the question declares reaches the App, never what a window held. */
function forApp(
  answer: SettingsAnswer,
  schema: SettingsQuestion["result"],
): SettingsAnswer {
  if (answer.outcome !== "done") return answer;
  const known = schema?.safeParse(answer.result);
  if (known?.success !== true || known.data === undefined)
    return { outcome: "done" };
  return {
    outcome: "done",
    result: json.parse(JSON.parse(JSON.stringify(known.data))),
  };
}

/** Draw one question and wait for the owner's answer. */
const show = (entry: Drawn, input: SettingsAsk["input"], signal: AbortSignal) =>
  new Promise<SettingsAnswer>((resolve) => {
    const element = document.createElement("div");
    const root = createRoot(element);
    const settle = (answer: SettingsAnswer) => {
      if (!element.isConnected) return;
      signal.removeEventListener("abort", close);
      root.unmount();
      element.remove();
      resolve(forApp(answer, entry.result));
    };
    const close = () => {
      settle({ outcome: "cancelled" });
    };
    document.body.append(element);
    signal.addEventListener("abort", close, { once: true });
    root.render(entry.render(input, shellDialogLayer(), settle));
  });

/** The questions this page draws over the desktop, one at a time. */
export function createSettingsQuestions(): SettingsQuestions {
  let asking = false;
  return {
    offers: (question) => drawn.has(question),
    ask: async ({ question, input }, signal) => {
      const entry = drawn.get(question);
      if (entry === undefined)
        return { outcome: "refused", reason: "This Oyster can't ask that." };
      if (asking) return { outcome: "cancelled" };
      asking = true;
      try {
        signal.throwIfAborted();
        const reason = await entry.refusal(input);
        if (reason !== null) return { outcome: "refused", reason };
        signal.throwIfAborted();
        return await show(entry, input, signal);
      } catch (cause) {
        if (signal.aborted) return { outcome: "cancelled" };
        console.error("A Settings question could not be asked", cause);
        return {
          outcome: "refused",
          reason: failureMessage("Oyster couldn't check this change", cause),
        };
      } finally {
        asking = false;
      }
    },
  };
}
