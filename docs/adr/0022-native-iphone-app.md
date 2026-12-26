# 0022 — A native iPhone app, and how three clients stay in step

**Status:** Accepted
**Date:** 2026-12-25
**Builds on:** [ADR 0021](0021-installable-web-client.md) (what an iPhone gets until this
ships, and after). Adds a top-level folder, `design/` (A1 asks for an ADR for one). Changes no
route, message or rule on the wire.

## Context

One iPhone in a household is enough to stop that household using Die Lys, and it has already
done so among the first users. ADR 0021 put the web client on an iPhone's Home Screen. That
works, but it has to be explained to each person, it is not in the App Store, and it has no
notifications.

The owner's decision is a fully native iPhone app, for the best experience on the phone and to
learn the platform. The routes weighed are under "Alternatives considered".

A third client makes an existing problem worse. The same things are already written out by hand
in more than one place:

- **Colours.** The navy, sand and amber are typed as hex values in `Theme.kt`, `ListAccent.kt`
  and `AuthScreen.kt` on Android, in `theme.css` and `accents.ts` on the web, in the email
  template, and in the public site's stylesheets. Each copy carries a comment saying which
  other file it was ported from. The email colours had already drifted once and were fixed by
  hand.
- **Words.** English and Afrikaans are in `strings.xml` twice on Android and in `en.ts` and
  `af.ts` on the web: about 240 strings each, with unrelated names, kept alike by reading one
  file while typing in the other.
- **Offline behaviour.** The outbox, cursor and socket rules are prose
  (`android/.../data/sync/AGENTS.md`, `web/AGENTS.md`, `docs/SYNC.md`) and are tested
  separately in each client.

The wire format does not have this problem: `protocol/fixtures/` is read by the server's tests,
the Android tests and the web tests, so a client that disagrees with the contract fails its own
build.

## Decision

### A native iPhone app, in Swift and SwiftUI

It will live in `ios/`, which this ADR allows but does not create. It is a client like the
other two: local-first, with its own replica and outbox, consuming `protocol/`.

- **It is built on GitHub's macOS runners.** There is no Mac to build on. A build reaches a
  real iPhone through TestFlight.
- **Its logic is a Swift package apart from its screens**: wire format, ordering, replica,
  outbox and sync, with no SwiftUI and no UIKit in it. That is the same line `domain/` draws on
  the other two clients, and it lets the logic be tested without building the app. It was not
  known when this was decided whether that package could be built and tested on the Windows
  machine this repo is developed on. It can, on Linux in Docker: see `ios/AGENTS.md`.
- **It needs Apple's developer programme** before a build can be signed. Nothing before the
  first screen does.

### Three clients are kept in step by four things

