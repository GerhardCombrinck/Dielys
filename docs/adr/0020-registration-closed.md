# 0020 — No public registration: an account begins with an inbox, or with the admin token

**Status:** Accepted
**Date:** 2026-12-24
**Supersedes:** the "`POST /auth/register` is public" decision in
[ADR 0004](0004-open-registration.md). The rate limiting that ADR introduced stands — the
limiter, the keyed client hash, and every bucket except the two that counted registrations.

## Context

ADR 0004 opened `POST /auth/register` so that a friend could make their own account without the
owner sitting at a terminal. It said plainly what it could not do: prove that the person
registering an address owned it. That needed a mail sender, which the project did not have.

Three months on, both halves of that have changed:

- **The project has a mail sender, and every person signs up through it.** The emailed link
  ([ADR 0005](0005-passwordless-email-magic-link.md)) and code
  ([ADR 0008](0008-sign-in-code.md)) create the account on first use. Neither client has a
  screen that calls `/auth/register`: the web client never did, and the Android app's `signUp`
  is not reachable from its UI. The only callers left were `scripts/smoke.sh`,
  `scripts/push-probe.sh` and the server's own tests.
- **A password now means something** ([ADR 0019](0019-optional-password.md)). The web client
  lets a person choose one and sign in with it, and holds one rule to make that safe: a password
  is only ever attached to an address by someone who has proved its inbox, or who already holds
  a session. `/auth/register` was the one route that broke the rule. Anyone could register an
  address they did not own, with a password they knew, and wait. When the real owner later
  signed in by emailed code they would land in that same account, add their lists, and never
  learn that somebody else had a working password for it.

So the route had no legitimate caller that could not use something else, and one illegitimate
use that the rest of the design now takes care to prevent.

## Decision

### `POST /auth/register` is removed

Not gated — gone. The path falls through to the same `404` any unknown path gets, and
`RegisterRequest` leaves the protocol. An account now begins in exactly two ways:

| How | Proof | Password |
| --- | --- | --- |
| The emailed link or code (`/auth/magic/verify`, `/auth/magic/verify-code`) | The inbox | None, or the one sent with the proof (ADR 0019) |
| `POST /admin/users` | `ADMIN_TOKEN` | The one in the request |

`REGISTER_PER_CLIENT` and `REGISTER_GLOBAL` go with it. `REGISTER_GLOBAL` was a ceiling of
twenty new accounts a day, and nothing replaces it: accounts made by email were never under
it. What bounds those is that each one costs an email, which is limited per client and per
address (`MAGIC_REQUEST_PER_CLIENT`, `MAGIC_REQUEST_PER_EMAIL`) and by the mail provider's own
quota.

Requiring `ADMIN_TOKEN` on `/auth/register` instead was the smaller diff, and was rejected: it
would leave two admin-gated routes that make an account, differing only in whether they also
answer with a session, and a second one is a second thing to keep guarded.

### The scripts make their accounts with the admin token

`smoke.sh` and `push-probe.sh` call `POST /admin/users` and then `POST /auth/login`. They read
the token from `DIELYS_ADMIN_TOKEN` in the environment — the same variable
`scripts/create-user.ts` reads — and never from an argument, which would put it in shell history
and the process list. Without it they stop at once and say why.

This is a real cost: a smoke run against a deployment now needs that deployment's admin secret
in the shell. It was accepted because the alternative is a public door kept open for the
benefit of a test. `smoke.sh` still sends one request to `/admin/users` with no token and
expects `401`, and now also expects `/auth/register` to be `404`.

### What does not change

- `POST /auth/login` stays, and stays non-enumerable. It is how a chosen password is used.
- Accounts that were made through `/auth/register` keep working. Their password is still a
  password, and `GET /auth/password` reports it as one.
- `POST /admin/users` is unchanged, including that it is not rate limited: the token is the
  control.

## Consequences

- **The account-enumeration oracle ADR 0004 accepted is closed.** `already-exists` was the
  honest answer to "make me this account" and there was no way around giving it. With no public
  route that makes an account by address, nothing public says whether an address has one.
  (`/admin/users` still answers `already-exists`, to someone holding the admin token.)
- **A password is never attached to an address without proof.** ADR 0019's rule now has no
  exception in the API.
- **Accounts that were pre-registered before this are not found or fixed by it.** If somebody
  registered an address they did not own while the route was open, that password still works.
  The owner's remedy is the one ADR 0019 gives anyone: set a new password with the emailed
  code, which replaces the old one. No migration tries to guess which accounts those are —
  `password_set_at` only exists from migration 0016 onward, so it cannot tell a registered
  password from an admin-made one for older rows.
- **`smoke.sh` is no longer limited to one run an hour.** That limit was the registration
  bucket. What bounds a run now is `LOGIN_PER_CLIENT` (ten sign-ins per fifteen minutes; a run
  makes a handful).
- **The Android app still contains `AuthApi.register` and `SessionRepository.signUp`.** Nothing
  calls them, and against this server they would get `404`. They are left in place by this
  change because the Android toolchain was not available to build and test their removal;
  deleting them is a tidy-up for the next Android change.
- **L2 in the code standard is rewritten** to say what is true again: no public registration.

## Alternatives considered

- **Keep it, and verify the email after registering.** Rejected: that is the emailed-code
  sign-up that already exists, reached by a longer road.
- **Keep it open on `dev` only**, so the scripts need no secret there. Rejected: `dev` is a
  public deployment like any other, and a route that exists in one environment and not the
  other is a difference the tests would not see.
- **Require `ADMIN_TOKEN` on `/auth/register`.** Rejected, see above.
- **Leave it, and rely on the rate limit.** Three registrations an hour per client is no
  defence against somebody who wants one particular address.
