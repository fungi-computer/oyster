import { afterEach, expect, it, vi } from "vitest";
import { AppError } from "@fungi.computer/agar";
import {
  ComputerTerminalHost,
  terminalRefused,
} from "../../src/computer-terminal.js";

class Socket extends EventTarget implements WebSocket {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly bufferedAmount = 0;
  readonly extensions = "";
  readonly protocol = "";
  readonly url = "wss://computer.test/terminal";
  onopen: WebSocket["onopen"] = null;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  static OPEN = 1;
  readyState = 0;
  binaryType: BinaryType = "arraybuffer";
  close = vi.fn(() => {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  });
  send = vi.fn();
  open() {
    this.readyState = Socket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("bounds a guest that sends shell bytes without ready and closes its socket", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const socket = new Socket();
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      Promise.resolve({
        computerId: "one",
        terminalUrl: "wss://computer.test/terminal",
      }),
    connect: () => {
      void Promise.resolve().then(() => {
        socket.open();
      });
      return socket;
    },
    mountSignal: undefined,
  });
  try {
    const terminal = await host.open({ cols: 80, rows: 24 });
    const information = vi.fn();
    const failed = vi.fn();
    void terminal.information().then(information, failed);
    socket.dispatchEvent(
      new MessageEvent("message", { data: new Uint8Array([36, 32]) }),
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(information).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "TIMEOUT",
        retryable: true,
        detail: "The shell didn't answer.",
      }),
    );
    expect(socket.close).toHaveBeenCalledOnce();
  } finally {
    host[Symbol.dispose]();
  }
});

it.each([undefined, "silent-pane"] as const)(
  "reattaches a timed-out shell (%s) instead of allocating a second guest session",
  async (key) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", Socket);
    const connections: { session: string }[] = [];
    const sockets: Socket[] = [];
    const host = new ComputerTerminalHost({
      terminalUrl: "wss://computer.test/terminal",
      computerId: "one",
      hostWindow: {
        setTimeout: (callback, delay) =>
          Number(globalThis.setTimeout(callback, delay)),
        clearTimeout: (timer) => {
          globalThis.clearTimeout(timer);
        },
      },
      ensureAccess: () =>
        Promise.resolve({
          computerId: "one",
          terminalUrl: "wss://computer.test/terminal",
        }),
      connect: (_url, input) => {
        connections.push(input);
        const socket = new Socket();
        sockets.push(socket);
        void Promise.resolve().then(() => {
          socket.open();
        });
        return socket;
      },
      mountSignal: undefined,
    });
    try {
      const first = await host.open({ cols: 80, rows: 24 }, key);
      const timeout = first.information().catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(10_000);
      await timeout;
      const second = await host.open({ cols: 100, rows: 30 }, key);
      expect(connections).toHaveLength(2);
      expect(connections[1]).toMatchObject({
        session: connections[0]?.session,
      });
      const information = second.information();
      sockets[1]?.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "ready",
            information: {
              computerName: "Home",
              teamName: "Team",
              modelDoor: "Team inference",
              uptimeSeconds: 1,
              version: "0.0.0",
            },
          }),
        }),
      );
      await expect(information).resolves.toMatchObject({
        computerName: "Home",
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sockets[1]?.close).not.toHaveBeenCalled();
    } finally {
      host[Symbol.dispose]();
    }
  },
);

