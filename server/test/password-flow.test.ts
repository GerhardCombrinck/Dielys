import { SELF } from "cloudflare:test";
import type { PasswordStatusResponse, TokenPair } from "@dielys/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A password as a second way in (ADR 0019), through the real Worker and
 * UsersRoom (H1): chosen with the emailed link or code, used at
 * `/auth/login`, and set or changed from a session. Brevo is stubbed at
 * `fetch`; the link and code a test uses are the ones read out of the email
 * the server sent, so what is proved is what a person would have in hand.
 */

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
const ADMIN = "test-admin-token-not-used-anywhere-real";
const PASSWORD = "correct horse battery staple";
const OTHER_PASSWORD = "a different one entirely";

let seq = 0;
function uniqueEmail(): string {
  seq += 1;
  return `pw-${seq}-${crypto.randomUUID()}@dielys.test`;
}

/** A new client per request unless a test asks otherwise, so one test's
 * attempts never spend another's per-client allowance. */
let addresses = 0;
function nextAddress(): string {
  addresses += 1;
  return `2001:db8:19::${addresses.toString(16)}`;
}

function send(method: string, path: string, body?: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = { "CF-Connecting-IP": nextAddress() };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return SELF.fetch(`https://dielys.test${path}`, {
    method,
    headers,
    body: body === undefined ? null : JSON.stringify(body),
  });
}

const post = (path: string, body: unknown, token?: string) => send("POST", path, body, token);

interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The link's address without its token, e.g. `https://dielys.com/magic`. */
  linkBase: string | null;
  token: string | null;
  code: string | null;
}

let mails: Mail[] = [];
let brevoDown = false;

