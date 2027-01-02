# web/AGENTS.md

React + Vite + TypeScript, consuming `protocol/` the same way `server/` does — a plain
`"@dielys/protocol": "file:../protocol"` dependency, no workspace tooling (there is no root
`package.json`).

## Local-first, like Android

Same model as `android/` ([docs/SYNC.md](../docs/SYNC.md),
[ADR 0011](../docs/adr/0011-web-local-first.md)): the UI reads a **local replica**, every tap is
one local write plus an **outbox** row, and a sync engine makes the server agree afterwards.
Nothing on screen waits on the network. It was online-first until ADR 0011 (issue #74's first
cut) and felt slow for exactly that reason — don't reintroduce an `await` on the server between
a tap and the screen.

`src/data/` is the port, file-for-file where it can be:

| web | Android |
| --- | --- |
| `replica.ts` — lists, tasks, cursors, outbox; `apply()` | Room tables + `ChangeApplier.kt` |
| `idb.ts` — IndexedDB persistence, one transaction per write | Room / `withTransaction` |
| `repository.ts` — every user action as a local commit | `DielysRepository.kt` |
| `syncEngine.ts` — drain, memberships, catch-up, backoff, signals | `SyncEngine.kt` + `WorkManager` |
| `freshness.ts` — the timer under the account socket | the periodic `WorkManager` sync |
| `store.tsx` — per-account lifecycle, React bindings | Hilt wiring |

The rules in `android/.../data/sync/AGENTS.md` apply here unchanged:

- An entity and its outbox row commit in **one** `Replica.transact` (F5.7) — `commit()` is the
  only way a local edit is written, so no caller can split them.
- The cursor moves only in the same write as the change it covers (F5.8). Socket pushes,
  catch-up pages and mutation acks all go through `Replica.apply` (F5.6); a `gap` pulls
  `?since=cursor` over HTTP, never skips.
- The idempotency key is minted once, in `repository.ts`, and the stored body is resent
  byte-for-byte on every retry (F5.2).
- Mutations go out over HTTP only. The socket is a latency optimisation; everything must still
  converge with it never connecting.
- A 4xx other than 401/408/429 parks a row as dead (`Replica.markDead`) — never delete what the
  user typed.
- **IndexedDB schema changes are numbered `onupgradeneeded` steps that keep existing data.**
  Never delete and recreate a store: the outbox is in there (the G2 rule, web edition).

Web-specific differences, all in ADR 0011: no background worker (a tab drains on open, commit,
focus, `online`, and on backoff — a closed tab's queue goes out on its next open); tabs share one
database, with a `BroadcastChannel` reload after each write and a Web Lock around sync; the first
sync per page load pulls every list instead of Android's daily sweep; sign-out erases the replica,
and data belonging to another user id is wiped on open.

### Hearing about changes made elsewhere

A browser has no push, so [ADR 0017](../docs/adr/0017-account-signal-socket.md) gives it one
socket for the whole account: `src/api/accountSocket.ts` on `GET /auth/signals`. The server sends
content-free signals down it (`src/api/signals.ts` reads them): `list-changed {listId, seq}` and
`memberships-changed`. `SyncEngine.signal` answers a named list that is past its cursor with a
plain HTTP catch-up of that list, and everything else — a list it has never heard of, a
membership change, a signal this build does not know — with a full sync. Nothing is ever applied
from a signal itself; it is the web's equivalent of the wake push (M1), not a second transport.

- The socket is not relied on. `src/data/freshness.ts` syncs on a timer while the tab is visible:
  every 20 seconds when the socket is down, every 5 minutes when it is up.
- The socket opening always runs a full sync, to cover what was sent while it was closed. It is
  deliberately not folded into a sync asked for a moment earlier, which may have read the server
  before the socket was there.
- Everything else outside the engine that wants a sync goes through `store.tsx`'s `syncNow`,
  which folds `focus` and `visibilitychange` firing together into one and tells the timer.
- A list the server has no head for (`Membership.maxSeq` null) is pulled on the first sync of a
  page load like every other list, then not again until its head moves (`SyncEngine.asked`).
  Don't "fix" that back to pulling it on every sync: the timer would then pull every such list
  every 20 seconds.
- The per-list socket in `useTaskBoard` stays. It delivers the change itself for the list that is
  open; a signal only delivers a reason to fetch it.

Tests: `src/data/scenarios.test.ts` plays the scenarios every client shares
(`protocol/fixtures/scenarios/`, ADR 0022) against the real replica, repository and engine,
with `src/data/fakeServer.ts` standing in for the server; Android plays the same files. Then
this client's own: `src/data/replica.test.ts` (the F5 rules) and `src/data/syncEngine.test.ts` (the H3
scenarios this client can reach, and the signal handling, against a fake server with a real
changelog). `src/api/accountSocket.test.ts` covers reconnecting and a socket that dies silently,
against a stand-in socket and fake timers; `src/api/signals.test.ts` parses the protocol's own
fixtures; `src/data/freshness.test.ts` covers the timer. `src/api/auth.test.ts` holds what the
sign-in and password calls put on the wire, and `src/domain/password.test.ts` the length rule. `store.tsx` itself has no tests — the
suite runs without a DOM. Pure logic also keeps its fixture-verified tests
(`src/domain/position.test.ts` against `protocol/fixtures/positions.json`).

