import { env, SELF } from "cloudflare:test";
import {
  type AccountSignal,
  MAX_ACCOUNT_SOCKETS_PER_USER,
  type TokenPair,
  type WsTicketResponse,
} from "@dielys/protocol";
import { describe, expect, it } from "vitest";
import { usersRoom } from "../src/do/rooms.js";

/**
 * The account socket (ADR 0017) through the real Worker, UsersRoom and
 * ListRoom (H1): who may open one, what it is sent, and — the part that is a
 * rule rather than a feature — who it is *not* sent to.
 */

const ADMIN = "test-admin-token-not-used-anywhere-real";
const PASSWORD = "a-generated-password-long-enough";

let addresses = 0;
function nextAddress(): string {
  addresses += 1;
  return `2001:db8:5::${addresses.toString(16)}`;
}

async function send(
  method: "POST" | "DELETE",
  path: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "CF-Connecting-IP": nextAddress(),
  };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return SELF.fetch(`https://dielys.test${path}`, {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body) : null,
  });
}

const post = (path: string, body: unknown, token?: string) => send("POST", path, body, token);

interface Account {
  userId: string;
  email: string;
}

async function createAccount(): Promise<Account> {
  const email = `signals-${crypto.randomUUID()}@dielys.test`;
  const response = await post("/admin/users", { email, password: PASSWORD }, ADMIN);
  expect(response.status).toBe(201);
  return { userId: ((await response.json()) as { userId: string }).userId, email };
}

