# Dielys wire protocol

`PROTOCOL_VERSION = 2` (`src/version.ts`). Versions still served:
`SUPPORTED_PROTOCOL_VERSIONS = [2]`.

This document, `src/types.ts`, and `fixtures/` are one unit — a change to any one of them
without the other two is incomplete (CODE_STANDARD.md F1, F4).

## Entities

- **`Task`** — id (UUIDv7), listId, title, done, starred, position (fractional index string),
  deletedAt (tombstone), updatedAt (server timestamp).
- **`TaskList`** — id (UUIDv7), title, backgroundPhotoUrl, archived, deletedAt, updatedAt.

Bounds enforced at the boundary (F3): `MAX_TITLE_LENGTH` 1000, `MAX_POSITION_LENGTH` 256,
`MAX_URL_LENGTH` 2048, `MAX_ID_LENGTH` 64. A message that breaches one is rejected with
`code: "malformed"`, never truncated — silently shortening a user's text is worse than
refusing it.

## Changelog

Every accepted mutation to a list becomes a `ChangeEnvelope`, with a `seq` assigned inside the
list's `ListRoom` Durable Object. Clients apply changes in seq order and hold a per-list
cursor. See `docs/SYNC.md`.

Each envelope names the device that made the write (`deviceId`) and the account
(`authorUserId`, see "Notifications for a list").

`ChangeEnvelope` is a discriminated union on `entityType: "task" | "list"`. The discriminator
is explicit rather than inferred from the shape of `entity`, so that adding a field to either
entity can never start misclassifying old rows.

## Mutations

A `Mutation` names **only the fields it intends to change**, in `patch`. This is what makes
per-field last-write-wins (F5.4) work: two devices editing different fields of the same task
while offline send disjoint patches, and both survive. Sending whole entities would make every
edit clobber every field.

- An absent key in `patch` means "leave alone".
- A `patch` naming an `entityId` the list has never seen is a **create**. A task create MUST
  carry `title` and `position`; a list create MUST carry `title`. Anything less is rejected
  with `incomplete-create` — the server does not invent defaults for fields only the client
  can know.
- `entityId` is always client-generated (F5.1). The server never mints one.
- **Tombstones are sticky** (F5.3). Once `deletedAt` is set, a later patch may still update
  other fields, but `deletedAt: null` is ignored — an update never resurrects a deleted row.
  This is the defined winner H3.7 requires; plain LWW would let arrival order decide.
- **Only the list's owner may delete it.** A list mutation that sets `deletedAt` from a member
  is refused with `forbidden` — 403 over HTTP, an `error` frame over the socket — carrying the
  mutation's `idempotencyKey`. Every other mutation is open to every member. A member who wants
  a list gone from their own phone leaves it instead (`DELETE /lists/{listId}/members/{self}`).
  See `docs/adr/0006-owner-only-list-delete.md` for why the socket is where this has to be
  enforced too.
- **Only the list's owner may archive or restore it** (`docs/adr/0014-archive-a-list.md`).
  `archived` puts the list away for everybody on it — every member's lists screen moves it to
  an Archived section — so it follows delete's rule: a list mutation that carries `archived`,
  either value, from a member is refused with `forbidden`. Unlike a tombstone it is ordinary
  per-field last-write-wins, and `archived: false` restores the list. It is a boolean rather
  than a timestamp so that restoring is a value a client can send; a patch never needs an
  explicit null for it. A list change stored before the field existed has no `archived` of its
  own, and the server sends `false` for it, so a reader always gets a value.

## Messages