Guest/offline mode (`HANDOFF-67-guest-mode.md`, Android-only, issue #67) is unrelated to this
and not in scope here.

`localStorage` is where every *local, per-browser* preference lives, not the replica — accent
colour (`src/domain/accentStore.ts`), the Done section's expanded state, new-item placement, the
tick sound and which way this browser last signed in (all `src/domain/uiPrefs.ts`), and the
refresh token itself (`src/auth/SessionContext.tsx`). An invite tapped before sign-in is the one
thing kept in `sessionStorage` instead (`src/domain/pendingInvite.ts`): it only has to last until
this tab has signed in. None of it syncs, on the same
reasoning Android keeps these out of Room: two people on one shared list may set them
differently, and a colour or a placement choice is not something the other person needs to see.

## The WebSocket problem and its answer

A browser cannot set `Authorization` on a WebSocket upgrade the way Android's OkHttp can. This
client mints a one-time ticket first — `POST /auth/ws-ticket` — and opens the socket with
`?ticket=...` instead of a header. Full reasoning in
[ADR 0009](../docs/adr/0009-web-websocket-ticket-auth.md). `changes`/`mutate` still use a normal
`Authorization` header like any other `fetch` call; only the upgrade needed a second path.

## Lists and tasks: two hooks over the replica

`src/sync/useListsOverview.ts` and `src/sync/useTaskBoard.ts` read the replica through
`useSyncExternalStore` and write through `Repository`; their methods still return promises so
the pages' `await`s keep compiling, but they resolve in the same tick. `useTaskBoard` also runs
the list's catch-up and live socket while the page is open — held back until a freshly created
list's claim has landed, since before then the server has no changelog to give. A list's title is
genuinely unknown until its own changelog answers at least once — mirrors Android's
`hasArrived()` gate (`ListsViewModel.kt`) — so `ListRow.title` is `string | null`, not defaulted
to `""`.

## Sharing and account deletion

`src/sync/useSharing.ts` combines what `android/.../MembersViewModel.kt` and
`ListsViewModel`'s invite half do separately — one hook, since there is no dependency injection
here to split them across. Both halves are read live from the server on every open, never
cached, same reasoning as Android's: a stale answer about who can see a list is worse than a
beat of "checking…". An invite tapped while signed out is stashed in `sessionStorage`
(`src/domain/pendingInvite.ts`) and resumed once sign-in completes in that tab — by the
six-digit code or a password. `sessionStorage` belongs to one tab, so a magic link that opens
in a *new* tab signs that tab in without the invite; tapping the invite link again then joins.
Unlike Android, which asks first, `src/pages/InvitePage.tsx` accepts as soon as a signed-in
browser opens the link (`/invite?t=…`); the server only lets the invited address through.

Account deletion has two independent paths, both hitting the same server-side erasure
(`DELETE /account`, ADR 0007): `src/pages/SettingsPage.tsx` for a signed-in user, and the public,
no-session pages at `/account/delete[/confirm]` that Google Play's account-deletion policy
requires. On a deployment those two addresses are answered by the plain HTML pages in
`server/public-static/account/`, not by this client: a real file wins over the SPA shell, and
Play's crawler is not guaranteed to run client-side JS (`server/test/pages.test.ts` holds that).
`src/pages/DeleteAccountPage.tsx` is the same flow inside the SPA, which is what `npm run dev`
shows; a change to the flow has to be made in both. Its routes are checked in `App.tsx` *ahead
of* the sign-in gate, the same way `/magic`, `/password` and `/invite` are: reaching them at all
means there is no reason to expect a session.

## No navigation library

`src/router.tsx` is a few lines of `history.pushState` plus a `popstate` listener — the same call
Android's Compose UI already made ("no navigation library — the back stack is one nullable list
id", `docs/PLAN.md`). A handful of routes (`/`, `/magic`, `/password`, `/invite`, `/settings`,
`/help`, list detail, `/account/delete`, `/account/delete/confirm`) do not earn a routing
dependency (N1).

