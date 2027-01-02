# ios/AGENTS.md

The iPhone app ([ADR 0022](../docs/adr/0022-native-iphone-app.md)). Two things live here:

- `DielysCore/`, a Swift package that is the app without its screens. It is tested on Linux and
  on a Mac, and it is where every rule of the app is.
- `Dielys.xcodeproj` and `Dielys/`, the app: its entry point, the app delegate and the screens
  (`Dielys/Screens/`). `Config/` holds what the build needs that is not Swift.
  The app icon is drawn by `node web/tools/make-icons.mjs`; don't edit the PNG.

**Version 1.0.0 was sent to the App Store on 2027-01-02. Nobody here has run the app on a real
iPhone.** See "Not proven yet" for what a simulator has shown. To release a version, follow
[docs/appstore/README.md](../docs/appstore/README.md#releasing-the-next-version).

## Running it without a Mac

```sh
scripts/swift.sh test          # or: scripts/verify.sh ios
scripts/swift.sh build
```

`scripts/swift.sh` uses a `swift` on PATH when there is one. Otherwise it runs the image
`ios/Dockerfile` describes (the official Swift image for Linux, plus the headers for the
system's SQLite), building it the first time. Nothing is installed on Windows, and the build
output goes to a Docker volume, not into the working tree. CI runs the same tests in the same
image, and again on a macOS runner, because Foundation on a Mac is Apple's own and on Linux it
is the open-source one.

The Swift version is pinned in `ios/Dockerfile` and in `.github/workflows/ci.yml`. Change both
together, and raise `IMAGE_REVISION` in `scripts/swift.sh` so the local image is rebuilt.
`Package.swift` says tools version 6.0, so the package must keep compiling with the older Swift
a macOS runner may have: do not use a language feature newer than 6.0 without raising it there.

The app itself cannot be built without a Mac. The `ios-app` job in CI builds it for the
simulator on a macOS runner, unsigned. `testflight-ios.yml` builds it for a phone. All of them use
`macos-26-intel`: GitHub is often out of Apple silicon Macs (`macos-latest`), and cancels a job that
has waited 15 minutes for one.

## Where to test what

There is no Mac and no iPhone here. Use the first row that can answer the question:

| To check | Use | Costs |
|---|---|---|
| A rule, sync, storage, wording in code | `scripts/swift.sh test`, or `scripts/verify.sh ios` | nothing |
| That the app compiles | `scripts/ios-cloud.sh build` | nothing, about 80 seconds |
| How a screen looks, in both languages, light and dark | `scripts/ios-cloud.sh screens` | about 4 cents |
| Tapping, dragging, typing, the permission question, a notification | A Run Cloud simulator with `-demo` | $0.02 a minute |
| Real sign-in, and live sync with Android and web | A Run Cloud simulator without `-demo` | $0.02 a minute |
| A push arriving in the background, the background refresh, speed, battery | A real iPhone. Nothing else can | |

## Run Cloud

The everyday way to see the app, set up on 2027-01-02. `scripts/ios-cloud.sh` builds what is in
`ios/`, committed or not, on Run Cloud's Macs:

```sh
npm install -g runcloud && runcloud login     # once per machine
scripts/ios-cloud.sh build                    # prints the build's id
scripts/ios-cloud.sh screens <id> <folder>    # every screen, in about two minutes
runcloud credits                              # what is left; the whole first day cost $0.83
```

**One simulator at a time, and always close it**: it is billed while it is open. Give every one
both time limits, so that a forgotten one closes itself. `runcloud ios list` should be empty when
you are done. To try something by hand:

```sh
runcloud ios create --install-asset <id> --platform-version 26.5 --device-name "iPhone 17e" \
  --display-name "what it is for" --inactivity-timeout 2m --hard-timeout 10m --json
runcloud ios launch-app <session> za.co.dielys --terminate-running --arg=-demo --arg=list
runcloud ios accessibility-tree <session>     # what is on screen, by label, with positions
runcloud ios tap <session> 0.5 0.9
runcloud ios screenshot <session> -o look.png
runcloud ios delete <session>
```

The owner can watch and tap it at https://run.cloud/dashboard/simulators (Open, on its row).

**Made-up lists** (`Dielys/Demo.swift`, Debug builds only), so that no account is needed:

| Argument | What it does |
|---|---|
| `-demo signin`, `lists`, `list`, `archived`, `settings` or `help` | Opens on that screen |
| `-demo news` | Rehearses a push: leave the app, and three seconds later somebody has added an item to Groceries |
| `-dark YES` | Dark mode |
| `-language af` | Afrikaans |
| `-signInMethod password`, `-archivedOpen YES`, `-openDone '(groceries)'` | That tab or fold open |
| `-store YES` | Tidy titles, for the App Store pictures |

**With a real account.** A Debug build talks to the dev server. For `dielys.com` the build must be
a Release one; Run Cloud refuses a server address given as a build setting:

```sh
runcloud xcode build ios --project Dielys.xcodeproj --scheme Dielys --sdk iphonesimulator \
  --configuration Release --until installable --idempotency-key "dielys-$(date +%s)" --json
```

The owner types their own address and code, and nobody takes pictures of the screen while they
are signed in. Give that simulator a longer idle limit (10 minutes), or it closes while they wait
for the email.

What is odd about it:

- The devices are iPhone 17e, iPad (A16) and iPhone Duo. iPhone 17e runs iOS 26.5 only, although
  27.2 is offered.
- `runcloud ios appearance` answers ok and changes nothing. Use `-dark YES`.
- `tap`, `swipe` and `gesture` take positions from 0 to 1; `accessibility-tree` gives points. On
  an iPhone 17e divide by 390 and 844.
- The last step of a `gesture` must have `"delayMs": 0`. To drag a row, hold for 900 ms before
  the first move.
- `type-text` turns `@` into `2`. Use `press-key <session> 2 --shift`.
- A choice made in the demo is kept on that simulator, and so is the page the phone's Settings
  were last on. Start a new one before believing either.
- A silent push never reaches the app (see "Not proven yet"). `runcloud ios push` is no way round.

**If Run Cloud is not available:** Appetize, by hand in a browser.
`.github/workflows/simulator-ios.yml` builds the zip it takes, on a push to the branch
`ios-simulator-build`. The free plan is 30 minutes a month in sessions of three, so go in with a
list of what to try.

## Uploading to Apple

`.github/workflows/testflight-ios.yml` builds the app on a macOS runner, signs it and uploads
it, in about seven minutes. The same upload serves TestFlight and the App Store; the App Store
is what is used ([how to release a version](../docs/appstore/README.md#releasing-the-next-version)).
1.0.0 (5.1) went up on 2027-01-02. It is started by hand and runs on `main` only:

```sh
gh workflow run testflight-ios.yml --ref main
```

What it needs, all of it Gerhard's to make and none of it in the repository:

- The app's entry in App Store Connect and its identifier, `za.co.dielys`. Both were made on
  2026-12-27, under InVisionSoft (Pty) Ltd, team `S4N7BH57U6`.
- A GitHub environment named `testflight`, open to `main` only, with three secrets:
  `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8` (the whole `.p8` file). They come from a team
  key made in App Store Connect under Users and Access → Integrations, with the **Admin** role:
  a lesser one cannot use the distribution certificate Apple keeps for the account.
  `scripts/asc-key.mjs` signs in with them before anything is built and says what is wrong. It
  also takes off the byte order mark Windows PowerShell puts on a file piped into
  `gh secret set`.

Why it is built the way it is:

- **The archive is unsigned, and signed at the export.** Signing an archive takes a development
  certificate, and a fresh runner would make a new one on every run until the account hit
  Apple's limit.
- **The entitlements are put on by hand in between.** The export keeps only what it finds in the
  archived app's signature, so an unsigned app would upload cleanly and never receive a push. A
  new entitlement in `Config/Dielys.entitlements` is carried across too, but one that contains a
  `$(…)` is not expanded, and an app extension would need the same step of its own.
- **The signed app is checked for `aps-environment` before it is uploaded**, for the same reason.
- **The build number is the run number and the attempt** (`7.1`), because Apple refuses one it
  has seen. The version is `MARKETING_VERSION` in the project.
- **The same build can go to testers and to the App Store.** An upload reaches nobody by itself:
  both are chosen by hand in App Store Connect.
- **From April 2027 Apple takes only builds made with Xcode 27 or later.** The runner has 26.6.
- **It is a Release build, so it talks to `https://dielys.com`**: real accounts and real lists.

## The package

One package, five targets. Each may import only what `ArchitectureTests` lists for it.

| Target | What | May import |
|---|---|---|
| `DielysCore` | The logic: wire format, ordering, the replica and its outbox, sync, the API client, the sockets, and what somebody else did on a shared list. | Foundation |
| `DielysDesign` | The colours and the words. **Generated** by `design/generate.mjs`; never edit ([design/AGENTS.md](../design/AGENTS.md)). | nothing |
| `DielysStore` | The replica kept in SQLite (`SQLiteStore`). `CSQLite` beside it is only a module map for the system's library. | Foundation, DielysCore, CSQLite |
| `DielysRuntime` | One signed-in account put together (`AppSession`), and what its notifications say (`ListNotifier`). | DielysCore, DielysDesign, DielysStore |
| `DielysPlatform` | The few things only the system can do: HTTP, a WebSocket, the keychain, the notification centre. Each sits behind an interface the logic defines. | Foundation, Security, UserNotifications, DielysCore, DielysRuntime |

Inside `DielysCore`:

| Folder | What | Follows |
|---|---|---|
| `Wire/` | The wire types and their JSON. | `protocol/src/` |
| `Domain/` | Positions, ordering, ids, timestamps. Pure. | `server/src/domain/position.ts`, the web client's `domain/` |
| `Data/` | `Replica` (local copy, outbox, activity), `Repository` (what a person does), `SyncEngine` (drain, pull, and the run loop that retries), `Freshness` (the timer under the socket), `Activity` (naming a change for a notification). | The web client's `data/`; `Activity` follows Android's `TaskActivity.kt` and `ListActivityRecorder.kt` |
| `Net/` | `APIClient` (sign-in, refresh, every route), `AccountSocket` and `ListSocket`. | The web client's `api/` |

The logic is a port of the web client's, file for file, because that is the client whose shape
(one thread, memory as the working copy, storage behind an interface) fits Swift's main actor.
Notifications are a port of Android's, because the web client has none. When behaviour changes
on one client, change it on all three; the shared scenarios are what notice if you do not.

## How the app is put together

`AppSession` is the only thing the app talks to once somebody is signed in. The app tells it
three things, and it does the rest:

- `becameActive()`: the app is on screen. It syncs, opens the account socket and starts the
  timer underneath it.
- `enteredBackground()`: it stops listening. From here on a change somebody else makes is news.
- `wake()`: a push or the system's own schedule woke the app. It syncs, posts the
  notifications that sync earned, and returns when both are done.

Everything it needs from the phone is handed in as `AppSession.Environment`, so `RuntimeTests`
runs all of it with a fake server, fake sockets, a fake clock and a fake notification centre.
`Dielys/AppModel.swift` is where the real ones are chosen.

The screens read the replica directly and write through `session.repository`. A screen that shows
replica data reads `model.version` at the top of its `body`, which is what has it drawn again
after a write. `AppModel.path` is what is open on top of the lists; it is there and not in a view
because a tapped notification opens a list too. Choices that belong to the phone are in
`Preferences`.

## Rules

- **`protocol/` comes first**, here as everywhere (F1). A wire type is changed in
  `protocol/src/`, `PROTOCOL.md` and the fixtures before it is changed in `Wire/`.
- **No SwiftUI and no UIKit in the package, and no dependency** (N1, ADR 0022). A system
  framework may be named only in `DielysPlatform`, and only the ones `ArchitectureTests` lists.
  That is what lets the rest be tested on Linux.
- **A push is a hint to sync** (M1, [ADR 0023](../docs/adr/0023-apple-wake-push.md)). Nothing on
  screen is composed from it. `AppDelegate` reads three keys, checks they are a wake, and calls
  `wake()`. A notification's text comes from the replica, in `ListNotifier`.
- **A change is recorded as news in the same write that applies it** (`Replica.apply`), never
  afterwards, so a crash cannot apply one without the other. A list's first pull is history
  and is not recorded.
- **A word or a colour is changed in `design/`**, never in `DielysDesign` and never as a
  literal in a screen.
- **A task is `TaskItem`.** `Task` is Swift's word for a unit of concurrent work. On the wire
  and in the other clients it is `Task`.
- **A field the contract types as `T | null` is always written**, as an explicit `null` when
  empty. Swift leaves a `nil` out by default, so those types encode by hand. A patch, and an
  optional field of a request, is the opposite: `nil` is left out (F5.4).
- **Positions and ids are compared with `precedesInCodeUnitOrder`**, never with `<` on
  `String`, which compares by Unicode rules the other clients do not use.
- **`Replica`, `Repository`, `SyncEngine`, the sockets and `AppSession` are on the main actor.**
  A tap, a screen reading and an answer from the server never interleave inside a write.
  `APIClient` is its own actor. Network calls are `async` and suspend; nothing blocks.
- **Time comes through `Timers`**, never `Task.sleep` in the logic, so a test decides when a
  retry, a ping or a timer fires.
- **Timestamps come from `Timestamp.iso8601`**, not a date formatter, so the text is the same
  on every platform and in every locale.
- **The session is in the keychain, and nowhere else** (D4): not a file, not the preferences,
  not a log. The device id is there too, and outlives a sign-out.
- **The database schema has a version** (`SQLiteStore.schemaVersion`, kept in SQLite's
  `user_version`). Version 1 is in 1.0.0, the build sent to the App Store, so it is fixed: never
  edit its tables in place. A change is version 2, as a migration with a test. `migrate()` has
  only ever made version 1, so the first change has to teach it to go from one to the next.

## Tests

- `ScenarioTests` plays every file in `protocol/fixtures/scenarios/` against the real replica,
  repository and engine, once with a dictionary for storage and once with SQLite, with
  `FakeServer` (in `Support.swift`) as the server. The web client and Android play the same
  files. A runner throws on a step it does not know.
- `WireFixtureTests` decodes every fixture this client reads and encodes it back, compared by
  meaning (F4). A new fixture directory, or a new file under `fixtures/auth/` or
  `fixtures/push/`, fails until it is either read or listed there with the reason it is not.
- `PositionTests` holds `Position` to `protocol/fixtures/positions.json`.
- `LogicTests` and `SchedulingTests` cover what the scenarios do not reach: one write per
  commit, the memberships answer, list order, the run loop, backoff and the timer.
- `NetTests` covers the API client (refresh on a 401, once, whoever asked) and both sockets,
  against a fake transport and fake connections.
- `StoreTests` holds SQLite to what the dictionary says: reopening, another account, erasing,
  and a batch that is all or nothing.
- `ActivityTests` has the same cases as Android's `TaskActivityTest` and `ListActivityTest`,
  so the two phones notify about the same things.
- `RuntimeTests` covers `ListNotifier` and `AppSession`.
- `ArchitectureTests` fails on an import a target is not allowed, and on a generated file
  somebody edited the header of.
- `LiveServerTests` talks to a real server and is **skipped unless it is told where**:

  ```sh
  DIELYS_LIVE_URL=http://host.docker.internal:8787 \
  DIELYS_LIVE_EMAIL=<an account with a password> DIELYS_LIVE_PASSWORD=<its password> \
  scripts/swift.sh test --filter LiveServerTests
  ```

  It signs in twice as two installs, writes on one and reads on the other, and registers a
  push token. Point it at a local or dev server, never at production: it writes a list and
  leaves a device registered. On Linux it leaves the socket steps out (see below).

The tests find `protocol/fixtures/` from their own file path, so they read the repository's
one copy. They need the whole repository checked out, not the package alone.

## Not proven yet

**What has been seen to work**, on a simulator (Run Cloud, iOS 26.5) on 2027-01-02: the owner
signed in to production by emailed code, and adding, starring, deleting and archiving showed
at once on the iPhone, Android and web; they were still signed in after closing the app and
opening it again. So `URLSessionSocket` connects there; on Linux it cannot ("WebSockets not
supported by libcurl"). With made-up lists (`-demo news`) the app asked to show notifications,
and a wake handed to `AppDelegate` synced and showed one.

Each of these is written and has not been seen to work where it will have to:

- **`Dielys.xcodeproj`.** Written by hand, in the format Xcode 16 writes (folders that follow
  the disk, a local package). `xcodebuild` on CI's macOS runner builds it for the simulator
  (the `ios-app` job), and `testflight-ios.yml` signs it. Nobody has opened it in Xcode itself.
  If Xcode will not open it, make a new project there with the same settings and add the
  `DielysCore` package from disk; the Swift under `Dielys/` does not depend on the project file.
- **iOS handing a wake to the app.** Everything on either side of it has been seen: on
  2027-01-02 a tick on another account's phone went from the live server through Apple's sandbox
  to a simulator, and `-demo news` shows what the app does with a wake. Between the two, a
  simulator logs "Content-available push notifications are only supported on-device" and drops
  it. `runcloud ios push` (`simctl push`) is no way round: it delivers an old-style background
  fetch, which this app does not use. It takes a real iPhone.
- **The background refresh task.** The system has never run it.
- **Apple's production push service**, which TestFlight and the App Store use. It accepts the
  key; no push has gone through it.
- **How reliable a background push is** on real phones. Nobody has measured it. The owner has
  settled on the background push all the same, so ADR 0023's alternative is not planned.

## Not here yet

- **Opening the app from an emailed link**, to sign in or to join a list. Both open the website.
  They need an associated domain and the server's `apple-app-site-association` file, neither of
  which exists. Signing in by the emailed code works; an invite is accepted on the website.
- **The background sync setting** (ADR 0010). Nothing on the iPhone acts on it, so Settings does
  not show it.