it("returns each ready pane to its own shell after both reconnects are refused", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let refused = false;
  const connections: { session: string }[] = [];
  const sockets: Socket[] = [];
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      refused
        ? Promise.reject(new TypeError("Hub unavailable"))
        : Promise.resolve({
            computerId: "one",
            terminalUrl: "wss://computer.test/terminal",
          }),
    connect: (_url, input) => {
      connections.push(input);
      const socket = new Socket();
      sockets.push(socket);
      void Promise.resolve().then(() => {
        socket.open();
      });
      return socket;
    },
    mountSignal: undefined,
  });
  const ready = (socket: Socket | undefined) =>
    socket?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "ready",
          information: {
            computerName: "Home",
            teamName: "Team",
            modelDoor: "Team inference",
            uptimeSeconds: 1,
            version: "0.0.0",
          },
        }),
      }),
    );
  try {
    const a = await host.open({ cols: 80, rows: 24 }, "pane-a");
    const b = await host.open({ cols: 80, rows: 24 }, "pane-b");
    ready(sockets[0]);
    ready(sockets[1]);
    await Promise.all([a.information(), b.information()]);
    const readers = await Promise.all([a.output(), b.output()]);
    const failed = readers.map((stream) =>
      stream
        .getReader()
        .read()
        .catch((cause: unknown) => cause),
    );
    refused = true;
    sockets[1]?.close();
    sockets[0]?.close();
    await vi.advanceTimersByTimeAsync(3_000);
    await Promise.all(failed);
    refused = false;
    await host.open({ cols: 100, rows: 30 }, "pane-a");
    await host.open({ cols: 100, rows: 30 }, "pane-b");
    expect(connections).toHaveLength(4);
    expect(connections[2]?.session).toBe(connections[0]?.session);
    expect(connections[3]?.session).toBe(connections[1]?.session);
    expect(connections[0]?.session).not.toBe(connections[1]?.session);
  } finally {
    host[Symbol.dispose]();
  }
});

it("bounds an unanswered connection at 90 seconds and closes its socket", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const socket = new Socket();
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      Promise.resolve({
        computerId: "one",
        terminalUrl: "wss://computer.test/terminal",
      }),
    connect: () => socket,
    mountSignal: undefined,
  });
  const opened = vi.fn();
  const failed = vi.fn();
  try {
    void host.open({ cols: 80, rows: 24 }, "waiting-pane").then(opened, failed);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(opened).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "TIMEOUT",
        reason: "terminal_connection_timeout",
        retryable: true,
      }),
    );
    expect(socket.close).toHaveBeenCalledOnce();
  } finally {
    host[Symbol.dispose]();
  }
});

it("allows 70 seconds for a healthy handshake before starting the ready deadline", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const socket = new Socket();
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      Promise.resolve({
        computerId: "one",
        terminalUrl: "wss://computer.test/terminal",
      }),
    connect: () => {
      globalThis.setTimeout(() => {
        socket.open();
      }, 70_000);
      return socket;
    },
    mountSignal: undefined,
  });
  const opened = vi.fn();
  try {
    const opening = host.open({ cols: 80, rows: 24 });
    void opening.then(opened);
    await vi.advanceTimersByTimeAsync(69_999);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const terminal = await opening;
    const information = terminal.information();
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "ready",
          information: {
            computerName: "Home",
            teamName: "Team",
            modelDoor: "Team inference",
            uptimeSeconds: 1,
            version: "0.0.0",
          },
        }),
      }),
    );
    await expect(information).resolves.toMatchObject({ computerName: "Home" });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    host[Symbol.dispose]();
  }
});

it("replacing a named pane ends its former stream and reconnect clock", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const sockets: Socket[] = [];
  const connections: { session: string }[] = [];
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      Promise.resolve({
        computerId: "one",
        terminalUrl: "wss://computer.test/terminal",
      }),
    connect: (_url, input) => {
      connections.push(input);
      const socket = new Socket();
      sockets.push(socket);
      void Promise.resolve().then(() => {
        socket.open();
      });
      return socket;
    },
    mountSignal: undefined,
  });
  try {
    const first = await host.open({ cols: 80, rows: 24 }, "same-pane");
    const reader = (await first.output()).getReader();
    await host.open({ cols: 100, rows: 30 }, "same-pane");
    expect(sockets[0]?.close).toHaveBeenCalledOnce();
    await expect(reader.read()).resolves.toMatchObject({ done: true });
    reader.releaseLock();
    // The guest may finish closing the replaced transport after attachment.
    sockets[0]?.dispatchEvent(new Event("close"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(connections).toHaveLength(2);
    expect(connections[1]?.session).toBe(connections[0]?.session);
    expect(sockets[1]?.close).not.toHaveBeenCalled();
  } finally {
    host[Symbol.dispose]();
  }
});