1. **The server decides.** Ordering, merging and permissions stay on the server
   ([F5](../CODE_STANDARD.md#standard-f5), L3). A rule that only one client applies is a rule
   the other two will get wrong, so a client decides as little as it can.
2. **One contract, tested by every client.** `protocol/fixtures/` stays the single description
   of the wire, and the iPhone app's tests read the same files. The offline rules join it as
   shared scenario files: given these local edits and these server answers, the replica and the
   outbox end up so. All three clients run the same scenarios.
3. **One source for colours and words: `design/`.** See below.
4. **A parity table** in `docs/`, one row per feature and one column per client, updated as
   part of finishing a feature. It replaces the paragraph in `AGENTS.md` that lists by hand
   what each client lacks.

### `design/` holds what the clients must show alike

- `design/tokens.json`: the palette, what each colour is used for in the light and the dark
  scheme, the eight list colours, and the corner sizes the clients share.
- `design/words.json`: every string a client shows, in English and Afrikaans, each naming the
  Android resource and the web key it becomes. A string both clients show is one entry.
- `design/generate.mjs` writes each client's files from those two: the Kotlin and CSS colour
  constants, `strings.xml` in both languages, `en.ts` and `af.ts`, and the email template's
  palette. When `ios/` exists it writes the Swift colours and the string catalogue too.

Its rules:

- **The generated files are committed**, each with a first line saying what wrote it. The
  Android build needs no Node, and a diff shows what a change to a word does on each client.
- **A generated file is never edited by hand.** `node design/generate.mjs --check` fails when a
  generated file differs from what the source would write. `scripts/verify.sh` and CI both run
  it.
- **`design/` depends on nothing** but Node itself, the same discipline as `protocol/` (N1).
- **It is not `protocol/`.** Nothing in it goes over the wire, and the server does not need it
  to answer a request.

### The clients share a brand and a behaviour, not their widgets

Colour, the mark, the words and their tone, and what each action does are the same everywhere.
Navigation, gestures, sheets and menus follow each platform's own habits. An iPhone app that
looked like the Android app would feel wrong to the person holding the iPhone.

## Consequences

- **Most features are now built three times.** Nothing here removes that. The four things above
  make each copy cheaper to write and harder to get wrong; they do not make it free.
- **A word is changed in one place.** `strings.xml`, `en.ts` and `af.ts` stop being files
  anyone edits. The comments that explained a string move to a `note` beside it in
  `words.json`.
- **Moving the words changed none of them.** Strings that say nearly the same thing on the two
  clients (`Who is %1$s for?` on Android, `Who is "{title}" for?` on the web) stay two entries
  until someone decides which wording wins. The file makes those pairs visible; it does not
  settle them.
- **The public site's stylesheets are not generated.** `server/public-static/` is copied as it
  is, with no build step to hang a generator on. Its colours stay typed by hand for now.
- **There is no shared spacing scale.** The clients have never had one, and inventing it would
  change how both look. Only the values they already agree on are shared.
- **A screen on the iPhone app cannot be seen on the development machine.** Each look at one is
  a build on a hosted Mac and an install from TestFlight.
- **The App Store brings its own obligations**: a yearly fee, review of each release, privacy
  answers like Play's data-safety form, and in-app account deletion, which
  [ADR 0007](0007-account-deletion.md) already provides.

## Alternatives considered

- **The web client wrapped as an iPhone app** (Capacitor). About a week instead of weeks, one
  codebase for the web and the iPhone, and testable from Windows. A trained eye can tell it is
  a web view, and Apple may turn down a thin wrapper. It was the recommendation; the owner
  chose the native app for the experience on the phone and to learn the platform.
- **Shared Kotlin logic** (Kotlin Multiplatform). The Android app's sync and storage would be
  reused, but its networking, background work, dependency wiring and push are Android-only
  libraries, and replacing them means reworking an app that works today.
- **Flutter or React Native.** A new framework for all three, with no code reused.
- **Generate the colours and words at build time** instead of committing them. Nothing to keep
  current, but the Android build would need Node, and a change to a word would no longer show
  in a diff.
- **A translation service or a design-token tool.** A dependency and an account for two
  languages and thirteen colours (N1).

## Amendment: what was settled while building it (2026-12-26)

Four things this record left open or said differently, decided by the owner or by the work:

- **The words are generated as Swift code, not as a string catalogue.** `design/generate.mjs`
  writes `Words.swift`: a value per language with a property per string and a function per
  string that takes something. A catalogue is read by Apple's own machinery at run time, which
  the logic package cannot use and a Linux test cannot run; code is checked by the compiler and
  tested where everything else is. The language follows the phone's, as a catalogue's would.
- **The replica is kept in SQLite**, through the system's own library and no package (N1).
- **The bundle identifier is `za.co.dielys`**, the Android app's package name, and the oldest
  iOS supported is 17.
- **The first version has push**, which needed a decision of its own:
  [ADR 0023](0023-apple-wake-push.md).

The package also grew past "logic": it holds the store, the session that wires an account
together and the few calls into the system, each as its own target so that only one of them
may name an Apple framework (`ios/AGENTS.md`).
