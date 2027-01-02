import { z } from "zod";
import { CloudBrowserTimeout, CloudBrowserUpstreamError } from "./errors.js";
import {
  cloudBrowserBounds,
  type BinaryResult,
  type SnapshotResult,
} from "./operations.js";
import type { CdpClient, Json } from "./cdp-client.js";

/**
 * Drive one page of a connected session through a closed set of CDP methods
 * (navigate/snapshot/click/type/press/scroll/screenshot/pdf). Internal to the
 * module: callers have already checked lease ownership and URL egress policy.
 * The session-create response shape was confirmed by the live workerd smoke
 * on 2026-10-03; see `test/browser/cdp-client.test.ts`.
 */

const targetSchema = z.object({
  targetId: z.string(),
  type: z.string(),
  browserContextId: z.string().optional(),
});
const getTargetsResultSchema = z.object({ targetInfos: z.array(targetSchema) });
const attachResultSchema = z.object({ sessionId: z.string() });
const navigateResultSchema = z.object({
  frameId: z.string().optional(),
  errorText: z.string().optional(),
});
const navigationHistorySchema = z.object({
  currentIndex: z.number().int(),
  entries: z.array(z.object({ url: z.string(), title: z.string().optional() })),
});
// Private work ceilings, not product limits. CDP has already decoded JSON;
// reject oversized arrays before Zod walks their elements. Real pages give
// several nodes per piece of text: a Wikipedia article measured 9,000 nodes and
// the HTML spec's input page 34,000 nodes with 700,000 characters.
const snapshotWork = {
  nodes: 65_536,
  edges: 131_072,
  text: 4_194_304,
  controls: 512,
  /** Least charge of one comparison, so many tiny ones are bounded too. */
  comparison: 16,
  comparisons: 268_435_456,
};
function boundedArray<T extends z.ZodType>(element: T, max: number) {
  return z
    .custom<unknown[]>((value) => Array.isArray(value) && value.length <= max)
    .pipe(z.array(element));
}
const axValueSchema = z.object({ value: z.unknown().optional() }).optional();
// Chromium reports a number field's value as a number.
const secretSchema = z.union([z.string(), z.number().transform(String)]);
const axNodeSchema = z.object({
  nodeId: z.string().max(256).optional(),
  childIds: boundedArray(z.string().max(256), snapshotWork.edges).optional(),
  backendDOMNodeId: z.number().optional(),
  role: axValueSchema,
  name: axValueSchema,
  value: axValueSchema,
  ignored: z.boolean().optional(),
  properties: boundedArray(
    z.object({ name: z.string().max(256) }),
    64,
  ).optional(),
});
const axTreeSchema = z.object({
  nodes: boundedArray(z.unknown(), snapshotWork.nodes),
});
const capturedDataSchema = z.object({ data: z.string() });

export type Page = Readonly<{
  client: CdpClient;
  cdpSessionId: string;
  /** The attached page target, so observers can tell it from pages it opens. */
  targetId: string;
}>;

/**
 * Attach to the session's first page target (or a new blank one). Only the
 * Page domain is enabled. Accessibility stays off: on Chrome for Testing 126
 * (miniflare's local browser) an enabled Accessibility domain can leave a
 * loaded page's renderer answering no renderer-side command, and
 * `Accessibility.getFullAXTree` answers without it.
 */
export async function attachPage(client: CdpClient): Promise<Page> {
  const targets = getTargetsResultSchema.parse(
    await client.call("Target.getTargets", {}),
  );
  const targetId =
    targets.targetInfos.find(
      (target) =>
        target.type === "page" &&
        (client.browserContextId === undefined ||
          target.browserContextId === client.browserContextId),
    )?.targetId ??
    z
      .object({ targetId: z.string() })
      .parse(
        await client.call(
          "Target.createTarget",
          client.browserContextId === undefined
            ? { url: "about:blank" }
            : { url: "about:blank", browserContextId: client.browserContextId },
        ),
      ).targetId;
  const { sessionId: cdpSessionId } = attachResultSchema.parse(
    await client.call("Target.attachToTarget", { targetId, flatten: true }),
  );
  await client.call("Page.enable", {}, { sessionId: cdpSessionId });
  return { client, cdpSessionId, targetId };
}

export type PageLocation = Readonly<{ url: string; title: string | null }>;

/** The page's current history entry. */
export async function pageLocation(
  { client, cdpSessionId }: Page,
  fallbackUrl: string,
): Promise<PageLocation> {
  const history = navigationHistorySchema.parse(
    await client.call(
      "Page.getNavigationHistory",
      {},
      { sessionId: cdpSessionId },
    ),
  );
  const current = history.entries[history.currentIndex];
  return { url: current?.url ?? fallbackUrl, title: current?.title ?? null };
}

