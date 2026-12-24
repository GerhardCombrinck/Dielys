/**
 * The timer underneath the account socket (ADR 0017). The socket is how this
 * browser normally hears that something changed elsewhere; this is what still
 * finds out when the socket is down, blocked by a network that will not carry
 * one, or has quietly lost a signal — the job Android's periodic
 * `WorkManager` sync does under its sockets and the push (H3.12).
 *
 * Only while the tab is visible: a hidden tab syncs when it is looked at
 * again (`store.tsx`), and there is nobody to show a fresher list to before
 * then.
 */

/** No socket: this is the only way a change made elsewhere shows up. */
export const FALLBACK_SYNC_MS = 20_000;
/** Socket up: a floor under signals that were lost, nothing more. */
export const FLOOR_SYNC_MS = 5 * 60_000;
/** How often the question is asked — the timer's resolution, not its period. */
const TICK_MS = 5000;

export interface FreshnessDeps {
  sync(): void;
  /** Whether the account socket is open and answering. */
  connected(): boolean;
  visible(): boolean;
  now(): number;
}

export class Freshness {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSync = 0;

  constructor(private readonly deps: FreshnessDeps) {}

  start(): void {
    if (this.timer !== null) return;
    this.lastSync = this.deps.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** A sync was asked for some other reason (focus, the socket opening), so
   * the wait starts again from now. */
  noteSync(): void {
    this.lastSync = this.deps.now();
  }

  private tick(): void {
    if (!this.deps.visible()) return;
    const every = this.deps.connected() ? FLOOR_SYNC_MS : FALLBACK_SYNC_MS;
    const now = this.deps.now();
    if (now - this.lastSync < every) return;
    this.lastSync = now;
    this.deps.sync();
  }
}
