import { afterEach, expect, it, vi } from "vitest";
import { ComputerTerminalHost } from "../../src/computer-terminal.js";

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
