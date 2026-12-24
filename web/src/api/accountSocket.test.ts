import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSocket, PING_EVERY_MS, type SocketLike } from "./accountSocket.js";
import type { Hint } from "./signals.js";

/**
 * The account socket's life (ADR 0017): connect, reconnect, and notice a
 * connection that died without saying so (H3.11). Against a stand-in socket
 * and fake timers — the wire itself is covered by `server/test/signals.test.ts`.
 */

class FakeSocket implements SocketLike {
  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, Array<(event: { data: unknown }) => void>>();

  constructor(readonly ticket: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  addEventListener(type: string, listener: (event: { data: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /** What the browser would do: fire an event at whoever is listening. */
  emit(type: "open" | "close" | "message", data: unknown = undefined): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
}

let sockets: FakeSocket[];
let minted: number;
let mintFails: boolean;
let opens: number;
let hints: Hint[];
let socket: AccountSocket;

/** Lets the awaited ticket mint, and anything queued behind it, finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

function latest(): FakeSocket {
  const last = sockets.at(-1);
  if (last === undefined) throw new Error("no socket was opened");
  return last;
}

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  minted = 0;
  mintFails = false;
  opens = 0;
  hints = [];
  socket = new AccountSocket(
    {
      onOpen: () => {
        opens += 1;
      },
      onSignal: (hint) => {
        hints.push(hint);
      },
    },
    {
      mintTicket: async () => {
        if (mintFails) throw new Error("offline");
        minted += 1;
        return `ticket-${minted}`;
      },
      open: (ticket) => {
        const opened = new FakeSocket(ticket);
        sockets.push(opened);
        return opened;
      },
    },
  );
});

afterEach(() => {
  socket.stop();
  vi.useRealTimers();
});

describe("AccountSocket — connecting", () => {
  it("mints a ticket, opens with it, and is connected only once open", async () => {
    socket.start();
    await settle();

    expect(sockets).toHaveLength(1);
    expect(latest().ticket).toBe("ticket-1");
    expect(socket.connected).toBe(false);
    expect(opens).toBe(0);

    latest().emit("open");
    expect(socket.connected).toBe(true);
    // The moment to sync: whatever was sent before this was missed.
    expect(opens).toBe(1);
  });

  it("passes on signals and keeps its own pong to itself", async () => {
    socket.start();
    await settle();
    latest().emit("open");

    latest().emit("message", JSON.stringify({ type: "list-changed", listId: "l1", seq: 3 }));
    latest().emit("message", "pong");
    latest().emit("message", JSON.stringify({ type: "memberships-changed" }));

    expect(hints).toEqual([
      { type: "list-changed", listId: "l1", seq: 3 },
      { type: "memberships-changed" },
    ]);
  });

  it("tries again when the ticket cannot be minted", async () => {
    mintFails = true;
    socket.start();
    await settle();
    expect(sockets).toHaveLength(0);

    mintFails = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(1);
  });
});

describe("AccountSocket — reconnecting", () => {
  it("reconnects after a close, with a fresh ticket each time", async () => {
    socket.start();
    await settle();
    latest().emit("open");

    latest().emit("close");
    expect(socket.connected).toBe(false);

    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    // A ticket is single-use (ADR 0009); the first one is spent.
    expect(latest().ticket).toBe("ticket-2");

    latest().emit("open");
    expect(opens).toBe(2);
  });

  it("backs off by doubling, up to a minute, while it keeps failing", async () => {
    socket.start();
    await settle();

    // Every attempt closes without ever opening.
    const waits = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000];
    for (const [attempt, wait] of waits.entries()) {
      latest().emit("close");
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(sockets).toHaveLength(attempt + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(attempt + 2);
    }
  });

  it("starts the backoff over once a connection has opened", async () => {
    socket.start();
    await settle();
    for (const wait of [1000, 2000, 4000]) {
      latest().emit("close");
      await vi.advanceTimersByTimeAsync(wait);
    }
    expect(sockets).toHaveLength(4);

    latest().emit("open");
    latest().emit("close");
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(5);
  });
});

describe("AccountSocket — a socket that dies silently (H3.11)", () => {
  it("pings, and stays up while it is answered", async () => {
    socket.start();
    await settle();
    latest().emit("open");

    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    expect(latest().sent).toEqual(["ping"]);
    latest().emit("message", "pong");

    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    expect(latest().sent).toEqual(["ping", "ping"]);
    expect(socket.connected).toBe(true);
    expect(sockets).toHaveLength(1);
  });

  it("counts any message as an answer, not only a pong", async () => {
    socket.start();
    await settle();
    latest().emit("open");

    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    latest().emit("message", JSON.stringify({ type: "memberships-changed" }));
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);

    expect(socket.connected).toBe(true);
  });

  it("lets go of a socket that did not answer, and reconnects", async () => {
    socket.start();
    await settle();
    const dead = latest();
    dead.emit("open");

    await vi.advanceTimersByTimeAsync(PING_EVERY_MS); // ping, never answered
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS); // a whole interval of silence
    expect(dead.closed).toBe(true);
    // Not connected straight away, which is what speeds the timer underneath up.
    expect(socket.connected).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);
    latest().emit("open");
    expect(socket.connected).toBe(true);

    // The dead one's close event turns up late. It is nobody's socket now.
    dead.emit("close");
    expect(socket.connected).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toHaveLength(2);
  });
});

describe("AccountSocket — stopping", () => {
  it("closes the socket and never reconnects", async () => {
    socket.start();
    await settle();
    const open = latest();
    open.emit("open");

    socket.stop();
    expect(open.closed).toBe(true);
    expect(socket.connected).toBe(false);

    open.emit("close");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
    expect(open.sent).toEqual([]);
  });

  it("opens nothing when stopped while the ticket was still on its way", async () => {
    socket.start();
    socket.stop();
    await settle();
    expect(sockets).toHaveLength(0);
  });

  it("cancels a reconnect that was already waiting", async () => {
    socket.start();
    await settle();
    latest().emit("close");

    socket.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
  });
});