| Direction | `type` | Purpose |
|---|---|---|
| C → S | `hello` | Opens a session: protocol version, list, cursor, device |
| C → S | `mutate` | One mutation, carrying its idempotency key |
| C → S | `catch-up` | Pull everything after a cursor (same as `GET ?since=N`) |
| S → C | `hello-ok` | Session accepted; carries `maxSeq` so the client sees at once that it is behind |
| S → C | `hello-error` | `unsupported-protocol-version`, `unauthorized`, or `malformed` |
| S → C | `change` | A change pushed as it happens — the latency path |
| S → C | `ack` | Result of a mutation; `duplicate: true` when the key was already applied |
| S → C | `catch-up-response` | A page of changes; `truncated` when more remain |
| S → C | `error` | A rejected message, with a stable `code` and no internal detail |

## Handshake

1. Client opens a WebSocket, sends `ClientHello` with its `protocolVersion`, `listId`,
   `cursor`, and `deviceId`.
2. Server replies `ServerHelloOk`, or `ServerHelloError` with `code:
   "unsupported-protocol-version"` if the client is on a version the server no longer serves,
   or `"unauthorized"` if the Worker's membership check (CODE_STANDARD.md L3) fails for this
   device's user.
3. On a detected seq gap, the client sends `CatchUpRequest` (equivalent to `GET ?since=N` over
   HTTP — both paths apply through identical code, F5.6).

Liveness uses the Hibernation API's automatic ping/pong: the client sends `ping` and the
runtime answers `pong` without waking the DO. A missing pong is how H3.11 (socket dies
silently) gets detected; recovery is a reconnect plus a catch-up pull, never a resync from
scratch.

## Transport

The WebSocket is an optimization. The **HTTP path is the primary write path**, because the
Android outbox drains from `WorkManager` with no socket open:

- `POST /lists/{listId}/mutate` — body is one `Mutation`, response is a `MutationAck`.
- `GET /lists/{listId}/changes?since=N` — response is a `CatchUpResponse`.
- `GET /lists/{listId}/ws` — WebSocket upgrade.

## Authentication

