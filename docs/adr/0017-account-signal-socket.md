# 0017 — One socket per account tells a browser what changed

**Status:** Accepted
**Date:** 2026-12-24
**Builds on:** [ADR 0003](0003-fcm-wake-push.md) (a push is a hint to sync),
[ADR 0009](0009-web-websocket-ticket-auth.md) (the ticket a browser upgrades with) and
[ADR 0011](0011-web-local-first.md) (the web client's sync engine). Adds a socket and two
messages; changes no existing route, message or rule.

## Context

A phone hears about a change it did not make in two ways: a socket per list while the app is
open, and an FCM wake when it is not. A browser has neither for most of what it shows. `web/`
holds one socket, for the list that is open, and has no push channel at all (Web Push is "its own
later project", ADR 0012). So the lists screen learned about a change only when the tab regained
focus, and a list created on the phone did not appear in an open browser at all — measured on
2026-12-24: signed in, list added on the phone, and the page made no request for the next minute
and a half, until a focus event was fired at it by hand.

A socket per list, as Android has, does not close that gap. A new list is known only through
`GET /auth/memberships`, which no list socket can announce, and a browser pays a ticket and an
upgrade per socket where OkHttp pays a header.

## Decision

**One WebSocket per signed-in client for the whole account, `GET /auth/signals`, carrying
content-free signals. A slow timer underneath it, faster while it is down.**

- **Two signals** (`protocol/src/signal.ts`): `list-changed {listId, seq}` and
  `memberships-changed {}`. Held to M1's rule — they name what moved, never what it moved to —
  and pinned by complete-key-set fixtures the way the wake payload is. The client pulls over
  HTTP through the same `apply` as everything else (F5.6), so a signal lost, late or repeated
  costs freshness and never correctness.
- **The sockets live in `UsersRoom`**, accepted with the Hibernation API and tagged with the
  user id. `UsersRoom` is already told about every accepted change (`listChanged`, for the wake
  push) and already owns memberships, so it can fan out without a new hop: after recording the
  list's head it sends `list-changed` to every member's sockets, skipping the devices `ListRoom`
  says already have the change. `memberships-changed` is sent where a membership row is written
  — claim, join, removal, order, notification choice — to the accounts whose answer it changes.
- **Recipients are worked out when a signal is sent**, from the membership table as it stands,
  not from anything remembered at connect. An account taken off a list hears nothing more about
  it on a socket it already holds. This is fan-out, not authorization: the socket grants access
  to nothing, and L3 is untouched.
- **The upgrade authenticates as the list socket's does** — bearer, or a `?ticket=` from
  `POST /auth/ws-ticket` — with no membership check, since it is not for a list. A ticket is
  redeemed inside the same `UsersRoom` call that accepts the socket, so connecting costs one
  round trip to that object rather than the three a list socket's upgrade makes.
- **No handshake.** The client sends nothing but `ping`. It runs a full sync every time the
  socket opens, which covers the time it was not connected.
- **The timer underneath (`web/src/data/freshness.ts`).** While the tab is visible: a full sync
  every 20 seconds when the socket is down, every 5 minutes when it is up. Android has the same
  shape — the periodic `WorkManager` sync under socket and push (H3.12).
- **A list with no recorded head is asked once per page load**, not on every sync.
  `Membership.maxSeq` of `null` still means "ask" — the first sync after a load pulls every list
  regardless — but once that has answered, a list whose head is still `null` has had no write
  recorded since, exactly as a list whose head equals the cursor has not. Without this, a timer
  that syncs every 20 seconds would pull every such list every 20 seconds.
- **`web/` keeps its socket for the open list.** That one delivers the change itself; a signal
  delivers a reason to fetch it, one round trip later.

## Consequences

- A change made on the phone reaches an open browser in about the time of one catch-up request,
  on any screen, and a list created or shared elsewhere appears without a reload.
- `UsersRoom`, a singleton, now holds sockets. Hibernation means an idle one costs nothing, and
  one account is capped at `MAX_ACCOUNT_SOCKETS_PER_USER` (16); one more is refused with `429`.
  The platform's ceiling of 32,768 sockets per object is the size at which this has to move —
  see "a Durable Object per account" below.
- Each accepted change now costs `UsersRoom` one member lookup and a send per connected member
  socket, when any socket is open at all. It was already doing a device lookup for the push.
- A browser tab mints two tickets on connect instead of one. The account socket's reconnect
  backs off to a minute, so a socket that keeps failing stays far inside
  `WS_TICKET_MINT_PER_CLIENT`.
- Deleting an account closes its account sockets (ADR 0007's "every row naming the user goes",
  applied to connections).
- Android does not use it. It could — the upgrade accepts a bearer token — and one account
  socket in place of a socket per list is the obvious follow-up there. Not part of this change.
- No protocol version bump: one new route and two new messages on it (F2).

## Alternatives considered

- **Only the timer.** Client-only and small, and it is in this change as the floor. Alone it
  makes "never" into "within 20 seconds", for a request every 20 seconds from every open tab
  whether or not anything changed.
- **A socket per list, as Android has.** One ticket, one upgrade and three object calls per
  list, for every list on the account, on every page load — and it still cannot announce a new
  list.
- **A Durable Object per account holding that account's sockets.** Scales without a ceiling, but
  every change would then cost one more call per member from `UsersRoom` to reach it, and needs
  a new class and migration. The right move if the singleton's socket count ever matters; the
  wire contract here would not change.
- **Sending the change itself down the account socket.** One round trip faster. Rejected for
  now: it would put list content on a socket whose audience is decided by a fan-out rather than
  by the Worker's per-request membership check, which is the line L3 draws. A hint keeps that
  line where it is.
- **Web Push.** Reaches a closed tab, which this does not. A service worker, VAPID keys and a
  subscription table — still its own project (ADR 0012).
- **Server-sent events.** No ticket needed, since `fetch` can set a header. But a streamed
  response keeps the object awake for as long as it is open, where a hibernating WebSocket does
  not, which is the cost ADR 0001's free-tier economics rest on.
