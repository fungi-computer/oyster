import { AppUpdateProgress } from "./app-update-progress.js";
import type { InstallationPhase } from "../installation-progress.js";
import { failureMessage } from "@fungi.computer/agar/errors";
import { appCallMethodLabel } from "@fungi.computer/nacre/app-directory";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Button } from "@fungi.computer/caps/components/button";
import { Card, CardContent } from "@fungi.computer/caps/components/card";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { Form, FormFooter } from "@fungi.computer/caps/components/field";
import { Switch } from "@fungi.computer/caps/components/switch";
import { LoadingState } from "@fungi.computer/caps/blocks/loading-state";
import {
  PermissionGrid,
  type PermissionGridRow,
} from "@fungi.computer/caps/blocks/permission-grid";
import { Toaster, toast } from "@fungi.computer/caps/components/toaster";
import { Status } from "@fungi.computer/caps/components/status";
import { Sigil } from "@fungi.computer/sigils";
import { permissionCatalog } from "../apps/catalog.js";
import { quotedAppName, type UpdateDecision } from "../apps/held-updates.js";
import { AppUpdateCard } from "./app-update-card.js";
import {
  draftOf,
  editPermissions,
  permissionScreen,
  planGrantChange,
  rebaseDraft,
  unresolvedAppCallTarget,
  type AppPermissionsPort,
  type AppPermissionsViewData,
  type PermissionColumn,
  type PermissionScreen,
  type PermissionDraft,
  type PermissionEdit,
} from "../apps/permissions.js";

// Settings hosts may compose the owner-provided pieces without its full editor.
export { AppUpdateCard } from "./app-update-card.js";
export { AppUpdateProgress } from "./app-update-progress.js";
export {
  installationSteps,
  installationPhaseSchema,
  type InstallationPhase,
} from "../installation-progress.js";

/** The shared editor's host navigation guard, not an approval decision. */
export type PermissionLeaveState = "clean" | "dirty" | "pending" | "uncertain";

export type AppPermissionsViewProps = Readonly<{
  port: AppPermissionsPort;
  appKey: string;
  onAccepted?: () => Promise<void>;
  onStateChange?: (state: PermissionLeaveState) => void;
  /** The host routes update notices to its desktop, independent of editor layout. */
  onUpdateNotice?: (
    notice: Readonly<{
      kind: "success" | "failure";
      appName: string;
      message: string;
      retry?: () => void;
    }>,
  ) => void;
}>;

const gridHeadings = {
  capability: "Permission",
  state: "State",
  scope: "Applies to",
  control: "Change",
} as const;

type PermissionGroup = PermissionScreen["groups"][number];
type GrantRowContext = Readonly<{
  disabled: boolean;
  describedBy: (capability: PermissionColumn["capability"]) => string;
  edit: (change: PermissionEdit) => void;
  appCalls: AppPermissionsViewData["appCalls"];
}>;

/** One one-line grid row per grant: a name, its state in words and a labelled switch. */
function grantRow(
  context: GrantRowContext,
  input: {
    id: string;
    capability: PermissionColumn["capability"];
    sigil: PermissionColumn["sigil"];
    label: string;
    scopeName: string;
    stateLabel?: string;
    pending: boolean;
    on: boolean;
    locked: boolean;
    onChange: (on: boolean) => void;
  },
): PermissionGridRow {
  return {
    id: input.id,
    mark: <Sigil name={input.sigil} />,
    label: input.label,
    state: input.on ? "allowed" : "denied",
    stateLabel: input.stateLabel ?? (input.on ? "On" : "Off"),
    scope: input.scopeName,
    control: (
      <Switch
        id={input.pending ? `grant-${input.id}` : undefined}
        aria-label={`${input.scopeName}: ${input.label}`}
        aria-describedby={context.describedBy(input.capability)}
        checked={input.on}
        disabled={context.disabled || input.locked}
        onCheckedChange={input.onChange}
      />
    ),
  };
}

