# scripts/AGENTS.md

Utility and maintenance scripts. POSIX `sh` or Node only — CI runs on Linux
([A2](../docs/CODE_STANDARD.md#standard-a2)).

| Script            | What                                                        | Touches prod data |
|-------------------|--------------------------------------------------------------|--------------------|
| `verify.sh`       | Runs everything `ci.yml` runs, locally. Use before every push ([B3](../docs/CODE_STANDARD.md#standard-b3)). | No |
| `node-tests.sh`   | Runs one node component's tests, bounded and retried past [workers-sdk#15498](https://github.com/cloudflare/workers-sdk/issues/15498). Called by `verify.sh` and by `ci.yml`. | No |
| `build-web-public.sh` | Builds `web/` and merges it into `server/public/` (gitignored) with `server/public-static/` — what `server/`'s Worker actually deploys as its static assets. Called by `verify.sh`, `ci.yml`'s `server` job, and `deploy-server.yml`. | No |
| `check-r8-keeps.sh` | Fails if R8 dropped a class or constructor the release build only reaches by reflection (WorkManager's InputMergers, `SyncWorker`, wire serializers). Reads `seeds.txt` after `assembleRelease`. Called by `verify.sh` and `ci.yml`. | No |
| `swift.sh`        | Runs `swift` for `ios/DielysCore`: a local `swift` when there is one, otherwise the image `ios/Dockerfile` describes (the official Swift image plus SQLite's headers), built the first time, with build output in the `dielys-swift-build` volume. Exits 3 when neither is there. Called by `verify.sh`; the Swift version is pinned in `ios/Dockerfile` and in `ci.yml`. | Only when `DIELYS_LIVE_URL`, `DIELYS_LIVE_EMAIL` and `DIELYS_LIVE_PASSWORD` are set: then `LiveServerTests` signs in to that server, creates and deletes one list and leaves two device rows. Never point it at production |
| `ios-cloud.sh`    | Builds `ios/` on Run Cloud's Macs and takes a picture of every screen on a simulator there ([ios/AGENTS.md](../ios/AGENTS.md)). Needs `runcloud login`; a simulator costs $0.02 a minute, one at a time. Trying something by hand, and what is odd about Run Cloud, is there too. | No |
| `apns-key.mjs`    | Signs in to both of Apple's push services with a `.p8` push key and, when given `dev` or `prod`, stores it there as the secret `APNS_KEY_JSON`. Run by the owner: the key is theirs. | The secret, on the deployments named |
| `asc-key.mjs`     | Signs in to App Store Connect with the key `testflight-ios.yml` uses and says what is wrong with it; writes the key to a file when given a path. Needs `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8`. Called by that workflow. | No |
| `smoke.sh`        | End-to-end check against a running server — local, dev or prod. Run after a deploy. Needs `DIELYS_ADMIN_TOKEN`. | Creates two throwaway accounts, one list and two device rows, and deletes them at the end |
| `push-probe.sh`   | Makes a deployed server attempt one real FCM send, to prove the credential works. Read `wrangler tail` for the answer. Needs `DIELYS_ADMIN_TOKEN`. | Creates one throwaway account and one list, and deletes them at the end |
| `create-user.ts`  | Creates one Dielys account in `UsersRoom`. See [L2](../docs/CODE_STANDARD.md#standard-l2) — there is no public registration endpoint ([ADR 0020](../docs/adr/0020-registration-closed.md)). People's accounts begin with the emailed link or code; this is the way to make one with a password and no inbox. | Yes |

A script that touches production data MUST print what it is about to do and prompt for
confirmation before doing it. Anything run by hand more than twice becomes a script here.

## Running these on Windows

Use **Git Bash**, not PowerShell and not WSL. `bash` on a default Windows PATH resolves to
`C:\WINDOWS\system32\bash.exe`, which is the WSL launcher and fails with "no installed
distributions" on a machine that has never set WSL up — a confusing error, because the shell
it names does exist, just not the one you wanted.

Either open Git Bash directly, or call it by path from PowerShell so the current environment
carries over:

```powershell
& "C:\Program Files\Git\bin\bash.exe" scripts/smoke.sh https://dielys-dev.dielys.workers.dev
```

Three differences from PowerShell: paths are `/c/repos/Dielys`, environment variables are
`export NAME='value'`, and paste is Shift+Insert. Git Bash is also what `verify.sh` assumes
and closest to the Linux shell CI runs, so a script that works there works in CI.

## smoke.sh

```sh
export DIELYS_ADMIN_TOKEN='<the ADMIN_TOKEN secret of that environment>'
scripts/smoke.sh https://dielys-dev.dielys.workers.dev
```

32 checks over the whole contract: account creation, login, list claim, mutation, an
idempotent retry that must return the original result at the same seq without
adding a changelog row, catch-up, the invite route up to its send, push-token
registration, refresh rotation, a lost refresh answer (ADR 0013), replay detection,
and deleting both accounts.
Exits non-zero on the first disagreement and prints the body.

**It needs the admin token**, as `push-probe.sh` does. There is no public registration
([ADR 0020](../docs/adr/0020-registration-closed.md)), so the script makes its accounts with
`POST /admin/users`. The token is read from `DIELYS_ADMIN_TOKEN` in the environment — the
variable `create-user.ts` reads — and never taken as an argument, which would put it in shell
history and the process list. Without it the script stops at once and says so. For a local
`wrangler dev` it is the `ADMIN_TOKEN` line of `server/.dev.vars`. It also checks that
`/auth/register` answers `404` and that `/admin/users` without a token answers `401`.

No longer once an hour: that was the registration limit, which went with the route. A run
signs in a handful of times against a limit of ten per fifteen minutes.

It is not read-only: it creates two `smoke-*@dielys.test` accounts and one list
per run, then deletes both accounts with `DELETE /account`, which erases the list
([ADR 0007](../docs/adr/0007-account-deletion.md)). A run that stops before the end
leaves them behind, with a random password nobody kept; delete those from
`dielys.com/admin`.

It never mints a real invite. Invites are mailed rather than returned, so the
token would go to an `@dielys.test` inbox that does not exist, and each send
would hard-bounce against the Brevo sender. It stops one step short instead: a
body naming another list gets `400` only after email config, membership and
ownership have all passed. Accepting an invite is covered by
`server/test/auth-flow.test.ts`, which reads the token from a stubbed send.

`scripts/verify.sh` proves the code is right before a push; this proves the
deployment is right after one. Neither replaces the other.

## push-probe.sh

```sh
npx wrangler tail --env dev --format pretty   # in one window
export DIELYS_ADMIN_TOKEN='<the ADMIN_TOKEN secret of that environment>'
scripts/push-probe.sh https://dielys-dev.dielys.workers.dev
```

Needs the admin token in the environment, for the same reason and in the same way as
`smoke.sh`.

`smoke.sh` proves `/devices/token` stores a token. It cannot prove the server can
then authenticate to Google, because the send is best-effort and off the response
path (M2) — a mutation acks whether or not the push went anywhere. This drives
that path deliberately.

It registers an FCM token that is invalid on purpose and then writes from a second
device on the same account. **`fcm.send.rejected` with status 400 is the pass**: FCM
only objects to a token after it has authenticated the request, matched the project
and accepted the body, so a 400 proves everything a credential can be wrong about.
No `usersroom.device.dropped` follows it, and should not — a device row is deleted
on 404 and never on 400 (ADR 0003), because a 400 can be our own malformed request.

`fcm.send.unregistered` is out of reach here. That needs a token FCM recognises as
well-formed but no longer registered, which only a real wiped device produces; the
server suite covers the 404 path instead. The script prints what each other log line
means.

The script itself cannot fail on a credential problem, and does not pretend to —
it exits 0 as long as the HTTP contract held, and hands you the tail to read.
It then waits ten seconds, so the wake has run, and deletes its account and list.

This is also the check to run after rotating the FCM service-account key: a
`fcm.send.rejected` 400 means the new key authenticated, and anything earlier in
the log means it did not.

## create-user.ts

```sh
DIELYS_URL=https://dielys-dev.dielys.workers.dev \
DIELYS_ADMIN_TOKEN=<the ADMIN_TOKEN secret for that environment> \
node --experimental-strip-types scripts/create-user.ts someone@example.com
```

It calls the Worker's `/admin/users` route rather than touching storage, so it behaves the
same against dev and prod and needs no local binding. The password is **prompted for, never
passed as an argument** — argv lands in shell history and in the process list.

It is also how the account for Apple's reviewers is made, on prod
([docs/appstore/README.md](../docs/appstore/README.md#app-review-information)). The admin token
is the owner's to type: read it hidden into the environment (`read -rs DIELYS_ADMIN_TOKEN` in Git
Bash, then `export DIELYS_ADMIN_TOKEN`), never on the command line. A password is at least 10
characters. Close the terminal afterwards if the password showed on screen.

Use a password manager to generate it. That is not a style preference: `PASSWORD_ITERATIONS`
is capped at 10,000 by the free plan's CPU budget, and a generated password is what makes
that safe ([L1](../docs/CODE_STANDARD.md#the-pbkdf2-work-factor)).

## verify.sh

```sh
scripts/verify.sh                 # design, protocol, server, web, ios, android
scripts/verify.sh server          # one component
scripts/verify.sh design          # are the generated colour and word files current?
scripts/verify.sh ios             # the iPhone app's logic package, through scripts/swift.sh
FAST=1 scripts/verify.sh          # skip android, the slow leg
CLEAN=1 scripts/verify.sh         # reinstall node deps from the lockfile, as CI does
```

Every component runs even if an earlier one fails, so one run reports everything that is
broken rather than the first thing.

Node dependencies are reinstalled only when `package-lock.json` is newer than the last
install, or under `CLEAN=1`. CI always does a full `npm ci`, so `CLEAN=1` is the honest
check before a push that changed a lockfile.

### Toolchain discovery

`JAVA_HOME` and `ANDROID_HOME` are used when they are already set — but `JAVA_HOME` is
ignored unless it really is a JDK 21, because AGP 9 fails on anything older with `invalid
source release: 21`, which does not point at the real cause.

Otherwise both fall back to `~/.dielys-toolchain/` (`jdk21/`, `android-sdk/`), overridable
with `DIELYS_TOOLCHAIN`. If neither resolves, the Android leg is **skipped with a warning
and the run still passes** — a machine without an Android SDK can still verify the
TypeScript half, and pretending otherwise would make the script useless there. Read the
`skipped:` line before trusting a green run.

`android/local.properties` is gitignored and points at the same SDK; it is per-machine and
is not something to commit.

### If the server tests pass and then nothing happens

Known upstream bug, not your change: [cloudflare/workers-sdk#15498](https://github.com/cloudflare/workers-sdk/issues/15498).
The Workers test pool starts one `workerd` per test file and, on roughly two runs in five,
starts one it never stops. Every test passes in about twelve seconds, the summary never
prints, and the run sits there — for as long as you let it. A hung run and a green run
produce byte-identical test output; the only difference is a started-but-never-stopped pool
worker whose child process keeps Node's event loop alive.

`server/vitest.config.ts` sets `fileParallelism: false`, which is what actually fixes this:
one test file at a time means the pool never has two workers starting and stopping at once,
and the race needs that overlap. Measured here: 42% of runs hang with files in parallel,
about 7% without. It costs roughly 8 seconds a run.

Under the remainder, `scripts/node-tests.sh` bounds each attempt at `DIELYS_TEST_TIMEOUT`
seconds (90 by default, and `ci.yml` sets 150 for a slower runner), kills the `workerd` processes that stuck attempt left behind, and
tries again — three attempts in all (`DIELYS_TEST_ATTEMPTS`). Hanging every time is reported
as this bug rather than as a test failure. `verify.sh` and `ci.yml` both run the tests
through that script, so the local guard and the CI guard cannot drift apart. A retry
prints:

```
warn server tests hung at 90s (workers-sdk#15498), attempt 2 of 3.
```

That line means the tooling tripped, not that anything regressed.

Only workerd processes that appeared *during* the run are killed, so a `wrangler dev` in
another window survives. If you kill a hung run yourself, its `workerd` is orphaned and
outlives the shell — worth checking before blaming the next run:

```powershell
Get-Process workerd -ErrorAction SilentlyContinue | Select-Object Id, StartTime
```

Bumping `miniflare` past the pool's pinned `5.20260815.0-alpha` does not help: 6 hangs in 15
runs either way. What the hung run leaves behind is one pool worker that was started and
never stopped — count `start`/`stop` pairs and a green run is 13/13, a hung one 13/12.

### If a run takes tens of minutes

Check for a running emulator first. `vitest-pool-workers` starts several `workerd`
processes, and two AVDs will happily take every core on a four-core machine — a run that
finishes in 22 seconds otherwise took over half an hour alongside them. Nothing is hung
and nothing reports it, because `verify.sh | tail` shows no output at all until the run
ends. Shut the emulators down (`adb -s emulator-5554 emu kill`) rather than waiting.

### If the web build fails with "Device or resource busy"

`build-web-public.sh` (which `verify.sh` runs before the server tests) deletes and rebuilds
`server/public/`. A running `wrangler dev` is serving out of that folder and holds it open, so
the `rm` fails. Stop the dev server, run the script, start it again.

### If `npm ci` fails with EPERM or EBUSY

Windows only, and self-inflicted: a running `wrangler dev` holds
`node_modules/@esbuild/win32-x64/esbuild.exe` and miniflare's `local-explorer-ui`, and `npm
ci` deletes `node_modules` before reinstalling. Stop the dev server first. The half-deleted
tree that gets left behind also makes `npx tsc` fall through to whatever `tsc` is on the
Windows PATH — often Turbo C, which prints "This is not the tsc command you are looking
for". That message means the install is broken, not the TypeScript config.
