/**
 * Fixed-window rate limits for the auth routes (L2, ADR 0004).
 *
 * Policy only — the limits, and how a caller is turned into a bucket key. The
 * counting is in `UsersRoom`, which owns the table; nothing here touches
 * storage (D1).
 *
 * ADR 0004 brought these in with public registration. The registration route
 * is gone again (ADR 0020) and its two limits with it; the rest stand, because
 * signing in is as public as it ever was.
 */
import { encodeBase64Url } from "../lib/base64url.js";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface RateLimit {
  /** Prefix of the bucket key, and the thing being limited. */
  readonly action: string;
  readonly limit: number;
  readonly windowMs: number;
}

/**
 * No limit below may have a longer window than this: `UsersRoom` prunes
 * counters older than it. `ratelimit.test.ts` holds every limit to that.
 */
export const LONGEST_WINDOW_MS = DAY_MS;

/**
 * Far above a person retyping a password, far below anything worth calling an
 * online guessing attack.
 */
export const LOGIN_PER_CLIENT: RateLimit = {
  action: "login",
  limit: 10,
  windowMs: 15 * MINUTE_MS,
};

/**
 * Wrong passwords for one account address, from anywhere (ADR 0019). This is
 * the guessing defence now that a password can be one a person made up:
 * LOGIN_PER_CLIENT only bounds one source, and a guesser has many. Ten an hour
 * is 240 a day against a ten-character minimum.
 *
 * Counts wrong passwords only, for addresses with no account as well, and is
 * checked before the password is — so past it the right password is refused
 * too, and the answer never says which guess was right or whether there is an
 * account at all. Like MAGIC_CODE_WRONG_PER_EMAIL, this lets a stranger switch
 * off one way of signing in to an address for a while; the emailed link and
 * code are untouched by it.
 */
export const LOGIN_WRONG_PER_EMAIL: RateLimit = {
  action: "login-wrong-email",
  limit: 10,
  windowMs: HOUR_MS,
};

/**
 * Setting a password from a session (ADR 0019). Each one is a PBKDF2 run and
 * may be an email; nobody changes their password six times in an hour.
 */
export const PASSWORD_SET_PER_USER: RateLimit = {
  action: "password-set",
  limit: 5,
  windowMs: HOUR_MS,
};

/**
 * Not a guessing defence — a refresh token is 256 random bits, and rotation
 * plus reuse-detection already cover a stolen one. This is a volumetric
 * backstop: `UsersRoom` is a singleton DO that single-threads every auth
 * route, so an unauthenticated flood of garbage refresh tokens (one hash and
 * one indexed lookup each, otherwise ungated) can queue up on that one object
 * and degrade login and every other route behind it. Generous,
 * because a real client refreshes far more often than it logs in.
 */
export const REFRESH_PER_CLIENT: RateLimit = {
  action: "refresh",
  limit: 60,
  windowMs: 15 * MINUTE_MS,
};

/**
 * A person asking for a link a handful of times while they find their inbox
 * (ADR 0005). Below this, and above it a client is minting links, not
 * reading them.
 */
export const MAGIC_REQUEST_PER_CLIENT: RateLimit = {
  action: "magic-request",
  limit: 5,
  windowMs: HOUR_MS,
};

/**
 * The second half of the same control, keyed by the target address rather
 * than the caller: without this, spreading requests for one victim's inbox
 * across many source IPs would still get past MAGIC_REQUEST_PER_CLIENT.
 * Lower than the per-client limit on purpose — mailbombing one address is the
 * thing this exists to stop.
 */
export const MAGIC_REQUEST_PER_EMAIL: RateLimit = {
  action: "magic-request-email",
  limit: 3,
  windowMs: 15 * MINUTE_MS,
};

/**
 * Not a guessing defence — a magic-link token is 256 random bits, and codes
 * have MAGIC_CODE_WRONG_PER_EMAIL — but cheap insurance against a client
 * hammering the endpoint, on the same shape as LOGIN_PER_CLIENT.
 */
export const MAGIC_VERIFY_PER_CLIENT: RateLimit = {
  action: "magic-verify",
  limit: 20,
  windowMs: 15 * MINUTE_MS,
};

/**
 * Wrong sign-in codes for one address, across every link it has been sent
 * (ADR 0008). This is the guessing defence: a code is six digits, and burning
 * a link after five wrong tries only bounds guesses per link, while a new link
 * can be asked for three times every 15 minutes. Ten a day puts a year of
 * trying at under half a percent. Counts wrong codes only, so a person who
 * typed theirs right is never nearer the limit for it.
 */
