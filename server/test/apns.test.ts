import { afterEach, describe, expect, it, vi } from "vitest";
import apnsWakeFixture from "../../protocol/fixtures/push/sync-wake-apns.json";
import { decodeBase64Url, decodeBase64UrlUtf8 } from "../src/lib/base64url.js";
import {
  type ApnsKey,
  ApnsSender,
  apnsWakeBody,
  buildProviderToken,
  PROVIDER_TOKEN_LIFETIME_MS,
  type ProviderTokenCache,
  parseApnsKey,
} from "../src/push/apns.js";
import { wakeData } from "../src/push/fcm.js";

/**
 * The APNs client, without Apple (ADR 0023).
 *
 * As in fcm.test.ts, two things are worth a test. The first is M1: what is
 * handed to `fetch` is the three keys of the hint beside an `aps` that holds
 * one flag, asserted on the bytes. The second is everything that is a contract
 * with somebody else's server and would otherwise fail on a real phone months
 * from now: the provider token's header and claims and that its signature
 * verifies, the headers that make a push a background one, which of Apple's two
 * hosts a token goes to, and how often a new provider token is signed.
 *
 * Nothing here has been sent to Apple. That is said in the ADR, not hidden by
 * these passing.
 */

const TOKEN = "8a1f6c0d3b5e79240f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6";
const NOW = Date.UTC(2026, 11, 26, 9, 0, 0);

/** The verifying half of each generated key, looked up by its key id. */
const publicKeys = new Map<string, CryptoKey>();
let keys = 0;

/** A key with a real P-256 private half, so the signature is a real one. */
async function apnsKey(): Promise<ApnsKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  );
  let binary = "";
  for (const byte of pkcs8) binary += String.fromCharCode(byte);
  const body = btoa(binary).replace(/(.{64})/g, "$1\n");

  keys += 1;
  const keyId = `KEY${keys.toString().padStart(7, "0")}`;
  publicKeys.set(keyId, pair.publicKey);
  return {
    teamId: "TEAM123456",
    keyId,
    privateKey: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    topic: "za.co.dielys",
  };
}

/** A cache that is a variable, and counts what was asked of it. */
function memoryCache(): ProviderTokenCache & {
  entry: { keyId: string; token: string; issuedAt: number } | null;
  saves: number;
  clears: number;
} {
  return {
    entry: null,
    saves: 0,
    clears: 0,
    load() {
      return this.entry;
    },
    save(entry) {
      this.entry = entry;
      this.saves += 1;
    },
    clear() {
      this.entry = null;
      this.clears += 1;
    },
  };
}

interface Recorded {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function stubFetch(reply: (url: string) => Response): Recorded[] {
  const calls: Recorded[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: String(init?.body),
    });
    return Promise.resolve(reply(url));
  });
  return calls;
}

const sent = () => new Response(null, { status: 200 });
const refused = (status: number, reason: string) => Response.json({ reason }, { status });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Apple push key", () => {
  it("treats an unset credential as push-disabled, not an error", () => {
    expect(parseApnsKey(undefined)).toBeNull();
    expect(parseApnsKey("")).toBeNull();
    expect(parseApnsKey("   ")).toBeNull();
    expect(parseApnsKey("{}")).toBeNull();
  });

  it("returns null for anything that is not a usable key", () => {
    expect(parseApnsKey("not json")).toBeNull();
    expect(parseApnsKey("[]")).toBeNull();
    expect(parseApnsKey('"a string"')).toBeNull();
    const whole = { team_id: "T", key_id: "K", private_key: "P", topic: "za.co.dielys" };
    for (const missing of Object.keys(whole)) {
      const partial: Record<string, string> = { ...whole };
      delete partial[missing];
      expect(parseApnsKey(JSON.stringify(partial)), missing).toBeNull();
      expect(parseApnsKey(JSON.stringify({ ...whole, [missing]: "" })), missing).toBeNull();
    }
  });

  it("reads the four fields", () => {
    expect(
      parseApnsKey(
        JSON.stringify({
          team_id: "TEAM123456",
          key_id: "KEY0000001",
          private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
          topic: "za.co.dielys",
        }),
      ),
    ).toEqual({
      teamId: "TEAM123456",
      keyId: "KEY0000001",
      privateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      topic: "za.co.dielys",
    });
  });
});

describe("the provider token", () => {
  it("is an ES256 JWT naming the key and the team, that verifies against the key", async () => {
    const key = await apnsKey();
    const token = await buildProviderToken(key, NOW);

    const [header, claims, signature] = token.split(".") as [string, string, string];
    expect(JSON.parse(decodeBase64UrlUtf8(header))).toEqual({ alg: "ES256", kid: key.keyId });
    // Seconds, not milliseconds: Apple refuses a token "issued" in the far future.
    expect(JSON.parse(decodeBase64UrlUtf8(claims))).toEqual({
      iss: "TEAM123456",
      iat: Math.floor(NOW / 1000),
    });

    const raw = decodeBase64Url(signature);
    // The two raw 32-byte numbers JWS wants, not a DER wrapping of them.
    expect(raw.length).toBe(64);
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKeys.get(key.keyId) as CryptoKey,
      raw,
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(verified).toBe(true);
  });
});

