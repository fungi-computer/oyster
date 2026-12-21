import { Alert } from "@fungi.computer/caps/components/alert";
import { Button } from "@fungi.computer/caps/components/button";
import type { HeldUpdateView } from "@fungi.computer/nacre/app-directory";
import type { ReactNode } from "react";
import { quotedAppName } from "../apps/held-updates.js";

/**
 * What declining means. An App that follows its platform's default still gets
 * that default's later versions, so the card never says it stays as it is.
 */
const words = (name: string, follows: boolean, canDecide: boolean) => {
  const who = canDecide ? "you choose" : "an owner or admin chooses";
  return follows
    ? {
        declined: `You declined an update to ${name}. It still gets its usual updates.`,
        waiting: `This update waits until ${who}. The App still gets its usual updates.`,
        decline: "Decline this update",
      }
    : {
        declined: `You kept the current version of ${name}. An update is available.`,
        waiting: `The current version keeps running until ${who}.`,
        decline: "Keep current version",
      };
};

/** Lines one ask shows at once; the rest stay on the card, behind their count. */
const visibleLines = 5;
const lineList = { listStyle: "circle", margin: 0, paddingLeft: "1rem" };

/** A bounded list that never drops a line: the owner can open every one. */
function NewLines({
  intro,
  lines,
}: Readonly<{
  intro: string;
  lines: readonly Readonly<{ key: string; detail: ReactNode }>[];
}>) {
  if (lines.length === 0) return null;
  const items = (shown: typeof lines) => (
    <ul style={lineList}>
      {shown.map(({ key, detail }) => (
        <li key={key}>{detail}</li>
      ))}
    </ul>
  );
  const rest = lines.slice(visibleLines);
  return (
    <div>
      {intro}
      {items(lines.slice(0, visibleLines))}
      {rest.length > 0 && (
        <details>
          <summary>{`Show ${String(rest.length)} more`}</summary>
          <div style={{ maxHeight: "12rem", overflowY: "auto" }}>
            {items(rest)}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * The one card for an App update that asks for more access: everything it adds,
 * and a decision on the whole update. Once declined it stays, quietly, so
 * the update can still be taken but never asks again by itself.
 */
export function AppUpdateCard({
  appName,
  update,
  canDecide,
  disabled,
  onDecide,
  needsActivation = false,
}: Readonly<{
  appName: string;
  update: HeldUpdateView;
  canDecide: boolean;
  disabled: boolean;
  onDecide: (decision: "accept" | "decline") => void;
  needsActivation?: boolean;
}>) {
  const name = quotedAppName(appName);
  const declined = update.state === "declined";
  const copy = words(name, update.followsDefault === true, canDecide);
  const accept = (
    <Button
      type="button"
      size="xs"
      variant={declined ? "outline" : "primary"}
      disabled={disabled}
      onClick={() => {
        onDecide("accept");
      }}
    >
      {needsActivation ? "Retry update" : "Update and allow"}
    </Button>
  );
  return (
    <Alert
      role="region"
      aria-label={`${name} update`}
      tone={declined ? "neutral" : "info"}
      title={
        needsActivation
          ? `The new version of ${name} needs to finish starting`
          : declined
            ? copy.declined
            : `An update to ${name} asks for more access`
      }
      {...(!declined && {
        description: needsActivation
          ? "Oyster selected this version but did not confirm it started. Retry to finish switching over."
          : copy.waiting,
      })}
      action={declined && canDecide ? accept : undefined}
    >
      <ul style={{ listStyle: "disc", margin: 0, paddingLeft: "1rem" }}>
        {update.asks.map((ask) => (
          <li key={ask.label}>
            <strong>{ask.label}</strong>: {ask.description}
            {ask.warning === null ? "" : ` ${ask.warning}`}
            <NewLines
              intro="New:"
              lines={ask.details.map((detail) => ({ key: detail, detail }))}
            />
            <NewLines
              intro="New calls, as this App names them:"
              lines={ask.calls.map(({ appId, method }, index) => ({
                key: `${String(index)} ${appId} ${method}`,
                detail: (
                  <code style={{ overflowWrap: "anywhere" }}>
                    {appId} {method}
                  </code>
                ),
              }))}
            />
          </li>
        ))}
      </ul>
      {!declined && canDecide && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "0.5rem",
            marginTop: "0.5rem",
          }}
        >
          {accept}
          {!needsActivation && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                onDecide("decline");
              }}
            >
              {copy.decline}
            </Button>
          )}
        </div>
      )}
    </Alert>
  );
}
