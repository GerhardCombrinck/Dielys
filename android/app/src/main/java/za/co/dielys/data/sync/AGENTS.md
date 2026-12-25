# data/sync/AGENTS.md

The outbox drain, cursor, and apply-change logic. This package is where every H3 offline
scenario lives or breaks.

- The outbox write and its local Room write MUST be one transaction (F5.7) — never write the
  entity first and the outbox row after in a separate call.
- The cursor advances only after a change is committed locally (F5.8), never on receipt.
- Every mutation MUST carry an idempotency key generated once, at creation time, not
  regenerated on retry — the retry must send the *same* key or F5.2 buys nothing.
- WorkManager, not a coroutine tied to a `ViewModel` scope — the drain must survive process
  death (H3.4).
- A change received over WebSocket and a change received via `?since=` catch-up MUST go
  through the same apply-change function. Two code paths here is how a gap gets missed.

## When a run fails, and when one is asked for

- `SyncWorker` runs `SyncEngine.syncWithQuickRetry`: a run that got no answer at all
  (`ApiException.Transport`) is tried again at once and then once more five seconds later,
  before `Result.retry()` hands it to `WorkManager`'s 30-second backoff. A phone changing
  network mid-request is the commonest failure and is over in a second or two. A server that
  answered with an error is not asked again early.
- Coming back to the app asks for a sync (`SyncSockets.syncOnReturn` →
  `SyncScheduler.requestSyncNow`), with `ExistingWorkPolicy.REPLACE` so it does not queue
  behind a run that is sitting out a backoff. That is the only use of `REPLACE`; everything
  else appends, so a burst of pushes cannot keep cancelling the run in flight.

## The socket

`SyncSockets` supervises one `ListSocketSession` per list; `ListSockets` in `data/remote`
is the transport behind it, so the session logic is testable without a device (H1).

- The socket is a latency optimisation and nothing else. Every scenario in H3 MUST still
  pass with it never connecting at all — FCM wakes a backgrounded phone (M2) and the
  half-hourly worker is the floor (H3.12).
- No mutation ever goes out over the socket. The outbox drains over HTTP because it has to
  work with the app not running (H3.4), and a second write path is a second place for F5.2
  to be wrong.
- The access token goes on the upgrade request as `Authorization: Bearer`, never in a frame
  after it (L3): the Worker authorises against `UsersRoom` before anything reaches
  `ListRoom`, and it never sees a frame.
- The upgrade also carries `deviceId` on the query string. `ListRoom` attaches it before
  `hello` arrives, which is what lets `UsersRoom` leave a connected device out of the wake
  fan-out — M2 says a device with an open socket MUST NOT also get a push for the same
  change.
- A message this build cannot parse is ignored, never fatal and never applied (F2/F3).
- App-level `ping`/`pong` on a 30s interval with one interval of grace, matching the Durable
  Object's `setWebSocketAutoResponse`, which answers at the edge without waking it. A missed
  pong closes the socket; the reconnect starts from the cursor (H3.11).
- A `GAP` from `ChangeApplier` pulls `?since=cursor` over HTTP (F5.6). Nothing here pages.
- Reconnect backoff is exponential with jitter, reset only once a session has handshaked.
  A 403 or a rejected `hello` stops that list rather than retrying it.
- So a socket is only asked for once it can be granted: `ListDao.observeClaimedIds` leaves out
  a list made on this phone until the drain has claimed it. Asking earlier gets a 403, and that
  list then had no socket until the app next came back to the foreground.

## The scenarios every client shares

`SharedScenariosTest` plays each file in `protocol/fixtures/scenarios/` against the real
database, repository and `SyncEngine`, with `FakeSyncApi` as the server. The web client plays
the same files (ADR 0022). A change to the outbox, the cursor or `ChangeApplier` that breaks
one of them has made this app behave differently from the others: fix the app, or change the
scenario and every client together. `OfflineScenariosTest` and its neighbours keep what only
this app has (two phones against one fake, `WorkManager`, the socket session).

See docs/SYNC.md for why, not just what.