it("retains a pane across host replacement without sharing it with another window", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const connections: { session: string }[] = [];
  const sockets: Socket[] = [];
  const create = (sessionScope: AbortSignal) =>
    new ComputerTerminalHost({
      sessionScope,
      terminalUrl: "wss://computer.test/terminal",
      computerId: "one",
      hostWindow: {
        setTimeout: (callback, delay) =>
          Number(globalThis.setTimeout(callback, delay)),
        clearTimeout: (timer) => {
          globalThis.clearTimeout(timer);
        },
      },
      ensureAccess: () =>
        Promise.resolve({
          computerId: "one",
          terminalUrl: "wss://computer.test/terminal",
        }),
      connect: (_url, input) => {
        connections.push(input);
        const socket = new Socket();
        sockets.push(socket);
        void Promise.resolve().then(() => {
          socket.open();
        });
        return socket;
      },
      mountSignal: undefined,
    });
  const scope = new AbortController().signal;
  const former = create(scope);
  const next = create(scope);
  const otherWindow = create(new AbortController().signal);
  try {
    await former.open({ cols: 80, rows: 24 }, "pane");
    await otherWindow.open({ cols: 80, rows: 24 }, "pane");
    await next.open({ cols: 80, rows: 24 }, "pane");
    expect(connections[2]?.session).toBe(connections[0]?.session);
    expect(connections[1]?.session).not.toBe(connections[0]?.session);
    expect(sockets[0]?.close).toHaveBeenCalledOnce();
    expect(sockets[1]?.close).not.toHaveBeenCalled();
    former[Symbol.dispose]();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets[2]?.close).not.toHaveBeenCalled();
    expect(connections).toHaveLength(3);
  } finally {
    former[Symbol.dispose]();
    next[Symbol.dispose]();
    otherWindow[Symbol.dispose]();
  }
});

it("expires unanswered admission and never connects on its late answer", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let admit:
    | ((selection: { computerId: string; terminalUrl: string }) => void)
    | undefined;
  let admissionSignal: AbortSignal | undefined;
  const connect = vi.fn(() => new Socket());
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: (signal) => {
      admissionSignal = signal;
      return new Promise((resolve) => {
        admit = resolve;
      });
    },
    connect,
    mountSignal: undefined,
  });
  const failed = vi.fn();
  try {
    void host.open({ cols: 80, rows: 24 }, "waiting-pane").catch(failed);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "TIMEOUT",
        reason: "terminal_connection_timeout",
        retryable: true,
      }),
    );
    expect(admissionSignal?.aborted).toBe(true);
    admit?.({ computerId: "one", terminalUrl: "wss://computer.test/terminal" });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(connect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    host[Symbol.dispose]();
  }
});

const information = {
  computerName: "Home",
  teamName: "Team",
  modelDoor: "Team inference",
  uptimeSeconds: 1,
  version: "0.0.0",
};

/** A host in one browser tab; `tab` outlives it, as a reload keeps storage. */
function tabHost(
  tab: Map<string, string>,
  installationId = "shed",
  // What the server makes of this page's sign-in after the first connection.
  server: { refusal?: () => Error | undefined; upgrades?: boolean } = {},
) {
  const connections: { session: string }[] = [];
  const sockets: Socket[] = [];
  const lifetime = new AbortController();
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal?expectedRelease=1",
    computerId: "one",
    installationId,
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
      sessionStorage: {
        getItem: (key) => tab.get(key) ?? null,
        setItem: (key, value) => {
          tab.set(key, value);
        },
      },
    },
    ensureAccess: () => {
      const refusal = connections.length === 0 ? undefined : server.refusal?.();
      return refusal === undefined
        ? Promise.resolve({
            computerId: "one",
            terminalUrl: "wss://computer.test/terminal",
          })
        : Promise.reject(refusal);
    },
    connect: (_url, input) => {
      const first = connections.length === 0;
      connections.push(input);
      const socket = new Socket();
      sockets.push(socket);
      void Promise.resolve().then(() => {
        if (first || server.upgrades !== false) socket.open();
        else socket.close();
      });
      return socket;
    },
    mountSignal: lifetime.signal,
  });
  return { host, connections, sockets, lifetime };
}

