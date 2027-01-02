# AGENTS.md

Repo shape and rules an AI assistant (or a new human contributor) most often gets wrong here.
Full detail lives in `docs/CODE_STANDARD.md` — this is the summary that matters before you
write a line of code.

## This machine's paths — read before searching for them again

Absolute paths on Gerhard's dev machine, not portable and not needed by CI (which provisions
its own). Established the hard way once already; look here first.

They were written down under the Windows user `GERHARD`. Under another user or on another
machine the same folders sit under that user's home (`~/.dielys-toolchain/`), and may be
missing or incomplete: `scripts/verify.sh` then skips the Android leg and says so on a
`skipped:` line. Check that line before calling an Android change verified — without a JDK 21
the only build it gets is CI's.

Seen on 2026-12-24 under the user `gerha`: the JDK is at `~/.dielys-toolchain/jdk21`, but the
SDK is Android Studio's, at `%LOCALAPPDATA%\Android\Sdk`, and `android/local.properties`
still names the `GERHARD` folder, which is not there. The Android leg runs once `ANDROID_HOME`
is set, because Gradle falls back to it with a warning:

```sh
ANDROID_HOME="C:/Users/gerha/AppData/Local/Android/Sdk" scripts/verify.sh android
```

- **JDK 21**: `C:\Users\GERHARD\.dielys-toolchain\jdk21`. Every Gradle invocation needs
  `JAVA_HOME` pointed here — the `java` already on `PATH` is JDK 17 and fails
  `compileDebugJavaWithJavac`/`compileReleaseJavaWithJavac` with "invalid source release: 21".
- **Android SDK**: `C:\Users\GERHARD\.dielys-toolchain\android-sdk`. `adb` is at
  `platform-tools\adb.exe`; `apksigner` (for checking a release APK actually got signed) is at
  `build-tools\<version>\apksigner.bat` — use `apksigner verify --verbose`, not
  `keytool -printcert -jarfile`, which reports "Not a signed jar file" on an APK that is only
  v2/v3-signed (no v1/JAR signature) and is not actually unsigned.
- **Deploy to the USB phone with `./gradlew installDebug`, never a bare `adb install -r`.**
  Both are a "replace install" in principle, but only the Gradle task is the one this project
  actually exercises — see "Redeploying...does not need to log you out" below. If a device logs
  out on every deploy, that is the install method or an IDE "Clear app storage" setting, not a
  `SessionStore` bug.
