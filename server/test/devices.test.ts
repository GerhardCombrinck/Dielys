import { env, SELF } from "cloudflare:test";
import type { CreateInviteResponse, TokenPair } from "@dielys/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Device registration and the wake fan-out (M2), through the real Worker and
 * the real UsersRoom (H1).
 *
 * The send itself is covered in fcm.test.ts. What matters here is who ends up
 * in the fan-out set and who does not, because that is where a mistake sends
 * somebody else's phone a push about a list they cannot see.
 */

const ADMIN = "test-admin-token-not-used-anywhere-real";
const PASSWORD = "a-generated-password-long-enough";

let seq = 0;
function uniqueEmail(): string {
  seq += 1;
  return `device-${seq}-${crypto.randomUUID()}@dielys.test`;
}

/**
 * A distinct client per request by default, so one test's attempts do not spend
 * another's rate-limit allowance (L2, ADR 0004). A test that means to trip a
 * limit passes the same address twice.
 */
let addresses = 0;
function nextAddress(): string {
  addresses += 1;
  return `2001:db8::${addresses.toString(16)}`;
}

async function post(
  path: string,
  body: unknown,
  token?: string,
  address: string = nextAddress(),
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "CF-Connecting-IP": address,
  };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return SELF.fetch(`https://dielys.test${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function signedIn(deviceId: string, email: string = uniqueEmail()): Promise<TokenPair> {
  const created = await post("/admin/users", { email, password: PASSWORD }, ADMIN);
  expect(created.status).toBe(201);
  const response = await post("/auth/login", { email, password: PASSWORD, deviceId });
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPair;
}

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

/** Invites are mailed directly (no `inviteToken` in the HTTP response) — see
 * the same setup in auth-flow.test.ts. */
let inviteSends: Array<{ to: string; token: string }> = [];

beforeEach(() => {
  inviteSends = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === BREVO_URL) {
      const body = JSON.parse(String(init?.body)) as {
        to: Array<{ email: string }>;
        textContent: string;
      };
      const match = /[?&]t=([^\s&]+)/.exec(body.textContent);
      if (match === null) throw new Error("invite email carried no token");
      const to = body.to[0]?.email as string;
      inviteSends.push({ to, token: decodeURIComponent(match[1] as string) });
      return Promise.resolve(
        Response.json({ messageId: `msg-${inviteSends.length}` }, { status: 201 }),
      );
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mintInvite(
  listId: string,
  ownerToken: string,
  email: string,
  listTitle = "Test list",
): Promise<string | null> {
  const response = await post(`/lists/${listId}/invite`, { listId, email, listTitle }, ownerToken);
  expect(response.status).toBe(200);
  await (response.json() as Promise<CreateInviteResponse>);
  return inviteSends.find((s) => s.to === email.trim().toLowerCase())?.token ?? null;
}

function users() {
  return env.USERS_ROOM.get(env.USERS_ROOM.idFromName("users-v1"));
}

describe("registering a device token (M2)", () => {
  it("stores the token against the caller's device", async () => {
    const session = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    expect((await post(`/lists/${listId}`, {}, session.accessToken)).status).toBe(200);

    const registered = await post(
      "/devices/token",
      { fcmToken: "fcm-token-a" },
      session.accessToken,
    );
    expect(registered.status).toBe(204);

    const devices = await users().devicesForList(listId);
    expect(devices).toEqual([
      {
        deviceId: "phone-a",
        userId: session.userId,
        token: "fcm-token-a",
        service: "fcm",
        apnsEnvironment: null,
        notify: false,
      },
    ]);
  });

  it("refuses without a session", async () => {
    expect((await post("/devices/token", { fcmToken: "fcm-token-a" })).status).toBe(401);
  });

  it("refuses a body that is not a token", async () => {
    const session = await signedIn("phone-a");
    expect((await post("/devices/token", {}, session.accessToken)).status).toBe(400);
    expect((await post("/devices/token", { fcmToken: "" }, session.accessToken)).status).toBe(400);
    expect(
      (await post("/devices/token", { fcmToken: "x".repeat(4097) }, session.accessToken)).status,
    ).toBe(400);
  });

  it("ignores a device id in the body and uses the one in the token", async () => {
    // A client that could name its own device id could register a push token
    // against somebody else's phone. The claim is the only source.
    const session = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, session.accessToken);

    const registered = await post(
      "/devices/token",
      { fcmToken: "fcm-token-a", deviceId: "somebody-elses-phone" },
      session.accessToken,
    );
    expect(registered.status).toBe(204);

    const devices = await users().devicesForList(listId);
    expect(devices.map((device) => device.deviceId)).toEqual(["phone-a"]);
  });

  it("replaces the token on refresh rather than adding a second row", async () => {
    const session = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, session.accessToken);

    await post("/devices/token", { fcmToken: "first" }, session.accessToken);
    // What onNewToken sends. A device with two rows would be woken twice, and
    // one of the two tokens would be dead.
    await post("/devices/token", { fcmToken: "second" }, session.accessToken);

    const devices = await users().devicesForList(listId);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.token).toBe("second");
  });

  it("re-points a handed-on phone at whoever signs in on it", async () => {
    const first = await signedIn("shared-phone");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, first.accessToken);
    await post("/devices/token", { fcmToken: "fcm-token" }, first.accessToken);

    // Same device id, different account. The row moves; it does not multiply.
    const second = await signedIn("shared-phone");
    const otherList = crypto.randomUUID();
    await post(`/lists/${otherList}`, {}, second.accessToken);
    await post("/devices/token", { fcmToken: "fcm-token" }, second.accessToken);

    expect(await users().devicesForList(listId)).toEqual([]);
    expect((await users().devicesForList(otherList))[0]?.userId).toBe(second.userId);
  });
});

const APNS_TOKEN = "8a1f6c0d3b5e79240f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6";

describe("registering an iPhone's token (ADR 0023)", () => {
  it("stores the token with the service that issued it", async () => {
    const session = await signedIn("iphone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, session.accessToken);

    const registered = await post(
      "/devices/token",
      { apnsToken: APNS_TOKEN, apnsEnvironment: "sandbox" },
      session.accessToken,
    );
    expect(registered.status).toBe(204);

    expect(await users().devicesForList(listId)).toEqual([
      {
        deviceId: "iphone-a",
        userId: session.userId,
        token: APNS_TOKEN,
        service: "apns",
        apnsEnvironment: "sandbox",
        notify: false,
      },
    ]);
  });

  it("stores hex in one spelling, however the phone wrote it", async () => {
    const session = await signedIn("iphone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, session.accessToken);

    await post(
      "/devices/token",
      { apnsToken: APNS_TOKEN.toUpperCase(), apnsEnvironment: "production" },
      session.accessToken,
    );

    expect((await users().devicesForList(listId))[0]?.token).toBe(APNS_TOKEN);
  });

  it("refuses a token that is not hex, is too long, or names no service", async () => {
    const session = await signedIn("iphone-a");
    const bodies: unknown[] = [
      { apnsToken: APNS_TOKEN },
      { apnsToken: APNS_TOKEN, apnsEnvironment: "staging" },
      { apnsToken: "", apnsEnvironment: "production" },
      { apnsToken: "not-hex-at-all", apnsEnvironment: "production" },
      { apnsToken: "abc", apnsEnvironment: "production" },
      { apnsToken: "ab".repeat(101), apnsEnvironment: "production" },
      { apnsToken: 12, apnsEnvironment: "production" },
    ];
    for (const body of bodies) {
      const response = await post("/devices/token", body, session.accessToken);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("refuses a body that names both kinds of token", async () => {
    // A device is one or the other. Picking one would file a token under a
    // service that cannot use it.
    const session = await signedIn("iphone-a");
    const response = await post(
      "/devices/token",
      { fcmToken: "fcm-token-a", apnsToken: APNS_TOKEN, apnsEnvironment: "production" },
      session.accessToken,
    );
    expect(response.status).toBe(400);
  });

  it("replaces an Android registration on the same device id, and the other way round", async () => {
    const session = await signedIn("device-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, session.accessToken);

    await post("/devices/token", { fcmToken: "fcm-token-a" }, session.accessToken);
    await post(
      "/devices/token",
      { apnsToken: APNS_TOKEN, apnsEnvironment: "production" },
      session.accessToken,
    );
    let devices = await users().devicesForList(listId);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ service: "apns", apnsEnvironment: "production" });

    await post("/devices/token", { fcmToken: "fcm-token-b" }, session.accessToken);
    devices = await users().devicesForList(listId);
    expect(devices).toHaveLength(1);
    // Nothing of the iPhone registration is left on the row.
    expect(devices[0]).toMatchObject({
      token: "fcm-token-b",
      service: "fcm",
      apnsEnvironment: null,
    });
  });

  it("puts an iPhone and an Android phone on one list in the same fan-out", async () => {
    const owner = await signedIn("android-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);
    await post("/devices/token", { fcmToken: "token-a" }, owner.accessToken);

    const guestEmail = uniqueEmail();
    const inviteToken = await mintInvite(listId, owner.accessToken, guestEmail);
    const guest = await signedIn("iphone-b", guestEmail);
    expect((await post("/invites/accept", { inviteToken }, guest.accessToken)).status).toBe(200);
    await post(
      "/devices/token",
      { apnsToken: APNS_TOKEN, apnsEnvironment: "production" },
      guest.accessToken,
    );

    const devices = await users().devicesForList(listId);
    expect(devices.map((device) => [device.deviceId, device.service])).toEqual([
      ["android-a", "fcm"],
      ["iphone-b", "apns"],
    ]);
  });

  it("commits a write on a list with an iPhone on it when Apple push is not configured", async () => {
    // APNS_KEY_JSON is unset here, as on any deployment before the key exists.
    const owner = await signedIn("iphone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);
    await post(
      "/devices/token",
      { apnsToken: APNS_TOKEN, apnsEnvironment: "production" },
      owner.accessToken,
    );

    const response = await post(
      `/lists/${listId}/mutate`,
      {
        type: "mutate",
        protocolVersion: 2,
        listId,
        idempotencyKey: crypto.randomUUID(),
        deviceId: "another-device",
        entityType: "list",
        entityId: listId,
        patch: { title: "Groceries" },
      },
      owner.accessToken,
    );

    // The stubbed `fetch` throws on any address it does not know, so this also
    // shows nothing was sent to Apple.
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: "ack", duplicate: false });
  });
});

describe("who a change wakes", () => {
  it("covers every member of the list and nobody else", async () => {
    const owner = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);
    await post("/devices/token", { fcmToken: "token-a" }, owner.accessToken);

    const guestEmail = uniqueEmail();
    const inviteToken = await mintInvite(listId, owner.accessToken, guestEmail);
    const guest = await signedIn("phone-b", guestEmail);
    expect((await post("/invites/accept", { inviteToken }, guest.accessToken)).status).toBe(200);
    await post("/devices/token", { fcmToken: "token-b" }, guest.accessToken);

    // A registered device on no shared list. Membership is the whole of the
    // fan-out set, so a stranger's phone must not appear here.
    const stranger = await signedIn("phone-c");
    await post("/devices/token", { fcmToken: "token-c" }, stranger.accessToken);

    const devices = await users().devicesForList(listId);
    expect(devices.map((device) => device.deviceId).sort()).toEqual(["phone-a", "phone-b"]);
  });

  it("leaves a list with no registered devices with nothing to send", async () => {
    const owner = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);

    expect(await users().devicesForList(listId)).toEqual([]);
  });
});

describe("a write with push unconfigured", () => {
  it("still commits and still acks", async () => {
    // FCM_SERVICE_ACCOUNT_JSON is "{}" here, as it is on any deployment that
    // has never had the secret set. A push is best-effort (H3.12), so an
    // absent credential must cost latency and nothing else — unlike
    // JWT_SIGNING_KEY, where absent means the Worker serves nothing.
    const owner = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);
    await post("/devices/token", { fcmToken: "token-a" }, owner.accessToken);

    const response = await post(
      `/lists/${listId}/mutate`,
      {
        type: "mutate",
        protocolVersion: 2,
        listId,
        idempotencyKey: crypto.randomUUID(),
        deviceId: "phone-a",
        entityType: "list",
        entityId: listId,
        patch: { title: "Groceries" },
      },
      owner.accessToken,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: "ack", duplicate: false });
  });
});

describe("list heads (what /auth/memberships reports as maxSeq)", () => {
  it("only ever moves forward, whatever order the reports arrive in", async () => {
    const session = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    expect((await post(`/lists/${listId}`, {}, session.accessToken)).status).toBe(200);

    // Fire-and-forget reports can overtake each other; 13 then 12 must stay 13.
    await users().listChanged(listId, 13, []);
    await users().listChanged(listId, 12, []);

    const membership = await users().checkMembership(session.userId, listId);
    expect(membership?.maxSeq).toBe(13);
  });
});

describe("the fan-out knows who asked to be notified (ADR 0012)", () => {
  it("flags the devices of a member who has subscribed, and no others", async () => {
    const owner = await signedIn("phone-a");
    const listId = crypto.randomUUID();
    await post(`/lists/${listId}`, {}, owner.accessToken);
    await post("/devices/token", { fcmToken: "token-a" }, owner.accessToken);

    const guestEmail = uniqueEmail();
    const inviteToken = await mintInvite(listId, owner.accessToken, guestEmail);
    const guest = await signedIn("phone-b", guestEmail);
    await post("/invites/accept", { inviteToken }, guest.accessToken);
    await post("/devices/token", { fcmToken: "token-b" }, guest.accessToken);

    const set = await post(
      "/auth/memberships/notify",
      { listId, events: ["added"] },
      guest.accessToken,
    );
    expect(set.status).toBe(200);

    const devices = await users().devicesForList(listId);
    const flags = Object.fromEntries(devices.map((d) => [d.deviceId, d.notify]));
    expect(flags).toEqual({ "phone-a": false, "phone-b": true });
  });
});