/** The rows for one resource (or "all") of a scoped group. */
function resourceRows(
  context: GrantRowContext,
  group: PermissionGroup,
  resource: PermissionGroup["rows"][number],
): PermissionGridRow[] {
  const key =
    resource.resource === "all"
      ? "all"
      : `${resource.resource.kind}:${resource.resource.id}`;
  return resource.cells.flatMap((cell) => {
    const column = group.columns.find(
      (item) => item.capability === cell.capability,
    );
    if (column === undefined) return [];
    const id = `${key}:${cell.capability}`;
    return [
      grantRow(context, {
        id,
        capability: cell.capability,
        sigil: column.sigil,
        label: column.label,
        scopeName: resource.label,
        stateLabel: cell.state === "via-all" ? "On for all" : undefined,
        pending: column.pending && cell.state === "off",
        on: cell.state !== "off",
        locked: cell.state === "via-all",
        onChange: (on) => {
          context.edit(
            resource.resource === "all"
              ? { kind: "all", capability: cell.capability, on }
              : {
                  kind: "resource",
                  capability: cell.capability,
                  resource: resource.resource,
                  on,
                },
          );
        },
      }),
    ];
  });
}

/** Switches and App-call operations, which apply to the App rather than a resource. */
function appRows(
  context: GrantRowContext,
  group: PermissionGroup,
): PermissionGridRow[] {
  return [
    ...group.switches.map((column) => {
      const locked =
        permissionCatalog[column.capability].consent === "affordance";
      return grantRow(context, {
        id: column.capability,
        capability: column.capability,
        sigil: column.sigil,
        label: column.label,
        scopeName: "This App",
        stateLabel: locked ? "Always on" : undefined,
        pending: column.pending && !column.on,
        on: column.on,
        locked,
        onChange: (on) => {
          context.edit({ kind: "switch", capability: column.capability, on });
        },
      });
    }),
    ...group.operations.map((operation) => {
      const call = context.appCalls.find(
        (call) => call.operation === operation.operation,
      );
      const words =
        call === undefined
          ? "Use another App"
          : appCallMethodLabel(call.method);
      return grantRow(context, {
        id: `${operation.capability}:${operation.operation}`,
        capability: operation.capability,
        sigil: permissionCatalog["apps.call"].sigil,
        label: words.charAt(0).toUpperCase() + words.slice(1),
        scopeName: call?.targetName ?? unresolvedAppCallTarget,
        pending: false,
        on: operation.on,
        locked: false,
        onChange: (on) => {
          context.edit({
            kind: "operation",
            capability: operation.capability,
            operation: operation.operation,
            on,
          });
        },
      });
    }),
  ];
}

/** Every row of a group: its resources' grants, then the App's own switches. */
function groupRows(
  context: GrantRowContext,
  group: PermissionGroup,
): PermissionGridRow[] {
  return [
    ...group.rows
      .filter((resource) =>
        resource.cells.some((cell) => cell.state !== "via-all"),
      )
      .flatMap((resource) => resourceRows(context, group, resource)),
    ...appRows(context, group),
  ];
}

/** One editor; each App owns its draft and pending-request lifetime on reuse. */
export function AppPermissionsView(props: AppPermissionsViewProps) {
  return <PermissionEditor key={props.appKey} {...props} />;
}

