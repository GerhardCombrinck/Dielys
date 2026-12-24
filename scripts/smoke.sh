#!/bin/sh
# End-to-end smoke test against a running Dielys server: local, dev or prod.
#
# Creates two disposable accounts, then drives the whole contract — account
# creation, login, list claim, mutation, idempotent retry, catch-up, the invite route up to
# its send, push-token registration, refresh rotation, a lost refresh answer
# and replay detection —
# asserting the response at each step. It ends by deleting both accounts, which erases the list
# too, so a run leaves nothing behind in the admin page's "who signed up".
#
# POSIX sh (A2). Needs curl and node.
#
#   export DIELYS_ADMIN_TOKEN='<the ADMIN_TOKEN secret of that environment>'
#   scripts/smoke.sh http://127.0.0.1:8787
#   scripts/smoke.sh https://dielys-dev.dielys.workers.dev
#
# Needs the admin token, in the environment. There is no public registration
# (ADR 0020), so the two accounts are made with `POST /admin/users`, the way
# `scripts/create-user.ts` makes one. The token is read from DIELYS_ADMIN_TOKEN
# and never taken as an argument — argv lands in shell history and in the
# process list. For a local `wrangler dev` it is the ADMIN_TOKEN line of
# `server/.dev.vars`.
#
# No longer once an hour: that was the registration limit, which went with the
# route. A run signs in a handful of times, against ten per fifteen minutes.

set -eu

BASE="${1:-${DIELYS_URL:-http://127.0.0.1:8787}}"
JSON='content-type: application/json'

if [ -z "${DIELYS_ADMIN_TOKEN:-}" ]; then
  printf 'smoke: DIELYS_ADMIN_TOKEN is not set.\n' >&2
  printf 'It is the ADMIN_TOKEN secret of the environment being tested (ADR 0020):\n' >&2
  printf "  export DIELYS_ADMIN_TOKEN='...'\n" >&2
  exit 2
fi
# Passed to curl through a header file descriptor, not argv, for the same reason.
admin_req() {
  printf 'authorization: Bearer %s\n' "$DIELYS_ADMIN_TOKEN" | curl -s -w '\n%{http_code}' -H @- "$@"
}

GREEN=''
RED=''
DIM=''
RESET=''
if [ -t 1 ]; then
  GREEN=$(printf '\033[32m')
  RED=$(printf '\033[31m')
  DIM=$(printf '\033[2m')
  RESET=$(printf '\033[0m')
fi

FAILED=0
STEP=0

# Prints the body only when the status disagrees, so a passing run stays
# readable and a failing one says enough to act on.
check() {
  STEP=$((STEP + 1))
  if [ "$3" = "$2" ]; then
    printf '%s ok %s%2d. %s\n' "$GREEN" "$RESET" "$STEP" "$1"
  else
    FAILED=$((FAILED + 1))
    printf '%sFAIL%s %2d. %s %s(expected %s, got %s)%s\n' \
      "$RED" "$RESET" "$STEP" "$1" "$DIM" "$2" "$3" "$RESET"
    printf '     %s%s%s\n' "$DIM" "$4" "$RESET"
  fi
}

# An assertion about the body rather than the status.
expect() {
  if [ "$2" != "$3" ]; then
    FAILED=$((FAILED + 1))
    printf '%sFAIL%s     %s: expected %s, got %s\n' "$RED" "$RESET" "$1" "$3" "$2"
  fi
}

req() {
  curl -s -w '\n%{http_code}' "$@"
}
body_of() { printf '%s' "$1" | sed '$d'; }
code_of() { printf '%s' "$1" | tail -n1; }
field() {
  printf '%s' "$1" | node -e '
    let raw = "";
    process.stdin.on("data", (c) => { raw += c; });
    process.stdin.on("end", () => {
      try { console.log(String(eval("(JSON.parse(raw))" + process.argv[1]))); }
      catch { console.log(""); }
    });
  ' "$2"
}
uuid() { node -pe 'crypto.randomUUID()'; }

SUFFIX=$(uuid)
EMAIL_A="smoke-a-$SUFFIX@dielys.test"
EMAIL_B="smoke-b-$SUFFIX@dielys.test"
# Disposable and never reused. Long enough to clear MIN_PASSWORD_LENGTH.
PASS=$(node -pe 'require("crypto").randomBytes(24).toString("base64url")')
LIST=$(uuid)
TASK=$(uuid)
KEY=$(uuid)

printf '%ssmoke: %s%s\n\n' "$DIM" "$BASE" "$RESET"

R=$(req "$BASE/health")
check "health" 200 "$(code_of "$R")" "$(body_of "$R")"

# L2 / ADR 0020: there is no public registration. An account with a password
# and no inbox is made with the admin token, and by nothing else.
R=$(req -X POST "$BASE/auth/register" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_A\",\"password\":\"$PASS\",\"deviceId\":\"smoke-a\"}")
check "public registration is gone" 404 "$(code_of "$R")" "$(body_of "$R")"

