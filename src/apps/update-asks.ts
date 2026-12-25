import type { HeldUpdateView } from "@fungi.computer/nacre/app-directory";
import { sha256DigestSchema } from "@fungi.computer/puffball/effect";
import { sha256 } from "../release.js";
import {
  operationLabel,
  permissionCatalog,
} from "@fungi.computer/nacre/app-permissions";
import {
  plainAppText,
  type AnsweredUpdate,
  type UpdateDecision,
} from "@fungi.computer/nacre/app-permissions";
import {
  ownerCodec,
  updateAsks,
  type DecidedByHand,
  type ApprovedGrant,
  type DeclaredOperations,
  type UpdateAsk,
} from "@fungi.computer/nacre/app-permissions";
import { appCallOperationParts } from "./operations.js";

/** What each added call gets the App, never its operation id. */
function operationLines(operations: readonly string[]): string[] {
  const lines = new Set<string>();
  let unnamed = 0;
  for (const operation of operations) {
    const label = operationLabel(operation);
    if (label !== null) lines.add(label);
    else unnamed += 1;
  }
  if (unnamed > 0)
    lines.add(
      unnamed === 1
        ? "Do one more thing under this permission"
        : `Do ${String(unnamed)} more things under this permission`,
    );
  return [...lines];
}

/** A name with nothing left to show. */
const unreadableName = "\uFFFD";

/** The asks in the permission catalog's words; what an App named stays apart. */
function askLines(asks: readonly UpdateAsk[]): HeldUpdateView["asks"] {
  return asks.map(({ capability, operations, added }) => {
    const { label, description, warning } = permissionCatalog[capability];
    const calls = operations.flatMap((operation) => {
      const call = appCallOperationParts(operation);
      return call === null
        ? []
        : [
            {
              appId: plainAppText(call.appId) || unreadableName,
              method: plainAppText(call.method) || unreadableName,
            },
          ];
    });
    return {
      label,
      description,
      warning,
      // A new permission is its description; more of an approved one is only
      // clear by name.
      details: added
        ? []
        : operationLines(
            operations.filter(
              (operation) => appCallOperationParts(operation) === null,
            ),
          ),
      calls,
    };
  });
}

/** One update described against the running version: the card and the answer both read this. */
export type DescribedUpdate = Readonly<{
  running: DeclaredOperations | null;
  asks: readonly UpdateAsk[];
  view: HeldUpdateView;
}>;

/**
 * What a held update adds and how a person reads it. A host describes it again
 * when the answer arrives; {@link answersUpdate} then refuses an answer to
 * anything but this exact list.
 */
export async function describeUpdate(
  held: AnsweredUpdate,
  approvedGrants: readonly ApprovedGrant[],
  running: DeclaredOperations | null,
  next: DeclaredOperations,
  byHand?: DecidedByHand,
): Promise<DescribedUpdate> {
  const asks = updateAsks(approvedGrants, running, next, byHand);
  return {
    running,
    asks,
    view: {
      releaseId: held.releaseId,
      state: held.state,
      declaredOperationsDigest: next.digest,
      asksDigest: ownerCodec(sha256DigestSchema).parse(
        await sha256(
          new TextEncoder().encode(
            JSON.stringify(
              asks.map(({ capability, operations, added }) => [
                capability,
                added,
                operations,
              ]),
            ),
          ),
        ),
      ),
      asks: askLines(asks),
    },
  };
}

/** Whether a person's answer is to this update exactly as it is now. */
export const answersUpdate = (
  decision: Omit<UpdateDecision, "decision">,
  { view }: DescribedUpdate,
): boolean =>
  decision.releaseId === view.releaseId &&
  decision.state === view.state &&
  decision.declaredOperationsDigest === view.declaredOperationsDigest &&
  decision.asksDigest === view.asksDigest;