function PermissionEditor({
  port,
  appKey,
  onAccepted,
  onStateChange,
  onUpdateNotice,
}: AppPermissionsViewProps) {
  const [view, setView] = useState<AppPermissionsViewData | null>(null);
  const currentView = useRef<AppPermissionsViewData | null>(null);
  const adoptView = useCallback((next: AppPermissionsViewData) => {
    currentView.current = next;
    setView(next);
  }, []);
  const [draft, setDraft] = useState<PermissionDraft>(new Map());
  const [updatePhase, setUpdatePhase] = useState<InstallationPhase | null>(
    null,
  );
  const [updateFailed, setUpdateFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [retired, setRetired] = useState(false);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [otherOpen, setOtherOpen] = useState(false);
  const asked = useRef<ReadonlySet<PermissionGroup["id"]> | null>(null);
  const describeId = useId();
  const mounted = useRef(true);
  const retryUpdate = useRef<(answer: UpdateDecision, appName: string) => void>(
    () => undefined,
  );
  const retryHeldRead = useRef<() => void>(() => undefined);
  /** Failures and flow notices are toasts, never text that reflows the form. */
  const toastError = (text: string) =>
    toast.error(text, { toasterId: describeId, closeButton: true });
  const retire = useCallback(() => {
    setRetired(true);
    setUncertain(false);
    setMessage("This App is no longer available. Reload before trying again.");
  }, []);
  useEffect(() => {
    mounted.current = true;
    let current = true;
    setLoadError(null);
    void port.read(appKey).then(
      (next) => {
        if (!current) return;
        if (next === "unavailable") {
          retire();
          return;
        }
        const previous = currentView.current;
        adoptView(next);
        setDraft((current) =>
          previous === null
            ? draftOf(next.permissions.authority)
            : rebaseDraft(
                current,
                previous.permissions.authority,
                next.permissions.authority,
              ),
        );
      },
      (cause: unknown) => {
        if (current)
          setLoadError(
            failureMessage("Permissions could not be loaded", cause),
          );
      },
    );
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [port, appKey, reload, retire, adoptView]);
  useEffect(() => {
    if (view?.updateError === undefined) return;
    if (onUpdateNotice !== undefined)
      onUpdateNotice({
        kind: "failure",
        appName: view.appName,
        message: view.updateError,
        retry: () => {
          retryHeldRead.current();
        },
      });
    else
      toast.error(view.updateError, {
        toasterId: describeId,
        closeButton: true,
      });
  }, [view?.updateError, view?.appName, onUpdateNotice, describeId]);
  const changes =
    view === null ? [] : planGrantChange(view.permissions.authority, draft);
  const leaveState: PermissionLeaveState = saving
    ? "pending"
    : retired
      ? "clean"
      : uncertain
        ? "uncertain"
        : changes.length > 0
          ? "dirty"
          : "clean";
  useEffect(() => onStateChange?.(leaveState), [onStateChange, leaveState]);

  async function refreshAfterAcceptance(saved = "Permissions saved") {
    try {
      await onAccepted?.();
      if (!mounted.current) return;
      setRefreshNeeded(false);
      if (saved !== "") toast.success(saved, { toasterId: describeId });
    } catch (cause) {
      console.error("App permissions surrounding-screen refresh failed", cause);
      if (!mounted.current) return;
      setRefreshNeeded(true);
      toastError(`${saved}. The surrounding screen could not refresh.`);
    }
  }

  async function retryRefresh() {
    setSaving(true);
    try {
      await refreshAfterAcceptance();
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function save(
    nextDraft: PermissionDraft = draft,
    confirmation?: string,
    decision?: Readonly<{ answer: UpdateDecision; done: string }>,
  ) {
    const isMounted = () => mounted.current;
    if (view === null || saving || retired || !view.canEdit) return;
    setSaving(true);
    setRefreshNeeded(false);
    setMessage(null);
    if (decision?.answer.decision === "accept") {
      setUpdatePhase("queued");
      setUpdateFailed(false);
    }
    const updateFailure = (text: string) => {
      if (decision?.answer.decision !== "accept") {
        toastError(text);
        return;
      }
      setUpdateFailed(true);
      if (onUpdateNotice !== undefined)
        onUpdateNotice({
          kind: "failure",
          appName: view.appName,
          message: text,
          retry: () => {
            retryUpdate.current(decision.answer, view.appName);
          },
        });
      else toastError(text);
    };
    try {
      if (!uncertain) {
        const pins = {
          storeGeneration: view.storeGeneration,
          authorityVersion: view.permissions.authority.authorityVersion,
          artifactDigest: view.artifactDigest,
          declaredOperationsDigest: view.permissions.declaredOperations.digest,
        };
        const { result, reason } =
          decision === undefined
            ? {
                result: await port.submit(
                  appKey,
                  pins,
                  planGrantChange(view.permissions.authority, nextDraft),
                ),
                reason: null,
              }
            : await port.decide(appKey, pins, decision.answer, (phase) => {
                if (isMounted()) setUpdatePhase(phase);
              });
        if (!isMounted()) return;
        if (reason !== null) {
          updateFailure(reason);
          return;
        }
        if (result === "unavailable") {
          if (decision !== undefined)
            updateFailure(
              "This App is no longer available. Reload before trying to update it.",
            );
          retire();
          return;
        }
        if (result === "unconfirmed") {
          setUncertain(true);
          updateFailure(
            decision === undefined
              ? "The change could not be confirmed. Review current permissions before trying again."
              : "Oyster did not return a confirmed result. Retry to read the selected version before trying again.",
          );
          return;
        }
        if (result === "owner_required") {
          updateFailure(
            decision === undefined
              ? "Only an owner may approve or choose the shell"
              : "Only an owner can accept this App update.",
          );
          return;
        }
        if (result === "refused") {
          updateFailure(
            decision === undefined
              ? "This permission change was refused. No approval was confirmed."
              : "Oyster refused this update. No approval was confirmed.",
          );
          return;
        }
        if (result === "accepted") {
          if (
            decision?.answer.decision === "accept" &&
            onUpdateNotice !== undefined
          )
            onUpdateNotice({
              kind: "success",
              appName: view.appName,
              message: `${view.appName} updated`,
            });
          // A failed read after a successful write must not replay the old draft.
          setUncertain(true);
          const next = await port.read(appKey);
          if (!isMounted()) return;
          if (next === "unavailable") {
            retire();
            return;
          }
          adoptView(next);
          setDraft(draftOf(next.permissions.authority));
          setUncertain(false);
          if (confirmation !== undefined)
            toast.success(confirmation, { toasterId: describeId });
          await refreshAfterAcceptance(
            decision?.answer.decision === "accept" &&
              onUpdateNotice !== undefined
              ? ""
              : decision?.done,
          );
          return;
        }
      }
      const next = await port.read(appKey);
      if (!isMounted()) return;
      if (next === "unavailable") {
        retire();
        return;
      }
      adoptView(next);
      setDraft(
        rebaseDraft(
          nextDraft,
          view.permissions.authority,
          next.permissions.authority,
        ),
      );
      setUncertain(false);
      if (decision !== undefined)
        updateFailure(
          "Your answer was not saved, because this App or its update changed in the meantime. Review what is shown now.",
        );
      else
        toast.warning(
          "Current permissions loaded. Review your edits before saving again.",
          { toasterId: describeId, closeButton: true },
        );
    } catch (cause) {
      console.error("App permissions could not be confirmed", cause);
      if (isMounted()) {
        setUncertain(true);
        updateFailure(
          `${failureMessage("The change could not be confirmed", cause)} Review current permissions before trying again.`,
        );
      }
    } finally {
      if (isMounted()) setSaving(false);
    }
  }

  retryHeldRead.current = () => {
    if (saving) {
      toastError(
        "Wait for the current permission change to finish before retrying the update read.",
      );
      return;
    }
    setReload((value) => value + 1);
  };
  retryUpdate.current = (answer, appName) => {
    if (!mounted.current) return;
    const update = currentView.current?.update;
    if (
      update?.releaseId !== answer.releaseId ||
      update.state !== answer.state ||
      update.declaredOperationsDigest !== answer.declaredOperationsDigest ||
      update.asksDigest !== answer.asksDigest
    ) {
      setUpdatePhase(null);
      setUpdateFailed(false);
      setReload((value) => value + 1);
      const message =
        "The waiting update changed. Review the current update and click its accept button to approve it.";
      if (onUpdateNotice !== undefined)
        onUpdateNotice({
          kind: "failure",
          appName,
          message,
          retry: () => {
            retryHeldRead.current();
          },
        });
      else toastError(message);
      return;
    }
    void save(draft, undefined, {
      answer,
      done: `${appName} updated`,
    });
  };

  if (loadError !== null)
    return (
      <div role="alert">
        {loadError}
        <Button
          type="button"
          onClick={() => {
            setReload((value) => value + 1);
          }}
        >
          Retry permissions
        </Button>
      </div>
    );
  if (view === null)
    return retired ? (
      <p role="status">{message}</p>
    ) : (
      <LoadingState message="Loading permissions…" />
    );
  // The App wrote its own name, so every sentence here quotes it.
  const name = quotedAppName(view.appName);
  const authority = {
    ...view.permissions.authority,
    approvedGrants: [...draft].flatMap(([capability, grant]) =>
      grant === null
        ? []
        : [{ capability, capabilityApproved: true as const, ...grant }],
    ),
  };
  const screen = permissionScreen({
    ...view.permissions,
    authority,
    resources: view.resources,
    canEdit: view.canEdit,
  });
  const baseline = permissionScreen({
    ...view.permissions,
    resources: view.resources,
    canEdit: view.canEdit,
  });
  const disabled = !screen.canEdit || saving || uncertain || retired;
  const edit = (change: PermissionEdit) => {
    setDraft((current) =>
      editPermissions(current, change, view.permissions.declaredOperations),
    );
  };
  const shell = screen.groups
    .flatMap((group) => group.switches)
    .find((column) => column.capability === "team.shell");
  const shellChanged = changes.some(
    (change) => change.capability === "team.shell",
  );
  const groups = screen.groups.filter((group) => group.id !== "shell");
  const pending = baseline.pending.filter(
    (capability) => capability !== "team.shell",
  );
  const context: GrantRowContext = {
    disabled,
    appCalls: view.appCalls,
    describedBy: (capability) => `${describeId}-${capability}`,
    edit,
  };
  const rowsOf = (items: readonly PermissionGroup[]) =>
    items.flatMap((group) => groupRows(context, group));
  const needsOk = (group: PermissionGroup) =>
    [...group.columns, ...group.switches].some((column) =>
      pending.some((item) => item === column.capability),
    );
  // The split is fixed on first sight, so rows never move under the cursor.
  asked.current ??= new Set(groups.filter(needsOk).map((group) => group.id));
  const askedIds = asked.current;
  const first = rowsOf(
    askedIds.size > 0 ? groups.filter((g) => askedIds.has(g.id)) : groups,
  );
  const later =
    askedIds.size > 0 ? rowsOf(groups.filter((g) => !askedIds.has(g.id))) : [];
  const showFooter =
    (groups.length > 0 && !shellChanged) || uncertain || refreshNeeded;
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Toaster id={describeId} />
      {!screen.canEdit && <p>Only an owner can change these permissions.</p>}
      {view.updateError !== undefined && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            minHeight: 28,
          }}
        >
          <span>Waiting update unavailable</span>
          <Button
            type="button"
            size="xs"
            disabled={saving || changes.length > 0}
            onClick={() => {
              setReload((value) => value + 1);
            }}
          >
            Retry
          </Button>
        </div>
      )}
      {updatePhase !== null && (
        <AppUpdateProgress phase={updatePhase} failed={updateFailed} />
      )}
      {view.update !== null && (
        <AppUpdateCard
          kind="held"
          appName={view.appName}
          needsActivation={view.updateNeedsActivation === true}
          update={view.update}
          canDecide={screen.canEdit}
          disabled={disabled || changes.length > 0}
          onDecide={(decision) => {
            if (view.update === null) return;
            const { releaseId, state, declaredOperationsDigest, asksDigest } =
              view.update;
            void save(draft, undefined, {
              answer: {
                decision,
                releaseId,
                state,
                declaredOperationsDigest,
                asksDigest,
              },
              done:
                decision === "accept"
                  ? `${name} updated`
                  : view.update.followsDefault === true
                    ? `${name} will not take this update`
                    : `${name} stays on its current version`,
            });
          }}
        />
      )}
      {pending.length > 0 && (
        <Alert
          tone="warning"
          density="compact"
          title={`${String(pending.length)} ${pending.length === 1 ? "permission needs" : "permissions need"} your OK`}
          action={
            screen.canEdit ? (
              <Button
                type="button"
                size="xs"
                variant="primary"
                disabled={disabled || shellChanged}
                onClick={() => {
                  const allowed = new Map(draft);
                  for (const capability of pending) {
                    const declared =
                      view.permissions.declaredOperations.capabilities.find(
                        (row) => row.capability === capability,
                      );
                    if (declared === undefined) continue;
                    const resources = allowed.get(capability)?.resources;
                    allowed.set(capability, {
                      operations: declared.operations,
                      resources:
                        resources !== undefined && resources.length > 0
                          ? resources
                          : "tenant-scope",
                    });
                  }
                  setDraft(allowed);
                  const abilities = new Intl.ListFormat("en", {
                    style: "long",
                    type: "conjunction",
                  }).format(
                    pending.map((capability) => {
                      const label = permissionCatalog[capability].label;
                      return label.charAt(0).toLowerCase() + label.slice(1);
                    }),
                  );
                  void save(allowed, `${name} can now ${abilities}.`);
                }}
              >
                {pending.length === 1 ? "Allow" : "Allow all"}
              </Button>
            ) : undefined
          }
        />
      )}
      {shell !== undefined && (
        <ShellPermissionRow
          column={shell}
          changed={shellChanged}
          otherChanges={changes.length > 1}
          disabled={disabled}
          onToggle={() => {
            edit({
              kind: "switch",
              capability: "team.shell",
              on: !shell.on,
            });
          }}
          onCancel={() => {
            setDraft((current) =>
              new Map(current).set(
                "team.shell",
                draftOf(view.permissions.authority).get("team.shell") ?? null,
              ),
            );
          }}
        />
      )}
      {first.length > 0 && (
        <PermissionGrid
          caption={`${name} permissions`}
          headings={gridHeadings}
          sections={[
            {
              id: "first",
              label:
                later.length > 0 ? `${name} asks for` : `${name} permissions`,
              rows: first,
            },
            ...(later.length > 0
              ? [
                  {
                    id: "later",
                    label: `Other permissions · ${String(later.length)}`,
                    rows: later,
                    collapse: { open: otherOpen, onOpenChange: setOtherOpen },
                  },
                ]
              : []),
          ]}
        />
      )}
      <div className="sr-only">
        {groups
          .flatMap((group) => [...group.columns, ...group.switches])
          .map((column) => (
            <p
              key={column.capability}
              id={`${describeId}-${column.capability}`}
            >
              {column.description}
              {column.warning === null ? "" : ` ${column.warning}`}
            </p>
          ))}
      </div>
      {screen.groups.length === 0 && <p>This App requests no permissions.</p>}
      {message !== null && !showFooter && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
      {showFooter && (
        <FormFooter divider={false}>
          {refreshNeeded && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={saving}
              onClick={() => void retryRefresh()}
            >
              Retry screen refresh
            </Button>
          )}
          {(changes.length > 0 || saving || uncertain) && (
            <Button
              type="submit"
              variant="primary"
              disabled={saving || retired || !screen.canEdit}
            >
              {saving
                ? "Saving…"
                : uncertain
                  ? "Review current permissions"
                  : "Save permissions"}
            </Button>
          )}
        </FormFooter>
      )}
    </Form>
  );
}

