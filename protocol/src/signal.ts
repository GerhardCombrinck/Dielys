/**
 * Account signals (ADR 0017): what the server says down the one socket a
 * signed-in client holds for its whole account, `GET /auth/signals`.
 *
 * A signal is a **hint to sync**, exactly as the wake push is (M1, `push.ts`),
 * and it is held to the same rule: it names what moved, never what it moved
 * to. Nothing in this file may ever grow a field that carries a task title, a
 * list name, or anything else a person typed. A client that receives one pulls
 * the changes over HTTP, through the same `apply` every other change takes
 * (F5.6) — so a signal that is lost, late or repeated costs freshness, never
 * correctness.
 *
 * Server to client only. The client sends nothing on this socket but the
 * `ping` the runtime answers without waking the object.
 */

export const SIGNAL_LIST_CHANGED = "list-changed";
export const SIGNAL_MEMBERSHIPS_CHANGED = "memberships-changed";

/**
 * A list this account is on has a change the receiving device was not already
 * sent. `seq` is the sequence number that change was assigned, so a client
 * whose cursor is already there has nothing to fetch.
 *
 * A JSON number, unlike the wake push's decimal string: that encoding is FCM's
 * constraint, and this never travels through FCM.
 */
export interface ListChangedSignal {
  type: typeof SIGNAL_LIST_CHANGED;
  listId: string;
  seq: number;
}

/**
 * What `GET /auth/memberships` answers for this account has changed: a list
 * was created or joined on another device, the account was taken off one,
 * somebody joined or left a list it is on, or its own order or notification
 * choice was set elsewhere. It says only that — the client asks again.
 */
export interface MembershipsChangedSignal {
  type: typeof SIGNAL_MEMBERSHIPS_CHANGED;
}

/**
 * Everything the server sends on the account socket. A client treats a `type`
 * it does not know as a plain hint to sync rather than an error, so a new kind
 * of signal is an additive change (F2).
 */
export type AccountSignal = ListChangedSignal | MembershipsChangedSignal;

/**
 * How many account sockets one account may hold at once. Far above a person's
 * browsers and tabs; a number past it means a reconnect loop, and the upgrade
 * is refused rather than left to pile up.
 */
export const MAX_ACCOUNT_SOCKETS_PER_USER = 16;
