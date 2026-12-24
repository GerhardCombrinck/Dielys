/**
 * Reading what the account socket sends (ADR 0017, PROTOCOL.md "Account
 * signals"). A signal is a hint to sync and carries no content, so the worst a
 * misread one can do is cost a request — which is why everything that is not
 * recognisably a `list-changed` is read as "something moved, sync" rather
 * than dropped.
 */
import {
  type AccountSignal,
  SIGNAL_LIST_CHANGED,
  SIGNAL_MEMBERSHIPS_CHANGED,
} from "@dielys/protocol";

/** A signal this build knows, or one it does not — still a reason to sync (F2). */
export type Hint = AccountSignal | { type: "unknown" };

/**
 * Null for a frame that is not a signal at all: the `pong` that answers this
 * client's own ping, or anything that is not a JSON object with a `type`.
 */
export function parseSignal(data: unknown): Hint | null {
  if (typeof data !== "string" || data === "pong") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const message = parsed as Record<string, unknown>;
  if (typeof message.type !== "string") return null;

  if (message.type === SIGNAL_MEMBERSHIPS_CHANGED) return { type: SIGNAL_MEMBERSHIPS_CHANGED };
  if (
    message.type === SIGNAL_LIST_CHANGED &&
    typeof message.listId === "string" &&
    typeof message.seq === "number" &&
    Number.isSafeInteger(message.seq)
  ) {
    return { type: SIGNAL_LIST_CHANGED, listId: message.listId, seq: message.seq };
  }
  return { type: "unknown" };
}
