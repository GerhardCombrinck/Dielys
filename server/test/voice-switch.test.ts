import { env, SELF } from "cloudflare:test";
import type { TokenPair } from "@dielys/protocol";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

/**
 * `VOICE_CLEANUP=off` (ADR 0016) is how voice input is switched off for every
 * app version at once: `wrangler.jsonc` sets it for dev and prod. The handlers
 * must refuse before they read the upload, so that no recording and no list
 * content goes anywhere. The AI binding here is a stand-in that fails the test
 * if it is ever called.
 */

const ADMIN = "test-admin-token-not-used-anywhere-real";
const PASSWORD = "a-generated-password-long-enough";

async function signedIn(): Promise<string> {
  const email = `voice-off-${crypto.randomUUID()}@dielys.test`;
  const headers = { "content-type": "application/json", "CF-Connecting-IP": "2001:db8::f1" };
  const made = await SELF.fetch("https://dielys.test/admin/users", {
    method: "POST",
    headers: { ...headers, Authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(made.status).toBe(201);
  const login = await SELF.fetch("https://dielys.test/auth/login", {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password: PASSWORD, deviceId: crypto.randomUUID() }),
  });
  return ((await login.json()) as TokenPair).accessToken;
}

let aiCalls = 0;
const AI = {
  run: async () => {
    aiCalls += 1;
    return { text: "" };
  },
} as unknown as Ai;

async function post(path: string, token: string, switchValue: string | undefined) {
  const request = new Request(`https://dielys.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    // Not a valid request: with voice on, the handler gets as far as saying so.
    body: JSON.stringify({}),
  });
  const on = { ...env, AI };
  return worker.fetch(
    request,
    switchValue === undefined ? on : { ...on, VOICE_CLEANUP: switchValue },
  );
}

describe("the voice off switch", () => {
  for (const path of ["/voice/command", "/voice/cleanup"]) {
    it(`${path} answers 503 when switched off, and reads the request when on`, async () => {
      const token = await signedIn();
      expect((await post(path, token, "off")).status).toBe(503);
      expect((await post(path, token, undefined)).status).toBe(400);
      expect(aiCalls).toBe(0);
    });
  }
});
