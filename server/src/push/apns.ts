/**
 * Apple's push service, over `fetch` and WebCrypto (ADR 0023). The iPhone's
 * counterpart of `fcm.ts`, and held to the same shape: no knowledge of lists or
 * membership (D1), it is handed a set of device tokens and a payload and reports
 * which tokens are gone.
 *
 * There is no library here, for the reason `fcm.ts` gives: the whole of the job
 * is to sign a small JWT and POST a small JSON body (N1).
 *
 * The one payload rule this module exists to keep is M1: the body it builds is
 * the three keys of the hint beside `aps`, and `aps` holds `content-available`
 * and nothing else. There is no `alert`, `badge` or `sound` and there must
 * never be one — that would be this server putting something on a lock screen.
 * Nothing a user typed goes to Apple.
 */
import type { ApnsEnvironment, ApnsWakePayload, SyncPushPayload } from "@dielys/protocol";
import { encodeBase64Url, encodeUtf8Base64Url } from "../lib/base64url.js";
import { log } from "../lib/log.js";

const HOSTS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

/**
 * How long a provider token is used before a new one is signed. Apple refuses
 * one more than an hour old, and refuses a sender that presents a new one more
 * often than every twenty minutes, so anything between the two works. Fifty
 * minutes leaves room for a clock that is a little off.
 */
export const PROVIDER_TOKEN_LIFETIME_MS = 50 * 60_000;

/**
 * A wake is only useful while the app has not already caught up by other
 * means. The same hour `fcm.ts` gives a message.
 */
const EXPIRY_SECONDS = 3600;

/**
 * One collapse id for the whole app, not one per list, for the reason `fcm.ts`
 * gives for its collapse key: a wake carries no instruction, so a second one
 * waiting for the same phone adds nothing to the first.
 */
const COLLAPSE_ID = "dielys-sync";

/** What Apple answers when the token itself is no good, as opposed to this
 * request. Only these, and a 410, drop a device (ADR 0023). */
const GONE_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic"]);

/** The signing key from the Apple developer account, and what it signs for. */
export interface ApnsKey {
  teamId: string;
  keyId: string;
  /** PKCS#8 PEM: the contents of the `.p8` file Apple issues once. */
  privateKey: string;
  /** The app's bundle identifier. */
  topic: string;
}

/** A device to wake: which one, the token Apple knows it by, and which of
 * Apple's two services issued that token. */
export interface ApnsTarget {
  deviceId: string;
  token: string;
  environment: ApnsEnvironment;
}

/**
 * Where a signed provider token is kept between sends. `UsersRoom` keeps it in
 * its own storage, because it forgets what it held in memory between writes
 * and Apple does not want a new token each time (ADR 0023). This module does
 * no storage of its own (D1).
 */
export interface ProviderTokenCache {
  load(): { keyId: string; token: string; issuedAt: number } | null;
  save(entry: { keyId: string; token: string; issuedAt: number }): void;
  clear(): void;
}

/**
 * Reads `APNS_KEY_JSON`, or answers null when there is nothing usable there.
 *
 * Null is a normal state, not an error, exactly as an absent FCM credential
 * is: a deployment without it wakes no iPhone, and every write still commits.
 */
export function parseApnsKey(raw: string | undefined): ApnsKey | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Never log the value — it contains a private key.
    log("warn", "apns.key.unparseable", {});
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const record = parsed as Record<string, unknown>;
  const teamId = record.team_id;
  const keyId = record.key_id;
  const privateKey = record.private_key;
  const topic = record.topic;

  if (
    typeof teamId !== "string" ||
    typeof keyId !== "string" ||
    typeof privateKey !== "string" ||
    typeof topic !== "string" ||
    teamId.length === 0 ||
    keyId.length === 0 ||
    privateKey.length === 0 ||
    topic.length === 0
  ) {
    // `{}` is how a deployment says "not configured" (as for FCM), so that is
    // not worth a warning; a half-filled credential is.
    if (Object.keys(record).length > 0) log("warn", "apns.key.incomplete", {});
    return null;
  }

  return { teamId, keyId, privateKey, topic };
}

/**
 * The complete body of a wake push (M1). Built in one place, so the rule about
 * what may be in it has one place to be broken.
 */
export function apnsWakeBody(payload: SyncPushPayload): ApnsWakePayload {
  return {
    aps: { "content-available": 1 },
    type: payload.type,
    listId: payload.listId,
    seq: payload.seq,
  };
}

/**
 * The provider token: a JWT signed with the key's ES256 private half, naming
 * the key and the team.
 *
 * Exported for its own test, as `buildAssertion` is in `fcm.ts`: the header and
 * claim names are a contract with somebody else's server.
 */