export const MAGIC_CODE_WRONG_PER_EMAIL: RateLimit = {
  action: "magic-code-wrong-email",
  limit: 10,
  windowMs: DAY_MS,
};

/**
 * A poll every 10 seconds for the ~3 minutes the client keeps asking is 18
 * requests; this leaves room for a slow network's retries without opening the
 * door to a client parked here spamming Brevo's event API for free.
 */
export const MAGIC_STATUS_PER_CLIENT: RateLimit = {
  action: "magic-status",
  limit: 40,
  windowMs: 15 * MINUTE_MS,
};

/**
 * An owner sharing a list around, not a client minting mail. Keyed by
 * `listId` rather than the caller (L3) — a household app's realistic ceiling
 * is "how many people does one list get shared with," not "how many API
 * calls can one person make."
 */
export const INVITE_EMAIL_PER_LIST: RateLimit = {
  action: "invite-email-list",
  limit: 10,
  windowMs: DAY_MS,
};

/**
 * The other half, keyed by the recipient address (same shape as
 * MAGIC_REQUEST_PER_EMAIL): without this, invites from several different
 * lists — or several owners — could still mailbomb one inbox.
 */
export const INVITE_EMAIL_PER_RECIPIENT: RateLimit = {
  action: "invite-email-recipient",
  limit: 5,
  windowMs: HOUR_MS,
};

/**
 * Asking for an account deletion link from the web page (ADR 0007). The same
 * shape as the magic-link limits and for the same two reasons: a person
 * retrying while they find the email, and nobody mailbombing someone else.
 */
export const ACCOUNT_DELETION_REQUEST_PER_CLIENT: RateLimit = {
  action: "account-deletion-request",
  limit: 5,
  windowMs: HOUR_MS,
};

export const ACCOUNT_DELETION_REQUEST_PER_EMAIL: RateLimit = {
  action: "account-deletion-request-email",
  limit: 3,
  windowMs: 15 * MINUTE_MS,
};

/** Not a guessing defence either — the token is 256 random bits — but the
 * endpoint is public, so it is bounded like every other public one. */
export const ACCOUNT_DELETION_CONFIRM_PER_CLIENT: RateLimit = {
  action: "account-deletion-confirm",
  limit: 20,
  windowMs: 15 * MINUTE_MS,
};

/**
 * A volumetric backstop on the same reasoning as REFRESH_PER_CLIENT, not a
 * guessing defence — the caller is already bearer-authenticated, and the
 * ticket itself is 256 random bits. Generous, because a client mints one on
 * every socket (re)connect (ADR 0009).
 */
export const WS_TICKET_MINT_PER_CLIENT: RateLimit = {
  action: "ws-ticket-mint",
  limit: 60,
  windowMs: 15 * MINUTE_MS,
};

/** How many characters of the HMAC end up in the key. 128 bits of it. */
const KEY_CHARS = 22;

/**
 * Turns a client address into an opaque bucket key.
 *
 * Keyed, not merely hashed: the entire IPv4 space is four billion values, so a
 * plain SHA-256 of an address is reversible with a laptop and an afternoon. The
 * HMAC under `JWT_SIGNING_KEY` is what makes the stored value say nothing about
 * who it came from (D4) — and it costs one operation next to PBKDF2's ten
 * thousand.
 *
 * A caller with no address — local dev, a test, a request that reached the
 * Worker without `CF-Connecting-IP` — shares one bucket. That is the safe
 * direction: unidentified callers are limited together rather than not at all.
 */
export async function clientKey(address: string | null, signingKey: string): Promise<string> {
  if (address === null || address.length === 0) return "unattributed";
  return keyedHash(address, signingKey);
}

/**
 * Turns an email into an opaque bucket key for MAGIC_REQUEST_PER_EMAIL, on
 * the same reasoning as `clientKey`: the address itself must not end up
 * stored in `rate_limits.bucket` (D4), even though it is already a plaintext
 * lookup key in `users` — this table has a different job and should not grow
 * a second copy of the same PII for no reason.
 */
export async function emailKey(email: string, signingKey: string): Promise<string> {
  return keyedHash(email, signingKey);
}

async function keyedHash(value: string, signingKey: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return encodeBase64Url(new Uint8Array(mac)).slice(0, KEY_CHARS);
}

/** `CF-Connecting-IP` is set by the edge and cannot be spoofed by the client. */
export function clientAddress(request: Request): string | null {
  return request.headers.get("CF-Connecting-IP");
}

export function bucketFor(limit: RateLimit, clientKey: string): string {
  return `${limit.action}:${clientKey}`;
}
