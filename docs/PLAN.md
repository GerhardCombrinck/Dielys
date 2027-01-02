# Plan

Where Dielys is and what comes next. Short by design — the standard is in
[CODE_STANDARD.md](CODE_STANDARD.md), the reasoning in [SYNC.md](SYNC.md) and
[adr/](adr/). This is only the running order.

## Done

- [x] **Standard and scaffold** — `docs/CODE_STANDARD.md` A–N, ADR 0001 (Workers + DO,
      including the finding that DOs do not spawn in Africa), ADR 0002 (auth), repo
      structure, CI, PR template.
- [x] **Toolchain** — Android builds green on AGP 9 / Gradle 9.6 / Kotlin 2.4 / compileSdk 37,
      bumped as one locked set because each piece alone fails.
- [x] **Local-first verification** — `scripts/verify.sh` runs everything `ci.yml` runs in
      ~20s. Toolchain at `~/.dielys-toolchain/`. CI is a sense check, not the place bugs
      are found.
- [x] **Protocol v2** — wire types, `PROTOCOL.md`, and a fixture per message type, including
      the F4 edge cases (max-length title, conflicting update pair, empty collection).
- [x] **`ListRoom`** — seq assignment in the same transaction as the write, idempotency keys,
      per-field LWW with device-id tiebreak, sticky tombstones, hibernating WebSocket,
      `?since=N` catch-up. H3 scenarios 3.2, 3.3, 3.5, 3.6, 3.7, 3.8, 3.10, 3.11, 3.12.
- [x] **Auth** — `UsersRoom`, rotating refresh tokens with replay detection, admin-only
      account creation, invite tokens, membership checked by the Worker only (L3).
- [x] **Dev deployment** — live at `dielys-dev.dielys.workers.dev`, secrets set,
      `scripts/smoke.sh` exercises the whole contract against it.
- [x] **Fractional indexing** — base-62 order keys in `server/src/domain/position.ts`, with
      golden vectors in `protocol/fixtures/positions.json` for the Kotlin client to match.
      Appends stay two characters for 62 items; `betweenMany` bisects so bulk inserts do not
      nest. Ordering is `(position, id)` — two devices inserting at the same spot offline can
      produce the same key, and the id breaks the tie (H3.9).
- [x] **Android data layer** — Room schema and DAOs, the outbox, the `WorkManager` drain, and
      the Kotlin port of the fractional index that reproduces every golden vector. `domain/`,
      `data/{local,remote,sync}` and `di/` are real; the UI is still a placeholder. Every user
      action commits its entity and its outbox row in one transaction (F5.7), and the cursor
      moves only after a change is committed locally (F5.8).
- [x] **The rest of H3** — 3.1, 3.4 and 3.9 are covered by JVM tests against a fake server:
      a write made offline drains when the network returns, a drain killed after the server
      applied replays the same idempotency key without duplicating, and both devices dragging
      into the same gap converge on one order. Room runs under Robolectric, so real SQLite
      settles the `(position, id)` tie the same way the phone will.
- [x] **Cross-language wire check** — `WireFormatTest` round-trips every fixture in
      `protocol/fixtures/` through the Kotlin types, and Konsist enforces the E1 layer rules.
- [x] **Compose UI** — sign in, list of lists, list detail, add/tick/star/rename/delete, and
      long-press drag to reorder. Every screen reads Room and writes through the repository;
      nothing on a screen touches the network. No navigation library — the back stack is one
      nullable list id. Also closes two gaps the UI made visible: `/auth/memberships` is now
      pulled on every sync, so a second phone actually discovers the household's lists, and a
      dead outbox row is shown rather than merely kept.

- [x] **FCM wake push** (section M) — data-only payloads carrying `{type, listId, seq}` and
      nothing else, device tokens not topics. A `ListRoom` write hands `UsersRoom` the device
      ids it can see on sockets; `UsersRoom` owns the membership fan-out, the OAuth token
      cache and the dead-token cleanup, so `ListRoom` still never learns who a list's members
      are (L3). `seq` travels as a decimal string because FCM's `data` is `map<string,string>`
      — the key set and the no-content rule are unchanged. An unset `FCM_SERVICE_ACCOUNT_JSON`
      is not fail-closed: without it a mutation still commits and the app falls back to the
      socket and the half-hourly floor (H3.12).
- [x] **Android WebSocket client** — `SyncSockets` supervises one `ListSocketSession` per
      list the account is a member of, driven by sign-in state and the Room list-set Flow
      rather than by explicit calls. The upgrade carries the access token as
      `Authorization: Bearer` (L3). Closes M2's vacuous rule that a connected device must
      not also get a push — until this, no Android device ever held a connection.