# No token on this one, on purpose: the route that does make accounts is guarded.
R=$(req -X POST "$BASE/admin/users" -H "$JSON" \
  -d "{\"email\":\"nope-$SUFFIX@dielys.test\",\"password\":\"$PASS\"}")
check "the admin route needs its token" 401 "$(code_of "$R")" "$(body_of "$R")"

R=$(admin_req -X POST "$BASE/admin/users" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_A\",\"password\":\"$PASS\"}")
check "create an account (owner)" 201 "$(code_of "$R")" "$(body_of "$R")"

R=$(admin_req -X POST "$BASE/admin/users" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_B\",\"password\":\"$PASS\"}")
check "create an account (partner)" 201 "$(code_of "$R")" "$(body_of "$R")"

R=$(admin_req -X POST "$BASE/admin/users" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_A\",\"password\":\"$PASS\"}")
check "creating a taken email says so" 409 "$(code_of "$R")" "$(body_of "$R")"
expect "taken email error code" "$(field "$(body_of "$R")" '.code')" "already-exists"

R=$(admin_req -X POST "$BASE/admin/users" -H "$JSON" \
  -d "{\"email\":\"short-$SUFFIX@dielys.test\",\"password\":\"short\"}")
check "a short password is refused" 400 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/auth/login" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_A\",\"password\":\"$PASS\",\"deviceId\":\"smoke-a\"}")
check "login (owner)" 200 "$(code_of "$R")" "$(body_of "$R")"
TOKEN_A=$(field "$(body_of "$R")" '.accessToken')
REFRESH_A=$(field "$(body_of "$R")" '.refreshToken')

R=$(req -X POST "$BASE/auth/login" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_B\",\"password\":\"$PASS\",\"deviceId\":\"smoke-b\"}")
check "login (partner)" 200 "$(code_of "$R")" "$(body_of "$R")"
TOKEN_B=$(field "$(body_of "$R")" '.accessToken')

R=$(req -X POST "$BASE/auth/login" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_A\",\"password\":\"definitely-the-wrong-one\",\"deviceId\":\"smoke-a\"}")
check "wrong password rejected" 401 "$(code_of "$R")" "$(body_of "$R")"

MUTATION="{\"type\":\"mutate\",\"protocolVersion\":2,\"listId\":\"$LIST\",\"entityType\":\"task\",\"entityId\":\"$TASK\",\"idempotencyKey\":\"$KEY\",\"deviceId\":\"smoke-a\",\"patch\":{\"title\":\"Melk\",\"position\":\"a0\"}}"

R=$(req -X POST "$BASE/lists/$LIST/mutate" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" -d "$MUTATION")
check "mutate before claiming is refused" 403 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/lists/$LIST" -H "Authorization: Bearer $TOKEN_A")
check "claim list as owner" 200 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/lists/$LIST" -H "Authorization: Bearer $TOKEN_B")
check "someone else cannot claim it" 403 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/lists/$LIST/mutate" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" -d "$MUTATION")
check "mutate" 200 "$(code_of "$R")" "$(body_of "$R")"
expect "first mutation seq" "$(field "$(body_of "$R")" '.change.seq')" "1"
expect "first mutation duplicate" "$(field "$(body_of "$R")" '.duplicate')" "false"

# F5.2 / H3.10 — the whole answer to "the response was lost after the server
# committed". Same key, same result, no second changelog row.
R=$(req -X POST "$BASE/lists/$LIST/mutate" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" -d "$MUTATION")
check "retry with the same idempotency key" 200 "$(code_of "$R")" "$(body_of "$R")"
expect "retry duplicate flag" "$(field "$(body_of "$R")" '.duplicate')" "true"
expect "retry seq unchanged" "$(field "$(body_of "$R")" '.change.seq')" "1"

R=$(req "$BASE/lists/$LIST/changes?since=0" -H "Authorization: Bearer $TOKEN_A")
check "catch-up from 0" 200 "$(code_of "$R")" "$(body_of "$R")"
expect "retry added no changelog row" "$(field "$(body_of "$R")" '.changes.length')" "1"

R=$(req "$BASE/lists/$LIST/changes?since=0" -H "Authorization: Bearer $TOKEN_B")
check "a stranger cannot read the list" 403 "$(code_of "$R")" "$(body_of "$R")"

# Invites are mailed, not returned, so this script never mints a real one: the
# token would only reach an @dielys.test inbox that does not exist, and every
# such send is a hard bounce against the Brevo sender. It proves the route up
# to the send instead. The Worker checks, in order, that email is configured
# (503), that the caller is on the list (403), that they own it (403), then the
# body (400) — so a body naming a different list reaching 400 means the first
# three all passed. Accepting, and seeing the list afterwards, is the server
# suite's job (auth-flow.test.ts), which reads the token from a stubbed send.
INVITE_BODY="{\"listId\":\"$LIST\",\"email\":\"$EMAIL_B\",\"listTitle\":\"Smoke\"}"

R=$(req -X POST "$BASE/lists/$LIST/invite" -H "Authorization: Bearer $TOKEN_B" -H "$JSON" \
  -d "$INVITE_BODY")
check "a stranger cannot invite to the list" 403 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/lists/$LIST/invite" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" \
  -d "{\"listId\":\"$(uuid)\",\"email\":\"$EMAIL_B\",\"listTitle\":\"Smoke\"}")