- **Android release signing**: keystore is `C:\Users\GERHARD\release.keystore`, not in the repo.
  Store password, key password, and key alias (`dielys`) are in `.claude/local-secrets.md` —
  gitignored, **read it before asking Gerhard for these again**. `assembleRelease` needs
  `KEYSTORE_PATH`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` as env vars (see
  `app/build.gradle.kts`); without them it silently produces an *unsigned* APK rather than
  failing, which is by design (I1) but easy to mistake for a signed one until `apksigner verify`
  says otherwise.

## Shape

One repo, two runtimes, one contract:

- `server/` — Cloudflare Workers + Durable Objects, TypeScript. One `ListRoom` DO per list,
  plus one singleton `UsersRoom` DO for accounts, auth, membership, email sends, rate limits
  and the account signal socket (ADR 0017). The same Worker serves the static pages in
  `server/public-static/` (the `dielys.com` home page, privacy policy, account deletion) and
  the built web client.
- `android/` — Kotlin + Compose + Room, package `za.co.dielys`.
- `protocol/` — the wire contract. Server and clients depend on it; it depends on nothing.
- `web/` — React + Vite + TypeScript, local-first like Android (IndexedDB replica + outbox —
  see `web/AGENTS.md` and ADR 0011), consuming `protocol/` the same way `server/` does.
- `design/` — the colours and the words, once, and the generator that writes each client's
  files from them (ADR 0022). Nothing in it goes over the wire.

- `ios/` — the iPhone app (ADR 0022): Swift and SwiftUI. Its logic, storage, networking and
  notifications are a Swift package, `ios/DielysCore`, tested on Linux and on a Mac. The app
  around it (`ios/Dielys`, `ios/Dielys.xcodeproj`) is its screens and little else. 1.0.0 was sent
  to the App Store on 2027-01-02; nobody here has run it on a real iPhone. See `ios/AGENTS.md`,
  which also says how to look at it on Run Cloud, as there is no Mac.

The three clients are not at parity, and a change to one is not automatically owed to the
others. [docs/PARITY.md](docs/PARITY.md) has a row for every feature and a column for each
client, and lists the differences that are on purpose and the ones that look like accidents.
Change it in the same commit as the feature. `docs/PLAN.md` says which way each is headed.

## Before you push

```bash
scripts/verify.sh
```

Runs everything `ci.yml` runs, locally, in about 40 seconds. CI is a sense check on a clean
machine — not the place a compile error is meant to be discovered, and not something to
spend a runner minute on per commit. Push when the change is complete and testable. See
[B3](docs/CODE_STANDARD.md#standard-b3) and `scripts/AGENTS.md`.

## Rules most often gotten wrong

- **A word or a colour is changed in `design/`, never in a client.** `strings.xml`, `en.ts`,
  `af.ts`, `Tokens.kt`, `tokens.css` and four more are written by
  `node design/generate.mjs` and say so on their first line. `scripts/verify.sh design` fails
  on a hand edit or a forgotten run. See `design/AGENTS.md`.
- **`protocol/` first.** A wire type does not get declared in `server/src` or hand-written in
  Kotlin until it exists in `protocol/src`, documented in `protocol/PROTOCOL.md`, and
  exemplified in `protocol/fixtures/`. See [F1](docs/CODE_STANDARD.md#standard-f1).
- **`domain/` is pure, on both sides.** `server/src/domain/` MUST NOT import `storage/`, touch
  `env`, call `fetch`, `Date.now()`, or `crypto.randomUUID()`. `android/.../domain/` MUST NOT
  import `android.*` or `androidx.*`. Time and identity are arguments, not ambient calls.
- **Never `fallbackToDestructiveMigration()`** in the Android app. It silently wipes the local
  outbox — unsynced user data loss with no error shown. See
  [G2](docs/CODE_STANDARD.md#standard-g2).
- **Sequence numbers are assigned inside the DO**, in the same transaction as the change-row
  write. Never in the Worker, never derived from a client or server timestamp taken elsewhere.
- **Deletes are tombstones.** No `DELETE FROM` on list entities. See
  [F5.3](docs/CODE_STANDARD.md#standard-f5). The one deliberate exception is account
  deletion, which really erases the account's rows and the rooms nobody is left on —
  [ADR 0007](docs/adr/0007-account-deletion.md).
- **No secrets in `wrangler.jsonc` `vars`** — that file is committed. Secrets go through
  `wrangler secret put` and are gitignored locally as `.dev.vars`.
- **`ListRoom` never checks membership.** The Worker authorizes every request against
  `UsersRoom` before forwarding. See [L3](docs/CODE_STANDARD.md#standard-l3). It *does* apply
  one permission to the role the Worker hands it — only an owner deletes a list — because
  socket frames never pass through the Worker. See
  [ADR 0006](docs/adr/0006-owner-only-list-delete.md).
- **Login answers the same way for a wrong password and an unknown account** — same status,
  same body, same timing (the login path hashes even when there is no such user). Three
  answers would be an account-enumeration oracle. A list you are not a member of is **403,
  not 404**, for the same reason.
- **`PASSWORD_ITERATIONS` is 10,000 on purpose**, capped by the free plan's 10 ms CPU budget.
  It is stored per user so it can be raised without locking anyone out. The real control was
  that passwords are generated, not chosen — which stops being true once the web client lets
  people choose one ([ADR 0019](docs/adr/0019-optional-password.md), where raising it is an
  open decision). See [L1](docs/CODE_STANDARD.md#the-pbkdf2-work-factor).
- **An account begins with an inbox, or with `ADMIN_TOKEN` — never with a bare request.**
  There is no public registration route ([ADR 0020](docs/adr/0020-registration-closed.md)).
  A route that makes an account or attaches a password must require proof of the address's
  inbox (the emailed link or code), an existing session, or the admin token. A password on an
  address nobody proved is a way into whoever later proves it.
- **Two hosts, one Worker** ([ADR 0018](docs/adr/0018-public-site-and-app-host.md)).
  `dielys.com` (`APP_BASE_URL`) is the public site and the address every emailed link and the
  Android app use; `app.dielys.com` (`WEB_BASE_URL`) is the web client. A web-client page asked
  for on `dielys.com` is redirected there with its path and query. The API answers on both.
  The one link that goes straight to `WEB_BASE_URL` is the set-password one, so that the
  Android app's `/magic` App Link never swallows it.
- **A push carries no list content**, ever — data-only, `{type, listId, seq}`, to Android
  through FCM and to an iPhone through Apple, where the same three keys sit beside the `aps`
  envelope Apple requires and nothing is shown
  ([ADR 0023](docs/adr/0023-apple-wake-push.md)). See [M1](docs/CODE_STANDARD.md#standard-m1).
  The account signal socket is held to the same rule
  ([ADR 0017](docs/adr/0017-account-signal-socket.md)): a signal says what to pull, never what
  changed.
- **Anything tagged (SYNC) in the standard is a hard line**, not a style preference. Relaxing
  one requires an ADR, not a comment explaining why it seemed fine this once.

## Running it locally

- `npm run dev --prefix server` is `wrangler dev` on `http://127.0.0.1:8787`: the real
  runtime with local Durable Object storage. It serves the API, and the web client and static
  pages out of `server/public/`.