- [x] **Open registration and invite UI** (ADR 0004) — `POST /auth/register` is public;
      `UsersRoom` now rate-limits registration and login before spending a PBKDF2 round,
      keyed by `HMAC-SHA256(JWT_SIGNING_KEY, ip)` so the DO never sees an address (D4).
      Sign-in/sign-up is one screen on the phone; invites travel as
      `dielys://invite?t=...`, never displayed, parked in `PendingInvite` until accepted.
      `scripts/smoke.sh` and `scripts/push-probe.sh` make their own accounts through the
      public route now instead of holding `DIELYS_ADMIN_TOKEN`.
      *Since changed:* sign-up moved to the emailed link and code (ADR 0005, 0008), invites are
      mailed as `https://dielys.com/invite?t=...` to one address, and the public route is
      removed again (ADR 0020, below). The rate limiting stands.
- [x] **Rotate the FCM service-account key** — `gcloud` installed via `winget` and
      authenticated, so the rotation ran from a shell after all. The replacement key was
      created and piped into `wrangler secret put` directly rather than saved to a file —
      except that on this Windows/Git-Bash setup, `gcloud ... keys create /dev/stdout`
      does not actually write to stdout: MSYS rewrites `/dev/stdout` to `/proc/self/fd/1`
      in the argument list before `gcloud` ever sees it, and gcloud's native Windows Python
      runtime resolves that leading `/` against the current drive, so the key was silently
      written to a real file at `C:\proc\self\fd\1` — the exact disk exposure the "never
      touches disk" approach was meant to avoid. Found by checking gcloud's own debug log
      (`%APPDATA%\gcloud\logs\`) for the resolved `OUTPUT-FILE` argument, uploaded correctly
      from that file with `cat`, verified live with `push-probe.sh` (`fcm.send.rejected` 400),
      then deleted the file immediately. **Lesson recorded in the README runbook: on Windows,
      use a real file and delete it after, exactly as originally documented — do not try to
      pipe from `/dev/stdout`.** Two stray keys from failed pipe attempts and the two old keys
      were all deleted from GCP afterward; a third, `c2110538...`, turned out to be
      system-managed (Google's own, private key never distributed) and cannot be deleted —
      correctly so, and it was never part of the exposure.

## Next

- [x] **Dev shakedown** — ran the debug build against `dielys-dev` on two phones by hand:
      offline add/reorder on both, double-tick convergence, delete-vs-rename race, and FCM
      wake push to a backgrounded phone. All twelve H3 scenarios held up outside the JVM tests.
- [x] **Visual redesign** (Navy/Sand/Amber, "Die Lys" wordmark) — login, lists, and task-list
      screens rebuilt in Compose from the design handoff in `docs/`, a settings screen with
      account details and account deletion (ADR 0007), and a collapsible Done section.
      Password entry went away entirely once ADR 0005's magic-link sign-in landed, which is
      why there is no password-visibility toggle; join-a-list stayed on the lists screen (an
      invite link, not a Settings action) rather than moving to Settings as first planned here.
- [x] **Prod** — `JWT_SIGNING_KEY`/`ADMIN_TOKEN` set on `dielys-prod`, `v0.1.0` tagged and
      deployed through the required-reviewer gate on the `prod` GitHub environment,
      `scripts/smoke.sh` all 29 checks green. `FCM_SERVICE_ACCOUNT_JSON` set on 2026-09-24 with
      its own key (dev keeps the 2026-09-09 one, so either can be revoked alone);
      `scripts/push-probe.sh` answered `fcm.send.rejected` 400.
- [x] **Web client** (`web/`, issue #74) — React + Vite + TypeScript. Shipped online-first; now
      local-first like Android (ADR 0011): an IndexedDB replica and outbox, so a tap lands
      locally at once and syncs after, offline included (`web/AGENTS.md`). The WebSocket-auth
      blocker — a browser cannot set headers on the upgrade the way Android's OkHttp does — is
      answered by ADR 0009, a one-time ticket minted over `POST /auth/ws-ticket`. Sign-in,
      lists, tasks, sharing (invite/members/leave), settings, and account deletion — including
      the public `dielys.com/account/delete` pages ADR 0007 and Google Play's deletion
      requirement call for — all match Android's connected/online experience.
- [x] **List notifications** (ADR 0012) — Android 0.5.22, web 0.5.23. Per member, per shared list,
      off by default. The bell on a shared list picks which kinds of change (added, ticked,
      deleted, changed) raise a phone notification. It is composed on the phone from Room after
      the wake sync, never sent in the push (M1). Changes now carry `authorUserId`, so your own
      edits from another device stay quiet, and the notification names who did it. Wakes go
      `high` only to devices that will notify. `web/` sets the choice but does not show
      notifications; Web Push is its own later project.
- [x] **Archiving a list** (ADR 0014) — a list made once and used again (next year's trip) is
      put away instead of deleted. Owner-only, for everybody on it, like delete: `TaskList.archived`
      goes down the changelog, and archived lists fold into an Archived section under the rest.
      Restoring asks whether to untick everything, sent as ordinary `done: false` patches.
- [x] **Moving an item to another list** (ADR 0015) — "Move to…" in an item's menu. A new task on
      the target and a tombstone on the source, in one local transaction; no protocol change.
- [x] **Tick-off chime** — a short two-note chime when an item is ticked off, on Android and web,
      with a Settings switch (on by default). Android stays quiet when the phone is on silent or
      vibrate. One WAV for both apps, drawn by `docs/sound/make_chime.py`.
- [x] **Account signal socket** (ADR 0017) — web 0.5.36. A browser had no way to hear about a
      change made elsewhere unless that list was open: the lists screen went stale until the tab
      regained focus, and a list made on the phone did not appear at all. One socket per browser for
      the whole account (`GET /auth/signals`, held by `UsersRoom`) carries content-free
      `list-changed` and `memberships-changed` signals, and the web engine pulls what they name
      over HTTP. A timer underneath syncs every 20 s while the socket is down and every 5 min
      while it is up. Checked on prod on 2026-12-24: a list made on the phone appeared in an
      open, unfocused browser about 1.4 s after the tap, and one made in the browser reached the
      phone's open Lists screen in 2–4 s (by the wake push; Android is not on this socket).
      Android could use the same socket in place of one per list; not started.
- [x] **A home page on `dielys.com`, the web app on `app.dielys.com`** (ADR 0018) — web 0.5.37, on
      prod since 2026-12-24. One Worker serves both hosts: `dielys.com/` is a static page that sells
      the app (`server/public-static/home.html`), every web-client address on `dielys.com` redirects
      to the same path on `app.dielys.com`, and emailed links and the Android app keep using
      `dielys.com`. Seen on prod after the deploy: the `app.dielys.com` custom domain was created by
      it, `dielys.com/` is the home page, `app.dielys.com/` is the web client, a browser asking
      `dielys.com/lists` is sent to `app.dielys.com/lists`, and `/.well-known/assetlinks.json` still
      answers. The move signed every web user out once (a session belongs to an origin).
- [ ] **Password as a second way in** (ADR 0019) — server and web, on prod with web 0.5.37 but not
      yet exercised there; Android has no password screen yet. A password is chosen with the emailed
      code or link (sign-up with a password and "forgot my password" are the same flow) or in
      Settings, and used at `/auth/login`. It went to prod with the PBKDF2 work factor still open
      for passwords people choose (Workers Paid and 100,000 iterations, or stretching in the
      client).
- [ ] **No public registration** (ADR 0020) — on prod with web 0.5.37, where `POST /auth/register`
      answers 404; `scripts/smoke.sh` has not been run against prod since. `POST /auth/register` is
      removed: it was the one way to put a password on an address without proving its inbox, and
      nothing but two scripts and the server's tests still called it. `scripts/smoke.sh` and
      `scripts/push-probe.sh` now make their accounts with `POST /admin/users` and need
      `DIELYS_ADMIN_TOKEN` in the environment. Smoke run against a local Worker: 32 checks green.
      Still to do: a smoke run against dev after the deploy, and removing the unused
      `AuthApi.register` / `SessionRepository.signUp` from the Android app.
- [ ] **The web client on an iPhone's Home Screen** (ADR 0021) — built on 2026-12-24, on prod
      since web 0.5.39 (2026-12-26) and **not yet tried on a real iPhone**. There is no iPhone app, and one iPhone in a
      household was stopping that household from using Die Lys. The web client now has a manifest
      and icons, opens full screen from a home screen, and has a service worker that keeps the
      client's own files (never an API answer) so it starts with no signal. An iPhone or iPad in a
      browser is shown the three steps; everyone else still sees the Play Store link. The home page
      says the same under its buttons. Checked in a desktop browser against a local Worker: with
      the server stopped, a fresh page load opened the signed-in lists from the device, and a new
      build replaced the kept copy on the next open. Still to do: release it, then on an iPhone
      add it to the Home Screen, sign in there with the code, and open it in flight mode. Open
      beyond that: a native iPhone app (the only way into the App Store) and notifications on an
      iPhone.
- [ ] **A native iPhone app** (ADR 0022) — decided on 2026-12-25, under way: the app and
      its screens are written. On a simulator, signing in and live sync with Android and web
      work (2027-01-02); none of it has run on a phone. Swift and SwiftUI
      in `ios/`, built on GitHub's macOS runners because there is no Mac, reaching a phone
      through TestFlight. The order of work, each step useful without the next:
      1. **One source for colours and words** — built on 2026-12-25, released with web 0.5.39
         and Android 0.5.35.
         `design/tokens.json` and `design/words.json`, with `design/generate.mjs`
         writing the Android, web and email files and `scripts/verify.sh design` (and CI)
         failing when one is out of date. Moving the words changed none of them, checked string
         by string against the old files, with one exception: eight background-sync strings on
         Android had no Afrikaans and showed in English; they now have it, and the owner has
         not yet read those eight. Not covered: the public site's stylesheets.
      2. **Shared offline scenarios** — built on 2026-12-25; tests only, nothing to release. Fifteen files in
         `protocol/fixtures/scenarios/`, each one thing a client must do when the network is
         missing, late or wrong (offline write, lost answer, redelivery, gap, paging, refused
         edit, ended session, tombstone, and the star, tick and delete rules), played by
         `web/src/data/scenarios.test.ts` and Android's `SharedScenariosTest` against each
         client's real engine. Both clients pass all fifteen. Not covered: anything with two
         devices under test at once, reordering by drag, moving a task between lists,
         archiving, the sockets, and membership changes. Found while writing them, the same on
         both clients and not changed: ticking a task off takes a position "above the first
         ticked task" without looking at the unticked tasks in between, so it can get exactly
         the position another task already has (Milk, Bread, Eggs; tick Bread, then Eggs: Eggs
         gets Milk's `a0`). The two are then ordered by id.
      3. **The Swift logic package** — built on 2026-12-25. No iPhone build has shipped.
         `ios/DielysCore`: the wire types, positions and ordering, the replica and outbox, the
         repository and the sync engine, ported from the web client file for file, with no
         screens and no dependency but Foundation. It passes all fifteen shared scenarios, the
         wire fixtures it reads and the position vectors, plus tests of its own. It builds and
         tests on this Windows machine through Docker (`scripts/swift.sh`, the official Swift
         6.4 Linux image), and `scripts/verify.sh ios` and two CI jobs run it. Pushed on
         2026-12-25; both CI jobs passed, the macOS one included. Not tried: Swift 6.0, which
         `Package.swift` promises; only 6.4.
      4. **Everything under the screens** — built on 2026-12-26. The server half (Apple push,
         migration 0017) is on prod with web 0.5.39 and does nothing until `APNS_KEY_JSON` is
         set; no iPhone build has shipped. On its first run, the macOS CI job built the
         hand-written Xcode project for the simulator.
         Done on the PC so that time on a rented Mac goes to screens:
         - The package gained the rest of the app: the sync run loop with backoff, the timer
           under the socket, the API client (sign-in, refresh, every route), both sockets, a
           SQLite store, the Swift colours and words from `design/`, the record of what
           somebody else did on a shared list, the notification composer, and `AppSession`,
           which wires one signed-in account together. 187 tests, on Linux.
         - **Apple push** ([ADR 0023](adr/0023-apple-wake-push.md)): the server can wake an
           iPhone through APNs with the same three-key hint, as a background push that shows
           nothing. `POST /devices/token` takes an iPhone's token; users migration 0017.
         - The Swift client was run against the real server locally: sign-in, sending edits, a
           second install catching up, and registering a push token (`LiveServerTests`).
         - An app shell (`ios/Dielys`, `ios/Dielys.xcodeproj`) with a placeholder screen, and a
           CI job that builds it on a macOS runner.
         - [PARITY.md](PARITY.md), the table ADR 0022 asked for and the build list for the screens.

         **Not proven**, and the first things to check on a Mac (`ios/AGENTS.md`, "Not proven
         yet"): the Xcode project was written by hand and has only been built by CI, never
         opened in Xcode or run; the app
         shell, the keychain, the notification centre and the WebSocket adapter have never
         run; the server has never spoken to Apple; and how reliably a background push arrives
         on a real phone is unknown. The owner has settled on the background push all the same
         (2026-12-26), so ADR 0023's alternative is not planned.
      5. **The app in a simulator, then the screens** — the placeholder started in a simulator
         (Appetize, in a browser) on 2027-01-02 with no crash. The owner then chose to build the
         screens before putting it on a phone, without renting a Mac. Sign-in by email or
         password, lists, items, sharing, the notifications choice, settings and help are
         written, on the branch `ios-simulator-build`; `docs/PARITY.md` has each one, and
         "Seeing the screens without a Mac" in `ios/AGENTS.md` says how to look at them.
      6. **The app on a real iPhone, through TestFlight** — the signing and upload workflow works
         (`testflight-ios.yml`; build 0.1.0 (4.1) on 2026-12-27, which still has the placeholder and
         which nobody has installed). The first tester outside the team is a friend of the
         owner's, invited as an external tester: that takes a build without
         `testFlightInternalTestingOnly` and Apple's review of it. Before that: the Apple push key
         into `APNS_KEY_JSON` (README). Then the list under "Not proven yet" on that phone.
      7. **The App Store** — the privacy answers, whether the owner is a trader in the EU, the
         description and pictures, and an account for Apple's reviewer. After the first release:
         opening the app from an emailed sign-in link or invite.
- [ ] **A logo that says "list", and a home page about live sync** — released on 2026-12-26 as web
      0.5.39 (on prod) and Android 0.5.35 (promoted to Play production by the owner the same
      day). The mark is now a D with three bulleted rows cut out of it, in the
      web client, the public pages, both favicons, the install icons, Android's launcher and
      status-bar icons, and a first icon for the iPhone app. The home page leads with shopping
      together: its hero is two phones drawn in CSS, where an item added on one and a tick on
      the other each show up on the other phone (no script; still under reduced motion), and
      a new section says in plain words why it is quick. The Play Store listing's
      icon, feature graphics and screenshots were redrawn (`docs/play/graphics/make-graphics.mjs`)
      and sent to Google for review on 2026-12-27. The home page's link preview
      (`img/social.png`, drawn by the same script) and its grocery screenshot were replaced the
      same day, on prod as web 0.5.40.
- [ ] **Voice input** (ADR 0016, [VOICE.md](VOICE.md)) — **switched off on 2026-12-24**, in the app
      (no button, no microphone permission) and on the server (`VOICE_CLEANUP=off`). Little used,
      and it sent recordings and list content to the server. The code stays; the idea to return to
      is voice used proactively. Released on 2026-12-24 as web 0.5.38 (on prod) and Android 0.5.34
      (on Play's internal track; the owner reported promoting it the same day). What follows is how
      it stood.
      Shipped in Android 0.5.32, not yet up to its own pass mark. Hold the voice button, say what to
      add in a sentence, let go; the items are added, and a wrong one is fixed with "Correct
      dictation". The phone uploads the recording and the Worker transcribes it with Whisper on
      Workers AI, then a small LLM turns the sentence into items. That is not the design ADR 0016
      chose (Google's recognizer on the phone); VOICE.md sets the two side by side. Still open:
      - the pass mark has not been measured: 95% of items needing no edit in English and in
        Afrikaans, 2 s for a new item. Measured so far: about 2.6 s, and weak Afrikaans.
      - no per-user daily cap on the voice routes.
      - Cloudflare's terms for Workers AI inputs, and the Play data-safety answer on audio,
        before a build with voice leaves internal testing.
      - Web voice and "Hey Google" are later phases.

## Open questions

- **PBKDF2 work factor.** 10,000 iterations, capped by the free plan's 10 ms CPU budget.
  Confirmed working in the deployed DO. This mattered little while every password was a
  generated one; it matters now that the web client lets people choose theirs (ADR 0019), and
  it was to be settled before that reached prod. It was not: web 0.5.37 put chosen passwords
  on prod at 10,000 iterations on 2026-12-24, with eight users. The choices recorded there: Workers Paid and
  100,000 iterations (the most the runtime allows in one PBKDF2 call), or stretching in the
  client before the password is sent. Whether a DO actually gets its own 30 s budget on the
  free plan is still unresolved — the Workers and Durable Objects limits pages disagree — and
  settling it is one probe. Either way the per-user column means existing accounts re-hash on
  next login rather than breaking.
- **The Android app and passwords.** It has no password screen (ADR 0019). Adding one also
  changes the Play data-safety answer on account creation (`docs/play/README.md`).
