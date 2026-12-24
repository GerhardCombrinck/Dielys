/**
 * The one socket this browser holds for its whole account (ADR 0017): the
 * server says "this list changed" or "your lists changed" down it, with no
 * content, and `SyncEngine.signal` goes and looks. It is what a phone gets
 * from a push — the lists screen has no other way to hear about a change made
 * somewhere else while it sits open.
 *
 * Not the source of truth, and not relied on: `data/freshness.ts` keeps a
 * timer running underneath, faster while this is down. Everything it leads to
 * still arrives over HTTP through `Replica.apply` (F5.6).
 *
 * Like `socket.ts`, every (re)connect mints a fresh ticket (ADR 0009).
 */
import { mintWsTicket } from "./auth.js";
import { API_BASE_URL } from "./client.js";
import { type Hint, parseSignal } from "./signals.js";

export interface AccountSocketHandlers {
  /** Open. Whatever was sent while it was not open was missed, so sync. */
  onOpen(): void;
  onSignal(hint: Hint): void;
}

/** The part of a browser `WebSocket` this uses, so a test can stand in for one. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "close", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

export interface AccountSocketDeps {
  mintTicket(): Promise<string>;
  open(ticket: string): SocketLike;
}

const INITIAL_BACKOFF_MS = 1000;
/** A minute, not the list socket's 15 seconds: this one lives as long as the
 * tab does, and every attempt spends a ticket (`WS_TICKET_MINT_PER_CLIENT`). */
const MAX_BACKOFF_MS = 60_000;
/** A socket can die without a `close` event (H3.11). One ping per interval;
 * an interval that ends with the last ping unanswered is a dead socket. */
export const PING_EVERY_MS = 30_000;

const browserDeps: AccountSocketDeps = {
  mintTicket: async () => (await mintWsTicket()).ticket,
  open: (ticket) => {
    // Same base handling as `socket.ts`: production is same-origin, so
    // API_BASE_URL is empty there and `new URL` needs the page's origin.
    const url = new URL(`${API_BASE_URL}/auth/signals`, window.location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("ticket", ticket);
    return new WebSocket(url);
  },
};

export class AccountSocket {
  private ws: SocketLike | null = null;
  private stopped = true;
  private isOpen = false;
  private awaitingPong = false;
  private backoff = INITIAL_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly handlers: AccountSocketHandlers,
    private readonly deps: AccountSocketDeps = browserDeps,
  ) {}

  /** Open and answering — what decides how fast the timer underneath runs. */
  get connected(): boolean {
    return this.isOpen;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const ws = this.ws;
    this.release();
    ws?.close();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;

    let ticket: string;
    try {
      ticket = await this.deps.mintTicket();
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.stopped) return;

    let ws: SocketLike;
    try {
      ws = this.deps.open(ticket);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.isOpen = true;
      this.backoff = INITIAL_BACKOFF_MS;
      this.awaitingPong = false;
      this.pingTimer = setInterval(() => this.ping(ws), PING_EVERY_MS);
      this.handlers.onOpen();
    });

    ws.addEventListener("message", (event) => {
      if (this.ws !== ws) return;
      // Anything at all from the server proves the socket is alive.
      this.awaitingPong = false;
      const hint = parseSignal(event.data);
      if (hint !== null) this.handlers.onSignal(hint);
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return; // already let go of, by stop() or a missed pong
      this.release();
      this.scheduleReconnect();
    });
  }

  private ping(ws: SocketLike): void {
    if (this.ws !== ws) return;
    if (this.awaitingPong) {
      // A whole interval with no answer. `close()` on a dead connection can
      // take a long time to fire its event, so let go of it now.
      this.release();
      ws.close();
      this.scheduleReconnect();
      return;
    }
    this.awaitingPong = true;
    try {
      ws.send("ping");
    } catch {
      // Closing or closed; the next interval, or the close event, handles it.
    }
  }

  /** Forgets the current socket without closing it. */
  private release(): void {
    this.ws = null;
    this.isOpen = false;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