/** Navigate to an already policy-checked URL and wait for its load event. */
export async function navigatePage(
  page: Page,
  url: URL,
  timeoutMs: number,
): Promise<PageLocation> {
  const { client, cdpSessionId } = page;
  // Listen before navigating so a fast load is not missed; a navigation that
  // fails never leaves a pending wait behind.
  const load = { fired: false, notify: (): void => undefined };
  const stop = client.on("Page.loadEventFired", (_params, sessionId) => {
    if (sessionId !== cdpSessionId) return;
    load.fired = true;
    load.notify();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = navigateResultSchema.parse(
      await client.call(
        "Page.navigate",
        { url: url.href },
        { sessionId: cdpSessionId },
      ),
    );
    if (result.errorText !== undefined)
      throw new CloudBrowserUpstreamError({
        op: "navigate",
        status: null,
        message: result.errorText,
      });
    await new Promise<void>((resolve, reject) => {
      if (load.fired) {
        resolve();
        return;
      }
      load.notify = resolve;
      timer = setTimeout(() => {
        reject(
          new CloudBrowserTimeout({ op: "Page.loadEventFired", timeoutMs }),
        );
      }, timeoutMs);
    });
    return await pageLocation(page, url.href);
  } finally {
    stop();
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Built once: a page has tens of thousands of nodes, and this blocks the host.
const axTextSchema = z.string().min(1);
function axText(value: unknown): string | null {
  const parsed = axTextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const sensitiveAutocomplete = [
  "current-password",
  "new-password",
  "one-time-code",
  "cc-name",
  "cc-given-name",
  "cc-additional-name",
  "cc-family-name",
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-type",
];
const elementSchema = z.object({
  node: z.object({
    localName: z.string(),
    attributes: boundedArray(z.string(), 1_024).optional(),
  }),
});

// CDP's accessibility tree omits HTML attributes. Inspect only the element
// behind an editable control. Ignore its entire text subtree when masked.
async function sensitiveControl(
  { client, cdpSessionId }: Page,
  backendNodeId: number | undefined,
  signal: AbortSignal,
) {
  if (backendNodeId === undefined) return true;
  const parsed = elementSchema.safeParse(
    await client.call(
      "DOM.describeNode",
      { backendNodeId, depth: 0 },
      { sessionId: cdpSessionId, signal },
    ),
  );
  if (!parsed.success) return null;
  const { node } = parsed.data;
  const attributes = node.attributes ?? [];
  for (let i = 0; i < attributes.length; i += 2) {
    const value = attributes[i + 1]?.toLowerCase() ?? "";
    if (attributes[i] === "type" && value === "password") return true;
    if (
      attributes[i] === "autocomplete" &&
      value.split(/\s+/u).some((token) => sensitiveAutocomplete.includes(token))
    )
      return true;
  }
  return false;
}

// Only a boolean leaves the page. Unknown focus (including an iframe) stays hidden.
export async function hideInput(
  { client, cdpSessionId }: Page,
  signal: AbortSignal,
): Promise<boolean> {
  const reply = await client.call(
    "Runtime.evaluate",
    {
      expression: `(() => {
        let field = document.activeElement;
        while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
        return !(field instanceof HTMLInputElement) || field.type === "password" ||
          field.autocomplete.toLowerCase().split(/\\s+/).some(token=>${JSON.stringify(sensitiveAutocomplete)}.includes(token));
      })()`,
      returnByValue: true,
      throwOnSideEffect: true,
    },
    { sessionId: cdpSessionId, signal },
  );
  return !z
    .object({
      result: z.object({ type: z.literal("boolean"), value: z.literal(false) }),
    })
    .safeParse(reply).success;
}

type AxNode = z.output<typeof axNodeSchema>;

/** The page's whole accessibility tree, or `null` past a work ceiling. */
async function readTree(
  { client, cdpSessionId }: Page,
  signal: AbortSignal,
): Promise<AxNode[] | null> {
  signal.throwIfAborted();
  const parsed = axTreeSchema.safeParse(
    await client.call(
      "Accessibility.getFullAXTree",
      {},
      { sessionId: cdpSessionId, signal },
    ),
  );
  signal.throwIfAborted();
  if (!parsed.success) return null;
  const nodes: AxNode[] = [];
  let edges = 0;
  let textLength = 0;
  for (const raw of parsed.data.nodes) {
    const node = axNodeSchema.safeParse(raw);
    if (!node.success) return null;
    const { childIds, role, name, value } = node.data;
    edges += childIds?.length ?? 0;
    for (const text of [role, name, value])
      textLength += axText(text?.value)?.length ?? 0;
    if (edges > snapshotWork.edges || textLength > snapshotWork.text)
      return null;
    nodes.push(node.data);
  }
  return nodes;
}

const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

const fieldRoles = ["textbox", "searchbox", "spinbutton", "combobox"];

/** Whether a person can fill this node, or it shows a value they chose. */
function isField(node: AxNode): boolean {
  return (
    axText(node.value?.value) !== null ||
    node.properties?.some((property) => property.name === "editable") ===
      true ||
    fieldRoles.includes(axText(node.role?.value) ?? "")
  );
}

/** What a snapshot must not show. */
type ProtectedText = Readonly<{
  /** Fields whose own value is withheld. */
  fields: ReadonlySet<AxNode>;
  /** Ids of the nodes inside those fields, which are left out. */
  inside: ReadonlySet<string>;
  /** Their text, which a label elsewhere can repeat. */
  secrets: ReadonlySet<string>;
}>;

/**
 * Collect protected values and descendants across the entire tree, because a
 * label can precede the field it references. `null` when that is not certain.
 */
async function protectedText(
  page: Page,
  nodes: readonly AxNode[],
  maskInputs: boolean,
  signal: AbortSignal,
): Promise<ProtectedText | null> {
  const fields = new Set<AxNode>();
  const inside = new Set<string>();
  const secrets = new Set<string>();
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  function remember(text: z.output<typeof axValueSchema>) {
    const parsed = secretSchema.safeParse(text?.value);
    const secret = parsed.success ? normalize(parsed.data) : "";
    // A blank value is inside every name.
    if (secret !== "") secrets.add(secret);
  }
  function protect(field: AxNode) {
    fields.add(field);
    remember(field.value);
    // A native select's popup lists the page's own choices; the chosen one is
    // the control's value. Its choices stay unprinted but are not secrets.
    const pending = (field.childIds ?? []).map((id) => ({
      id,
      choices: false,
    }));
    for (let next = pending.pop(); next; next = pending.pop()) {
      if (inside.has(next.id)) continue;
      inside.add(next.id);
      const child = byId.get(next.id);
      const choices =
        next.choices || axText(child?.role?.value) === "MenuListPopup";
      if (!choices) remember(child?.name);
      for (const id of child?.childIds ?? []) pending.push({ id, choices });
    }
  }
  const candidates = nodes.filter(isField);
  for (const [index, node] of candidates.entries()) {
    if (!maskInputs) {
      if (index >= snapshotWork.controls) return null;
      const sensitive = await sensitiveControl(
        page,
        node.backendDOMNodeId,
        signal,
      );
      signal.throwIfAborted();
      if (sensitive === null) return null;
      if (!sensitive) continue;
    }
    protect(node);
  }
  return { fields, inside, secrets };
}

/** Hides any text that holds a secret; `exhausted` past the work ceiling. */
function createRedactor(secrets: ReadonlySet<string>) {
  // Shortest first, so a text stops at the first secret too long to be in it.
  // One or two letters or digits match a whole word only, or a quantity of "1"
  // would hide every name that holds a 1.
  const ordered = [...secrets]
    .sort((a, b) => a.length - b.length)
    .map((secret) => ({ secret, word: /^[a-z0-9]{1,2}$/iu.test(secret) }));
  let work = 0;
  function holdsSecret(text: string): boolean {
    let words: Set<string> | undefined;
    for (const { secret, word } of ordered) {
      if (secret.length > text.length) return false;
      // Charge a conservative substring-comparison bound before doing it,
      // including long values and comparisons that do not match.
      work += snapshotWork.comparison + text.length * secret.length;
      if (work > snapshotWork.comparisons) return true;
      if (word) words ??= new Set(text.split(/[^\p{L}\p{N}]+/u));
      if (word ? words?.has(secret) : text.includes(secret)) return true;
    }
    return false;
  }
  return {
    redact: (text: string | null) =>
      text !== null && holdsSecret(normalize(text)) ? "[hidden]" : text,
    exhausted: () => work > snapshotWork.comparisons,
  };
}

/**
 * The page as bounded text. Inspects the complete tree before any output, and
 * withholds the whole page, never showing part of it, when it cannot be sure
 * what to hide.
 */
export async function snapshotPage(
  page: Page,
  leaseId: string,
  signal: AbortSignal,
  maskInputs: boolean,
): Promise<SnapshotResult> {
  const withheld = { leaseId, tree: "[hidden]", truncated: true };
  const nodes = await readTree(page, signal);
  if (nodes === null) return withheld;
  const found = await protectedText(page, nodes, maskInputs, signal);
  if (found === null) return withheld;
  const { redact, exhausted } = createRedactor(found.secrets);
  const lines: string[] = [];
  let joinedLength = 0;
  let truncated = false;
  for (const node of nodes) {
    if (node.nodeId !== undefined && found.inside.has(node.nodeId)) continue;
    if (node.ignored === true) continue;
    const role = axText(node.role?.value);
    const name = redact(axText(node.name?.value));
    const value = found.fields.has(node)
      ? "[hidden]"
      : redact(axText(node.value?.value));
    if (exhausted()) return withheld;
    if (role === null && name === null) continue;
    const line = [role, name, value]
      .filter((part) => part !== null)
      .join(" · ");
    if (joinedLength + line.length > cloudBrowserBounds.maxSnapshotBytes) {
      truncated = true;
      break;
    }
    joinedLength += (lines.length === 0 ? 0 : 1) + line.length;
    lines.push(line);
  }
  return { leaseId, tree: lines.join("\n"), truncated };
}

export async function clickPage(
  { client, cdpSessionId }: Page,
  x: number,
  y: number,
  signal: AbortSignal,
): Promise<void> {
  const options = { sessionId: cdpSessionId, signal };
  for (const type of ["mousePressed", "mouseReleased"])
    await client.call(
      "Input.dispatchMouseEvent",
      { type, x, y, button: "left", clickCount: 1 },
      options,
    );
}

export async function typePage(
  { client, cdpSessionId }: Page,
  text: string,
  signal: AbortSignal,
): Promise<void> {
  await client.call(
    "Input.insertText",
    { text },
    { sessionId: cdpSessionId, signal },
  );
}

// Chromium uses the virtual key for default actions such as moving focus.
const virtualKeys = new Map([
  ["Tab", 9],
  ["Enter", 13],
  ["Escape", 27],
  ["Backspace", 8],
]);

type KeyEvent = {
  type: string;
  key: string;
  code?: string;
  windowsVirtualKeyCode?: number;
  modifiers?: number;
  text?: string;
};

export async function pressPage(
  { client, cdpSessionId }: Page,
  key: string,
  signal: AbortSignal,
): Promise<void> {
  const options = { sessionId: cdpSessionId, signal };
  const shifted = key === "Shift+Tab";
  const name = shifted ? "Tab" : key;
  const code = virtualKeys.get(name);
  for (const type of ["keyDown", "keyUp"]) {
    const event: KeyEvent = { type, key: name };
    if (code !== undefined) {
      event.code = name;
      event.windowsVirtualKeyCode = code;
      event.modifiers = shifted ? 8 : 0;
    }
    if (name === "Enter" && type === "keyDown") event.text = "\r";
    await client.call("Input.dispatchKeyEvent", event, options);
  }
}

export async function scrollPage(
  { client, cdpSessionId }: Page,
  deltaX: number,
  deltaY: number,
  signal: AbortSignal,
): Promise<void> {
  await client.call(
    "Input.dispatchMouseEvent",
    { type: "mouseWheel", x: 1, y: 1, deltaX, deltaY },
    { sessionId: cdpSessionId, signal },
  );
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function capture(
  { client, cdpSessionId }: Page,
  input: Readonly<{
    op: "screenshot" | "pdf";
    method: string;
    params: Readonly<Record<string, Json>>;
    maxBytes: number;
    contentType: string;
  }>,
  leaseId: string,
  signal: AbortSignal,
): Promise<BinaryResult> {
  const result = capturedDataSchema.parse(
    await client.call(input.method, input.params, {
      sessionId: cdpSessionId,
      signal,
    }),
  );
  const bytes = decodeBase64(result.data);
  if (bytes.byteLength > input.maxBytes)
    throw new CloudBrowserUpstreamError({
      op: input.op,
      status: null,
      message: `The ${input.op} exceeds the 8 MiB bound`,
    });
  return { leaseId, bytes, contentType: input.contentType };
}

export function screenshotPage(
  page: Page,
  leaseId: string,
  signal: AbortSignal,
): Promise<BinaryResult> {
  return capture(
    page,
    {
      op: "screenshot",
      method: "Page.captureScreenshot",
      params: { format: "png" },
      maxBytes: cloudBrowserBounds.maxScreenshotBytes,
      contentType: "image/png",
    },
    leaseId,
    signal,
  );
}

export function pdfPage(
  page: Page,
  leaseId: string,
  signal: AbortSignal,
): Promise<BinaryResult> {
  return capture(
    page,
    {
      op: "pdf",
      method: "Page.printToPDF",
      params: {},
      maxBytes: cloudBrowserBounds.maxPdfBytes,
      contentType: "application/pdf",
    },
    leaseId,
    signal,
  );
}