Types in `src/auth.ts`. Full rationale in `docs/adr/0002-authentication.md`; the enforceable
rules are CODE_STANDARD.md L1–L3.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/login` | none | `LoginRequest` → `TokenPair` |
| POST | `/auth/refresh` | none | `RefreshRequest` → `TokenPair`, rotating the refresh token |
| POST | `/auth/magic/request` | none | `RequestMagicLinkRequest` → `RequestMagicLinkResponse`. Mails a link and a code |
| POST | `/auth/magic/verify` | none | `VerifyMagicLinkRequest` → `TokenPair` |
| POST | `/auth/magic/verify-code` | none | `VerifyMagicCodeRequest` → `TokenPair`. See "Signing in with the code" |
| GET | `/auth/password` | access token | No body → `PasswordStatusResponse`. See "Passwords" |
| PUT | `/auth/password` | access token | `SetPasswordRequest` → `204`. See "Passwords" |
| GET | `/auth/memberships` | access token | Lists the caller can reach, in the caller's own order |
| POST | `/auth/memberships/position` | access token | `SetListPositionRequest` → `SetListPositionResponse` |
| POST | `/auth/ws-ticket` | access token | No body → `WsTicketResponse`. See "Authenticating the WebSocket from a browser" |
| GET | `/auth/signals` | access token or ticket | WebSocket upgrade. See "Account signals" |
| GET | `/auth/sync-settings` | access token | No body → `SyncSettings`. See "Background sync setting" |
| PATCH | `/auth/sync-settings` | access token | `SyncSettingsPatch` → `SyncSettings`. See "Background sync setting" |
| POST | `/lists/{listId}` | access token | Claim a client-generated list id as owner |
| POST | `/lists/{listId}/invite` | access token, owner | `CreateInviteRequest` → `CreateInviteResponse` |
| POST | `/invites/accept` | access token | `AcceptInviteRequest` → `AcceptInviteResponse` |
| DELETE | `/account` | access token | Erases the caller's account. `204`, no body. See "Deleting an account" |
| POST | `/account/deletion/request` | none | `RequestAccountDeletionRequest` → `RequestAccountDeletionResponse` |
| POST | `/account/deletion/confirm` | none | `ConfirmAccountDeletionRequest` → `204` |
| POST | `/admin/users` | `ADMIN_TOKEN` | Account creation (L2). Not a public endpoint |
| DELETE | `/admin/users/{userId}` | `ADMIN_TOKEN` | Erases that account, as `DELETE /account` does. `204`, also for an id with no account. For the admin page |

**There is no public registration route** ([ADR 0020](../docs/adr/0020-registration-closed.md)).
An account begins when an emailed link or code is redeemed for an address that has none, or
with `POST /admin/users`. `POST /auth/register`, which ADR 0004 made public, is gone and
answers `404` like any unknown path.

Every request carries the access token as `Authorization: Bearer <jwt>` — **including the
WebSocket upgrade**. The token is on the upgrade request rather than in the `hello` message
because L3 requires the *Worker* to authorize before anything reaches a `ListRoom`, and the
Worker cannot see messages sent after the socket is established. OkHttp sets headers on an
upgrade, so the Android client can do this; a browser cannot.

### Authenticating the WebSocket from a browser

`docs/adr/0009-web-websocket-ticket-auth.md` has the full reasoning. In short: `POST
/auth/ws-ticket` (bearer-required, no body) exchanges the caller's access token for a
short-lived (60s), single-use `WsTicketResponse.ticket`. The browser opens `GET
/lists/{listId}/ws?ticket=...` instead of setting a header; the Worker redeems it against
`UsersRoom` and runs the same membership check either path takes (L3). `changes` and `mutate`
never accept a ticket — a browser's `fetch` can set `Authorization` like any other client, so
only the upgrade needed a second path.

Errors carry a stable `code` (`AuthErrorCode`) and never a stack or an internal message (D4).
`invalid-credentials` covers a wrong password, a wrong email, and an account that does not
exist, deliberately — three distinct codes would be an account-enumeration oracle.

### Creating and sharing a list

List ids are client-generated (F5.1), so the server cannot grant ownership at creation time.
Instead the client picks a UUIDv7 and **claims** it: the first caller to claim an id nobody
holds becomes its owner. Claiming a list you already belong to is a no-op, so an outbox retry
is harmless; claiming one somebody else holds is refused.

The owner shares a list by typing the recipient's email address; the server mints an invite
scoped to that address (`email` on the invite's JWT claims) and **mails the link itself** —
the owner's own device never sees the bearer token. Accepting is still a POST to
`/invites/accept` with just the token, but `UsersRoom` now checks the accepting account's own
email against the one the invite was minted for and refuses (`forbidden`) on a mismatch: an
invite can only be finished by the address it was addressed to, not by whoever ends up holding
the link.

A request for a list the caller is not a member of returns **403, not 404**: membership must
not double as an oracle for which list ids exist.

### Ordering the lists

The order the lists appear in belongs to the **member**, not the list: `Membership.position`
is a fractional index (F5.5) stored per `(user, list)` in `UsersRoom`, so two people sharing a
list each drag their own copy around without touching the other's screen. It is not part of a
list's changelog for the same reason — a `ListRoom` change is seen by everybody on that list.

`POST /auth/memberships/position` sets one membership's key, computed client-side from the two
neighbours it was dropped between. A membership with a null position sorts after every
positioned one, by age, so a newly joined list lands at the bottom rather than in the middle.

### Background sync setting

`SyncSettings` (ADR 0010) is the first synced value that is not a list, a membership, or account
identity — it governs a purely mobile behaviour (Android's periodic `WorkManager` catch-up, the
floor under the socket and push when both miss) but is held in `UsersRoom` rather than local
device storage, so it can be read and changed from `web/` even though `web/` never acts on it
itself.

It follows `Membership.position`'s pattern, not a list's changelog: one row per user, no seq, no
idempotency key. `PATCH /auth/sync-settings` is last-write-wins on whichever field the caller
supplies — a retried identical body is the same state, the same reasoning `SetListPositionRequest`
gives for not needing F5.2. `intervalMinutes` is bounded to
`[MIN_SYNC_INTERVAL_MINUTES, MAX_SYNC_INTERVAL_MINUTES]` at the boundary (F3); a value outside it
is `malformed`, not silently clamped.

### Which lists have changed

`Membership.maxSeq` is the highest `seq` the list's changelog has reached, as far as `UsersRoom`
knows. A client whose cursor for that list is already at or past it has nothing to fetch, and
can skip `GET /lists/{listId}/changes` for it — which is most lists on most background syncs.

It is a **lower bound**, not the truth. `ListRoom` reports each accepted change to `UsersRoom`
after acknowledging it, without waiting (the same call that sends the wake push, M2), so the
recorded head can lag the room it describes. So:

- `null` — no write recorded since this field was added — means **ask**, never "nothing new".
- A client MUST still pull every list in full on some slower cadence, rather than trusting the
  head forever. The Android client does it once a day.
- A head only ever moves forward, even when reports arrive out of order.

Additive: an older client ignores the field, and an older server's answer has no field, which a
client treats as `null`.

### Notifications for a list

`Membership.notify` is the set of `NotifyEvent`s — `added`, `checked`, `deleted`, `updated` —
this member wants a phone notification for on this list. Per member, like `position`, and
empty by default: nobody is notified about a list until they choose to be, including on a
list they have just been invited to. `POST /auth/memberships/notify` with a
`SetListNotifyRequest` replaces the whole set (`[]` turns it off); no seq, no idempotency key,
the same last-write-wins reasoning as the list order. A list the caller is not on is `403`.
Only a shared list offers the choice, but the server does not enforce that: a list that stops
being shared keeps its set and simply has nobody else to be notified about.

The notification itself is never sent by the server. The wake push stays exactly as M1 has it
— `{type, listId, seq}` and nothing else — and the phone composes anything it shows from its
own replica after the sync that push starts (ADR 0012). What the server adds is:

- **`ChangeEnvelope.authorUserId`** — the account that made the write, set by the Worker from
  the authenticated caller, so a phone can leave its own account's edits (made on another
  device) out. Null on a change older than the field; null is never treated as "somebody
  else".
- **Wake priority.** A device whose account has a non-empty `notify` on the list, and did not
  make the write, is woken at FCM `high` priority; every other device at `normal`. Android
  demotes an app whose high-priority pushes do not end in a visible notification, so the
  priority goes where a notification is actually likely.

Additive: an older client ignores both fields; an older server's membership has no `notify`,
which a client reads as empty.

### Signing in with the code

Every magic-link email carries a 6-digit code (`MAGIC_CODE_LENGTH`) beside the link —
`docs/adr/0008-sign-in-code.md`. The server ignores spaces and dashes in what was typed.

`POST /auth/magic/verify-code` with the email the link was sent to, the code, and the device id
does what tapping the link does: creates the account on first use and answers a `TokenPair`.
Code and link share one use — redeeming either spends both. A wrong code answers
`invalid-token`; the fifth wrong code for a link burns it. Past its 15 minutes, `token-expired`.
After 10 wrong codes for one address in a day, every code for that address answers
`rate-limited` until the day is out — the link in the email still works.

### Passwords

`docs/adr/0019-optional-password.md`. A password is optional and is a second way in; the
emailed link and code keep working for every account.

**Choosing one with the email.** `POST /auth/magic/request` takes an optional `purpose`.
`set-password` words the email for choosing a password and points its link at the web client's
`/password?token=…` page rather than the App Link `/magic`. `POST /auth/magic/verify` and
`POST /auth/magic/verify-code` take an optional `password`: with one, the redemption that signs
the caller in also makes that the account's password, creating the account if the address is
new. This is both sign-up with a password and a forgotten password. The server does not record
the purpose — any outstanding link or code may be redeemed with or without a password. A
password outside `MIN_PASSWORD_LENGTH`..`MAX_PASSWORD_LENGTH` answers `malformed` and leaves the
link and code unspent.

**Signing in with one.** `POST /auth/login`, as before. After 10 wrong passwords for one address
in an hour, every password for that address answers `rate-limited` until the hour is out, the
right one included; the emailed link and code are unaffected.

**From a session.** `GET /auth/password` answers whether the caller's own account has a
password. `PUT /auth/password` sets one. If the account already has one, `currentPassword` must
be sent and be right; otherwise the answer is `invalid-credentials` with status **403** (never
401, which clients read as the end of the session). Wrong current passwords count towards the
same hourly limit as wrong logins.

Additive: an older server ignores `purpose` and `password`, so an older deployment sends the
sign-in email and signs the caller in without setting anything; a client should read
`GET /auth/password` afterwards rather than assume.

### Deleting an account

`DELETE /account` erases the caller's account for good — `docs/adr/0007-account-deletion.md`.
The email address, sessions, device rows and memberships are removed, not tombstoned. Of the
caller's lists:

- one nobody else is on is erased, room and all;
- one they own that others are on passes to the member who has been on it longest;
- one somebody else owns simply loses them as a member.

Every open socket on a list that survives is closed with `1012`, so clients reconnect and are
authorized against the memberships as they now stand. `204` on success, and also for an account
that is already gone, so a retry after a lost response is safe. After it, the caller's refresh
token is refused like any other dead one.

An invite to a list that has no members left is refused with `forbidden`.

Without the app, the same deletion is reached from `dielys.com/account/delete` in two steps.
`POST /account/deletion/request` takes an email and answers `{ expiresIn }` whether or not the
address has an account; when it does, a link to `/account/delete/confirm?token=…` is mailed to
it. That page deletes nothing on its own — mail scanners open links — until the person presses
its button, which sends `POST /account/deletion/confirm` with the token. A token is single-use,
expires with the same 15 minutes as a magic link, and can never be redeemed as a sign-in.

## Wake push (M1)

Types in `src/push.ts`. The enforceable rule is
[M1](../docs/CODE_STANDARD.md#standard-m1), and it is a `(SYNC)` one.

A push is a **hint to sync**, not a message and not a transport. The payload is exactly three
keys:

```json
{ "type": "sync", "listId": "01936b2a-4c3d-7e8f-9a0b-1c2d3e4f5a6b", "seq": "7" }
```

No task title, no list name, no note body, ever. Google's and Apple's servers are as much
"outside this system" as a log aggregator is, so the same rule applies as to logging (D4). On
receipt the client runs a normal sync and reads its own replica; anything it puts on screen is
composed from local data afterwards, never from the payload.

**To Android** the server sends it as an FCM **data** message — never a `notification`
payload (ADR 0003).

**To an iPhone** it sends it through APNs as a **background** push (ADR 0023). APNs requires
its own `aps` dictionary in every push, so the same three keys travel beside it:

```json
{
  "aps": { "content-available": 1 },
  "type": "sync",
  "listId": "01936b2a-4c3d-7e8f-9a0b-1c2d3e4f5a6b",
  "seq": "7"
}
```

`content-available` is the whole of `aps`. There is no `alert`, `badge` or `sound`, which is
the APNs form of "data only": the push wakes the app and shows nothing.

`seq` is a **decimal string**. FCM's `data` field is `map<string, string>` at the API level,
so a JSON number cannot travel in it. That is an encoding constraint on one field, not a
relaxation of M1 — the key set is unchanged. APNs could carry a number and carries the same
string, so the hint is one shape on both. `fixtures/push/sync-wake.json` and
`fixtures/push/sync-wake-apns.json` pin both, and a test holds them to the same three values.

The client does not act on `listId` or `seq` beyond logging them: a wake drains the outbox and
catches up **every** list, so the two fields describe what happened rather than deciding what
to do. That is also why every pending wake collapses to one on the push service's side.

Delivery is best-effort by design. A dropped push means a list is late, not wrong. On Android
the half-hourly `WorkManager` sync is the floor under it (H3.12); on an iPhone the floor is
the system's background refresh, which runs when the system chooses, and a sync every time the
app comes to the front. Apple delivers a background push less reliably than Google delivers a
data message: it may be held back, and it is not delivered to an app the person has swiped
away (ADR 0023).

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/devices/token` | access token | `RegisterDeviceRequest` — store this device's push token |