it("asks for the same shell after a reload, and a second one for a second window", async () => {
  vi.stubGlobal("WebSocket", Socket);
  const tab = new Map<string, string>();
  const before = tabHost(tab);
  await before.host.open({ cols: 80, rows: 24 }, "shed");
  const beside = tabHost(tab);
  await beside.host.open({ cols: 80, rows: 24 }, "shed");
  expect(beside.connections[0]?.session).not.toBe(
    before.connections[0]?.session,
  );
  before.lifetime.abort();
  beside.lifetime.abort();

  const reloaded = tabHost(tab);
  await reloaded.host.open({ cols: 80, rows: 24 }, "shed");
  expect(reloaded.connections[0]?.session).toBe(before.connections[0]?.session);
  reloaded.lifetime.abort();
  const otherTab = tabHost(new Map());
  await otherTab.host.open({ cols: 80, rows: 24 }, "shed");
  expect(otherTab.connections[0]?.session).not.toBe(
    before.connections[0]?.session,
  );
  otherTab.lifetime.abort();
  const otherApp = tabHost(tab, "another-app");
  await otherApp.host.open({ cols: 80, rows: 24 }, "shed");
  expect(otherApp.connections[0]?.session).not.toBe(
    before.connections[0]?.session,
  );
  otherApp.lifetime.abort();
});

it("shows a reconnect's replay once, and all of a replacement shell", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const { host, sockets, lifetime } = tabHost(new Map());
  const terminal = await host.open({ cols: 80, rows: 24 }, "shed");
  const reader = (await terminal.output()).getReader();
  let shown = "";
  const read = (async () => {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      shown += new TextDecoder().decode(next.value);
    }
  })();
  const send = (shell: string, replayStart: number, ...output: string[]) => {
    const socket = sockets.at(-1);
    socket?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "ready",
          shell,
          replayStart,
          information,
        }),
      }),
    );
    for (const text of output)
      socket?.dispatchEvent(
        new MessageEvent("message", {
          data: new TextEncoder().encode(text),
        }),
      );
  };
  const drop = async () => {
    sockets.at(-1)?.close();
    await vi.advanceTimersByTimeAsync(30_000);
  };
  send("first", 0, "git push\n", "done\n");
  await drop();
  // The replay repeats what arrived and adds what was printed while away.
  send("first", 0, "git push\ndone\nnext\n");
  await drop();
  // The oldest output has left the ring: the replay starts later.
  send("first", 9, "done\nnext\n", "more\n");
  await drop();
  send("second", 0, "new shell\n");
  lifetime.abort();
  await read;
  expect(shown).toBe("git push\ndone\nnext\nmore\nnew shell\n");
});

it("does not take a shell back from the tab that opened it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const { host, sockets } = tabHost(new Map());
  const terminal = await host.open({ cols: 80, rows: 24 }, "shed");
  const failed = (await terminal.output())
    .getReader()
    .read()
    .catch((cause: unknown) => cause);
  sockets[0]?.dispatchEvent(new CloseEvent("close", { code: 4000 }));
  await expect(failed).resolves.toMatchObject({
    code: "CONFLICT",
    retryable: false,
    message: "This shell was opened in another tab or window.",
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
});

it("shows the Hub's line when a session ends to make room, and does not reconnect", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const socket = new Socket();
  const connect = vi.fn(() => {
    void Promise.resolve().then(() => {
      socket.open();
    });
    return socket;
  });
  const host = new ComputerTerminalHost({
    terminalUrl: "wss://computer.test/terminal",
    computerId: "one",
    hostWindow: {
      setTimeout: (callback, delay) =>
        Number(globalThis.setTimeout(callback, delay)),
      clearTimeout: (timer) => {
        globalThis.clearTimeout(timer);
      },
    },
    ensureAccess: () =>
      Promise.resolve({
        computerId: "one",
        terminalUrl: "wss://computer.test/terminal",
      }),
    connect,
    mountSignal: undefined,
  });
  try {
    const terminal = await host.open({ cols: 80, rows: 24 });
    const failed = vi.fn();
    void terminal.information().then(vi.fn(), failed);
    const line =
      "A paying Team needed the room on this server. Your Workspace is saved.";
    socket.readyState = 3;
    socket.dispatchEvent(new CloseEvent("close", { code: 4409, reason: line }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ detail: line, retryable: false }),
    );
    expect(connect).toHaveBeenCalledOnce();
  } finally {
    host[Symbol.dispose]();
  }
});