- **`server/public/` is a build output** (gitignored). `scripts/build-web-public.sh` rebuilds
  it from `web/` and `server/public-static/`. Stop `wrangler dev` first: it holds the folder
  open, and the script's `rm` fails with "Device or resource busy". For work on the web client
  alone, `npm run dev --prefix web` (Vite, port 5173, talking to 8787) needs no rebuild.
- **A local server sends no email** unless `server/.dev.vars` holds a real `BREVO_API_KEY`:
  `/auth/magic/request` answers 503, so the emailed link and code cannot be driven end to end.
  Make a local account with `POST /admin/users` and the `ADMIN_TOKEN` from `.dev.vars`, then
  sign in with that password — the web sign-in screen has a Password tab. The server tests
  cover the emailed flows by stubbing Brevo at `fetch`.
- **There is no public site locally.** The host split (ADR 0018) keys on `dielys.com`, so on
  `localhost` every address is the web client. The home page is readable at `/home`.

## Android dev workflow

- **`ENVIRONMENT === "dev"` disables all auth rate limits** (`UsersRoom.consume()`). Prod stays
  limited; only the `dielys-dev` deployment is open, so testing login repeatedly doesn't trip
  anything.
- **Redeploying to a USB-connected phone does not need to log you out.** `SessionStore` keeps
  `deviceId` and `refreshToken` in plain `SharedPreferences`, which survives a normal
  replace-install (`./gradlew installDebug`, or Android Studio's default Run). If a device gets
  logged out on every deploy, check Android Studio's Run/Debug config for "Clear app storage"
  and uncheck it — that's an app-data wipe, not a session-length problem. Refresh tokens are
  device-scoped and rotate on a 30-day sliding window (`REFRESH_TOKEN_TTL_MS`), so a session
  that's actually used stays alive indefinitely.
- **CLI Gradle builds need JDK 21**, not whatever `java` resolves to on `PATH`. Use the
  project's toolchain JDK, e.g. `JAVA_HOME=.../.dielys-toolchain/jdk21 ./gradlew installDebug`.
  `JAVA_HOME` pointed at an older JDK fails `compileDebugJavaWithJavac` with "invalid source
  release: 21".
- **`adb` is not on `PATH` either.** It lives under the same toolchain:
  `.dielys-toolchain/android-sdk/platform-tools/adb.exe`. `adb devices` can come back empty
  right after plugging in — the phone needs a moment (and, the first time, an "Allow USB
  debugging" tap) before it shows up; retry rather than assuming the cable or driver is bad.
- **App Links (`dielys.com/magic`) verification is two independent things**, both of which have
  to be right for a magic-link email to open the app instead of the browser:
  1. `dielys.com/.well-known/assetlinks.json` — served by whichever Worker owns the
     `dielys.com` custom domain route (prod, per `wrangler.jsonc`) — must list the signing
     cert's SHA-256 fingerprint in the `ANDROID_CERT_SHA256_FINGERPRINTS` secret
     (comma-separated; a debug build needs its debug-keystore fingerprint added too).
  2. The device's own per-app link setting must not have the domain disabled — check with
     `adb shell dumpsys package za.co.dielys | grep -A10 "Domain verification status"`;
     re-enable with
     `adb shell pm set-app-links-user-selection --user 0 --package za.co.dielys true dielys.com`.
     A domain can show `verified` and still open in the browser if this is off.

## Where to look next

- `docs/PLAN.md` — what is built, what is built but not yet deployed, what is next, and the
  questions still open.
- `docs/CODE_STANDARD.md` — the full standard, A through N.
- `docs/SYNC.md` — how sync actually works and why.
- `docs/VOICE.md` — voice input on Android: the pipeline, its timings and the benchmark.
- `docs/adr/` — decisions already made; read before re-proposing an alternative.
- `protocol/PROTOCOL.md` — every route and message on the wire.
- The folder notes: `android/AGENTS.md`, `android/.../data/sync/AGENTS.md`,
  `design/AGENTS.md`, `ios/AGENTS.md`, `protocol/AGENTS.md`, `scripts/AGENTS.md`,
  `server/migrations/AGENTS.md`, `web/AGENTS.md`.
- `docs/play/README.md` — the Play Store listing, its data-safety answers and the review
  account.
- `docs/appstore/README.md` — how to release an iPhone version, and the answers Apple has.