The body is one of two shapes, never both (`fixtures/push/register-device-*.json`):

- `{ "fcmToken": "…" }` from Android.
- `{ "apnsToken": "…", "apnsEnvironment": "production" | "sandbox" }` from an iPhone. The token
  is the device token as lowercase hex. The environment is which of Apple's two push services
  issued it: `sandbox` for a build run from Xcode, `production` for TestFlight and the App
  Store. A token only works on the service that issued it.

A device that registers again replaces what it registered before. The device the token is
filed under comes from the access token's `deviceId` claim, not from the body: a client must
not be able to register a push token against somebody else's device.

## Account signals (ADR 0017)

Types in `src/signal.ts`. One socket per signed-in client, for the whole account rather than for
one list: `GET /auth/signals`, a WebSocket upgrade. It exists so that a client with no push
channel — a browser — still hears that something changed on a list it does not have open, or
that it has a list it has never heard of.

A signal is a **hint to sync**, held to the wake push's rule (M1): it names what moved and never
what it moved to. There are two, and these are their complete key sets:

```json
{ "type": "list-changed", "listId": "01936b2a-4c3d-7e8f-9a0b-1c2d3e4f5a6b", "seq": 7 }
{ "type": "memberships-changed" }
```

- **`list-changed`** — a list this account is on has a change this device was not already sent.
  Not sent to the device that made the write, nor to one holding that list's own socket, which
  has had the change itself. `seq` is a JSON number; the wake push's decimal string is FCM's
  constraint and does not apply here. The client pulls `GET /lists/{listId}/changes?since=cursor`
  when `seq` is past its cursor, and does nothing when it is not.
