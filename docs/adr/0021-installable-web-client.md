# 0021 — The web client goes on a phone's home screen and starts with no signal

**Status:** Accepted
**Date:** 2026-12-24

## Context

There is an Android app and no iPhone app. A shared list needs everyone in the household on
it, so one iPhone in a household is enough to stop that household using Die Lys at all. This
came up among the first handful of users and is the main thing in the way of asking more
people to try it.

The web client already runs on an iPhone, and is local-first like the Android app
([ADR 0011](0011-web-local-first.md)): the lists and the outbox are on the device. Three things
kept that from being a usable answer:

- **It looked and behaved like a web page**: a bookmark at best, with Safari's bars around it.
- **It could not start without a network.** The lists were on the phone, but the page that
  shows them was not, so a cold start in a shop with no signal showed nothing. The replica only
  helped a tab that was already open.
- **Safari does not keep a site's storage for good.** It clears script-written storage for a
  site that has gone about a week without being used in Safari. The session and the outbox are
  both in that storage. A site added to the Home Screen is kept apart from Safari and is not
  cleared that way.

## Decision

### The web client is installable

`web/public/manifest.webmanifest` names it, opens it `standalone` (full screen, no browser
bars) and lists its icons; `web/index.html` carries the `apple-*` tags and
`apple-touch-icon.png` an iPhone reads instead. The PNG icons are drawn by
`web/tools/make-icons.mjs` from the one drawing of the mark in `web/src/ui/logoMark.ts`, so the
D keeps its proportion there too.

### A service worker keeps the client's own files, and nothing else

`web/src/sw/serviceWorker.js`, written to `/sw.js` by a few lines in `web/vite.config.ts`. Its
rules:

- **It keeps the shell and the files the shell loads** (`/`, the hashed script and stylesheet,
  the favicon, the tick chime). **It never keeps an API answer, a list, or anything that belongs
  to an account.** A request it does not recognise is left to the browser untouched. What is on
  the device about a person stays where ADR 0011 put it, and sign-out still erases it.
- **A page load asks the server first.** The kept shell answers only when the server cannot: no
  network, no answer within four seconds, or a 5xx. So a deploy shows on the next open, and the
  server still decides what each address is: a static page, a redirect to the other host
  ([ADR 0018](0018-public-site-and-app-host.md)), or the shell.
- **The client's own files are answered from the kept copy.** They are named by their content,
  so the kept copy is never the wrong one.
- **The version is a hash of the kept files.** Any change to them produces a different `/sw.js`,
  which the browser installs; the new worker takes over at once and drops the old copy.
- **It is registered by built output only**, never under `vite dev`.

Hand-written, like the router and the i18n: the whole job is about a hundred lines, which does
not earn a dependency (N1).

### An iPhone is told how; everyone else is still pointed at the Play Store

`web/src/domain/installAdvice.ts` decides which. An iPhone or iPad in a browser sees "Add Die
Lys to your Home Screen" with the three steps, above the sign-in form before signing in and
folded under every page after. A copy already opened from a home screen is told nothing. The
home page says the same in one line under its two buttons.

## Consequences

- **The Home Screen copy has its own storage, apart from Safari.** Signing in in Safari does not
  sign it in. That is why the hint leads the sign-in page: add it first, then sign in there.
- **The emailed link opens Safari, not the Home Screen copy.** Sign-in there is by the six-digit
  code ([ADR 0008](0008-sign-in-code.md)) or a password ([ADR 0019](0019-optional-password.md)),
  both of which are typed into the copy itself. An invite link also opens Safari; accepting it
  there after signing in adds the list to the account, and the Home Screen copy has it on its
  next sync.
- **An old client can run a little longer.** A copy the phone resumes rather than reloads keeps
  the code it started with, exactly as a tab left open does. The server already has to stay
  compatible with Android versions that update on Play's schedule.
- **No notifications on an iPhone.** The per-list notification settings still only reach the
  Android app. Web push would be a decision of its own.
- **It is not in the App Store.** Someone who looks for Die Lys there will not find it.

## Alternatives considered

- **A native iPhone app.** The only thing that puts Die Lys in the App Store. It needs Apple's
  developer programme and is a third client to keep in step with the other two. Not ruled out;
  this decision is what an iPhone gets until then, and stays useful after.
- **The web client wrapped for the App Store.** Same account and review, for a result Apple may
  turn down as a thin wrapper.
- **A service-worker library** (Workbox, a Vite plugin). A dependency for what a short file
  does (N1), and one more thing deciding what is kept on the device.
- **Answer every page load from the kept shell first.** A faster start, but a deploy would show
  one open late, and the worker would be answering for addresses that are the server's to
  decide.