describe("a wake push to an iPhone carries nothing but a hint to sync (M1)", () => {
  it("is the protocol's fixture, byte for byte in meaning", () => {
    const fixture = apnsWakeFixture as { listId: string; seq: string };
    expect(apnsWakeBody(wakeData(fixture.listId, Number(fixture.seq)))).toEqual(apnsWakeFixture);
  });

  it("sends the three keys beside an aps that holds one flag", async () => {
    const calls = stubFetch(sent);
    await new ApnsSender(await apnsKey(), memoryCache()).wake(
      [{ deviceId: "iphone-a", token: TOKEN, environment: "production" }],
      wakeData("list-1", 7),
      NOW,
    );

    const body = JSON.parse(calls[0]?.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      aps: { "content-available": 1 },
      type: "sync",
      listId: "list-1",
      seq: "7",
    });
    // The rule this module exists to keep. Any of these would be this server
    // putting something on somebody's lock screen.
    expect(JSON.stringify(body)).not.toMatch(/alert|badge|sound|title|body|Groceries/i);
  });

  it("is sent as a background push, which is what shows nothing", async () => {
    const key = await apnsKey();
    const calls = stubFetch(sent);
    await new ApnsSender(key, memoryCache()).wake(
      [{ deviceId: "iphone-a", token: TOKEN, environment: "production" }],
      wakeData("list-1", 7),
      NOW,
    );

    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers["apns-push-type"]).toBe("background");
    // Apple drops a background push sent at any other priority.
    expect(headers["apns-priority"]).toBe("5");
    expect(headers["apns-topic"]).toBe("za.co.dielys");
    expect(headers["apns-collapse-id"]).toBe("dielys-sync");
    expect(headers["apns-expiration"]).toBe(String(Math.floor(NOW / 1000) + 3600));
    expect(headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  });
});