- **`memberships-changed`** — what `GET /auth/memberships` answers for this account is different
  now: a list claimed or joined on another device, the account taken off one, somebody joining
  or leaving a list it is on, or its own order or notification choice set elsewhere. The client
  asks again.

A client treats a `type` it does not know, or a `list-changed` for a list it does not know, as a
plain hint to run a full sync. So a new signal is an additive change.

Server to client only. There is no handshake and no cursor: the client runs one full sync each
time the socket opens, which covers whatever was sent while it was not connected, and from then
on the signals keep it current. Liveness is the same automatic `ping`/`pong` the list socket
uses.

The upgrade authenticates the way the list socket's does — `Authorization: Bearer`, or from a
browser `?ticket=` from `POST /auth/ws-ticket` — but there is no membership check, because the
socket is not for a list. Who a signal goes to is decided from the memberships **as they stand
when it is sent**, so an account taken off a list hears nothing more about it on a socket it
opened before. An account may hold `MAX_ACCOUNT_SOCKETS_PER_USER` of them; one more is refused
with `429 rate-limited`. Deleting the account closes them.

Delivery is best-effort, like the push. A client MUST NOT rely on it: it still syncs when it
comes to the foreground and on a slow timer underneath, and faster on that timer while the
socket is down.

## Positions (F5.5)