export async function buildProviderToken(key: ApnsKey, now: number): Promise<string> {
  const header = encodeUtf8Base64Url(JSON.stringify({ alg: "ES256", kid: key.keyId }));
  const claims = encodeUtf8Base64Url(
    JSON.stringify({ iss: key.teamId, iat: Math.floor(now / 1000) }),
  );
  const body = `${header}.${claims}`;
  // WebCrypto's ECDSA signature is already the two raw numbers JWS wants, not
  // the DER wrapping some libraries produce.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    await importPrivateKey(key.privateKey),
    new TextEncoder().encode(body),
  );
  return `${body}.${encodeBase64Url(new Uint8Array(signature))}`;
}

/**
 * Sends wake pushes to iPhones.
 *
 * One of these is built per `UsersRoom` instance (D3). The provider token is
 * not held here but in the cache it is given, so a fresh instance carries on
 * with the token the last one signed.
 */
export class ApnsSender {
  constructor(
    private readonly key: ApnsKey,
    private readonly cache: ProviderTokenCache,
  ) {}

  /**
   * Wakes each target. Returns the device ids Apple says are gone, so the
   * caller can drop the rows.
   *
   * One failed send never fails another, and nothing here throws at the
   * caller: a push is best-effort by construction.
   */
  async wake(
    targets: readonly ApnsTarget[],
    payload: SyncPushPayload,
    now: number,
  ): Promise<string[]> {
    if (targets.length === 0) return [];

    let token: string;
    try {
      token = await this.token(now);
    } catch (error) {
      log("error", "apns.token.failed", { error: String(error) });
      return [];
    }

    const body = JSON.stringify(apnsWakeBody(payload));
    const expiration = String(Math.floor(now / 1000) + EXPIRY_SECONDS);
    const results = await Promise.allSettled(
      targets.map((target) => this.send(target, body, token, expiration)),
    );

    const gone: string[] = [];
    results.forEach((result, index) => {
      const target = targets[index];
      if (target === undefined) return;
      if (result.status === "fulfilled") {
        if (result.value === "gone") gone.push(target.deviceId);
        return;
      }
      // The kind of failure only, never its message: the device token is in the
      // URL of the request, and a network error is free to quote the URL (D4).
      const kind = result.reason instanceof Error ? result.reason.name : "unknown";
      log("warn", "apns.send.failed", { deviceId: target.deviceId, error: kind });
    });
    return gone;
  }

  private async send(
    target: ApnsTarget,
    body: string,
    providerToken: string,
    expiration: string,
  ): Promise<"sent" | "gone" | "failed"> {
    const response = await fetch(
      `${HOSTS[target.environment]}/3/device/${encodeURIComponent(target.token)}`,
      {
        method: "POST",
        headers: {
          authorization: `bearer ${providerToken}`,
          "content-type": "application/json",
          "apns-topic": this.key.topic,
          // A background push: it wakes the app and shows nothing. Apple
          // requires priority 5 of one, and drops it otherwise.
          "apns-push-type": "background",
          "apns-priority": "5",
          "apns-expiration": expiration,
          "apns-collapse-id": COLLAPSE_ID,
        },
        body,
      },
    );

    if (response.ok) return "sent";

    // Apple names its reason, and the reason is not a secret: it never echoes
    // the device token. The token is in the URL, which is never logged.
    const reason = await readReason(response);

    if (response.status === 410 || (response.status === 400 && GONE_REASONS.has(reason))) {
      log("info", "apns.send.unregistered", { deviceId: target.deviceId, reason });
      return "gone";
    }

    if (response.status === 403) {
      // The provider token was refused: expired, or signed with a key Apple no
      // longer knows. Sign a new one next time, not this one again.
      this.cache.clear();
    }

    log("warn", "apns.send.rejected", {
      deviceId: target.deviceId,
      status: response.status,
      reason,
    });
    return "failed";
  }

  private async token(now: number): Promise<string> {
    const kept = this.cache.load();
    if (
      kept !== null &&
      kept.keyId === this.key.keyId &&
      now >= kept.issuedAt &&
      now - kept.issuedAt < PROVIDER_TOKEN_LIFETIME_MS
    ) {
      return kept.token;
    }
    const token = await buildProviderToken(this.key, now);
    this.cache.save({ keyId: this.key.keyId, token, issuedAt: now });
    return token;
  }
}

/** The `reason` of a refusal, or an empty string when the body has none. */
async function readReason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { reason?: unknown };
    return typeof body.reason === "string" ? body.reason.slice(0, 64) : "";
  } catch {
    return "";
  }
}

/**
 * PKCS#8, which is what Apple's `.p8` file is: a PEM whose body is standard
 * base64 (not base64url).
 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const base64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const binary = atob(base64);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) der[i] = binary.charCodeAt(i);

  return crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);
}