it.each([
  ["This key was revoked or has expired.", 1],
  // No named cause: the lease ran out, so the page asks again.
  ["terminal authority ended", 2],
])("ends or reconnects on a 4403 close saying %s", async (reason, opened) => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const { host, sockets } = tabHost(new Map());
  const terminal = await host.open({ cols: 80, rows: 24 }, "shed");
  const failed = (await terminal.output())
    .getReader()
    .read()
    .catch((cause: unknown) => cause);
  sockets[0]?.dispatchEvent(new CloseEvent("close", { code: 4403, reason }));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(opened);
  if (opened === 1) await expect(failed).resolves.toMatchObject(stated(reason));
});

const signInEnded = "Your sign-in ended. Sign in again.";

/** The shape App pages print word for word. */
function stated(sentence: string) {
  return {
    code: "COMPUTER_REFUSED",
    reason: "computer_refused",
    retryable: false,
    message: sentence,
    detail: sentence,
  };
}

it("reattaches the same shell when the page holds a newer sign-in", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const { host, sockets, connections } = tabHost(new Map());
  const terminal = await host.open({ cols: 80, rows: 24 }, "shed");
  sockets[0]?.dispatchEvent(
    new CloseEvent("close", { code: 4403, reason: signInEnded }),
  );
  // At once, not after the reconnect delay.
  await vi.advanceTimersByTimeAsync(0);
  expect(sockets).toHaveLength(2);
  expect(connections[1]?.session).toBe(connections[0]?.session);
  const input = (await terminal.input()).getWriter();
  await input.write(new Uint8Array([108]));
  expect(sockets[1]?.send).toHaveBeenCalledOnce();
});

const lost = "The connection to this Computer was lost.";
const starting = new AppError("Your Computer is starting.", {
  code: "COMPUTER_BUSY",
  retryable: true,
  reason: "computer_starting",
});

it.each([
  [
    "the server refuses the sign-in",
    { refusal: () => terminalRefused(signInEnded) },
    stated(signInEnded),
    1,
  ],
  [
    "the network drops",
    { refusal: () => new TypeError("Failed to fetch") },
    { code: "DISCONNECTED", retryable: true, message: lost },
    1,
  ],
  [
    "the socket is refused while the Computer is starting",
    { upgrades: false },
    { code: "DISCONNECTED", retryable: true, message: lost },
    2,
  ],
  [
    "the server states its own reason",
    { refusal: () => starting },
    { reason: "computer_starting", message: starting.message },
    1,
  ],
])(
  "says what happened when, after a sign-in ended, %s",
  async (_case, server, failure, opened) => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", Socket);
    const { host, sockets } = tabHost(new Map(), "shed", server);
    const terminal = await host.open({ cols: 80, rows: 24 }, "shed");
    const failed = (await terminal.output())
      .getReader()
      .read()
      .catch((cause: unknown) => cause);
    sockets[0]?.dispatchEvent(
      new CloseEvent("close", { code: 4403, reason: signInEnded }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    // One try, never a loop.
    expect(sockets).toHaveLength(opened);
    await expect(failed).resolves.toMatchObject(failure);
  },
);