`Task.position` is an opaque string to the server — it stores and returns it, and never
computes one. Ordering is **client-side**, ascending by `(position, id)` under **plain byte
comparison**. Never `localeCompare`: it would put `"a"` before `"B"` and silently reorder the
list.

The scheme is an order key: a base-62 integer part whose first character encodes its own
length, plus an optional fractional part. Appending increments the integer, so the first 62
items are two characters (`a0`..`az`), the next 3,844 are three (`b00`..`bzz`). Inserting
between two items is the only operation that lengthens a key. `a`..`z` are positive integer
parts, `A`..`Z` negative — prepending walks down through `Zz`, `Zy`, and so on.

The reference implementation is `server/src/domain/position.ts`; the Kotlin client mirrors it.
`fixtures/positions.json` is what makes a mismatch fail a build rather than fail in a shop.

Two devices inserting at the same spot while offline **can generate the same key**. Nothing
prevents that — there is no coordination while offline. That is why the sort is `(position,
id)`: the UUIDv7 breaks the tie identically on both devices, both rows survive, and neither is
a duplicate ([H3.9](../docs/CODE_STANDARD.md#standard-h3)).

## Versioning rules (F2)

- Additive changes (new optional field, new message type) do not bump `PROTOCOL_VERSION`.
- Breaking changes (removed field, changed meaning, changed type) bump it, and the PR states
  the rollout plan.
- Unknown fields on a received message are ignored, never rejected.

### Version 1 → 2

Breaking: `ChangeEnvelope` gained a required `entityType`. Rollout plan: none needed — no
client has ever spoken version 1. The Android app has no sync code yet and the Worker rejected
every request with 501 until this change, so there is no deployed reader of the old shape.
Version 1 is not in `SUPPORTED_PROTOCOL_VERSIONS`; a client claiming it is told
`unsupported-protocol-version`.

## Fixtures

`fixtures/changes/` holds `ChangeEnvelope` payloads, including the edge cases F4 requires:
tombstoned task, unicode title, maximum-length title (exactly at the bound), and a conflicting
update pair that ties on `serverTimestamp` so the device-id tiebreak is pinned down.
`fixtures/messages/` holds one whole wire message per `type`, including an empty
`catch-up-response`. `fixtures/push/` holds the wake payload as each push service carries it,
whose test asserts the *complete* key set rather than a subset — that assertion is how M1 fails
a build instead of leaking — and the two bodies of `POST /devices/token`.
`fixtures/positions.json` holds the fractional-indexing vectors. `fixtures/auth/` holds
plain-HTTP request/response bodies, each with its own shape check (the password requests of
ADR 0019 among them). `fixtures/signals/` holds one
account signal per `type`, with the same complete-key-set assertion as the wake payload. No
Android code reads a signal yet, so the Kotlin suite does not parse that directory.
`changes/task-created-no-author.json` is a change written before `authorUserId` existed.

Both the TypeScript and Kotlin test suites parse every fixture and assert a byte-identical
round trip. Fixtures are hand-written, never generated by the code under test.

## Client scenarios (ADR 0022)

`fixtures/scenarios/` is not wire format. Each file is one thing a client must do when the
network is missing, late or wrong, written once and run by every client against its own
replica, outbox and sync engine, with only the server faked. The types are
`src/scenario.ts`; `test/scenarios.test.ts` checks every file for shape, so a misspelt step
fails here instead of being skipped by a runner.

A scenario is a name, the rules it holds a client to (their ids in `docs/CODE_STANDARD.md`),
and steps played in order. A step names a list or a task by an alias the scenario chose,
never by an id, because the client under test mints the ids (F5.1).

| Step | What it does |
|---|---|
| `{ "do": … }` | Something the person does on the device: `createList`, `renameList`, `addTask`, `renameTask`, `setDone`, `setStarred`, `deleteTask`. One local commit each. |
| `{ "server": … }` | How the fake server behaves from here on: `offline`, `online`, `loseNextResponse` (applied, answer lost), `rejectNextMutation` (a 400), `sessionExpired` (a 401 to everything), or `pageSize` with a `size`. |
| `{ "theirs": "task" \| "list", "patch": … }` | Another device's edit, straight into the server's changelog. The patch is a `TaskPatch` or `ListPatch` as on the wire. |
| `{ "sync": … }` | Run one sync; it must report `success`, `retry` or `session-expired`. |
| `{ "restart": true }` | The app is killed and started again over what it had stored. |
| `{ "deliver": seq, "list": …, "outcome": … }` | Hand the device that change from the server's changelog, as a socket would; applying it must report `applied`, `already-applied` or `gap`. |
| `{ "expect": … }` | What the device now holds: `lists` (titles), `tasks` per list in position order, `pending` and `stuck` outbox rows, `cursor` per list, and what the `server` saw. |

Rules for a runner:

- It plays the client's real code. Only the server is a stand-in.
- A step it does not know is an error, never a skip.
- `tasks` lists the tasks that are not deleted, sorted by `position` in plain code-unit order
  and then by id. That is the order of the data, not of any screen: a screen may group
  starred or ticked tasks its own way.
- Ids minted in a row must sort in the order they were made, so that a tie on position does
  not depend on how fast the test ran. Every runner uses a clock that steps a millisecond per
  read.

There are three runners: `web/src/data/scenarios.test.ts`, Android's `SharedScenariosTest`
and `ScenarioTests.swift` in `ios/DielysCore`.

A scenario that passes on one client and fails on another is a difference between the
clients. Do not loosen the scenario to make it pass: decide which client is right, write that
down, and change the other.

## Voice cleanup (ADR 0016, docs/VOICE.md)

`POST /voice/cleanup`, authenticated with the access token only. Touches no list. The phone records the
hold itself (16 kHz mono 16-bit PCM) and sends it as `audio`, a base64 WAV; the Worker transcribes it
with Whisper and the transcript becomes the only guess. Guesses can still be sent instead of audio.

Request (`VoiceCleanupRequest`): `language` (`en` or `af`), `listName`, `guesses` (up to 10, best
first, each `text` and an optional `confidence`; empty only with `audio`), optional `audio` (up to
1,400,000 base64 characters), optional `field` (text already in the field,
context only), `dictionary` (up to 300 strings), `corrections` (up to 30 `{heard, saved}`).
Every string is at most 200 characters.

Response (`VoiceCleanupResponse`): `text`, `outcome` and, with audio, `heard` (the transcript).
`matched` means the transcript was one of the person's own items and `text` is its spelling;
empty `text` means nothing was heard. `cleaned` means the model's answer, every
word of which came from a guess, the dictionary or a correction. `rejected` means the answer
could not be traced, or the model failed or was off; `text` is then the top guess as heard.
`503` (`internal`) is the off switch; the phone then uses its top guess. Fixtures: `fixtures/voice/`.

### Voice command

`POST /voice/command`, same authentication as cleanup. One spoken instruction that may hold several
items and a target list ("add coffee, bread and milk to Woolies").

Request (`VoiceCommandRequest`): `language`, `listName` (the list on screen), `lists` (every list
name the person has, up to 100), `audio` (base64 WAV, required), `dictionary`, `corrections`.

Response (`VoiceCommandResponse`): `heard` (the transcript) and `actions`, up to 20, each
`{type: "add", text, list?}`. `list` is one of the request's `lists` exactly as sent, or absent
for the list on screen. Every word of each `text` traces to the transcript, the dictionary or a
correction; an action that does not is dropped. Empty `actions` means nothing usable was heard.
Fixtures: `fixtures/voice/command-*.json`.

### Voice corrections

`GET /voice/corrections` and `POST /voice/corrections`, access token only. A correction is one
somebody made on purpose with "Correct dictation" on a row voice added: `{heard, saved, language}`,
where `heard` is what voice wrote. The library is **shared by every account**. `POST` takes one
record and answers `204`; it counts one submission of that correction (texts compared ignoring
case and spacing). `GET` answers `VoiceCorrectionsResponse`: for each mishearing in each language,
the correction submitted most often, the latest on a tie, most recently touched first, at most
500. Contributions are anonymous: no account is recorded with them, so they outlive an account's
deletion (ADR 0007 covers personal data; this is not tied to a person). Fixtures:
`fixtures/voice/correction*.json`.