beforeEach(() => {
  mails = [];
  brevoDown = false;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url !== BREVO_URL) throw new Error(`unexpected fetch in test: ${url}`);
    if (brevoDown) return Promise.resolve(new Response("no", { status: 500 }));
    const body = JSON.parse(String(init?.body)) as {
      to: Array<{ email: string }>;
      subject: string;
      textContent: string;
      htmlContent: string;
    };
    const link = /(https:\/\/\S+)\?token=([^\s&]+)/.exec(body.textContent);
    const code = /code [a-z ]+: ([0-9]{6})\b/.exec(body.textContent)?.[1];
    mails.push({
      to: body.to[0]?.email as string,
      subject: body.subject,
      text: body.textContent,
      html: body.htmlContent,
      linkBase: link?.[1] ?? null,
      token: link === null ? null : decodeURIComponent(link[2] as string),
      code: code ?? null,
    });
    return Promise.resolve(Response.json({ messageId: "msg" }, { status: 201 }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Asks for an email and returns what arrived. */
async function requestEmail(email: string, purpose?: string): Promise<Mail> {
  const response = await post(
    "/auth/magic/request",
    purpose === undefined ? { email } : { email, purpose },
  );
  expect(response.status).toBe(200);
  const mail = mails.at(-1) as Mail;
  expect(mail.to).toBe(email);
  expect(mail.token).not.toBeNull();
  expect(mail.code).not.toBeNull();
  return mail;
}

/** An account made the ordinary way: by code, with no password. */
async function signUpByCode(email: string): Promise<TokenPair> {
  const mail = await requestEmail(email);
  const response = await post("/auth/magic/verify-code", {
    email,
    code: mail.code,
    deviceId: "device-a",
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPair;
}

/** An account made with a password from the start. */
async function signUpWithPassword(email: string, password = PASSWORD): Promise<TokenPair> {
  const mail = await requestEmail(email, "set-password");
  const response = await post("/auth/magic/verify-code", {
    email,
    code: mail.code,
    deviceId: "device-a",
    password,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPair;
}

const login = (email: string, password: string, deviceId = "device-b") =>
  post("/auth/login", { email, password, deviceId });

async function hasPassword(accessToken: string): Promise<boolean> {
  const response = await send("GET", "/auth/password", undefined, accessToken);
  expect(response.status).toBe(200);
  const status = (await response.json()) as PasswordStatusResponse;
  expect(Object.keys(status)).toEqual(["hasPassword"]);
  return status.hasPassword;
}

const setPassword = (accessToken: string | undefined, body: unknown) =>
  send("PUT", "/auth/password", body, accessToken);

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

describe("the email for choosing a password (ADR 0019)", () => {
  it("is worded for it, and its link opens the web client, not the app", async () => {
    const mail = await requestEmail(uniqueEmail(), "set-password");

    expect(mail.subject).toBe("Set your Die Lys password");
    expect(mail.html).toContain("Choose a password");
    expect(mail.html).toContain(mail.code as string);
    // WEB_BASE_URL, and a path the Android app's intent filter does not claim
    // (`/magic` and `/invite` are its two) — or the app would take the token
    // and sign in without any password having been set.
    expect(mail.linkBase).toBe("https://app.dielys.com/password");
  });

  it("leaves the sign-in email as it was when no purpose is given", async () => {
    const mail = await requestEmail(uniqueEmail());
    expect(mail.subject).toBe("Sign in to Die Lys");
    expect(mail.linkBase).toBe("https://dielys.com/magic");

    const named = await requestEmail(uniqueEmail(), "sign-in");
    expect(named.subject).toBe("Sign in to Die Lys");
    expect(named.linkBase).toBe("https://dielys.com/magic");
  });

  it("refuses a purpose it does not know, and sends nothing", async () => {
    const response = await post("/auth/magic/request", {
      email: uniqueEmail(),
      purpose: "become-admin",
    });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("malformed");
    expect(mails).toHaveLength(0);
  });
});

describe("choosing a password with the emailed code or link (ADR 0019)", () => {
  it("creates the account with the password, and it signs in afterwards", async () => {
    const email = uniqueEmail();
    const created = await signUpWithPassword(email);
    expect(await hasPassword(created.accessToken)).toBe(true);

    const response = await login(email, PASSWORD);
    expect(response.status).toBe(200);
    expect(((await response.json()) as TokenPair).userId).toBe(created.userId);
  });

  it("works with the link's token as well as the code", async () => {
    const email = uniqueEmail();
    const mail = await requestEmail(email, "set-password");

    const response = await post("/auth/magic/verify", {
      token: mail.token,
      deviceId: "device-a",
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
    expect((await login(email, PASSWORD)).status).toBe(200);
  });

  it("sets nothing when the code is redeemed without a password", async () => {
    const email = uniqueEmail();
    const session = await signUpByCode(email);

    expect(await hasPassword(session.accessToken)).toBe(false);
    expect((await login(email, PASSWORD)).status).toBe(401);
  });

  it("replaces a forgotten password, on the account that was already there", async () => {
    const email = uniqueEmail();
    const before = await signUpWithPassword(email, PASSWORD);

    const mail = await requestEmail(email, "set-password");
    const reset = await post("/auth/magic/verify-code", {
      email,
      code: mail.code,
      deviceId: "device-c",
      password: OTHER_PASSWORD,
    });
    expect(reset.status).toBe(200);
    expect(((await reset.json()) as TokenPair).userId).toBe(before.userId);

    expect((await login(email, PASSWORD)).status).toBe(401);
    expect((await login(email, OTHER_PASSWORD)).status).toBe(200);
  });

  it("gives a password to an account that only ever signed in by email", async () => {
    const email = uniqueEmail();
    const before = await signUpByCode(email);

    // A plain sign-in email does as well as a set-password one: the purpose
    // changes the words, not what the code proves.
    const mail = await requestEmail(email);
    const response = await post("/auth/magic/verify-code", {
      email,
      code: mail.code,
      deviceId: "device-a",
      password: PASSWORD,
    });
    expect(((await response.json()) as TokenPair).userId).toBe(before.userId);
    expect((await login(email, PASSWORD)).status).toBe(200);
  });

  it("refuses a password that is too short without spending the code", async () => {
    const email = uniqueEmail();
    const mail = await requestEmail(email, "set-password");

    const short = await post("/auth/magic/verify-code", {
      email,
      code: mail.code,
      deviceId: "device-a",
      password: "too-short",
    });
    expect(short.status).toBe(400);
    expect(await errorCode(short)).toBe("malformed");

    // The same code, with a password that will do.
    const again = await post("/auth/magic/verify-code", {
      email,
      code: mail.code,
      deviceId: "device-a",
      password: PASSWORD,
    });
    expect(again.status).toBe(200);
  });

  it("refuses a too-short password with the link's token too, and keeps the token", async () => {
    const mail = await requestEmail(uniqueEmail(), "set-password");

    const short = await post("/auth/magic/verify", {
      token: mail.token,
      deviceId: "device-a",
      password: "123456789",
    });
    expect(short.status).toBe(400);

    const again = await post("/auth/magic/verify", {
      token: mail.token,
      deviceId: "device-a",
      password: PASSWORD,
    });
    expect(again.status).toBe(200);
  });

  it("does not set a password for a wrong code", async () => {
    const email = uniqueEmail();
    await signUpWithPassword(email, PASSWORD);
    const mail = await requestEmail(email, "set-password");
    const wrong = `${(Number((mail.code as string)[0]) + 1) % 10}${(mail.code as string).slice(1)}`;

    const response = await post("/auth/magic/verify-code", {
      email,
      code: wrong,
      deviceId: "device-x",
      password: OTHER_PASSWORD,
    });
    expect(response.status).toBe(401);
    expect((await login(email, OTHER_PASSWORD)).status).toBe(401);
    expect((await login(email, PASSWORD)).status).toBe(200);
  });

  it("sends no notice: the inbox was already part of it", async () => {
    await signUpWithPassword(uniqueEmail());
    expect(mails.map((mail) => mail.subject)).toEqual(["Set your Die Lys password"]);
  });
});

describe("setting a password from a session (ADR 0019)", () => {
  it("needs a session", async () => {
    expect((await send("GET", "/auth/password")).status).toBe(401);
    expect((await setPassword(undefined, { password: PASSWORD })).status).toBe(401);
  });

  it("sets one on an account that has none, with the session alone", async () => {
    const email = uniqueEmail();
    const session = await signUpByCode(email);

    const response = await setPassword(session.accessToken, { password: PASSWORD });
    expect(response.status).toBe(204);
    expect(await hasPassword(session.accessToken)).toBe(true);
    expect((await login(email, PASSWORD)).status).toBe(200);
  });

  it("tells the account's address afterwards", async () => {
    const email = uniqueEmail();
    const session = await signUpByCode(email);
    mails = [];

    await setPassword(session.accessToken, { password: PASSWORD });

    expect(mails).toHaveLength(1);
    expect(mails[0]?.to).toBe(email);
    expect(mails[0]?.subject).toBe("A password was set on your Die Lys account");
    // A notice, not a credential: nothing in it can be redeemed.
    expect(mails[0]?.token).toBeNull();
    expect(mails[0]?.code).toBeNull();
    expect(mails[0]?.text).not.toContain(PASSWORD);
    expect(mails[0]?.html).not.toContain(PASSWORD);
  });

  it("still saves the password when the notice cannot be sent", async () => {
    const email = uniqueEmail();
    const session = await signUpByCode(email);
    brevoDown = true;

    expect((await setPassword(session.accessToken, { password: PASSWORD })).status).toBe(204);
    expect((await login(email, PASSWORD)).status).toBe(200);
  });

  it("asks for the current password once there is one, with a 403 and not a 401", async () => {
    const email = uniqueEmail();
    const session = await signUpWithPassword(email, PASSWORD);

    const missing = await setPassword(session.accessToken, { password: OTHER_PASSWORD });
    expect(missing.status).toBe(403);
    expect(await errorCode(missing)).toBe("invalid-credentials");

    const wrong = await setPassword(session.accessToken, {
      password: OTHER_PASSWORD,
      currentPassword: "not the current one",
    });
    expect(wrong.status).toBe(403);
    expect(await errorCode(wrong)).toBe("invalid-credentials");

    // Neither changed anything, and the session that asked is still good.
    expect((await login(email, PASSWORD)).status).toBe(200);
    expect((await login(email, OTHER_PASSWORD)).status).toBe(401);
    expect(await hasPassword(session.accessToken)).toBe(true);
  });

  it("changes it with the current password", async () => {
    const email = uniqueEmail();
    const session = await signUpWithPassword(email, PASSWORD);

    const response = await setPassword(session.accessToken, {
      password: OTHER_PASSWORD,
      currentPassword: PASSWORD,
    });
    expect(response.status).toBe(204);
    expect((await login(email, PASSWORD)).status).toBe(401);
    expect((await login(email, OTHER_PASSWORD)).status).toBe(200);
  });

  it("holds a new password to the minimum length", async () => {
    const session = await signUpByCode(uniqueEmail());

    const response = await setPassword(session.accessToken, { password: "nine-char" });
    expect(response.status).toBe(400);
    expect(await hasPassword(session.accessToken)).toBe(false);
    expect(mails.filter((mail) => mail.subject.startsWith("A password"))).toHaveLength(0);
  });

  it("only ever answers about the caller's own account", async () => {
    const withOne = await signUpWithPassword(uniqueEmail());
    const without = await signUpByCode(uniqueEmail());

    expect(await hasPassword(withOne.accessToken)).toBe(true);
    expect(await hasPassword(without.accessToken)).toBe(false);
  });

  it("says an account made with a password by the admin route has one", async () => {
    const email = uniqueEmail();
    const created = await post("/admin/users", { email, password: PASSWORD }, ADMIN);
    expect(created.status).toBe(201);

    const session = (await (await login(email, PASSWORD)).json()) as TokenPair;
    expect(await hasPassword(session.accessToken)).toBe(true);
  });

  it("refuses other methods", async () => {
    const session = await signUpByCode(uniqueEmail());
    expect((await send("DELETE", "/auth/password", undefined, session.accessToken)).status).toBe(
      405,
    );
  });

  it("stops a session setting passwords over and over", async () => {
    const email = uniqueEmail();
    const session = await signUpByCode(email);

    let current: string | undefined;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const next = `${PASSWORD} ${attempt}`;
      const response = await setPassword(
        session.accessToken,
        current === undefined ? { password: next } : { password: next, currentPassword: current },
      );
      expect(response.status).toBe(204);
      current = next;
    }

    const sixth = await setPassword(session.accessToken, {
      password: OTHER_PASSWORD,
      currentPassword: current,
    });
    expect(sixth.status).toBe(429);
    expect((await login(email, OTHER_PASSWORD)).status).toBe(401);
  });
});

describe("guessing a password (ADR 0019)", () => {
  it("locks password sign-in for an address after ten wrong ones, from anywhere", async () => {
    const email = uniqueEmail();
    await signUpWithPassword(email, PASSWORD);

    // Every attempt comes from a different client: the per-client limit is
    // never what answers here.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const wrong = await login(email, `wrong guess number ${attempt}`);
      expect(wrong.status).toBe(401);
    }

    // The right password is refused too, so the answer does not single it out.
    const right = await login(email, PASSWORD);
    expect(right.status).toBe(429);
    expect(await errorCode(right)).toBe("rate-limited");
  });

  it("leaves the emailed code working for a locked address", async () => {
    const email = uniqueEmail();
    const created = await signUpWithPassword(email, PASSWORD);
    for (let attempt = 0; attempt < 10; attempt += 1) await login(email, `wrong ${attempt} again`);
    expect((await login(email, PASSWORD)).status).toBe(429);

    const session = await signUpByCode(email);
    expect(session.userId).toBe(created.userId);
  });

  it("answers the same for an address with no account, lock included", async () => {
    const nobody = uniqueEmail();

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await login(nobody, `wrong guess number ${attempt}`);
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe("invalid-credentials");
    }
    expect((await login(nobody, PASSWORD)).status).toBe(429);
  });

  it("does not count right passwords", async () => {
    const email = uniqueEmail();
    await signUpWithPassword(email, PASSWORD);

    for (let attempt = 0; attempt < 12; attempt += 1) {
      expect((await login(email, PASSWORD)).status).toBe(200);
    }
  });

  it("does not let one address's wrong guesses lock another", async () => {
    const guessed = uniqueEmail();
    const bystander = uniqueEmail();
    await signUpWithPassword(bystander, PASSWORD);

    for (let attempt = 0; attempt < 10; attempt += 1)
      await login(guessed, `wrong ${attempt} again`);

    expect((await login(bystander, PASSWORD)).status).toBe(200);
  });

  it("counts a wrong current password in Settings towards the same lock", async () => {
    const email = uniqueEmail();
    const session = await signUpWithPassword(email, PASSWORD);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await setPassword(session.accessToken, {
        password: OTHER_PASSWORD,
        currentPassword: `wrong guess number ${attempt}`,
      });
      expect(response.status).toBe(403);
    }

    // A stolen session is not a way around the limit on guessing.
    const locked = await setPassword(session.accessToken, {
      password: OTHER_PASSWORD,
      currentPassword: PASSWORD,
    });
    expect(locked.status).toBe(429);
    expect((await login(email, PASSWORD)).status).toBe(429);
  });
});

describe("the review account's code (ADR 0008) never sets a password", () => {
  it("signs in and ignores the password it was sent", async () => {
    // Set for the test environment in vitest.config.ts.
    const reviewEmail = "play-review@dielys.test";
    const response = await post("/auth/magic/verify-code", {
      email: reviewEmail,
      code: "202609141234",
      deviceId: "device-a",
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
    const session = (await response.json()) as TokenPair;

    expect(await hasPassword(session.accessToken)).toBe(false);
    expect((await login(reviewEmail, PASSWORD)).status).toBe(401);
  });
});
