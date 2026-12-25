# android/AGENTS.md

Kotlin + Compose + Room, package `za.co.dielys`. Layout and rules: see E1/E2 in
`../docs/CODE_STANDARD.md`, and `data/sync/AGENTS.md` before touching sync code.

## Building locally

Needs a local Android SDK (Android Studio, or standalone `cmdline-tools`) with
`ANDROID_HOME`/`local.properties` pointing at it — not provided by this repo.
GitHub-hosted CI runners ship one preinstalled; a plain dev machine may not.

Also needs JDK 21 specifically (matches CI's `actions/setup-java` version) —
`compileOptions`/`compilerOptions` in `app/build.gradle.kts` target 21, and
building with an older JDK on `JAVA_HOME`/`PATH` fails with `invalid source
release: 21`, not a useful error pointing at the real cause.

```bash
./gradlew ktlintCheck detekt testDebugUnitTest
```

## The UI layer

Compose only, and it reads Room and nothing else. A screen that reaches
`data/remote` fails `ArchitectureTest` — including indirectly, which is why
`SessionRepository.signIn` returns a `SignInResult` instead of letting an
`ApiException` out.

**There is no navigation library.** The whole back stack is one nullable list id
in `ui/DielysApp.kt`. Add `navigation-compose` when there is a deep link or a
second way into a screen, not before.

Composables are named `TaskRow`, not `taskRow`. Both linters are configured for
that and for nothing else: `ktlint_function_naming_ignore_when_annotated_with =
Composable` in the root `.editorconfig`, and `ignoreAnnotated: ['Composable']`
on `FunctionNaming`, `LongMethod` and `LongParameterList` in `detekt.yml`.

**The words and the colours are generated.** `res/values/strings.xml`,
`res/values-af/strings.xml`, `res/values/colors.xml` and `ui/theme/Tokens.kt` are written by
`node design/generate.mjs` from `design/words.json` and `design/tokens.json` at the repo
root, which the web client's are written from too (ADR 0022). Change the source and run the
generator; `scripts/verify.sh design` fails on a hand edit. A string's `%1$s` position is
its param's place in that entry's `params`. See `design/AGENTS.md`.

Icons come from `androidx.compose.material:material-icons-core`, which is *not*
pulled in by material3 — a missing `Icons` reference means that line was
dropped. It carries only the ~40 core icons; anything else has to be drawn.

## Toolchain: AGP 9 has built-in Kotlin

**There is deliberately no `org.jetbrains.kotlin.android` plugin in this
build.** AGP 9.0 absorbed Kotlin support; applying the standalone plugin on
top is a hard error ("no longer required for Kotlin support since AGP 9.0").
Don't "fix" a Kotlin problem by re-adding it.

`org.jetbrains.kotlin.plugin.compose` *is* still separate and still required —
the Compose compiler was decoupled from the Kotlin compiler in Kotlin 2.0 and
did not get absorbed into AGP. If a "Compose Compiler Gradle plugin is
required" error appears, that one got dropped.

Kotlin compiler options use the `compilerOptions` DSL, not `kotlinOptions`:

```kotlin
kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_21)
    }
}
```

`kotlinOptions { jvmTarget = "21" }` is an *error*, not a warning, on current
Kotlin — it fails config with "Using 'jvmTarget: String' is an error".

These versions move as a locked set — bumping one alone fails:

| Piece | Version | Constrained by |
|---|---|---|
| Gradle | 9.7.1 | AGP 9.4 requires ≥ 9.6.0 |
| AGP | 9.4.0 | Hilt 2.60.1 requires AGP ≥ 9.0.0 |
| Hilt | 2.60.1 | Older Hilt breaks on current KSP (classloader error) |
| KSP | 2.3.11 | Dropped the `<kotlin>-<ksp>` version scheme at 2.3.0 |
| Compose compiler plugin | 2.4.10 | Must match the Kotlin version AGP uses |
| compileSdk / targetSdk | 37 | compose-bom 2026.08.00 requires ≥ 37 |

Dependabot will keep proposing these one at a time; each one alone will fail
CI. They need bumping together, in one PR.

`google-services.json` is not committed (gitignored, project-specific), so
`app/build.gradle.kts` applies the `com.google.gms.google-services` plugin
**only when the file is there** — it hard-fails at configuration time
without it, and an unconditional `id(...)` would mean nobody could build or
run the tests without a Firebase project of their own.

A build with no `google-services.json` still runs. There is no default
`FirebaseApp`, so `PushTokens.refresh()` returns without asking for a token,
no token is ever registered, and sync falls back to the WebSocket and the
half-hourly `WorkManager` floor (H3.12). To turn push on for a build, drop a
real `app/google-services.json` in — nothing else changes.

Release builds from `release-android.yml` always have it: the job decodes the
`GOOGLE_SERVICES_JSON_BASE64` secret on the `prod` environment and fails the
release if that secret is blank, since a Play build without push would ship
silently degraded. The file must carry a `client` for `za.co.dielys`.

The push code ([M](../docs/CODE_STANDARD.md#m-push-notifications-fcm)) lives
in `data/push/`. `DielysMessagingService` is a shell: it hands both events to
`PushHandler`, which is where the tests are. **There is no notification code
there and there must not be** — the payload is a hint carrying no list
content (M1), so anything shown to the user is composed from Room after the
sync it triggers. Registration is sent from `SyncEngine.sync()` rather than
from wherever the token arrived, so it inherits the backoff instead of
needing a retry path of its own.

## R8 (release minification)

`release` has `isMinifyEnabled = true` and `isShrinkResources = true`
(`proguard-rules.pro`, issue #70). Room, WorkManager, Hilt, hilt-work, and
kotlinx.serialization all ship their own consumer R8 rules, so `proguard-rules.pro`
only adds a belt-and-braces keep for `data/remote`'s sealed wire hierarchies
(`ChangeEnvelope`/`Mutation`/`ServerMessage` in `Wire.kt`) — nothing in the
unit tests runs against a shrunk build, so a missing keep rule compiles fine
and fails at runtime, most likely as a sync or sign-in that silently does
nothing.

A library's own consumer rule is not proof: WorkManager 2.9.1 keeps
`InputMerger` subclasses without members, which in R8 full mode drops the
no-arg constructor it instantiates by name — 0.5.6 shipped with every sync job
failing that way. `scripts/check-r8-keeps.sh` (run by `verify.sh` and CI after
`assembleRelease`) checks R8's `seeds.txt` for everything reached by
reflection; add an entry there whenever something new is created by name.

**Before approving an `android-v*` release:** install the release APK over an
existing install on a real phone, make one edit, and check it shows on web.
The R8 check only covers what it lists; this covers what it does not.

`release-android.yml` attaches `mapping.txt` to the GitHub Release alongside
the APK and bundle, so a crash from a sideloaded APK can be retraced. The same
job then publishes the `.aab` and `mapping.txt` to Play's **internal testing**
track via `r0adkll/upload-google-play`, using the `PLAY_SERVICE_ACCOUNT_JSON`
secret on the `prod` environment — so nothing is uploaded to Play Console by
hand any more.

That step only ever writes the `internal` track — the one track Play does not
hold for review, so a tag is installable within minutes. It published to open
testing (`beta`) for 0.5.17 to 0.5.19; that sat in review for days and left test
phones on the last internal build, so it came back. Promoting a build to closed
or open testing, and on to production, is a deliberate Play Console action, and the release is
approved by a human first (see the release check above). The service account
is granted "Release to testing tracks" in Play Console and nothing more, so
this can't reach production even by accident.

`versionCode` comes from the workflow's run number, and Play rejects a bundle
whose `versionCode` it has already seen — so a re-run of a failed release job
produces a *new* version code rather than a duplicate, which is the intent.
