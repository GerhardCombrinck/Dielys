/**
 * The wake push (CODE_STANDARD.md M1). Declared here like everything else that
 * crosses the boundary (F1), because the server writes it and the Android and
 * iPhone clients read it.
 *
 * Push exists here for exactly one reason: wake a backgrounded app so its
 * outbox drain and catch-up pull can run. It is not a notification system and
 * it is not a transport for data. Nothing in this file may ever grow a field
 * that carries a task title, a list name, or a note body — Google's and
 * Apple's servers are as much "outside this system" as a log aggregator is
 * (D4).
 *
 * Android is woken through FCM (ADR 0003) and an iPhone through APNs
 * (ADR 0023). The three keys of the hint are the same on both.
 */

/** The only `type` a wake push carries. There is no second kind of push. */
export const PUSH_TYPE_SYNC = "sync";

/**
 * The entire payload, and the complete list of keys it may ever have.
 *
 * Sent as an FCM **data** message — never a `notification` payload, which
 * would put text on a lock screen that this system is not allowed to send.
 * Any user-visible notification is composed client-side from Room after the
 * sync the push triggered, never from the push itself.
 *
 * `seq` is a decimal string rather than a number because FCM's `data` field is
 * `map<string, string>` at the API level — there is no way to put a JSON
 * number in it. The client parses it back. That is a transport constraint on
 * the encoding of one field, not a relaxation of M1: the payload still carries
 * these three keys and nothing else.
 */
export interface SyncPushPayload {
  type: typeof PUSH_TYPE_SYNC;
  listId: string;
  /** The `seq` this change was assigned. Decimal, see above. */
  seq: string;
}

/**
 * An FCM registration token. Roughly 160 characters today, but Google has
 * changed the shape before, so the bound is generous — and still a bound (F3).
 */
export const MAX_FCM_TOKEN_LENGTH = 4096;

/**
 * The same hint as APNs carries it to an iPhone (ADR 0023): the three keys,
 * beside the `aps` dictionary Apple requires of every push. `content-available`
 * is what makes it a background push — one that wakes the app and shows
 * nothing. There is no `alert`, `badge` or `sound` in `aps` and there must
 * never be one: that would be this server putting something on a lock screen.
 *
 * `seq` stays a decimal string, though APNs could carry a number, so that the
 * hint is one shape on both platforms.
 */
export interface ApnsWakePayload extends SyncPushPayload {
  aps: { "content-available": 1 };
}

/**
 * An APNs device token, as lowercase hex. 64 characters today (32 bytes), but
 * Apple says the length may change and to allow up to 100 bytes, so the bound
 * is that — and still a bound (F3).
 */
export const MAX_APNS_TOKEN_LENGTH = 200;

/**
 * Which of Apple's two push services issued a device token. A build run from
 * Xcode gets a `sandbox` token; a TestFlight or App Store build gets a
 * `production` one. A token only works on the service that issued it, so the
 * device says which when it registers.
 */
export type ApnsEnvironment = "production" | "sandbox";

export const APNS_ENVIRONMENTS: readonly ApnsEnvironment[] = ["production", "sandbox"];

/** What an Android device sends. */
export interface RegisterFcmDeviceRequest {
  fcmToken: string;
}

/** What an iPhone sends (ADR 0023). */
export interface RegisterApnsDeviceRequest {
  apnsToken: string;
  apnsEnvironment: ApnsEnvironment;
}

/**
 * `POST /devices/token`. The device the token belongs to is taken from the
 * access token's `deviceId` claim, not from the body: a client must not be
 * able to register a push token against somebody else's device.
 *
 * Exactly one of the two shapes. A body with both `fcmToken` and `apnsToken`
 * is `malformed`: a device is one or the other. A device that registers again
 * replaces what it registered before, whichever service that was.
 */
export type RegisterDeviceRequest = RegisterFcmDeviceRequest | RegisterApnsDeviceRequest;
