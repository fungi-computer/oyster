import { AppError } from "@fungi.computer/agar";
import type {
  AppComputerTerminal,
  ComputerTerminalSize,
  ComputerTerminalInformation,
} from "@fungi.computer/agar/computer";
import {
  type computerTerminal,
  computerTerminalInformationSchema,
} from "@fungi.computer/agar/computer";
import { LONG, nanoid } from "@fungi.computer/cairn";
import { RpcTarget } from "@fungi.computer/capnweb";
import type * as z from "zod";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/** Current host admission for the Computer captured when the terminal opened. */
export type ComputerTerminalSelection = Readonly<{
  computerId: string | null;
  terminalUrl: string | null;
}>;

/** Host admission on connection and lease renewal; unleased input rechecks it. */
export type ComputerTerminalAccess = ((
  signal: AbortSignal,
) => Promise<ComputerTerminalSelection>) & {
  /** Current admission deadline, when the host uses expiring leases. */
  leaseExpiresAt?: () => number | null;
  /** Cached hosts must drop their admission when the resource reports revoked access. */
  invalidate?: () => void;
};

/** Host transport construction; the shared protocol owns PTY session identity. */
export type ComputerTerminalConnect = (
  terminalUrl: string,
  input: ComputerTerminalSize & Readonly<{ session: string }>,
) => WebSocket;

/** Host policy and browser lifetime surrounding the retained PTY protocol. */
export type ComputerTerminalHostOptions = Readonly<{
  terminalUrl: string;
  computerId: string | null;
  /** Trusted App-window lifetime, retained across host reconfiguration. */
  sessionScope?: AbortSignal | undefined;
  hostWindow: Readonly<{
    /** Schedule a reconnect or admission lease check. */
    setTimeout: (callback: () => void, delayMs: number) => number;
    /** Cancel a pending reconnect or admission lease check. */
    clearTimeout: (timer: number) => void;
  }>;
  ensureAccess: ComputerTerminalAccess;
  connect: ComputerTerminalConnect;
  mountSignal: AbortSignal | undefined;
}>;

const terminalControlEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    information: computerTerminalInformationSchema,
  }),
  Schema.Struct({ type: Schema.Literal("exit") }),
  Schema.Struct({ type: Schema.Literal("error"), message: Schema.String }),
]);
const terminalFrameSchema = Schema.Union([
  Schema.fromJsonString(terminalControlEventSchema),
  Schema.instanceOf(ArrayBuffer),
  Schema.instanceOf(Blob),
  Schema.instanceOf(Uint8Array),
]);
type TerminalFrame = (typeof terminalFrameSchema)["Type"];
const decodeTerminalFrame = Schema.decodeUnknownSync(terminalFrameSchema);
const terminalFailureSchema = Schema.toType(Schema.Defect()).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (failure) => String(failure),
      encode: (message) => message,
    }),
  ),
);
const decodeTerminalFailure = Schema.decodeUnknownSync(terminalFailureSchema);
type TerminalFailureInput = (typeof terminalFailureSchema)["Encoded"];

/**
 * The typed failure for a terminal that could not be reached or kept. A typed
 * App error says what it is and passes through. A fetch that never reached its
 * server (a TypeError) is the Hub not answering, so asking again is right. A
 * closed window is a disconnect. Anything else (a revoked permission, a reply
 * that did not decode) is final: retrying would repeat it.
 */
function terminalFailure(
  error: TerminalFailureInput,
  closed: boolean,
): AppError {
  if (error instanceof AppError) return error;
  const message = decodeTerminalFailure(error);
  if (closed)
    return new AppError(message, {
      code: "DISCONNECTED",
      retryable: false,
      cause: error,
    });
  return new AppError(message, {
    code: "HOST_FAILURE",
    retryable: error instanceof TypeError,
    cause: error,
  });
}
/** The App window or its owner ended this terminal: a disconnect, not a refusal. */
function terminalClosed(): AppError {
  return new AppError("Computer terminal is closed", {
    code: "DISCONNECTED",
    retryable: false,
  });
}

