# 0018 — dielys.com is the public site; the web client moves to app.dielys.com

**Status:** Accepted
**Date:** 2026-12-24
**Builds on:** [ADR 0005](0005-passwordless-email-magic-link.md) (dielys.com is the App Link
origin every emailed link points at) and [ADR 0007](0007-account-deletion.md) (plain static
pages beside the web client). Changes no API route and nothing Android was built against.

## Context

`dielys.com` did four jobs from one Worker: the web client at `/`, the API the Android app
calls, the App Link origin for emailed links, and the static pages Google Play links to.
Somebody who types the address, or follows the "Website" link on the store listing, landed on a
sign-in form with one line of text. There was nowhere that said what the app is.

## Decision

**Two hosts, still one Worker, told apart by the request's host.**

| | `dielys.com` (`APP_BASE_URL`) | `app.dielys.com` (`WEB_BASE_URL`) |
|---|---|---|
| `/` | the home page, `server/public-static/home.html` | the web client |
| `/magic`, `/invite`, `/settings`, `/lists/{id}`, any other page | `302` to the same path and query on `app.dielys.com` | the web client |
| `/privacy`, `/account/delete…`, other static files | served | served |
| the API, `/.well-known/assetlinks.json` | served | served |

- **`WEB_BASE_URL`** is a new `vars` value: where the web client lives. A page asked for on
  `APP_BASE_URL`'s host is redirected there (`webOriginFor`, `server/src/index.ts`). On any
  other host the Worker serves the client itself, exactly as before — which is what dev's
  `workers.dev` address, `wrangler dev` and the tests get. Missing, unparsable, or equal to
  `APP_BASE_URL`, it switches the split off rather than redirecting into nothing.
- **`/` goes to the Worker before the asset router** (`run_worker_first: ["/"]`). It is the one
  path with a file behind it (`index.html`, the client's shell) whose answer depends on the host.
  Every other static file is still served without running the Worker.
- **The home page is a static file**, plain HTML and one stylesheet, like the policy pages (ADR
  0007): no script, no web fonts, nothing loaded from another origin. A page that says "no
  tracking" should not need a consent banner. Its screenshots are the ones in `docs/screenshots/`.
- **Emailed links do not change.** They still point at `https://dielys.com/magic` and
  `/invite`, because that host is what the installed Android app's intent filter and
  `assetlinks.json` verify. A phone with the app opens the app; a browser gets one redirect to
  `app.dielys.com` and arrives with its token. The redirect is `no-store` with no referrer.
- **The API is not split.** Android's `SYNC_BASE_URL` is `https://dielys.com/`, and the web
  client calls its own origin, so both hosts answer every route.

## Consequences

- **Everybody signed in to the web client is signed out once.** A session, the device id and the
  local replica are per origin (`localStorage`, IndexedDB), and `app.dielys.com` is a new one.
  Lists come back on sign-in. An edit made offline on `dielys.com` and never synced before the
  deploy stays behind in that origin's database, where nothing serves a page to send it any
  more. Judged acceptable for how rarely the web client is used offline for long.
- **A deploy now owns two custom domains.** `wrangler deploy --env prod` creates the DNS record
  and certificate for `app.dielys.com`; until the certificate is issued, redirects from
  `dielys.com` land on a host that does not answer yet.
- **dev has no public site.** Its Worker is only ever reached on `workers.dev`, so it serves the
  client at `/` as before. The home page can be read there at `/home`, which exists on every
  host because it is an ordinary static file.
- **Nothing changes for Android**, and no Play Console answer changes: the website, privacy and
  account-deletion URLs are all still on `dielys.com`.
- The browser fallback for an App Link — the link opened on a device without the app — costs one
  more round trip than it did.

## Alternatives considered

- **Keep the client at `dielys.com` and put the home page at `/home` or `/about`.** No sign-outs,
  but the address people type still opens a sign-in form, which is the problem.
- **Show the home page at `/` only to browsers with no session.** The session is in
  `localStorage`, which the server cannot see; deciding in the client means shipping the whole
  client to show a static page, and a flash of one before the other.
- **Point emailed links at `app.dielys.com`.** Needs a second verified App Link host and an
  Android release before the move, and every installed older version would open links in a
  browser instead of the app.
- **A second Worker for the site.** Two deploys and a route split by path on one hostname, to
  serve three static files.
- **A permanent (301) redirect.** Browsers keep those indefinitely; a later decision to serve
  something else at `dielys.com/settings` would not reach anybody who had visited before.