check "the owner reaches the invite send (a mismatched body stops it)" 400 \
  "$(code_of "$R")" "$(body_of "$R")"
expect "and says why" "$(field "$(body_of "$R")" '.code')" "malformed"

# L3: signed with the same key, so only the distinct claim shape stops this.
R=$(req -X POST "$BASE/invites/accept" -H "Authorization: Bearer $TOKEN_B" -H "$JSON" \
  -d "{\"inviteToken\":\"$TOKEN_B\"}")
check "an access token cannot be redeemed as an invite" 401 "$(code_of "$R")" "$(body_of "$R")"

# M2. The token is filed under the device id in the caller's own access token,
# so there is nothing in the body that could aim it at somebody else's phone.
# 204 and no body: the server either filed it or said why it would not.
R=$(req -X POST "$BASE/devices/token" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" \
  -d "{\"fcmToken\":\"smoke-fcm-$SUFFIX\"}")
check "register a push token" 204 "$(code_of "$R")" "$(body_of "$R")"

# FCM re-issues tokens. The second replaces the first rather than adding a row,
# or a phone keeps being woken through a registration it has already dropped.
R=$(req -X POST "$BASE/devices/token" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" \
  -d "{\"fcmToken\":\"smoke-fcm-rotated-$SUFFIX\"}")
check "a rotated push token replaces the first" 204 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/devices/token" -H "Authorization: Bearer $TOKEN_A" -H "$JSON" \
  -d '{"fcmToken":""}')
check "an empty push token is refused" 400 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/devices/token" -H "$JSON" \
  -d "{\"fcmToken\":\"smoke-fcm-$SUFFIX\"}")
check "registering a push token needs a session" 401 "$(code_of "$R")" "$(body_of "$R")"

R=$(req -X POST "$BASE/auth/refresh" -H "$JSON" \
  -d "{\"refreshToken\":\"$REFRESH_A\",\"deviceId\":\"smoke-a\"}")
check "refresh rotates" 200 "$(code_of "$R")" "$(body_of "$R")"

# ADR 0013: the same device asking again before it has used what it was given
# is a phone whose answer was lost, not a thief. It is answered again, and the
# token it never received is retired.
R=$(req -X POST "$BASE/auth/refresh" -H "$JSON" \
  -d "{\"refreshToken\":\"$REFRESH_A\",\"deviceId\":\"smoke-a\"}")
check "a lost refresh answer is answered again" 200 "$(code_of "$R")" "$(body_of "$R")"
REISSUED=$(field "$(body_of "$R")" '.refreshToken')

R=$(req -X POST "$BASE/auth/refresh" -H "$JSON" \
  -d "{\"refreshToken\":\"$REISSUED\",\"deviceId\":\"smoke-a\"}")
check "the re-issued token rotates" 200 "$(code_of "$R")" "$(body_of "$R")"
CURRENT=$(field "$(body_of "$R")" '.refreshToken')

# L1: once what it was exchanged for has been used, a spent token coming back
# means it is loose. Every session for that user goes, including the one the
# legitimate client is holding.
R=$(req -X POST "$BASE/auth/refresh" -H "$JSON" \
  -d "{\"refreshToken\":\"$REFRESH_A\",\"deviceId\":\"smoke-a\"}")
check "replayed refresh token is refused" 401 "$(code_of "$R")" "$(body_of "$R")"
expect "replay error code" "$(field "$(body_of "$R")" '.code')" "token-reused"

R=$(req -X POST "$BASE/auth/refresh" -H "$JSON" \
  -d "{\"refreshToken\":\"$CURRENT\",\"deviceId\":\"smoke-a\"}")
check "the replay revoked every session for that user" 401 "$(code_of "$R")" "$(body_of "$R")"

# ADR 0007, and the clean-up. The access tokens outlive the replay above: that
# revoked refresh tokens, and an access token is only checked for its signature
# and expiry. The owner is the list's only member, so the list is erased with
# the owner's account.
R=$(req -X DELETE "$BASE/account" -H "Authorization: Bearer $TOKEN_A")
check "delete the owner's account" 204 "$(code_of "$R")" "$(body_of "$R")"
R=$(req -X DELETE "$BASE/account" -H "Authorization: Bearer $TOKEN_B")
check "delete the partner's account" 204 "$(code_of "$R")" "$(body_of "$R")"
R=$(req -X POST "$BASE/auth/login" -H "$JSON" \
  -d "{\"email\":\"$EMAIL_B\",\"password\":\"$PASS\",\"deviceId\":\"smoke-b\"}")
check "a deleted account cannot sign in" 401 "$(code_of "$R")" "$(body_of "$R")"

if [ "$FAILED" -gt 0 ]; then
  printf '%s%s check(s) failed%s\n' "$RED" "$FAILED" "$RESET"
  exit 1
fi
printf '%sall %s checks passed%s\n' "$GREEN" "$STEP" "$RESET"
