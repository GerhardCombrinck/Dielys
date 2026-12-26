# 0023 — An iPhone is woken through Apple's push service, with the same hint

**Status:** Accepted
**Date:** 2026-12-26
**Builds on:** [ADR 0003](0003-fcm-wake-push.md) (the wake push and where its fan-out lives),
[ADR 0012](0012-list-notifications.md) (notifications composed on the phone) and
[ADR 0022](0022-native-iphone-app.md) (the iPhone app). Touches
[M1](../CODE_STANDARD.md#standard-m1), which is **(SYNC)**: the payload gains Apple's envelope
and nothing else.

## Context

The server can wake an Android phone and nothing else. `devices` holds FCM tokens,
`UsersRoom.listChanged` sends through `FcmSender`, and M1 is written in FCM's words. An iPhone
app with no push would hear about a change only while it is open, and could never show "anna
added Milk", which is the thing people on a shared list ask for.

The owner's decision is that the first version of the iPhone app has push.

Apple's push service (APNs) is not FCM with another name. Three things differ in ways that
matter here:

- **Every push has an `aps` dictionary.** There is no "data only" message as FCM has one. The
  nearest thing is a *background* push: `aps` holds `content-available: 1` and no alert, the
  app is woken for a short time, and nothing is shown.
- **A background push is a request, not a delivery.** Apple may hold it back, sends few of them
  an hour to one app, and does not deliver it at all to an app the person has swiped away
  until they open it again. A push with an alert in it is delivered far more reliably.
- **There are two services.** A build run from Xcode registers with the sandbox service and a
  TestFlight or App Store build with the production one. A token works only on its own.

## Decision

### The hint is the same three keys, beside Apple's envelope

```json
{
  "aps": { "content-available": 1 },
  "type": "sync",
  "listId": "01936b2a-4c3d-7e8f-9a0b-1c2d3e4f5a6b",
  "seq": "7"
}
```

M1 says the payload "is limited to" `type`, `listId` and `seq`. `aps` is a fourth key at the top
level, so this is recorded here and not done quietly, as ADR 0003 did for `seq` becoming a
string. What M1 protects is unchanged: no task title, no list name, no text of any kind leaves
the server, and nothing the server sends is shown to anyone. `aps` holds the one flag that makes
the push a background one. It has no `alert`, no `badge` and no `sound`, and a test on the bytes
handed to `fetch` holds it to that, the same way the FCM test holds its message to `data`.

`seq` stays a decimal string, although APNs could carry a number, so that the hint is one shape
on both services and one type in `protocol/`. `fixtures/push/sync-wake-apns.json` pins it.

It is sent with `apns-push-type: background` and `apns-priority: 5`, which Apple requires of a
background push, an expiry an hour on (the same reasoning as FCM's TTL), and one
`apns-collapse-id` for the whole app, for the reason ADR 0003 gives for one collapse key.

`planWake` still decides who is woken and still marks a subscriber's device `high`
(ADR 0012). APNs has no use for that today: a background push cannot be sent above priority 5.
It is kept on the target because the alternative below would use it.

### A notification is still composed on the phone

Nothing changes in ADR 0012. The push wakes the app, the app syncs, and the app posts a local
notification from its own replica if the change is one this account asked to hear about. The
server never sends text.

### One table, one route, a second kind of token

`POST /devices/token` takes one of two bodies: `{ fcmToken }` as before, or
`{ apnsToken, apnsEnvironment }`. A body with both is `malformed`. This is additive (F2): an
Android build that knows nothing of it sends what it always has.

`devices` gains `service` (`fcm` or `apns`, defaulting to `fcm` for every row already there)
and `apns_environment` (users migration 0017). The token stays in the column named `fcm_token`,
whichever service issued it. Renaming a column takes two releases
([G1](../CODE_STANDARD.md#standard-g1)) and would buy a name; the storage code calls it `token`
and a comment in the migration says why the column does not. One row per device is kept on
purpose: sign-out, account deletion and "this phone now belongs to someone else" all work on
`device_id` and `user_id` and needed no change.

The token is lowercase hex, at most 200 characters. Apple says the length of a device token may
change and to allow 100 bytes.

### Token-based sign-in to APNs, and the token is kept

The server signs in to APNs with a provider token: a JWT signed with ES256 by a key from the
Apple developer account, naming the key and the team. It is built with WebCrypto and sent with
`fetch`, with no library (N1), as `push/fcm.ts` does for Google.

Apple wants that token reused: it refuses one more than an hour old, and it also refuses a
sender that presents a *new* one more often than every twenty minutes. `UsersRoom` sleeps
between writes and loses what it held in memory, so a token kept only in memory would be minted
again on nearly every write. The minted token is therefore kept in `UsersRoom`'s storage
(`apns_provider_token`, one row) and used for fifty minutes. It is a credential, but a
short-lived one that only lets its holder send pushes to this app, and it sits beside password
hashes that matter more.

The credential is one secret, `APNS_KEY_JSON`, shaped like `FCM_SERVICE_ACCOUNT_JSON`:

```json
{ "team_id": "…", "key_id": "…", "private_key": "-----BEGIN PRIVATE KEY-----…", "topic": "za.co.dielys" }
```

`topic` is the app's bundle identifier. Like the FCM credential it is **not** fail-closed:
absent or unparseable, no iPhone is woken and every write commits and acks as before.

### Which devices are forgotten

A device row is deleted when APNs answers `410`, or `400` with the reason `BadDeviceToken` or
`DeviceTokenNotForTopic`. ADR 0003 deletes on FCM's `404` only, because FCM's `400` can be this
server's own mistake. APNs names its reasons, and these two say the token itself is no good.
A token filed under the wrong environment is refused as `BadDeviceToken` too; the app registers
again every time it starts, so the row comes back right.

## Consequences

- **Nothing here has been sent to Apple.** The key does not exist until the developer account
  is active. The request this code composes is tested against a stubbed `fetch`, and the
  signature against the public half of a generated key. Whether a Worker's `fetch` reaches APNs
  as Apple expects is not proven until the first real push.
- **A notification on an iPhone can be late or missing** where the same one on Android would
  arrive: Low Power Mode, an app that was swiped away, or Apple simply holding the push. The
  list is still right the next time the app is opened. How often this happens in a household
  is not known and can only be found out on real phones.
- **Three secrets become four** on a deployment that wakes iPhones. Dev and prod each need
  their own `APNS_KEY_JSON`; the same Apple key can serve both, since the environment is per
  device, not per deployment.
- **`M1` and `M2` now cover two services.** Their text is updated to say so.

## Alternatives considered

- **An alert push that the app rewrites.** The server sends a visible push with fixed,
  translated words and no content ("Something changed on a shared list"), marked
  `mutable-content`. A small extension shipped with the app is woken by it, syncs, and replaces
  the words with the real line before it is shown. Apple delivers this reliably, including to an
  app that was swiped away, and it is how messaging apps keep content off Apple's servers.
  It is not chosen for the first version because it is a second program to build and test on a
  real phone (the extension shares the database and the session with the app), because a
  placeholder that could not be rewritten in time would be shown as it is, and because it means
  the server sending something that is displayed, which M1 forbids as written. The owner
  confirmed the background push on 2026-12-26, after it was built: this alternative is not
  planned, and the app does not wait on a reliability test before it ships. How reliable a
  background push is on real phones is still not measured. Taking this up later needs its own
  ADR.
- **Firebase Cloud Messaging for the iPhone too.** One sender on the server. It needs Google's
  SDK inside the iPhone app (N1), still needs the same Apple key uploaded to Google, and does
  nothing about how Apple treats a background push.
- **A second table for APNs tokens.** No change to the working Android path, but every place
  that removes a device (sign-out, deletion, a handed-on phone) would have to remember both.
- **A provider token kept only in memory.** Simpler, and wrong for a Durable Object that is
  evicted between writes: Apple would see a new token far more often than it allows.
- **No push in the first version.** The iPhone app would be correct and silent. Decided against
  by the owner.
