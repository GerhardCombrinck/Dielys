import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FALLBACK_SYNC_MS, FLOOR_SYNC_MS, Freshness } from "./freshness.js";

/**
 * The timer under the account socket (ADR 0017): how long a change made
 * elsewhere can go unseen when no signal arrives to announce it.
 */
describe("Freshness", () => {
  let syncs: number;
  let connected: boolean;
  let visible: boolean;
  let freshness: Freshness;

  beforeEach(() => {
    vi.useFakeTimers();
    syncs = 0;
    connected = false;
    visible = true;
    freshness = new Freshness({
      sync: () => {
        syncs += 1;
      },
      connected: () => connected,
      visible: () => visible,
      now: () => Date.now(),
    });
    freshness.start();
  });

  afterEach(() => {
    freshness.stop();
    vi.useRealTimers();
  });

  it("syncs every 20 seconds while the socket is down, and not before", () => {
    vi.advanceTimersByTime(FALLBACK_SYNC_MS - 1);
    expect(syncs).toBe(0);
    vi.advanceTimersByTime(1);
    expect(syncs).toBe(1);
    vi.advanceTimersByTime(FALLBACK_SYNC_MS);
    expect(syncs).toBe(2);
  });

  it("only keeps a five-minute floor while the socket is up", () => {
    connected = true;
    vi.advanceTimersByTime(FLOOR_SYNC_MS - 1);
    expect(syncs).toBe(0);
    vi.advanceTimersByTime(1);
    expect(syncs).toBe(1);
  });

  it("speeds up when the socket drops", () => {
    connected = true;
    vi.advanceTimersByTime(60_000);
    expect(syncs).toBe(0);
    // A minute without a sync is already longer than the fallback allows.
    connected = false;
    vi.advanceTimersByTime(5000);
    expect(syncs).toBe(1);
  });

  it("does nothing while the tab is hidden", () => {
    visible = false;
    vi.advanceTimersByTime(FLOOR_SYNC_MS * 2);
    expect(syncs).toBe(0);
  });

  it("starts the wait again when a sync was asked for another reason", () => {
    vi.advanceTimersByTime(15_000);
    freshness.noteSync();
    vi.advanceTimersByTime(15_000);
    // 30 seconds since start, but only 15 since the last sync.
    expect(syncs).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(syncs).toBe(1);
  });

  it("stops", () => {
    freshness.stop();
    vi.advanceTimersByTime(FLOOR_SYNC_MS);
    expect(syncs).toBe(0);
  });
});