const terminalSizeSchema = Schema.Struct({
  cols: Schema.Number.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isBetween({ minimum: 2, maximum: 500 })),
  ),
  rows: Schema.Number.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isBetween({ minimum: 2, maximum: 300 })),
  ),
});
const decodeTerminalSize = Schema.decodeUnknownSync(terminalSizeSchema);
// An App chooses its pane key, never a guest session ID from another window.
const decodeTerminalKey = Schema.decodeUnknownSync(
  Schema.NonEmptyString.pipe(
    Schema.check(Schema.isMaxLength(64)),
    Schema.check(Schema.isPattern(/^[A-Za-z0-9._-]+$/u)),
  ),
);
const decodeTerminalInput = Schema.decodeUnknownSync(
  Schema.instanceOf(Uint8Array),
);

// Match the Computer's terminal readiness probe: after the upgrade, the
// already-running guest gets no longer to identify its shell than to answer it.
const terminalReadyTimeoutMs = 10_000;
// Booting and restoring Computers are refused before terminal dispatch. This
// larger limit bounds admission and a handshake that never opens, independently
// of the guest's ready-message deadline after the upgrade.
const terminalConnectionTimeoutMs = 90_000;

const terminalScopes = new WeakMap<
  AbortSignal,
  {
    namespace: string;
    panes: Map<string, ComputerTerminalSession>;
  }
>();

/** Terminal operations and lifetime for one admitted App window. */
export type ComputerTerminalHost = {
  /** Open an admitted PTY and retain its session across transport reconnects. */
  open(
    size: ComputerTerminalSize,
    session?: string,
  ): Promise<AppComputerTerminal>;
  /** Close every terminal when the App window's host lifetime ends. */
  [Symbol.dispose](): void;
};