describe("sending", () => {
  it("sends each token to the service that issued it", async () => {
    const calls = stubFetch(sent);
    await new ApnsSender(await apnsKey(), memoryCache()).wake(
      [
        { deviceId: "store-build", token: TOKEN, environment: "production" },
        { deviceId: "xcode-build", token: "00ff", environment: "sandbox" },
      ],
      wakeData("list-1", 7),
      NOW,
    );

    expect(calls.map((call) => call.url).sort()).toEqual([
      `https://api.push.apple.com/3/device/${TOKEN}`,
      "https://api.sandbox.push.apple.com/3/device/00ff",
    ]);
  });

  it("signs one provider token for all of them, and keeps it", async () => {
    const calls = stubFetch(sent);
    const cache = memoryCache();
    const key = await apnsKey();
    await new ApnsSender(key, cache).wake(
      [
        { deviceId: "a", token: "aa", environment: "production" },
        { deviceId: "b", token: "bb", environment: "production" },
        { deviceId: "c", token: "cc", environment: "production" },
      ],
      wakeData("list-1", 7),
      NOW,
    );

    expect(new Set(calls.map((call) => call.headers.authorization)).size).toBe(1);
    expect(cache.saves).toBe(1);
    expect(cache.entry).toMatchObject({ keyId: key.keyId, issuedAt: NOW });
  });

  it("a new sender carries on with the kept token, as after the room was evicted", async () => {
    const calls = stubFetch(sent);
    const cache = memoryCache();
    const key = await apnsKey();
    const target = [{ deviceId: "a", token: "aa", environment: "production" as const }];

    await new ApnsSender(key, cache).wake(target, wakeData("list-1", 7), NOW);
    // Apple refuses a sender that turns up with a new token every few minutes.
    await new ApnsSender(key, cache).wake(target, wakeData("list-1", 8), NOW + 19 * 60_000);
    await new ApnsSender(key, cache).wake(
      target,
      wakeData("list-1", 9),
      NOW + PROVIDER_TOKEN_LIFETIME_MS - 1,
    );

    expect(cache.saves).toBe(1);
    expect(new Set(calls.map((call) => call.headers.authorization)).size).toBe(1);
  });

  it("signs a new one once the kept one is fifty minutes old", async () => {
    const calls = stubFetch(sent);
    const cache = memoryCache();
    const key = await apnsKey();
    const target = [{ deviceId: "a", token: "aa", environment: "production" as const }];

    await new ApnsSender(key, cache).wake(target, wakeData("list-1", 7), NOW);
    await new ApnsSender(key, cache).wake(
      target,
      wakeData("list-1", 8),
      NOW + PROVIDER_TOKEN_LIFETIME_MS,
    );

    expect(cache.saves).toBe(2);
    expect(calls[0]?.headers.authorization).not.toBe(calls[1]?.headers.authorization);
  });

  it("does not use a kept token signed with another key, or dated in the future", async () => {
    stubFetch(sent);
    const cache = memoryCache();
    const target = [{ deviceId: "a", token: "aa", environment: "production" as const }];

    await new ApnsSender(await apnsKey(), cache).wake(target, wakeData("list-1", 7), NOW);
    // The key was rotated.
    await new ApnsSender(await apnsKey(), cache).wake(target, wakeData("list-1", 8), NOW + 1000);
    expect(cache.saves).toBe(2);

    // A clock that went backwards: the kept token would be from the future.
    const key = await apnsKey();
    cache.entry = { keyId: key.keyId, token: "kept", issuedAt: NOW + 60_000 };
    await new ApnsSender(key, cache).wake(target, wakeData("list-1", 9), NOW);
    expect(cache.saves).toBe(3);
  });

  it("reports a 410 as a device that is gone", async () => {
    stubFetch((url) => (url.endsWith("/aa") ? refused(410, "Unregistered") : sent()));
    const gone = await new ApnsSender(await apnsKey(), memoryCache()).wake(
      [
        { deviceId: "uninstalled", token: "aa", environment: "production" },
        { deviceId: "fine", token: "bb", environment: "production" },
      ],
      wakeData("list-1", 7),
      NOW,
    );
    expect(gone).toEqual(["uninstalled"]);
  });

  it("reports a token Apple says is bad, or is for another app, as gone", async () => {
    stubFetch((url) => {
      if (url.endsWith("/aa")) return refused(400, "BadDeviceToken");
      if (url.endsWith("/bb")) return refused(400, "DeviceTokenNotForTopic");
      return sent();
    });
    const gone = await new ApnsSender(await apnsKey(), memoryCache()).wake(
      [
        { deviceId: "bad", token: "aa", environment: "production" },
        { deviceId: "other-app", token: "bb", environment: "production" },
        { deviceId: "fine", token: "cc", environment: "production" },
      ],
      wakeData("list-1", 7),
      NOW,
    );
    expect(gone.sort()).toEqual(["bad", "other-app"]);
  });

  it("keeps a device whose send merely failed", async () => {
    // A 400 for any other reason can be this server's own mistake, and
    // deleting a good token over that would silently stop waking a phone.
    for (const reply of [
      () => refused(400, "BadTopic"),
      () => refused(400, "PayloadEmpty"),
      () => refused(429, "TooManyRequests"),
      () => refused(500, "InternalServerError"),
      () => new Response("not json", { status: 503 }),
    ]) {
      stubFetch(reply);
      const gone = await new ApnsSender(await apnsKey(), memoryCache()).wake(
        [{ deviceId: "a", token: "aa", environment: "production" }],
        wakeData("list-1", 7),
        NOW,
      );
      expect(gone).toEqual([]);
    }
  });

  it("forgets a provider token Apple refused, and keeps the device", async () => {
    stubFetch(() => refused(403, "ExpiredProviderToken"));
    const cache = memoryCache();
    const gone = await new ApnsSender(await apnsKey(), cache).wake(
      [{ deviceId: "a", token: "aa", environment: "production" }],
      wakeData("list-1", 7),
      NOW,
    );
    expect(gone).toEqual([]);
    expect(cache.entry).toBeNull();
    expect(cache.clears).toBe(1);
  });

  it("one send that throws does not fail the others", async () => {
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/aa")) return Promise.reject(new Error("connection reset"));
      return Promise.resolve(refused(410, "Unregistered"));
    });
    const gone = await new ApnsSender(await apnsKey(), memoryCache()).wake(
      [
        { deviceId: "unreachable", token: "aa", environment: "production" },
        { deviceId: "uninstalled", token: "bb", environment: "production" },
      ],
      wakeData("list-1", 7),
      NOW,
    );
    expect(gone).toEqual(["uninstalled"]);
  });

  it("gives up quietly when the key cannot sign", async () => {
    const calls = stubFetch(sent);
    const key: ApnsKey = { ...(await apnsKey()), privateKey: "not a key" };
    const gone = await new ApnsSender(key, memoryCache()).wake(
      [{ deviceId: "a", token: "aa", environment: "production" }],
      wakeData("list-1", 7),
      NOW,
    );
    expect(gone).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("sends nothing at all when there is nobody to wake", async () => {
    const calls = stubFetch(sent);
    const cache = memoryCache();
    expect(await new ApnsSender(await apnsKey(), cache).wake([], wakeData("l", 1), NOW)).toEqual(
      [],
    );
    expect(calls).toEqual([]);
    // And no provider token is signed for nothing.
    expect(cache.saves).toBe(0);
  });
});
