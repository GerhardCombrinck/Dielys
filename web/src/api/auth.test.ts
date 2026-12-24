import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPasswordStatus,
  requestMagicLink,
  setPassword,
  signInWithPassword,
  verifyMagicCode,
  verifyMagicLink,
} from "./auth.js";
import { ApiError, onRefreshTokenRequested, setAuthTokens } from "./client.js";

/**
 * What the password calls (ADR 0019) put on the wire. The bodies matter more
 * than usual here: a `password` or `purpose` key sent when it should not be
 * changes what the server does with a code, so "absent" is checked as absent,
 * not as undefined.
 */

interface Sent {
  path: string;
  method: string;
  body: unknown;
  authorization: string | null;
}

let sent: Sent[] = [];
let answer: () => Response = () => Response.json({});

beforeEach(() => {
  sent = [];
  answer = () => Response.json({});
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sent.push({
      path: new URL(String(input), "https://dielys.test").pathname,
      method: init?.method ?? "GET",
      body:
        init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body)),
      authorization: headers.get("authorization"),
    });
    return answer();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setAuthTokens(null);
  onRefreshTokenRequested(() => null);
});

describe("asking for the email", () => {
  it("sends only the address for a plain sign-in, as it always has", async () => {
    await requestMagicLink("a@dielys.test");
    await requestMagicLink("a@dielys.test", "sign-in");

    expect(sent.map((request) => request.body)).toEqual([
      { email: "a@dielys.test" },
      { email: "a@dielys.test" },
    ]);
  });

  it("says so when the email is for choosing a password", async () => {
    await requestMagicLink("a@dielys.test", "set-password");

    expect(sent[0]).toMatchObject({
      path: "/auth/magic/request",
      method: "POST",
      body: { email: "a@dielys.test", purpose: "set-password" },
      authorization: null,
    });
  });
});

describe("redeeming the code or the link", () => {
  it("carries no password key unless a password is being chosen", async () => {
    await verifyMagicCode("a@dielys.test", "123456", "device-1");
    await verifyMagicLink("token-1", "device-1");

    expect(sent[0]?.body).toEqual({ email: "a@dielys.test", code: "123456", deviceId: "device-1" });
    expect(sent[1]?.body).toEqual({ token: "token-1", deviceId: "device-1" });
  });

  it("carries the chosen password with the code and with the link's token", async () => {
    await verifyMagicCode("a@dielys.test", "123456", "device-1", "a long password");
    await verifyMagicLink("token-1", "device-1", "a long password");

    expect(sent[0]).toMatchObject({
      path: "/auth/magic/verify-code",
      body: {
        email: "a@dielys.test",
        code: "123456",
        deviceId: "device-1",
        password: "a long password",
      },
    });
    expect(sent[1]).toMatchObject({
      path: "/auth/magic/verify",
      body: { token: "token-1", deviceId: "device-1", password: "a long password" },
    });
  });
});

describe("signing in with a password", () => {
  it("posts to /auth/login without a bearer token", async () => {
    setAuthTokens({ accessToken: "stale", refreshToken: "r", deviceId: "device-1", userId: "u" });

    await signInWithPassword("a@dielys.test", "a long password", "device-1");

    expect(sent[0]).toEqual({
      path: "/auth/login",
      method: "POST",
      body: { email: "a@dielys.test", password: "a long password", deviceId: "device-1" },
      authorization: null,
    });
  });

  it("reports a wrong password as invalid-credentials, without trying a refresh", async () => {
    answer = () => Response.json({ code: "invalid-credentials" }, { status: 401 });

    await expect(
      signInWithPassword("a@dielys.test", "nope nope nope", "device-1"),
    ).rejects.toMatchObject({ status: 401, code: "invalid-credentials" });
    expect(sent).toHaveLength(1);
  });
});

describe("the password on a signed-in account", () => {
  beforeEach(() => {
    setAuthTokens({
      accessToken: "access",
      refreshToken: "refresh",
      deviceId: "device-1",
      userId: "u",
    });
  });

  it("asks whether there is one, with the session", async () => {
    answer = () => Response.json({ hasPassword: true });

    expect(await getPasswordStatus()).toEqual({ hasPassword: true });
    expect(sent[0]).toMatchObject({
      path: "/auth/password",
      method: "GET",
      authorization: "Bearer access",
    });
  });

  it("sets one with a PUT, sending the current password only when given", async () => {
    answer = () => new Response(null, { status: 204 });

    await setPassword("a long password");
    await setPassword("another long one", "a long password");

    expect(sent[0]).toMatchObject({
      path: "/auth/password",
      method: "PUT",
      body: { password: "a long password" },
      authorization: "Bearer access",
    });
    expect(sent[1]?.body).toEqual({
      password: "another long one",
      currentPassword: "a long password",
    });
  });

  it("treats a wrong current password as an error to show, not a dead session", async () => {
    // The server answers 403 for this on purpose (ADR 0019): a 401 here would
    // send apiFetch off to refresh the session and try again.
    answer = () => Response.json({ code: "invalid-credentials" }, { status: 403 });
    let refreshAsked = false;
    onRefreshTokenRequested(() => {
      refreshAsked = true;
      return null;
    });

    const failure = await setPassword("another long one", "wrong").catch((error) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 403, code: "invalid-credentials" });
    expect(sent).toHaveLength(1);
    expect(refreshAsked).toBe(false);
  });
});
