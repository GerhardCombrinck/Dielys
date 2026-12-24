import { describe, expect, it } from "vitest";
import listChanged from "../../../protocol/fixtures/signals/list-changed.json";
import membershipsChanged from "../../../protocol/fixtures/signals/memberships-changed.json";
import { parseSignal } from "./signals.js";

/**
 * What the account socket sends, as this client reads it (ADR 0017). A signal
 * is a hint: the rule under test is that nothing recognisable as one is ever
 * dropped, and nothing that is not one is ever acted on.
 */
describe("parseSignal", () => {
  it("reads the protocol's own fixtures (F4)", () => {
    expect(parseSignal(JSON.stringify(listChanged))).toEqual({
      type: "list-changed",
      listId: listChanged.listId,
      seq: listChanged.seq,
    });
    expect(parseSignal(JSON.stringify(membershipsChanged))).toEqual({
      type: "memberships-changed",
    });
  });

  it("keeps only the fields a signal has", () => {
    // Unknown fields are ignored, never rejected (F2) — and never passed on.
    const hint = parseSignal(
      JSON.stringify({ type: "list-changed", listId: "l1", seq: 4, title: "Melk" }),
    );
    expect(hint).toEqual({ type: "list-changed", listId: "l1", seq: 4 });
  });

  it("ignores the pong that answers its own ping", () => {
    expect(parseSignal("pong")).toBeNull();
  });

  it("ignores what is not a JSON object with a type", () => {
    expect(parseSignal("not json")).toBeNull();
    expect(parseSignal("42")).toBeNull();
    expect(parseSignal("null")).toBeNull();
    expect(parseSignal(JSON.stringify({ listId: "l1", seq: 4 }))).toBeNull();
    expect(parseSignal(new ArrayBuffer(4))).toBeNull();
  });

  it("reads a kind of signal it does not know as a plain hint to sync", () => {
    expect(parseSignal(JSON.stringify({ type: "something-newer" }))).toEqual({ type: "unknown" });
  });

  it("reads a list-changed it cannot make sense of as a plain hint to sync", () => {
    // Still a reason to look; just not one that names where.
    const unknown = { type: "unknown" };
    expect(parseSignal(JSON.stringify({ type: "list-changed", seq: 4 }))).toEqual(unknown);
    expect(parseSignal(JSON.stringify({ type: "list-changed", listId: "l1" }))).toEqual(unknown);
    expect(parseSignal(JSON.stringify({ type: "list-changed", listId: "l1", seq: "4" }))).toEqual(
      unknown,
    );
    expect(parseSignal(JSON.stringify({ type: "list-changed", listId: "l1", seq: 1.5 }))).toEqual(
      unknown,
    );
  });
});
