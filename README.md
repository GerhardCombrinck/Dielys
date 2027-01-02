## Dielys

A Wunderlist-style shared to-do / shopping list for a household of two. Local-first,
offline-tolerant, syncs over Cloudflare Durable Objects.

### Live

- **Android:** [Die Lys on Google Play](https://play.google.com/store/apps/details?id=za.co.dielys),
  in production since 2026-09-25
- **Web:** [app.dielys.com](https://app.dielys.com), and the home page at
  [dielys.com](https://dielys.com)
- **iPhone:** 1.0.0 was sent to Apple for review on 2027-01-02, and goes onto the App Store by
  itself once approved

<p>
  <img src="docs/screenshots/01-lists.png" alt="All lists, each with its own colour" width="200">
  <img src="docs/screenshots/02-groceries.png" alt="A shopping list with starred items on top and done items below" width="200">
  <img src="docs/screenshots/03-camping.png" alt="A packing list, mostly done" width="200">
  <img src="docs/screenshots/04-braai-dark.png" alt="A braai list in dark mode" width="200">
</p>

### Requirements

- Node.js 22+, npm
- JDK 21, Android Studio (or command-line Gradle) for the Android client
- A Cloudflare account (free plan) for deploying the server
- `wrangler` CLI (installed via `npm ci` in `server/`)
- Docker for the iPhone app's tests, and a [Run Cloud](https://run.cloud) account to see the app
  itself. No Mac is needed ([ios/AGENTS.md](ios/AGENTS.md))

A freshly-installed `gcloud` won't resolve in a shell (or an AI assistant's tool session) that
was already open before the install — the installer updates PATH for new processes only. Open
a new terminal, or call it by full path:
`"$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"` on Windows.

### Getting Started

```bash
git clone https://github.com/GerhardCombrinck/Dielys.git
cd Dielys
```

**Server:**

```bash
cd server
npm ci
cp .dev.vars.example .dev.vars   # fill in JWT_SIGNING_KEY and ADMIN_TOKEN at least
npm run dev                      # wrangler dev, local Durable Object storage
```

`.dev.vars` is gitignored and local-only. Generate real values into it — the Worker refuses to
serve anything but `/health` when `JWT_SIGNING_KEY` is missing or shorter than 32 characters,
because an unset binding would otherwise sign tokens with the literal string `"undefined"`:

```bash
node -e 'const r=()=>require("crypto").randomBytes(32).toString("base64url");require("fs").writeFileSync("server/.dev.vars",`JWT_SIGNING_KEY=${r()}
ADMIN_TOKEN=${r()}
FCM_SERVICE_ACCOUNT_JSON={}
`)'
```

For a deployed environment the same secrets are set with `wrangler secret put
JWT_SIGNING_KEY --env dev` and `wrangler secret put ADMIN_TOKEN --env dev`; both are long
random values and neither ever goes in `wrangler.jsonc`
([I1](docs/CODE_STANDARD.md#standard-i1)).

`BREVO_API_KEY` and `EMAIL_FROM` are what let the server send mail: sign-in links and codes,
invitations and account notices. Without them those routes answer 503, and the way to get an
account is the admin route in "Local development" below, signed in to with its password.

`FCM_SERVICE_ACCOUNT_JSON` is optional too: `wrangler secret put
FCM_SERVICE_ACCOUNT_JSON --env dev`, pasting the whole service-account JSON on one line.
Without it the Worker runs normally and simply never sends a wake push — a phone then hears
about a change over its WebSocket, or on the half-hourly sync
([H3.12](docs/CODE_STANDARD.md#standard-h3)). The Android half needs
`android/app/google-services.json` from the same Firebase project; it is gitignored, and a
build without it still works the same way.

`APNS_KEY_JSON` is the same thing for iPhones ([ADR 0023](docs/adr/0023-apple-wake-push.md)),
and optional in the same way: without it no iPhone is woken and everything else works. It is
one line of JSON with four fields:

```json
{ "team_id": "…", "key_id": "…", "private_key": "-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----\n", "topic": "za.co.dielys" }
```

`team_id` is the Apple developer team, `key_id` and `private_key` come from a key made under
Certificates, Identifiers & Profiles → Keys with "Apple Push Notifications service" ticked
(the `.p8` file, which Apple lets you download once), and `topic` is the app's bundle
identifier. One key serves dev and prod: which of Apple's two services a push goes to is decided
per device, not per deployment. Apple asks two things when the key is made: choose **Sandbox &
Production** and **Team Scoped (All Topics)**. Then, without the key ever being typed or pasted:

```bash
node scripts/apns-key.mjs /path/to/AuthKey_KEYID.p8 dev prod
```

It signs in to both of Apple's services with the key first, and stores nothing if either
refuses it. Keep the `.p8` somewhere safe or delete it and empty the recycle bin, as for the
FCM key below. Both deployments have had a key since 2027-01-02. When a push does not arrive,
`apns.send.rejected` in `wrangler tail` names Apple's reason; no line means Apple took it.

#### Rotating the FCM key

The service-account JSON contains a private key. It has to touch the disk to get from the
Google console into a Worker secret, so the point of this order is that it touches it for as
short a time as possible, and that nothing breaks in between.

1. Google Cloud console → IAM & Admin → Service Accounts, project `dielys`, the
   `firebase-adminsdk-*@dielys.iam.gserviceaccount.com` account → Keys. Note the key ids and
   dates that are already there; that list is the answer to "was the old one ever revoked".
   (`gcloud iam service-accounts keys list --iam-account=firebase-adminsdk-*@dielys.iam.gserviceaccount.com --project=dielys`
   does the same from a shell, if `gcloud` is installed and authenticated.)
2. Add key → Create new key → JSON. It downloads. (`gcloud iam service-accounts keys create
   KEY_FILE.json --iam-account=... --project=dielys` is the shell equivalent — give it a real
   file path, not `/dev/stdout`; see the warning below.)
3. Put it in the Worker without it passing through shell history or the process list, and
   flattened to the one line the secret wants:

   ```bash
   node -p 'JSON.stringify(require(process.argv[1]))' /path/to/downloaded-key.json | npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON --env dev
   ```

4. Delete the downloaded file. Then empty the recycle bin — a key in there is still a key.
5. Verify the new one actually authenticates, with `wrangler tail --env dev` in one window:

   ```bash
   export DIELYS_ADMIN_TOKEN='<the ADMIN_TOKEN secret for dev>'
   scripts/push-probe.sh https://dielys-dev.dielys.workers.dev
   ```

   `fcm.send.rejected` with status 400 is the pass.
6. Only then delete the old key in the console
   (or `gcloud iam service-accounts keys delete KEY_ID --iam-account=... --project=dielys`).
   Doing it before step 5 leaves no way back if the new key was pasted wrong. Some listed keys
   are `SYSTEM_MANAGED` rather than ones this project created — Google keeps their private key
   material internally and `keys delete` 404s on them; that is correct, not a bug, and they are
   not the key in the Worker secret.

Deleting a key is immediate and irreversible: anything still holding it stops working with no
warning, and it cannot be undeleted. That is the point, but it means step 6 is the last step,
not the first.

**Do not try to skip step 3's file by piping `gcloud ... keys create /dev/stdout` straight
into `wrangler secret put`.** On Windows under Git Bash, MSYS rewrites `/dev/stdout` in the
argument list to `/proc/self/fd/1` before `gcloud` sees it, and gcloud's native Windows Python
runtime treats that leading `/` as relative to the current drive rather than a symlink to its
own stdout — so the key gets silently written to a real file at `C:\proc\self\fd\1` instead of
flowing through the pipe. That is a worse outcome than step 3's documented file, not a better
one: it leaves a private key sitting at a drive root with a name nobody would think to check.
Use a real, chosen file path and delete it afterward, exactly as steps 2–4 say.

### Local development

`wrangler dev` runs the real `workerd` runtime with real Durable Object storage on your
machine — not a mock, and not a simulator. Behaviour matches production except for platform
limits, which are only enforced on Cloudflare's network.

```bash
cd server && npm run dev
```

Serves on `http://127.0.0.1:8787`. State persists in `.wrangler/` between runs; delete that
directory for a clean slate. A full walk through the API against it:

```bash
ADMIN=$(grep '^ADMIN_TOKEN=' server/.dev.vars | cut -d= -f2); B=http://127.0.0.1:8787
```

```bash
curl -s -X POST $B/admin/users -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"email":"you@dielys.test","password":"a-generated-password-1234"}'
```

```bash
TOKEN=$(curl -s -X POST $B/auth/login -H 'content-type: application/json' -d '{"email":"you@dielys.test","password":"a-generated-password-1234","deviceId":"phone-a"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).accessToken')
```

```bash
LIST=$(node -pe 'crypto.randomUUID()'); curl -s -X POST "$B/lists/$LIST" -H "Authorization: Bearer $TOKEN"
```

```bash
curl -s -X POST "$B/lists/$LIST/mutate" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{\"type\":\"mutate\",\"protocolVersion\":2,\"listId\":\"$LIST\",\"entityType\":\"task\",\"entityId\":\"$(node -pe 'crypto.randomUUID()')\",\"idempotencyKey\":\"$(node -pe 'crypto.randomUUID()')\",\"deviceId\":\"phone-a\",\"patch\":{\"title\":\"Melk\",\"position\":\"a0\"}}"
```

```bash
curl -s "$B/lists/$LIST/changes?since=0" -H "Authorization: Bearer $TOKEN"
```

Re-sending a mutation with the same `idempotencyKey` returns the original change with
`"duplicate": true` and does not add a second changelog row — that is [F5.2](docs/SYNC.md)
working, and is worth seeing once by hand.

Endpoints are listed in [protocol/PROTOCOL.md](protocol/PROTOCOL.md).

### Creating an account

A person makes their own, from either app's sign-in screen: they type an email address and
get a link and a six-digit code by mail ([ADR 0005](docs/adr/0005-passwordless-email-magic-link.md),
[ADR 0008](docs/adr/0008-sign-in-code.md)). Using either one signs them in, and creates the
account if the address has none. That is what makes it possible to share a list with someone
who does not have an account yet.

The web app also lets someone choose a password, as a second way in
([ADR 0019](docs/adr/0019-optional-password.md)). It is set with the same emailed code, or
later in Settings, so a password is never attached to an address nobody has proved. The
Android app signs in by link or code only.

There is no public registration route ([ADR 0020](docs/adr/0020-registration-closed.md)). An
account with a password and no inbox — the first one on a deployment that cannot send mail
yet, or a throwaway for a script — is made from the command line with the admin token:

```bash
DIELYS_URL=https://dielys-dev.dielys.workers.dev DIELYS_ADMIN_TOKEN=... node --experimental-strip-types scripts/create-user.ts you@example.com
```

It prompts for confirmation and then for the password. Use a generated one — see
`scripts/AGENTS.md` for why that matters here.

### Sharing a list

The owner of a list shares it from the list's menu by typing the other person's email address.
The server mints a seven-day invite for that address ([L3](docs/CODE_STANDARD.md#standard-l3))
and mails the link itself; it is never shown or handed to a share sheet. Only an account with
that same address can accept it, so a forwarded invite lets nobody else in. On a phone with
the app the link opens the app, which offers to join. Anywhere else it opens the web app, which
joins the list once the invited address is signed in.

**Protocol** (shared types, no server needed to build it):

```bash
cd protocol
npm ci
npm run build
```

**Android:**

Open `android/` in Android Studio, or:

```bash
cd android
./gradlew assembleDebug
```

**Web:**

```bash
cd web
npm ci
npm run dev   # Vite, http://localhost:5173, pointed at the server above
```

See `web/README.md` and `web/AGENTS.md` for more.

**iPhone** (no Mac needed):

```bash
scripts/swift.sh test         # the logic, in Docker
scripts/ios-cloud.sh build    # the app itself, on Run Cloud's Macs
```

See [ios/AGENTS.md](ios/AGENTS.md) for more.

### Project Layout

| Path        | What                                                      |
|-------------|------------------------------------------------------------|
| `server/`   | Cloudflare Workers + Durable Objects backend (TypeScript)  |
| `protocol/` | The wire contract — types and fixtures shared by both sides |
| `android/`  | Kotlin + Compose + Room Android client                     |
| `web/`      | React + Vite + TypeScript web client, local-first           |
| `ios/`      | Swift + SwiftUI iPhone app, and its logic as a Swift package |
| `design/`   | The colours and words every client is generated from       |
| `docs/`     | Coding standard, ADRs, sync and voice design, the plan, Play and App Store notes |
| `scripts/`  | Verify, smoke and probe scripts, and account creation        |

### Running Tests

Everything CI runs, locally, in about 40 seconds — run this before pushing:

```bash
scripts/verify.sh
```

`FAST=1 scripts/verify.sh` skips the Android leg. One component at a time, if you prefer:

```bash
cd server && npm test        # Vitest in workerd
cd protocol && npm test      # Vitest, Node
cd web && npm test           # Vitest, Node
cd android && ./gradlew testDebugUnitTest ktlintCheck detekt
scripts/swift.sh test        # the iPhone app's logic, in Docker
```

The Android leg needs a JDK 21 and an Android SDK; `scripts/verify.sh` finds them via
`JAVA_HOME`/`ANDROID_HOME` or `~/.dielys-toolchain/`, and skips that leg with a warning if
neither is present. See `scripts/AGENTS.md`.

### Where to Try a Change

| What changed | Try it | Talks to |
|---|---|---|
| Server | `npm run dev` in `server/`, then `scripts/smoke.sh` against dev after the merge | itself |
| Web | `npm run dev` in `web/`, beside the local server | the local server |
| Android | `./gradlew installDebug` on a USB phone | dev |
| iPhone | Run Cloud, in a browser: [where to test what](ios/AGENTS.md#where-to-test-what) | dev, or made-up lists |
| A push to Android | `scripts/push-probe.sh`, and a real phone | the server named |
| A push to an iPhone | A real iPhone only. No simulator hands one to the app | `dielys.com` |

### Deploying

Push to `main` auto-deploys `server/` to the `dev` Cloudflare environment
(`dielys-dev`). Web and Android ship on separate tags, so one doesn't force the
other out: tagging `web-v*` deploys `prod` (`dielys-prod`, gated on a required
reviewer), and tagging `android-v*` builds a signed Android release APK
attached to the GitHub Release.

The iPhone app is released by hand: `gh workflow run testflight-ios.yml --ref main` builds `main`,
signs it and uploads it to Apple, and App Store Connect does the rest. The steps are in
[docs/appstore/README.md](docs/appstore/README.md#releasing-the-next-version).

One Worker answers on two hosts in `prod` ([ADR 0018](docs/adr/0018-public-site-and-app-host.md)):
`dielys.com` is the public site, the address every emailed link uses and the one the Android
app talks to; `app.dielys.com` is the web app. `dev` has one host and no public site.

After a deploy, `scripts/smoke.sh` checks the whole contract against it. It needs that
environment's admin token in `DIELYS_ADMIN_TOKEN` — see `scripts/AGENTS.md`.

### Rolling Back

Server: `wrangler rollback` from `server/`, or redeploy the previous `web-v*` tag through the
`deploy-server.yml` workflow. Migrations are lazy per Durable Object and forward-only — rolling
back code does not roll back schema (see [G1](docs/CODE_STANDARD.md#standard-g1)).

Android and iPhone: there is no live rollback for an installed app; a fixed release must be
shipped as a new version. On the iPhone that goes through Apple's review again.

### Authors

- Gerhard Combrinck ([gerhard@invisionsoft.co.za](mailto:gerhard@invisionsoft.co.za))