class ComputerTerminalHostImplementation
  extends RpcTarget
  implements z.output<typeof computerTerminal.schema>
{
  readonly #sessions = new Set<ComputerTerminalSession>();
  readonly #panes: Map<string, ComputerTerminalSession>;
  readonly #unreadySessions: string[] = [];
  readonly #namespace: string;
  readonly #terminalUrl: string;
  readonly #computerId: string | null;
  readonly #connectSocket: ComputerTerminalConnect;
  readonly #hostWindow: ComputerTerminalHostOptions["hostWindow"];
  readonly #ensureAccess: ComputerTerminalAccess;
  readonly #mountSignal: AbortSignal | undefined;
  readonly #abort = () => {
    this[Symbol.dispose]();
  };
  #disposed = false;

  constructor(options: ComputerTerminalHostOptions) {
    super();
    const scope =
      options.sessionScope ??
      options.mountSignal ??
      new AbortController().signal;
    let state = terminalScopes.get(scope);
    if (state === undefined) {
      state = { namespace: nanoid(LONG), panes: new Map() };
      terminalScopes.set(scope, state);
    }
    this.#namespace = state.namespace;
    this.#panes = state.panes;
    this.#terminalUrl = options.terminalUrl;
    this.#computerId = options.computerId;
    this.#connectSocket = options.connect;
    this.#hostWindow = options.hostWindow;
    this.#ensureAccess = options.ensureAccess;
    this.#mountSignal = options.mountSignal;
    this.#mountSignal?.addEventListener("abort", this.#abort, { once: true });
    if (this.#mountSignal?.aborted) this.#abort();
  }

  /** Open an admitted PTY and retain its session across transport reconnects. */
  async open(
    size: ComputerTerminalSize,
    key?: string,
  ): Promise<AppComputerTerminal> {
    if (this.#disposed) throw new Error("App Computer terminal is closed");
    const nextSize = decodeTerminalSize(size);
    const pane = key === undefined ? undefined : decodeTerminalKey(key);
    if (pane !== undefined) this.#panes.get(pane)?.[Symbol.dispose]();
    const session = new ComputerTerminalSession({
      sessionId:
        pane === undefined
          ? (this.#unreadySessions.shift() ?? nanoid(LONG))
          : `${this.#namespace}.${pane}`,
      retainUnready:
        pane === undefined
          ? (sessionId) => this.#unreadySessions.push(sessionId)
          : undefined,
      terminalUrl: this.#terminalUrl,
      computerId: this.#computerId,
      connect: this.#connectSocket,
      hostWindow: this.#hostWindow,
      ensureAccess: this.#ensureAccess,
      mountSignal: this.#mountSignal,
      release: (terminal) => {
        this.#sessions.delete(terminal);
        if (pane !== undefined && this.#panes.get(pane) === terminal)
          this.#panes.delete(pane);
      },
    });
    this.#sessions.add(session);
    if (pane !== undefined) this.#panes.set(pane, session);
    try {
      await session.start(nextSize);
      return session;
    } catch (error) {
      session[Symbol.dispose]();
      throw error;
    }
  }

  /** Close every terminal when the App window's host lifetime ends. */
  [Symbol.dispose](): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#mountSignal?.removeEventListener("abort", this.#abort);
    for (const session of this.#sessions) session[Symbol.dispose]();
    this.#sessions.clear();
    this.#unreadySessions.length = 0;
  }
}

/** Construct the shared terminal owner with host policy and transport edges. */
export const ComputerTerminalHost: new (
  options: ComputerTerminalHostOptions,
) => ComputerTerminalHost = ComputerTerminalHostImplementation;

class ComputerTerminalSession extends RpcTarget implements AppComputerTerminal {
  readonly #controller = new AbortController();
  readonly #abort = () => {
    this[Symbol.dispose]();
  };
  readonly #release: (terminal: ComputerTerminalSession) => void;
  readonly #retainUnready: ((sessionId: string) => void) | undefined;
  readonly #hostWindow: ComputerTerminalHostOptions["hostWindow"];
  readonly #computerId: string | null;
  readonly #connectSocket: ComputerTerminalConnect;
  readonly #ensureAccess: ComputerTerminalAccess;
  readonly #mountSignal: AbortSignal | undefined;
  readonly #output: ReadableStream<Uint8Array>;
  readonly #input: WritableStream<Uint8Array>;
  #outputController: ReadableStreamDefaultController<Uint8Array> | undefined;
  #inputController: WritableStreamDefaultController | undefined;
  #terminalUrl: string;
  #sessionId: string;
  #size: ComputerTerminalSize = { cols: 80, rows: 24 };
  #socket: WebSocket | undefined;
  #connectPromise: Promise<void> | undefined;
  #accessPromise: Promise<ComputerTerminalSelection> | undefined;
  #retryTimer: number | undefined;
  #leaseTimer: number | undefined;
  #informationTimer: number | undefined;
  // A refused peer session must never extend this session's admitted lease.
  #leaseExpiresAt: number | null | undefined;
  #attempt = 0;
  #closed = false;
  #failure: Error | undefined;
  #outputDone = false;
  #information: ComputerTerminalInformation | undefined;
  #informationWait: Promise<ComputerTerminalInformation> | undefined;
  #resolveInformation:
    ((information: ComputerTerminalInformation) => void) | undefined;
  #rejectInformation: ((error: Error) => void) | undefined;

  constructor(
    options: ComputerTerminalHostOptions & {
      release: (terminal: ComputerTerminalSession) => void;
      sessionId: string;
      retainUnready: ((sessionId: string) => void) | undefined;
    },
  ) {
    super();
    this.#sessionId = options.sessionId;
    this.#retainUnready = options.retainUnready;
    this.#terminalUrl = options.terminalUrl;
    this.#computerId = options.computerId;
    this.#connectSocket = options.connect;
    this.#hostWindow = options.hostWindow;
    this.#ensureAccess = options.ensureAccess;
    this.#mountSignal = options.mountSignal;
    this.#release = options.release;
    this.#output = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#outputController = controller;
      },
      cancel: () => {
        this.#outputDone = true;
        return this.close();
      },
    });
    this.#input = new WritableStream<Uint8Array>({
      start: (controller) => {
        this.#inputController = controller;
      },
      write: (chunk: Uint8Array) => this.#write(chunk),
      close: () => this.close(),
      abort: () => this.close(),
    });
    this.#mountSignal?.addEventListener("abort", this.#abort, { once: true });
    if (this.#mountSignal?.aborted) this.#abort();
  }

  async start(size: ComputerTerminalSize): Promise<void> {
    this.#size = size;
    await this.#connect();
  }

  information(): Promise<ComputerTerminalInformation> {
    if (this.#closed) return Promise.reject(this.#failure ?? terminalClosed());
    if (this.#information !== undefined)
      return Promise.resolve(this.#information);
    this.#informationWait ??= new Promise((resolve, reject) => {
      this.#resolveInformation = resolve;
      this.#rejectInformation = reject;
      this.#informationTimer = this.#hostWindow.setTimeout(() => {
        this.#shutdown(
          new AppError("The shell didn't answer.", {
            code: "TIMEOUT",
            reason: "shell_silent",
            retryable: true,
            detail: "The shell didn't answer.",
          }),
        );
      }, terminalReadyTimeoutMs);
    });
    return this.#informationWait;
  }

  output(): Promise<ReadableStream<Uint8Array>> {
    if (this.#closed) return Promise.reject(this.#failure ?? terminalClosed());
    return Promise.resolve(this.#output);
  }

  input(): Promise<WritableStream<Uint8Array>> {
    if (this.#closed) return Promise.reject(this.#failure ?? terminalClosed());
    return Promise.resolve(this.#input);
  }

  async resize(size: ComputerTerminalSize): Promise<void> {
    const nextSize = decodeTerminalSize(size);
    await this.#ensureLease();
    const socket = await this.#readySocket();
    socket.send(JSON.stringify({ type: "resize", ...nextSize }));
    this.#size = nextSize;
  }

  close(): Promise<void> {
    this[Symbol.dispose]();
    return Promise.resolve();
  }

  [Symbol.dispose](): void {
    this.#shutdown();
  }

  async #write(chunk: Uint8Array): Promise<void> {
    const bytes = decodeTerminalInput(chunk);
    await this.#ensureLease();
    const socket = await this.#readySocket();
    socket.send(bytes);
  }

  async #readySocket(): Promise<WebSocket> {
    while (!this.#closed) {
      if (this.#socket?.readyState === WebSocket.OPEN) return this.#socket;
      await (this.#connectPromise ?? this.#connect());
    }
    throw this.#failure ?? terminalClosed();
  }

  #connect(): Promise<void> {
    if (this.#closed) return Promise.reject(this.#failure ?? terminalClosed());
    if (this.#connectPromise !== undefined) return this.#connectPromise;
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<void>((_resolve, reject) => {
      onAbort = () => {
        reject(this.#failure ?? terminalClosed());
      };
      this.#controller.signal.addEventListener("abort", onAbort, {
        once: true,
      });
    });
    const timer = this.#hostWindow.setTimeout(() => {
      this.#shutdown(
        new AppError(
          "The terminal connection didn't answer within 90 seconds.",
          {
            code: "TIMEOUT",
            reason: "terminal_connection_timeout",
            retryable: true,
          },
        ),
      );
    }, terminalConnectionTimeoutMs);
    const connecting = Promise.race([this.#openSocket(), aborted]).finally(
      () => {
        this.#hostWindow.clearTimeout(timer);
        this.#controller.signal.removeEventListener("abort", onAbort);
        if (this.#connectPromise === connecting)
          this.#connectPromise = undefined;
      },
    );
    this.#connectPromise = connecting;
    return connecting;
  }

  async #openSocket(): Promise<void> {
    const configuration = await this.#ensureCurrent();
    const terminalUrl = configuration.terminalUrl ?? this.#terminalUrl;
    this.#terminalUrl = terminalUrl;
    this.#attempt += 1;
    const socket = this.#connectSocket(terminalUrl, {
      session: this.#sessionId,
      ...this.#size,
    });
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.#closed || socket !== this.#socket) return;
      try {
        const frame = decodeTerminalFrame(event.data);
        void this.#writeOutput(frame).catch((error: unknown) => {
          this.#fail(decodeTerminalFailure(error));
        });
      } catch (error) {
        this.#fail(decodeTerminalFailure(error));
      }
    });
    socket.addEventListener("close", (event) => {
      this.#socketClosed(socket, event);
    });
    socket.addEventListener("error", () => {
      /* The close event owns reconnect and teardown. */
    });
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        this.#attempt = 0;
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
        resolve();
      };
      const onClose = () => {
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
        // A refused upgrade (the Hub's 503, a booting Computer) closes the
        // socket before it opens and the browser says nothing more: the
        // Computer did not answer, and asking again later is right.
        reject(
          this.#failure ??
            new AppError("Computer terminal connection closed", {
              code: "HOST_FAILURE",
              retryable: true,
            }),
        );
      };
      socket.addEventListener("open", onOpen, { once: true });
      socket.addEventListener("close", onClose, { once: true });
    });
  }

  async #writeOutput(frame: TerminalFrame): Promise<void> {
    if (Schema.is(terminalControlEventSchema)(frame)) {
      switch (frame.type) {
        case "ready":
          if (this.#informationTimer !== undefined)
            this.#hostWindow.clearTimeout(this.#informationTimer);
          this.#informationTimer = undefined;
          this.#information = frame.information;
          this.#resolveInformation?.(frame.information);
          this.#resolveInformation = undefined;
          this.#rejectInformation = undefined;
          return;
        case "error": {
          // One plain line: a multi-line Computer error stays a refusal.
          const detail = frame.message
            .replace(/\s+/gu, " ")
            .trim()
            .slice(0, 200);
          this.#shutdown(
            new AppError(frame.message, {
              code: "COMPUTER_REFUSED",
              reason: "computer_refused",
              retryable: false,
              ...(detail !== "" && { detail }),
            }),
          );
          return;
        }
        case "exit":
          // Named panes can reopen the same ID: the guest has already removed
          // the exited PTY. Anonymous handles retain their fresh-ID behaviour.
          if (this.#retainUnready !== undefined) this.#sessionId = nanoid(LONG);
          return;
      }
    }
    let bytes: Uint8Array;
    if (frame instanceof ArrayBuffer) bytes = new Uint8Array(frame);
    else if (frame instanceof Blob)
      bytes = new Uint8Array(await frame.arrayBuffer());
    else bytes = frame;
    if (this.#closed) return;
    this.#outputController?.enqueue(bytes);
  }

  #socketClosed(socket: WebSocket, event: CloseEvent): void {
    if (this.#closed || socket !== this.#socket) return;
    this.#socket = undefined;
    if (event.code === 4403) {
      this.#leaseExpiresAt = 0;
      this.#ensureAccess.invalidate?.();
    }
    // Spread windows within the existing reconnect bound, including the cap.
    const delay =
      Math.min(30_000, 3_000 + this.#attempt * 3_000) -
      Math.floor(Math.random() * 750);
    this.#retryTimer = this.#hostWindow.setTimeout(() => {
      this.#retryTimer = undefined;
      void this.#connect().catch((error: unknown) => {
        this.#shutdown(terminalFailure(error, this.#windowClosed()));
      });
    }, delay);
  }

  async #ensureLease(): Promise<void> {
    if (this.#closed) throw this.#failure ?? terminalClosed();
    const expiresAt = this.#leaseExpiresAt;
    if (
      expiresAt === undefined ||
      expiresAt === null ||
      expiresAt <= Date.now()
    )
      await this.#ensureCurrent();
  }

  #ensureCurrent(): Promise<ComputerTerminalSelection> {
    if (this.#closed) return Promise.reject(this.#failure ?? terminalClosed());
    this.#accessPromise ??= this.#checkCurrent()
      .then((selection) => {
        this.#scheduleLeaseCheck();
        return selection;
      })
      .finally(() => {
        this.#accessPromise = undefined;
      });
    return this.#accessPromise;
  }

  async #checkCurrent(): Promise<ComputerTerminalSelection> {
    if (this.#closed) throw this.#failure ?? terminalClosed();
    let configuration: ComputerTerminalSelection;
    try {
      configuration = await this.#ensureAccess(this.#controller.signal);
    } catch (error) {
      const failure = terminalFailure(error, this.#windowClosed());
      this.#shutdown(failure);
      throw failure;
    }
    this.#controller.signal.throwIfAborted();
    if (
      this.#computerId === null ||
      configuration.computerId !== this.#computerId
    ) {
      const error = new AppError(
        "The selected Computer changed. Retry on the original Computer.",
        { code: "CAPABILITY_DENIED", retryable: false },
      );
      this.#shutdown(error);
      throw error;
    }
    if (configuration.terminalUrl === null) {
      const error = new AppError("Computer terminal is unavailable", {
        code: "CAPABILITY_DENIED",
        retryable: false,
      });
      this.#shutdown(error);
      throw error;
    }
    this.#leaseExpiresAt = this.#ensureAccess.leaseExpiresAt?.();
    return configuration;
  }

  #scheduleLeaseCheck(): void {
    if (this.#leaseTimer !== undefined)
      this.#hostWindow.clearTimeout(this.#leaseTimer);
    this.#leaseTimer = undefined;
    if (this.#closed) return;
    const expiresAt = this.#leaseExpiresAt;
    if (expiresAt === undefined || expiresAt === null) return;
    this.#leaseTimer = this.#hostWindow.setTimeout(
      () => {
        this.#leaseTimer = undefined;
        void this.#ensureCurrent().catch((error: unknown) => {
          this.#shutdown(terminalFailure(error, this.#windowClosed()));
        });
      },
      Math.max(0, expiresAt - Date.now()),
    );
  }

  /** The App window ended this terminal, so a failure is a disconnect. */
  #windowClosed(): boolean {
    return (
      this.#controller.signal.aborted || this.#mountSignal?.aborted === true
    );
  }

  #fail(message: string): void {
    this.#shutdown(new Error(message));
  }

  #shutdown(error?: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    // Unnamed callers cannot identify a pane, but an unacknowledged shell is
    // still theirs to retry. Named panes derive their own stable session ID.
    if (
      error instanceof AppError &&
      error.retryable &&
      this.#information === undefined
    )
      this.#retainUnready?.(this.#sessionId);
    this.#failure = error;
    this.#rejectInformation?.(error ?? terminalClosed());
    this.#rejectInformation = undefined;
    this.#resolveInformation = undefined;
    if (error !== undefined) {
      this.#outputDone = true;
      this.#outputController?.error(error);
      this.#inputController?.error(error);
    } else if (!this.#outputDone) {
      this.#outputDone = true;
      this.#outputController?.close();
    }
    this.#controller.abort();
    this.#mountSignal?.removeEventListener("abort", this.#abort);
    if (this.#informationTimer !== undefined)
      this.#hostWindow.clearTimeout(this.#informationTimer);
    if (this.#retryTimer !== undefined)
      this.#hostWindow.clearTimeout(this.#retryTimer);
    if (this.#leaseTimer !== undefined)
      this.#hostWindow.clearTimeout(this.#leaseTimer);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
    this.#release(this);
  }
}
