# 0019 — A password is a second way in, chosen by the person

**Status:** Accepted
**Date:** 2026-12-24
**Builds on:** [ADR 0002](0002-authentication.md) (password hashing, `POST /auth/login`),
[ADR 0005](0005-passwordless-email-magic-link.md) and [ADR 0008](0008-sign-in-code.md) (the
emailed link and code). Takes up 0005's "retiring the password path is a separate, later
decision" and decides the other way: the password stays, as a choice.

## Context

Signing in by email is the only way in the apps offer. It suits a phone, where the email and
the app are one tap apart. It suits a shared or work computer less: every sign-in is a trip to
an inbox that may not be open there. People asked for a password.

The server never lost the ability — `POST /auth/login` still verifies one — but nothing lets a
person *have* a password: an account made by link or code is given a random hash nobody knows
(ADR 0005), and nothing can change it.

Two things must not get worse:

- **An account's email address is its identity.** Invites are scoped to it (L3). A password
  must never be attachable to an address by somebody who cannot read its inbox.
- **`/auth/login` does not say whether an address has an account** (L1). The sign-in screen
  must not need to know either.

## Decision

**Proof of the inbox is still how an account begins and how a lost password is replaced. A
password, once set, is a second way to sign in. Email sign-in always keeps working.**

### Setting a password with the emailed link or code

- `POST /auth/magic/verify` and `POST /auth/magic/verify-code` take an optional `password`.
  With one, the same redemption that signs the person in also sets the account's password —
  creating the account with it if the address is new.
- That one mechanism is both **sign-up with a password** and **forgotten password**. The
  person types an address and the password they want, proves the inbox once, and is signed
  in. Afterwards they sign in with `POST /auth/login` and no email.
- `POST /auth/magic/request` takes an optional `purpose`. `set-password` changes the email's
  words ("Set your password") and where its link leads: `WEB_BASE_URL/password?token=…`, a page
  of the web client that asks for the password and redeems the token with it. That path is not
  an App Link, so it opens in a browser on a phone too, instead of the installed app taking the
  token and signing in without setting anything.
- **The purpose is not stored and not enforced.** Any outstanding link or code can be redeemed
  with or without a password. Whoever can read the inbox can already do everything to the
  account; a purpose check would add a column and a failure mode and stop nobody.
- A password that is too short or too long is refused by the Worker (`malformed`) before the
  token is looked at, so the link and code are still good for a second try.

### Setting or changing it while signed in

- `GET /auth/password` → `{ hasPassword }`, for the caller's own account only.
- `PUT /auth/password` with `{ password, currentPassword? }`. An account with no password sets
  one with its session alone. An account that has one must send the current one; wrong or
  missing answers `invalid-credentials` as a **403**, because a 401 tells every client its
  session has ended. Somebody who does not know the current one uses the emailed route above.
- After a password is set or changed this way, the account's address is sent a short notice
  ("A password was set on your account"), best-effort. It is what tells the owner if somebody
  holding a stolen session tried to turn it into lasting access.
- `users.password_set_at` (migration `users/0016`) records that a real password exists. Null
  means "none that we know of": every account made by link or code, and every account that
  existed before this migration. `POST /auth/login` does not consult it — a random hash fails
  on its own — so an old account with a real password keeps signing in.

### Guessing

- `LOGIN_PER_CLIENT` (10 per 15 minutes per address) stays.
- New: **`LOGIN_WRONG_PER_EMAIL`, 10 wrong passwords an hour per account address**, across
  every client. Checked before the password is, and counted for addresses with no account too,
  so the answer says nothing about either. Past it, the right password is refused as well. As
  with codes (ADR 0008), this lets a stranger switch off password sign-in for an address for an
  hour, and costs that person nothing but the convenience: the emailed link and code still work.
- The same limit guards `currentPassword` on `PUT /auth/password`, keyed by account.
- `MIN_PASSWORD_LENGTH` (10) applies wherever a password is chosen, never at login.

### Which way a person signs in

- The sign-in screen offers both, always, for every address: "Email me a link" and "Use a
  password". It never asks the server which one an address has.
- The choice made is remembered **on the device** (`localStorage` on the web) and is the one
  offered first next time. It is a preference, not a restriction, and not account state: an
  account-level setting would have to be readable before sign-in, which is the lookup this
  design refuses to build.

## Consequences

- **Password hashes are stretched 10,000 times, not the 600,000 OWASP suggests**
  (`PASSWORD_ITERATIONS`, ADR 0002). That was accepted for two household accounts with
  generated passwords. With passwords chosen by anybody, it is the weakest part of this
  design: it matters only to someone who has already taken a copy of `UsersRoom`'s storage,
  but to them a ten-character human-chosen password is cheap. The count is per row and rises
  on next login, so the fix is a constant: on the Workers Paid plan it can go to 100,000 (the
  runtime's cap for one PBKDF2 call) at once. On the free plan the 10 ms CPU limit forbids it,
  and the alternative is stretching in the client before the password is sent. **Open, and to
  be decided before passwords are advertised.**
- **At most one password derivation per `UsersRoom` call**, for the same CPU limit. Changing a
  password is therefore two calls from the Worker: check the current one, then set the new one.
  The check's answer is not stored; the Worker is the only caller of both.
- **Changing a password signs nobody out.** There is no "sign out everywhere" in the product
  today, for email sign-in either, and this ADR does not add one. A person who thinks a
  session was stolen has the same options as before.
- **`POST /auth/register` was left untouched by this ADR, and was a way to attach a password
  to an address without proving its inbox.** Somebody could register an address they did not
  own, and when its real owner later signed in by email they were in an account whose password
  a stranger knew. [ADR 0020](0020-registration-closed.md) removes the route. An account that
  was pre-registered while it was open still has that password; Settings shows its owner that
  a password is set, and the emailed code replaces it.
- **Android does not offer any of this yet.** Its sign-in is still link and code, which keeps
  working for every account. A password set on the web does not change what the phone does.
- Google Play's data safety answer for account creation ("email with a sign-in link or code (no
  password)", `docs/play/README.md`) becomes wrong when the Android app offers a password, not
  before.

## Alternatives considered

- **Use `POST /auth/register` as sign-up.** It was there and it worked, and it let anybody put
  a password on an address that is not theirs — see above. Email scoping of invites makes that
  worse here than in most apps.
- **A separate reset token and `/auth/password/reset` routes.** A second table, a second
  email flow and a second set of limits, for something the link and code already prove.
- **Store the preferred method on the account and show only that one.** Needs a pre-sign-in
  lookup by address, which is an account-existence oracle with extra detail.
- **Require the emailed code to set a password from Settings.** Safest, and it turns a
  ten-second setting into a trip to the inbox for somebody who is already signed in and
  already able to delete the account outright. The notice email covers the case that matters.
- **Raise the work factor by hashing in several calls.** The CPU limit is per invocation, but
  so is the bill for a login; and a chain of calls that must all succeed is a new way for
  sign-in to half-fail. If the free plan stays, stretching in the client is the better trade.