/** Shell is a single approval, not a resource/verb matrix. Confirmation still
 * submits the editor's whole draft through its one atomic save. */
function ShellPermissionRow({
  column,
  changed,
  otherChanges,
  disabled,
  onToggle,
  onCancel,
}: {
  column: PermissionColumn & Readonly<{ on: boolean }>;
  changed: boolean;
  otherChanges: boolean;
  disabled: boolean;
  onToggle: () => void;
  onCancel: () => void;
}) {
  const { on } = column;
  return (
    <Card variant="outline" density="compact" aria-label="Shell permissions">
      <CardContent>
        <DataList density="compact">
          <DataRow
            style={{
              gridTemplateColumns: "20px minmax(0, 1fr) auto",
              alignItems: "center",
              gap: "var(--spacing-sm)",
              padding: 0,
              minHeight: 36,
            }}
          >
            <Sigil name={column.sigil} size={20} />
            <strong>{column.caption}</strong>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--spacing-sm)",
              }}
            >
              <Status
                size="compact"
                glyph="dot"
                tone={changed ? "warning" : on ? "success" : "neutral"}
                aria-label={
                  changed
                    ? "Shell change not saved"
                    : on
                      ? "Shell allowed"
                      : "Shell not allowed"
                }
              />
              <Button
                type="button"
                size="xs"
                variant={changed || !on ? "outline" : "ghost-destructive"}
                disabled={disabled}
                onClick={changed ? onCancel : onToggle}
              >
                {changed ? "Cancel" : on ? "Revoke" : "Allow"}
              </Button>
            </div>
          </DataRow>
        </DataList>
        <p
          style={{
            margin: 0,
            color: "var(--stipe-fg-muted)",
            fontSize: "var(--text-sm)",
          }}
        >
          <span style={{ display: "block" }}>{column.description}</span>
          {column.warning}
        </p>
        {changed && (
          <FormFooter
            divider={false}
            status={
              otherChanges
                ? "Save all permission edits, including Shell access?"
                : on
                  ? "Allow Shell full access?"
                  : "Revoke Shell access?"
            }
          >
            <Button
              type="submit"
              size="xs"
              variant="outline"
              disabled={disabled}
            >
              {otherChanges
                ? "Save permissions"
                : on
                  ? "Confirm allow"
                  : "Confirm revoke"}
            </Button>
          </FormFooter>
        )}
      </CardContent>
    </Card>
  );
}