async function login(account: Account, deviceId: string): Promise<TokenPair> {
  const response = await post("/auth/login", {
    email: account.email,
    password: PASSWORD,
    deviceId,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPair;
}

async function claim(listId: string, token: string): Promise<void> {
  expect((await post(`/lists/${listId}`, {}, token)).status).toBe(200);
}

/** One task write, as the outbox sends it. `deviceId` is the body's, which is
 * what a change is attributed to. */
async function addTask(listId: string, token: string, deviceId: string): Promise<void> {
  const response = await post(
    `/lists/${listId}/mutate`,
    {
      type: "mutate",
      protocolVersion: 2,
      listId,
      entityType: "task",
      entityId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      deviceId,
      patch: { title: "Melk", position: "a0" },
    },
    token,
  );
  expect(response.status).toBe(200);
}

function upgrade(query: string, headers: Record<string, string> = {}): Promise<Response> {
  return SELF.fetch(`https://dielys.test/auth/signals${query}`, {
    headers: { Upgrade: "websocket", ...headers },
  });
}

/** An open account socket plus a queue, so a test can await the next signal. */
function listen(response: Response) {
  expect(response.status).toBe(101);
  const ws = response.webSocket;
  if (!ws) throw new Error("no websocket on upgrade response");
  ws.accept();

  const received: string[] = [];
  const waiters: Array<(raw: string) => void> = [];
  ws.addEventListener("message", (event) => {
    const raw = String(event.data);
    const waiter = waiters.shift();
    if (waiter) waiter(raw);
    else received.push(raw);
  });
  const closed = new Promise<{ code: number }>((resolve) => {
    ws.addEventListener("close", (event) => resolve({ code: event.code }));
  });

  const nextRaw = (): Promise<string> => {
    const buffered = received.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    return new Promise((resolve) => waiters.push(resolve));
  };
  return {
    ws,
    closed,
    nextRaw,
    next: async (): Promise<AccountSignal> => JSON.parse(await nextRaw()) as AccountSignal,
  };
}

/** The way a phone, or a test, opens one: the access token on the upgrade. */
async function listenAs(token: string) {
  return listen(await upgrade("", { Authorization: `Bearer ${token}` }));
}

describe("account socket — who may open one (ADR 0017)", () => {
  it("opens for a browser on a ticket alone, with no Authorization header", async () => {
    const account = await createAccount();
    const tokens = await login(account, "browser");
    const minted = await post("/auth/ws-ticket", {}, tokens.accessToken);
    const { ticket } = (await minted.json()) as WsTicketResponse;

    const response = await upgrade(`?ticket=${ticket}`);
    expect(response.status).toBe(101);
    response.webSocket?.accept();
    response.webSocket?.close();

    // Single use, like every ticket (ADR 0009).
    expect((await upgrade(`?ticket=${ticket}`)).status).toBe(401);
  });

  it("opens on a bearer token", async () => {
    const tokens = await login(await createAccount(), "phone");
    const response = await upgrade("", { Authorization: `Bearer ${tokens.accessToken}` });
    expect(response.status).toBe(101);
    response.webSocket?.accept();
    response.webSocket?.close();
  });

  it("refuses a caller with nothing, a made-up ticket, and a bad token", async () => {
    expect((await upgrade("")).status).toBe(401);
    expect((await upgrade("?ticket=nobody-minted-this")).status).toBe(401);
    expect((await upgrade("", { Authorization: "Bearer not-a-token" })).status).toBe(401);
  });

  it("never takes the account from the caller's own query string", async () => {
    // The Worker builds the object's URL from nothing; a `userId` typed onto
    // the public one is not a credential and must not become one.
    const victim = await createAccount();
    const response = await upgrade(`?userId=${victim.userId}&deviceId=attacker`);
    expect(response.status).toBe(401);
  });

  it("is an upgrade and nothing else", async () => {
    const tokens = await login(await createAccount(), "phone");
    const plain = await SELF.fetch("https://dielys.test/auth/signals", {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(plain.status).toBe(426);
  });

  it("refuses one socket more than an account may hold", async () => {
    const tokens = await login(await createAccount(), "browser");
    const open: WebSocket[] = [];
    for (let i = 0; i < MAX_ACCOUNT_SOCKETS_PER_USER; i += 1) {
      open.push((await listenAs(tokens.accessToken)).ws);
    }

    const extra = await upgrade("", { Authorization: `Bearer ${tokens.accessToken}` });
    expect(extra.status).toBe(429);

    for (const ws of open) ws.close();
  });
});

describe("account socket — list-changed (ADR 0017)", () => {
  it("tells another device of the account, with the list and seq and nothing else", async () => {
    const account = await createAccount();
    const phone = await login(account, "phone");
    const browser = await login(account, "browser");
    const listId = crypto.randomUUID();
    await claim(listId, phone.accessToken);

    const socket = await listenAs(browser.accessToken);
    await addTask(listId, phone.accessToken, "phone");

    const signal = await socket.next();
    // The complete key set: a signal names what moved, never what it moved to.
    expect(signal).toEqual({ type: "list-changed", listId, seq: 1 });
    socket.ws.close();
  });

  it("does not tell the device that made the write", async () => {
    const account = await createAccount();
    const phone = await login(account, "phone");
    const browser = await login(account, "browser");
    const listId = crypto.randomUUID();
    await claim(listId, phone.accessToken);

    const socket = await listenAs(browser.accessToken);
    // The browser's own edit, then the phone's. Only the second is news to it,
    // so the first thing it hears must be seq 2.
    await addTask(listId, browser.accessToken, "browser");
    await addTask(listId, phone.accessToken, "phone");

    expect(await socket.next()).toEqual({ type: "list-changed", listId, seq: 2 });
    socket.ws.close();
  });

  it("tells the other person on a shared list", async () => {
    const owner = await createAccount();
    const partner = await createAccount();
    const ownerPhone = await login(owner, "owner-phone");
    const partnerBrowser = await login(partner, "partner-browser");
    const listId = crypto.randomUUID();
    await claim(listId, ownerPhone.accessToken);
    await usersRoom(env).addMembership(partner.userId, listId, "member", Date.now());

    const socket = await listenAs(partnerBrowser.accessToken);
    await addTask(listId, ownerPhone.accessToken, "owner-phone");

    expect(await socket.next()).toEqual({ type: "list-changed", listId, seq: 1 });
    socket.ws.close();
  });

  it("says nothing about a list to somebody who is not on it", async () => {
    const owner = await createAccount();
    const stranger = await createAccount();
    const ownerPhone = await login(owner, "owner-phone");
    const strangerBrowser = await login(stranger, "stranger-browser");
    const strangerPhone = await login(stranger, "stranger-phone");
    const ownersList = crypto.randomUUID();
    const strangersList = crypto.randomUUID();
    await claim(ownersList, ownerPhone.accessToken);
    await claim(strangersList, strangerPhone.accessToken);

    const socket = await listenAs(strangerBrowser.accessToken);
    await addTask(ownersList, ownerPhone.accessToken, "owner-phone");
    await addTask(strangersList, strangerPhone.accessToken, "stranger-phone");

    // The first thing heard is the stranger's own list, not the owner's.
    expect(await socket.next()).toEqual({ type: "list-changed", listId: strangersList, seq: 1 });
    socket.ws.close();
  });

  it("stops telling a member the moment they are taken off the list", async () => {
    const owner = await createAccount();
    const partner = await createAccount();
    const ownerPhone = await login(owner, "owner-phone");
    const partnerBrowser = await login(partner, "partner-browser");
    const partnerPhone = await login(partner, "partner-phone");
    const shared = crypto.randomUUID();
    const partnersOwn = crypto.randomUUID();
    await claim(shared, ownerPhone.accessToken);
    await claim(partnersOwn, partnerPhone.accessToken);
    await usersRoom(env).addMembership(partner.userId, shared, "member", Date.now());

    // Connected while still a member: the socket was opened with access.
    const socket = await listenAs(partnerBrowser.accessToken);

    const removed = await send(
      "DELETE",
      `/lists/${shared}/members/${partner.userId}`,
      undefined,
      ownerPhone.accessToken,
    );
    expect(removed.status).toBe(200);
    expect(await socket.next()).toEqual({ type: "memberships-changed" });

    await addTask(shared, ownerPhone.accessToken, "owner-phone");
    await addTask(partnersOwn, partnerPhone.accessToken, "partner-phone");

    // Recipients are read from the memberships as they stand at send time, so
    // the shared list's change never arrives; the next signal is the own list.
    expect(await socket.next()).toEqual({ type: "list-changed", listId: partnersOwn, seq: 1 });
    socket.ws.close();
  });
});

describe("account socket — memberships-changed (ADR 0017)", () => {
  it("tells the account's other devices about a list made elsewhere, not the one that made it", async () => {
    const account = await createAccount();
    const phone = await login(account, "phone");
    const browser = await login(account, "browser");

    const onBrowser = await listenAs(browser.accessToken);
    const onPhone = await listenAs(phone.accessToken);

    const first = crypto.randomUUID();
    await claim(first, phone.accessToken);
    expect(await onBrowser.next()).toEqual({ type: "memberships-changed" });

    // The phone made `first` and must have heard nothing about it. Every signal
    // reads the same, so count them: after the browser makes a list too, the
    // phone's socket holds exactly one, and then the answer to its own ping.
    await claim(crypto.randomUUID(), browser.accessToken);
    expect(await onPhone.next()).toEqual({ type: "memberships-changed" });
    onPhone.ws.send("ping");
    expect(await onPhone.nextRaw()).toBe("pong");

    onBrowser.ws.close();
    onPhone.ws.close();
  });

  it("tells everybody on a list when somebody joins it", async () => {
    const owner = await createAccount();
    const partner = await createAccount();
    const ownerBrowser = await login(owner, "owner-browser");
    const partnerBrowser = await login(partner, "partner-browser");
    const listId = crypto.randomUUID();
    await claim(listId, ownerBrowser.accessToken);

    const onOwner = await listenAs(ownerBrowser.accessToken);
    const onPartner = await listenAs(partnerBrowser.accessToken);
    await usersRoom(env).addMembership(partner.userId, listId, "member", Date.now());

    // The owner's member count moved; the partner has a new list.
    expect(await onOwner.next()).toEqual({ type: "memberships-changed" });
    expect(await onPartner.next()).toEqual({ type: "memberships-changed" });
    onOwner.ws.close();
    onPartner.ws.close();
  });

  it("carries a list order set on another device", async () => {
    const account = await createAccount();
    const phone = await login(account, "phone");
    const browser = await login(account, "browser");
    const listId = crypto.randomUUID();
    await claim(listId, phone.accessToken);

    const socket = await listenAs(browser.accessToken);
    const moved = await post(
      "/auth/memberships/position",
      { listId, position: "a0" },
      phone.accessToken,
    );
    expect(moved.status).toBe(200);

    expect(await socket.next()).toEqual({ type: "memberships-changed" });
    socket.ws.close();
  });
});

describe("account socket — lifetime (ADR 0017)", () => {
  it("answers ping without a signal being sent", async () => {
    const tokens = await login(await createAccount(), "browser");
    const socket = await listenAs(tokens.accessToken);
    socket.ws.send("ping");
    expect(await socket.nextRaw()).toBe("pong");
    socket.ws.close();
  });

  it("is closed when its account is deleted", async () => {
    const tokens = await login(await createAccount(), "browser");
    const socket = await listenAs(tokens.accessToken);

    const deleted = await send("DELETE", "/account", undefined, tokens.accessToken);
    expect(deleted.status).toBe(204);

    expect((await socket.closed).code).toBe(1008);
  });
});
