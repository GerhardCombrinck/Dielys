import { describe, expect, it } from "vitest";
import * as limits from "../src/auth/ratelimit.js";

/**
 * `UsersRoom` prunes rate-limit counters older than `LONGEST_WINDOW_MS`. A
 * limit with a longer window than that would have its counter deleted part-way
 * through and quietly never fire, so the constant is held to the limits here
 * rather than to somebody remembering to raise it.
 */
describe("rate limit windows", () => {
  const all = Object.entries(limits).filter(
    (entry): entry is [string, limits.RateLimit] =>
      typeof entry[1] === "object" && entry[1] !== null && "windowMs" in entry[1],
  );

  it("finds the limits it is meant to be checking", () => {
    expect(all.map(([name]) => name)).toContain("LOGIN_PER_CLIENT");
    expect(all.length).toBeGreaterThan(10);
  });

  it("has no window longer than the one counters are kept for", () => {
    for (const [name, limit] of all) {
      expect(limit.windowMs, name).toBeLessThanOrEqual(limits.LONGEST_WINDOW_MS);
    }
  });

  it("keeps counters no longer than the longest window needs", () => {
    expect(Math.max(...all.map(([, limit]) => limit.windowMs))).toBe(limits.LONGEST_WINDOW_MS);
  });

  it("gives every limit its own bucket prefix", () => {
    const actions = all.map(([, limit]) => limit.action);
    expect(new Set(actions).size).toBe(actions.length);
  });

  it("no longer has limits for a registration route that is gone (ADR 0020)", () => {
    expect(all.map(([name]) => name).filter((name) => name.startsWith("REGISTER"))).toEqual([]);
  });
});