## Auth: an emailed link or code, and an optional password

By email (ADR 0005/0008): `src/pages/SignInPage.tsx` mirrors
`android/.../ui/auth/AuthScreen.kt`'s state machine (email → "check your email" with a code field
shown alongside it, not a separate step). The magic link itself is a real `https://dielys.com/magic`
URL, so there is no App-Links-style deep-link setup to port — `src/pages/MagicLinkPage.tsx` just
reads the `token` query param. (`dielys.com` redirects it to this client's own host, ADR 0018.)

With a password (ADR 0019), which Android does not have yet. Three rules hold the design
together:

- **A password is only ever chosen with proof of the inbox, or from a session.** Choosing one on
  the sign-in screen ("new here" and "forgot" are the same flow) asks for the email with
  `purpose: "set-password"` and sends the password along with the code that comes back
  (`verifyMagicCode(..., password)`). The link in that email opens `src/pages/PasswordLinkPage.tsx`
  (`/password?token=…`), which asks for the password and redeems the token with it. There is
  no registration route to call instead (ADR 0020).
- **The sign-in screen never asks the server how an address signs in.** Both ways are always
  shown; which one is selected first is this browser's memory of the last one used
  (`getSignInMethod` in `src/domain/uiPrefs.ts`). An endpoint that answered "does this address
  have a password" would be an account-existence oracle.
- **A wrong current password in Settings is a 403, not a 401** (`src/pages/PasswordSettings.tsx`).
  `apiFetch` treats a 401 as a session to refresh; this is not one.

The length rule shown to the person is `src/domain/password.ts`, the same floor the server holds.

## Session storage

The access token lives in memory only (`src/api/client.ts`); a page reload always goes through one
refresh rather than trusting a stored access token. The refresh token is kept in `localStorage`,
keyed by this browser's device id (`src/domain/deviceId.ts`, generated once and reused — it is
what a refresh token is scoped to and what F5.4's LWW tie-break uses), alongside the user id it
belongs to. With both on hand, a reload is signed in *before* that refresh answers, so the lists
paint from the replica straight away, offline included (ADR 0011); only a refresh the server
actually rejects signs the browser out (#83).
`src/auth/SessionContext.tsx` also remembers the typed email there, best-effort — the server
never hands it back (a `TokenPair` carries only a user id), the same gap Android's
`SessionStore.kt` has, solved the same way: capture it when it's typed, not when it's needed.

## Theme

The colours are `src/design/tokens.css` and `src/design/tokens.ts`, generated from
`design/tokens.json` at the repo root, which Android's are generated from too (ADR 0022).
`src/theme.css` is written in terms of them and holds no palette of its own. Not
user-configurable, on the same reasoning Android's theme gives for skipping dynamic/Material
You color: two people on one household list should see the same app.

## Words

`src/i18n/messages/en.ts` and `af.ts` are generated from `design/words.json`. To add or change
a string, edit that file and run `node design/generate.mjs`; see `design/AGENTS.md`. A key
missing from one language is refused by the generator before it is a type error here.

## Deployment

There is no separate hosting for `web/` — `scripts/build-web-public.sh` builds it and merges the
output into `server/public/` (alongside `server/public-static/`: the `dielys.com` home page, the
privacy policy and the Play-required account-deletion pages — ADR 0007), and `server/`'s Worker
deploy ships both together (`.github/workflows/deploy-server.yml`). Same-origin with the API in
every real deployment, which is why `VITE_API_BASE_URL` builds empty there (`src/api/client.ts`)
— only `npm run dev`'s Vite server needs it set to reach a deployed backend across origins.

In production this client lives at `app.dielys.com`, and `dielys.com` is the public site
([ADR 0018](../docs/adr/0018-public-site-and-app-host.md)). `server/src/index.ts` serves this
SPA's shell (`env.ASSETS.fetch`) for any GET it does not otherwise recognise — `/magic`,
`/invite`, `/settings`, `/lists/{id}`, anything — after the assets layer already tried a real
static file first (`server/wrangler.jsonc`). Asked for on `dielys.com`, the same addresses are
redirected here with their path and query, which is how an emailed `dielys.com/magic` link ends
up in this client. Two things follow:

- **Everything this client stores belongs to its origin** — the session, the replica, the
  outbox, every preference above. A change of host signs everyone out once and leaves any
  unsynced edits behind on the old one.
- **Links this client makes to itself are paths, never a host.** The one absolute link is the
  privacy policy in Settings, which names `dielys.com/privacy` on purpose: that is the public
  site's address for it, whichever host the client is on.

`dev` (`dielys-dev.dielys.workers.dev`) and a local `wrangler dev` have one host and no public
site: every address there is this client, and the home page is readable at `/home`.

### Trying it in a browser locally

`npm run dev` here against `npm run dev` in `server/`. A local server sends no email unless its
`.dev.vars` has a real mail key (`/auth/magic/request` answers 503), so make an account with
`POST /admin/users` and sign in on the Password tab. To look at the "check your email" screens
without mail, the request has to be faked in the page; what the code then does on the server is
covered by `server/test/password-flow.test.ts` and `magic-code.test.ts`, which read the link and
code out of a stubbed send.

## On a phone's home screen

Until the iPhone app is on the App Store, this client is what an iPhone uses
([ADR 0021](../docs/adr/0021-installable-web-client.md)): added to the Home Screen it opens
full screen and starts with no signal.

- **The service worker keeps this client's own files and nothing else** —
  `src/sw/serviceWorker.js`, a template `vite.config.ts` fills in and writes to `/sw.js` once
  the build is on disk. Never make it keep an API answer or anything that belongs to an
  account: what is on the device about a person lives in the replica, and sign-out erases it.
  It is plain JavaScript outside what `tsc` checks, and is not registered under `vite dev`.
- **A page load asks the server first**; the kept shell answers only when the server cannot.
  Don't turn that into cache-first to shave a round trip: the server decides what an address
  is (a static page, a redirect to the other host, the shell).
- **Which files are kept** is `src/sw/precache.ts`, from whatever the build produced. A new
  file in `public/` is kept unless that list leaves it out.
- **The PNG icons are generated**, by `node web/tools/make-icons.mjs`, from the drawing in
  `src/ui/logoMark.ts`. Change the mark there and run it again; don't edit the PNGs. The same
  run writes the iPhone app's icon into `ios/Dielys/Assets.xcassets/`. The mark is a D with a
  list cut out of it: the rows are holes in one path, so they show whatever is behind the D.
  `logoMark.test.ts` holds the static pages, the favicons and Android's launcher drawing to
  the same path; the Play Store listing's graphics (`docs/play/graphics/`) are drawn by a
  separate Python script and are not held to it.
- **`src/domain/installAdvice.ts` decides what a visitor is told**: the Play Store link, the
  Home Screen steps (an iPhone or iPad in a browser; an iPhone should get the App Store link once
  the app is there), or nothing (already opened from a home
  screen). `ui/AppFooter.tsx` shows it, and the sign-in card hides its Play button to match.
- **The Home Screen copy has its own storage, apart from Safari's.** Someone who signs in in
  Safari and then adds it signs in again; the emailed link opens Safari, so sign-in there is by
  the six-digit code or a password.

Tests: `src/sw/serviceWorker.test.ts` runs the worker against a stand-in cache and network
(offline, a slow network, a 5xx, a deploy, a byte-range request for the chime);
`src/sw/precache.test.ts` and `src/domain/installAdvice.test.ts` cover the two decisions; and
`server/test/pages.test.ts` holds that the built files are actually served.

## Where to look next

- Tracking issue: #74 — all six build phases are done (auth, scaffold, lists/tasks, sharing,
  settings/account, this doc pass).
- `docs/PLAN.md` — which of the newer pieces (the `app.dielys.com` host, passwords) are built
  but not yet deployed.
- `docs/adr/0009-web-websocket-ticket-auth.md` — the WebSocket auth decision.
- `docs/adr/0017-account-signal-socket.md` — the account socket and the timer under it.
- `docs/adr/0018-public-site-and-app-host.md` — the two hosts.
- `docs/adr/0019-optional-password.md` and `0020-registration-closed.md` — passwords, and why
  nothing can attach one to an address without proof.
- `docs/adr/0007-account-deletion.md` — why account deletion has two paths and erases rather
  than tombstones.
- `protocol/PROTOCOL.md` — the wire contract this client and `server/` both implement.
