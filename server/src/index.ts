/**
 * Worker entry. Routing and auth only, no business logic (D1) — authenticate,
 * resolve which DO to talk to, forward.
 */
import type { ErrorCode, MembershipRole, VoiceAction } from "@dielys/protocol";
import { authenticate, authorizeAdmin, authorizeListAccess } from "./auth/authorize.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  bearerToken,
  isUsableSigningKey,
  signAccessToken,
  verifyInviteToken,
} from "./auth/jwt.js";
import { clientAddress, clientKey } from "./auth/ratelimit.js";
import { ListRoom } from "./do/ListRoom.js";
import { listRoom, usersRoom } from "./do/rooms.js";
import { UsersRoom } from "./do/UsersRoom.js";
import { obscureEmail } from "./domain/redact.js";
import {
  parseJson,
  validateAcceptInviteRequest,
  validateConfirmAccountDeletionRequest,
  validateCreateInviteRequest,
  validateCreateUserRequest,
  validateLoginRequest,
  validateRefreshRequest,
  validateRegisterDeviceRequest,
  validateRequestAccountDeletionRequest,
  validateRequestMagicLinkRequest,
  validateSetListNotifyRequest,
  validateSetListPositionRequest,
  validateSetPasswordRequest,
  validateSyncSettingsPatch,
  validateVerifyMagicCodeRequest,
  validateVerifyMagicLinkRequest,
} from "./domain/validate.js";
import {
  applyCorrections,
  buildCommandPrompt,
  buildVoicePrompt,
  fallbackActions,
  instantMatch,
  normalise as normaliseVoiceText,
  parseCommand,
  tidy,
  traceable,
  validateVoiceCleanupRequest,
  validateVoiceCommandRequest,
  validateVoiceCorrectionRecord,
  whisperPrompt,
} from "./domain/voice.js";
import { log } from "./lib/log.js";

export { ListRoom, UsersRoom };

/** `/lists/{listId}/{action}` — the only shape that reaches a ListRoom. */
const LIST_ROUTE = /^\/lists\/([^/]+)\/(ws|changes|mutate)$/;
/** `/lists/{listId}` — claim or invite, handled by the Worker itself. */
const LIST_ROOT_ROUTE = /^\/lists\/([^/]+)$/;
const INVITE_ROUTE = /^\/lists\/([^/]+)\/invite$/;
/** `/lists/{listId}/members` — who is on it (#60). */
const MEMBERS_ROUTE = /^\/lists\/([^/]+)\/members$/;
/** `/lists/{listId}/members/{userId}` — take one person off it (#60). */
const MEMBER_ROUTE = /^\/lists\/([^/]+)\/members\/([^/]+)$/;
/** `/admin/users/{userId}` — erase one account from the admin page. */
const ADMIN_USER_ROUTE = /^\/admin\/users\/([^/]+)$/;

/**
 * Bearer-token auth (L1), not cookies — nothing here is sent automatically by
 * a browser the way a cookie is, so a page on another origin gains nothing
 * from a permissive origin that it would not already need the token itself
 * to get. A deployed `web/` is same-origin with this Worker (both served
 * from here — see scripts/build-web-public.sh), but `npm run dev`'s Vite
 * server (localhost:5173) is not, and needs this to reach a real deployment.
 */
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const response = await handle(request, env);
    // A WebSocket upgrade (101) carries a `webSocket` the runtime attaches to
    // this exact Response object — reconstructing it to add headers would
    // lose that. CORS does not apply to the upgrade itself in any case.
    if (response.status === 101) return response;

    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
} satisfies ExportedHandler<Env>;

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // D3: one clock reading per request, passed down.
  const now = Date.now();

  try {
    if (url.pathname === "/health") {
      return Response.json({ ok: true, environment: env.ENVIRONMENT });
    }

    // Served ahead of the signing-key gate below: Android's App Link
    // verifier fetches this before anyone has a session, and it carries no
    // user content (ADR 0005) — there is nothing for the gate to protect.
    if (url.pathname === "/.well-known/assetlinks.json") {
      return Response.json(androidAssetLinks(env));
    }

    // The home page (ADR 0018). Ahead of the signing-key gate for the same
    // reason as the two above: a static page with nothing behind it to guard.
    if (url.pathname === "/" && isPageRequest(request) && webOriginFor(url, env) !== null) {
      return await env.ASSETS.fetch(new URL(HOME_PAGE, request.url));
    }

    // Fail closed on a missing or weak signing key. Without this the Worker
    // would sign and verify tokens with the literal string "undefined" —
    // valid-looking sessions anyone could forge. A deployment that has not
    // had `wrangler secret put JWT_SIGNING_KEY` run against it must serve
    // nothing but /health.
    if (!isUsableSigningKey(env.JWT_SIGNING_KEY)) {
      log("error", "worker.signing-key.unusable", { path: url.pathname });
      return errorResponse("internal", 503);
    }

    switch (url.pathname) {
      case "/auth/login":
        return await handleLogin(request, env, now);
      case "/auth/magic/request":
        return await handleRequestMagicLink(request, env, now);
      case "/auth/magic/verify":
        return await handleVerifyMagicLink(request, env, now);
      case "/auth/magic/verify-code":
        return await handleVerifyMagicCode(request, env, now);
      case "/auth/magic/status":
        return await handleMagicLinkStatus(request, env, url, now);
      case "/magic":
        return await spaShell(env, request);
      case "/invite":
        return await spaShell(env, request);
      case "/auth/refresh":
        return await handleRefresh(request, env, now);
      case "/auth/memberships":
        return await handleMemberships(request, env);
      case "/auth/memberships/position":
        return await handleSetListPosition(request, env);
      case "/auth/memberships/notify":
        return await handleSetListNotify(request, env);
      case "/auth/ws-ticket":
        return await handleMintWsTicket(request, env, now);
      case "/auth/signals":
        return await handleSignals(request, env, url, now);
      case "/auth/password":
        return await handlePassword(request, env, now);
      case "/auth/sync-settings":
        return await handleSyncSettings(request, env);
      case "/voice/corrections":
        return await handleVoiceCorrections(request, env, now);
      case "/voice/command":
        return await handleVoiceCommand(request, env);
      case "/voice/cleanup":
        return await handleVoiceCleanup(request, env);
      case "/devices/token":
        return await handleRegisterDevice(request, env, now);
      case "/admin/users":
        return await handleCreateUser(request, env, now);
      case "/admin/stats":
        return await handleAdminStats(request, env);
      case "/invites/accept":
        return await handleAcceptInvite(request, env, now);
      case "/account":
        return await handleDeleteAccount(request, env);
      case "/account/deletion/request":
        return await handleRequestAccountDeletion(request, env, url, now);
      case "/account/deletion/confirm":
        return await handleConfirmAccountDeletion(request, env, now);
    }

    const adminUser = ADMIN_USER_ROUTE.exec(url.pathname);
    if (adminUser !== null) {
      return await handleAdminDeleteUser(request, env, decodeURIComponent(adminUser[1] as string));
    }

    const invite = INVITE_ROUTE.exec(url.pathname);
    if (invite !== null) {
      return await handleCreateInvite(request, env, decodeURIComponent(invite[1] as string), now);
    }

    // Both ahead of LIST_ROUTE, which only knows ws/changes/mutate and would
    // answer these with a 404 before they were ever tried.
    const members = MEMBERS_ROUTE.exec(url.pathname);
    if (members !== null) {
      return await handleListMembers(request, env, decodeURIComponent(members[1] as string));
    }

    const member = MEMBER_ROUTE.exec(url.pathname);
    if (member !== null) {
      return await handleRemoveMember(
        request,
        env,
        decodeURIComponent(member[1] as string),
        decodeURIComponent(member[2] as string),
      );
    }

    const claim = LIST_ROOT_ROUTE.exec(url.pathname);
    if (claim !== null) {
      // GET here is a browser opening a list, `web/`'s own ListPage.tsx
      // route — the Worker action of the same shape (claim/invite by QR
      // code) is POST-only (handleClaimList).
      if (request.method === "GET") return await spaShell(env, request);
      return await handleClaimList(request, env, decodeURIComponent(claim[1] as string), now);
    }

    const route = LIST_ROUTE.exec(url.pathname);
    if (route === null) {
      // Anything else a browser GETs — /settings, a nonsense path — is the
      // web client's own job to make sense of (or fall back to, per
      // App.tsx's default route). Not GET means whatever reached here is not
      // a browser navigation and 404 is the honest answer.
      if (request.method === "GET") return await spaShell(env, request);
      return errorResponse("malformed", 404);
    }

    // Checked by the regex: groups 1 and 2 exist whenever it matches.
    const listId = decodeURIComponent(route[1] as string);
    const action = route[2] as string;

    const auth = await authorizeListAccess(
      request,
      env,
      listId,
      action === "ws" ? { url, now } : undefined,
    );
    if (!auth.ok) {
      log("info", "worker.denied", { listId, action, code: auth.code });
      return errorResponse(auth.code, auth.status);
    }

    const stub = listRoom(env, listId);
    return await stub.fetch(
      doRequest(
        request,
        url,
        listId,
        action,
        auth.value.membership.role,
        auth.value.principal.userId,
        // A ticket's bound device id is trustworthy; a client-supplied
        // ?deviceId= alongside a bearer token is not cross-checked against
        // the token today and this does not change that (out of scope).
        auth.value.viaTicket ? auth.value.principal.deviceId : undefined,
      ),
    );
  } catch (error) {
    // D4: never leak a stack or an internal message to a client.
    log("error", "worker.unhandled", { path: url.pathname, error: String(error) });
    return errorResponse("internal", 500);
  }
}

// --- auth routes ----------------------------------------------------------

/**
 * The caller, as the rate limiter sees them: a keyed hash of the address, never
 * the address (D4, ADR 0004). One HMAC, against PBKDF2's ten thousand rounds.
 */
async function bucketKey(request: Request, env: Env): Promise<string> {
  return clientKey(clientAddress(request), env.JWT_SIGNING_KEY);
}

async function handleLogin(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const login = validateLoginRequest(body);
  if (!login.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).login(
    login.value.email,
    login.value.password,
    login.value.deviceId,
    await bucketKey(request, env),
    now,
  );
  if (!result.ok) {
    // Never log the email — user content (D4). Never distinguish "no such
    // account" from "wrong password" in the response.
    log("info", "worker.login.rejected", { code: result.code });
    return errorResponse(result.code, result.code === "rate-limited" ? 429 : 401);
  }

  return Response.json(
    await tokenPair(result.value.userId, login.value.deviceId, result.value.refreshToken, env, now),
  );
}

/**
 * Fails closed the same way `isUsableSigningKey` does (ADR 0005): a
 * deployment with no Brevo credential configured must refuse `/auth/magic/*`
 * outright rather than let `UsersRoom` discover it mid-request, after the
 * rate limiters have already spent the caller's budget on a request that was
 * always going to fail.
 */
export function isUsableEmailConfig(env: Env): boolean {
  return (
    typeof env.BREVO_API_KEY === "string" &&
    env.BREVO_API_KEY.length > 0 &&
    typeof env.EMAIL_FROM === "string" &&
    env.EMAIL_FROM.length > 0
  );
}

/** `POST /auth/magic/request` (ADR 0005). Public, like registration — asking
 * for a link is not itself a sign of anything, and the response never
 * reveals whether the address has an account. */
async function handleRequestMagicLink(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);
  if (!isUsableEmailConfig(env)) {
    log("error", "worker.magiclink.unconfigured", {});
    return errorResponse("internal", 503);
  }

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateRequestMagicLinkRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).requestMagicLink(
    parsed.value.email,
    await bucketKey(request, env),
    now,
    parsed.value.purpose,
  );
  if (!result.ok) {
    log("info", "worker.magiclink.request.rejected", { code: result.code });
    return errorResponse(result.code, magicRequestStatus(result.code));
  }
  return Response.json(result.value);
}

function magicRequestStatus(code: ErrorCode): number {
  if (code === "rate-limited") return 429;
  return code === "internal" ? 503 : 400;
}

/**
 * `POST /auth/magic/verify` (ADR 0005). Creates the account on first use and
 * signs in on every use after, in one call. This and the code are the only
 * public ways an account begins (ADR 0020).
 */
async function handleVerifyMagicLink(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateVerifyMagicLinkRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).verifyMagicLink(
    parsed.value.token,
    parsed.value.deviceId,
    await bucketKey(request, env),
    now,
    parsed.value.password,
  );
  if (!result.ok) {
    log("info", "worker.magiclink.verify.rejected", { code: result.code });
    return errorResponse(result.code, magicVerifyStatus(result.code));
  }

  return Response.json(
    await tokenPair(
      result.value.userId,
      parsed.value.deviceId,
      result.value.refreshToken,
      env,
      now,
    ),
  );
}

/**
 * `POST /auth/magic/verify-code` (ADR 0008) — the code from the same email,
 * for when the link cannot be tapped on the phone. Signs in exactly as
 * `/auth/magic/verify` does.
 */
async function handleVerifyMagicCode(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateVerifyMagicCodeRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).verifyMagicCode(
    parsed.value.email,
    parsed.value.code,
    parsed.value.deviceId,
    await bucketKey(request, env),
    now,
    parsed.value.password,
  );
  if (!result.ok) {
    log("info", "worker.magiccode.verify.rejected", { code: result.code });
    return errorResponse(result.code, magicVerifyStatus(result.code));
  }

  return Response.json(
    await tokenPair(
      result.value.userId,
      parsed.value.deviceId,
      result.value.refreshToken,
      env,
      now,
    ),
  );
}

function magicVerifyStatus(code: ErrorCode): number {
  if (code === "rate-limited") return 429;
  if (code === "invalid-token" || code === "token-expired") return 401;
  return 400;
}

/** Longer than `generateRefreshToken` ever produces (43 chars, unpadded
 * base64url of 32 bytes) — bounded at the boundary (F3) without needing to
 * know that length exactly. */
const MAX_REQUEST_ID_LENGTH = 128;

/**
 * `GET /auth/magic/status?requestId=…` (ADR 0005 follow-up). Unauthenticated
 * like the rest of `/auth/magic/*` — there is no session yet — and answers
 * `{ delivered: false }` for anything it cannot make sense of rather than an
 * error, the same shape `magicLinkStatus` itself uses.
 */
async function handleMagicLinkStatus(
  request: Request,
  env: Env,
  url: URL,
  now: number,
): Promise<Response> {
  if (request.method !== "GET") return errorResponse("malformed", 405);

  const requestId = url.searchParams.get("requestId");
  if (requestId === null || requestId.length === 0 || requestId.length > MAX_REQUEST_ID_LENGTH) {
    return errorResponse("malformed", 400);
  }

  const result = await usersRoom(env).magicLinkStatus(
    requestId,
    await bucketKey(request, env),
    now,
  );
  return Response.json(result);
}

/** Package names of the release app and the debug build (`applicationIdSuffix
 * ".debug"`, so it can sit beside a release install) — public (they are the
 * app's own ids, already in `android/app/build.gradle.kts`), so constants
 * rather than secrets. Magic links from dev and prod both point at
 * `https://dielys.com`, so this one file has to vouch for both. */
const ANDROID_PACKAGE_NAMES = ["za.co.dielys", "za.co.dielys.debug"];

/**
 * `GET /.well-known/assetlinks.json` (ADR 0005) — what makes `https://dielys.com`
 * links (magic-link sign-in at `/magic`, list invites at `/invite`) Android App
 * Links instead of ordinary URLs. `handle_all_urls` below covers the whole
 * domain, so this one file authorizes both paths — Android fetches it once to
 * confirm the site endorses the app before it will open links from this
 * domain without asking.
 *
 * `ANDROID_CERT_SHA256_FINGERPRINTS` is comma-separated SHA-256 fingerprints
 * of the app's signing certificate(s) — public once published here, but not
 * yet known to this Worker until the release keystore's fingerprint is
 * generated and set (`wrangler secret put`). Absent, this still answers a
 * well-formed document with no fingerprints, which Android correctly treats
 * as "not verified" rather than the Worker throwing.
 */
function androidAssetLinks(env: Env): unknown[] {
  const raw = env.ANDROID_CERT_SHA256_FINGERPRINTS;
  const fingerprints =
    typeof raw === "string" && raw.trim().length > 0 ? raw.split(",").map((fp) => fp.trim()) : [];
  return ANDROID_PACKAGE_NAMES.map((packageName) => ({
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: packageName,
      sha256_cert_fingerprints: fingerprints,
    },
  }));
}

/** `server/public-static/home.html`, as the assets layer names it
 * (`html_handling: drop-trailing-slash` in wrangler.jsonc). */
const HOME_PAGE = "/home";

function isPageRequest(request: Request): boolean {
  return request.method === "GET" || request.method === "HEAD";
}

/**
 * The origin the web client lives on, when this request arrived on the *other*
 * host — the public site, `APP_BASE_URL`'s (ADR 0018). Null everywhere else:
 * on the web client's own host, on a deployment with one host for both (dev's
 * workers.dev address, `wrangler dev`, the tests' made-up host), and when
 * `WEB_BASE_URL` is missing or not a URL, so a misconfigured deployment
 * behaves as it did before the two were split instead of redirecting into
 * nothing.
 *
 * Only pages are split by host. The API answers the same on both: the Android
 * app was built against `APP_BASE_URL` and the web client calls its own origin.
 */
export function webOriginFor(
  url: URL,
  env: Pick<Env, "APP_BASE_URL" | "WEB_BASE_URL">,
): string | null {
  if (typeof env.WEB_BASE_URL !== "string" || env.WEB_BASE_URL.length === 0) return null;
  let site: URL;
  let web: URL;
  try {
    site = new URL(env.APP_BASE_URL);
    web = new URL(env.WEB_BASE_URL);
  } catch {
    return null;
  }
  if (web.host === site.host || url.host !== site.host) return null;
  return web.origin;
}

/**
 * The web client's shell for a browser GET this Worker does not otherwise
 * recognise: `/magic`, `/invite` (also reached from Android's App Link
 * fallback — the domain not yet verified, or opened without Dielys
 * installed), `/settings`, `/lists/{id}`, and anything else that falls
 * through every route below. `server/wrangler.jsonc`'s assets layer already
 * tried a matching static file before the Worker ran at all (F1's routing
 * comment there); this is `web/dist/index.html`, and `web/src/router.tsx`
 * takes it from here.
 *
 * On the public site's host the client is not served at all: the browser is
 * sent to the same path on the client's own origin, query string and all, so
 * an emailed `/magic?token=…` or `/invite?t=…` link, an old bookmark and a
 * list's address all still arrive (ADR 0018). 302, not 301: a browser caches a
 * permanent redirect for good, which would outlive a change of mind about
 * where the client lives.
 */
async function spaShell(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const webOrigin = webOriginFor(url, env);
  if (webOrigin !== null) {
    return new Response(null, {
      status: 302,
      headers: {
        location: `${webOrigin}${url.pathname}${url.search}`,
        // The address may carry a single-use token; nothing should keep it.
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }
  return env.ASSETS.fetch(new URL("/index.html", request.url));
}

async function handleRefresh(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const refresh = validateRefreshRequest(body);
  if (!refresh.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).rotateRefreshToken(
    refresh.value.refreshToken,
    refresh.value.deviceId,
    await bucketKey(request, env),
    now,
  );
  if (!result.ok) return errorResponse(result.code, result.code === "rate-limited" ? 429 : 401);

  return Response.json(
    await tokenPair(
      result.value.userId,
      refresh.value.deviceId,
      result.value.refreshToken,
      env,
      now,
    ),
  );
}

/** Small and fast; the bake-off picks the final model (docs/VOICE.md). */
const VOICE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8";
const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
const WHISPER_TIMEOUT_MS = 6000;
const VOICE_TIMEOUT_MS = 2500;

/**
 * Speech to text. "turbo" is what ships: Whisper large-v3-turbo, greedy, with the
 * person's items as its prompt. The others exist for the dev benchmark only.
 */
async function transcribe(
  ai: Ai,
  variant: string,
  audio: string,
  language: string,
  words: string[],
): Promise<string> {
  switch (variant) {
    case "turbo": {
      const result = (await ai.run(WHISPER_MODEL, {
        audio,
        language,
        task: "transcribe",
        initial_prompt: whisperPrompt(words),
        // Greedy decoding: much faster than the default five beams on a short clip.
        beam_size: 1,
        condition_on_previous_text: false,
      })) as { text?: string };
      return result.text ?? "";
    }
    // About 7x faster than Turbo on English but refuses Afrikaans (benchmark,
    // 2026-11-01). Kept to retry English with key terms passed properly.
    case "nova3": {
      const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
      const result = (await ai.run(
        "@cf/deepgram/nova-3" as never,
        {
          audio: { body: new Response(bytes).body, contentType: "audio/wav" },
          language,
          smart_format: true,
          keyterm: words.slice(0, 20).join(" "),
        } as never,
      )) as {
        results?: { channels?: { alternatives?: { transcript?: string }[] }[] };
      };
      return result.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
    }
    default:
      throw new Error(`unknown stt ${variant}`);
  }
}

/** A `Server-Timing` header value: `auth;dur=3, whisper;dur=410`. */
function serverTiming(stages: Record<string, number>): string {
  return Object.entries(stages)
    .map(([name, ms]) => `${name};dur=${ms}`)
    .join(", ");
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return await Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

/**
 * `POST /voice/cleanup` (ADR 0016). Access token only: no `UsersRoom` call, no
 * list touched, because a Durable Object round trip would cost the most of
 * anything here (ADR 0001). With `audio` it first transcribes with Whisper, then
 * matches the person's own items, then asks the small model. Logs carry timings
 * and outcomes, never the text or the audio (D4).
 */
async function handleVoiceCleanup(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);
  if (env.VOICE_CLEANUP === "off" || env.AI === undefined) return errorResponse("internal", 503);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const parsed = validateVoiceCleanupRequest(body);
  if (!parsed.ok) {
    // The field name only, never its value (D4).
    log("warn", "voice.cleanup.malformed", { field: parsed.reason });
    return errorResponse("malformed", 400);
  }
  const req = parsed.value;

  const started = Date.now();
  let heard: string | undefined;
  if (req.audio !== undefined) {
    try {
      const result = (await withTimeout(
        env.AI.run(WHISPER_MODEL, {
          audio: req.audio,
          language: req.language,
          task: "transcribe",
          initial_prompt: whisperPrompt(req.dictionary),
        }),
        WHISPER_TIMEOUT_MS,
      )) as { text?: string };
      heard = (result.text ?? "").trim();
    } catch (error) {
      log("warn", "voice.transcribe.failed", {
        ms: Date.now() - started,
        reason: error instanceof Error ? error.message : "unknown",
      });
      return errorResponse("internal", 503);
    }
    if (heard === "") {
      log("info", "voice.transcribe.empty", { language: req.language, ms: Date.now() - started });
      return Response.json({ text: "", outcome: "rejected", heard });
    }
    req.guesses = [{ text: heard }];
    delete req.audio;
  }
  const transcribedMs = Date.now() - started;
  const top = req.guesses[0]?.text ?? "";

  const reply = (text: string, outcome: "matched" | "cleaned" | "rejected") => {
    log("info", "voice.cleanup", {
      language: req.language,
      outcome,
      transcribeMs: transcribedMs,
      totalMs: Date.now() - started,
    });
    return Response.json(heard === undefined ? { text, outcome } : { text, outcome, heard });
  };

  // Only when the field started empty: a match replaces the whole field.
  if (req.field === undefined || req.field === "") {
    const matched = instantMatch(
      req.guesses.map((g) => g.text),
      req.dictionary,
    );
    if (matched !== null) return reply(matched, "matched");
  }

  let answer = "";
  try {
    const result = (await withTimeout(
      env.AI.run(VOICE_MODEL, {
        messages: buildVoicePrompt(req),
        temperature: 0,
        max_tokens: 40,
      }),
      VOICE_TIMEOUT_MS,
    )) as { response?: string };
    answer = tidy(result.response ?? "");
  } catch (error) {
    log("warn", "voice.cleanup.failed", {
      ms: Date.now() - started,
      reason: error instanceof Error ? error.message : "unknown",
    });
  }
  return answer !== "" && traceable(answer, req)
    ? reply(answer, "cleaned")
    : reply(top, "rejected");
}

/**
 * Tuned for speed first: the small model answers in a few hundred milliseconds
 * where the 70B took one to four seconds. [parseCommand] still drops anything it
 * cannot trace, so a weaker answer costs spelling, never invented items.
 */
const COMMAND_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8";
const COMMAND_TIMEOUT_MS = 3000;
const COMMAND_MAX_TOKENS = 160;

/**
 * `POST /voice/command` (ADR 0016). One spoken instruction in, a list of add
 * actions out ("add coffee, bread and milk to Woolies"). Whisper transcribes;
 * a transcript that is exactly one of the person's items skips the model;
 * otherwise the model answers in JSON and [parseCommand] keeps only what it can
 * trace. Logs carry counts and timings, never the text (D4).
 */
async function handleVoiceCommand(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const entered = Date.now();
  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);
  if (env.VOICE_CLEANUP === "off" || env.AI === undefined) return errorResponse("internal", 503);
  const authMs = Date.now() - entered;

  // Reading the body is the tail of the upload, so this shows slow uploads too.
  const bodyStarted = Date.now();
  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const bodyMs = Date.now() - bodyStarted;
  const parsed = validateVoiceCommandRequest(body);
  if (!parsed.ok) {
    log("warn", "voice.command.malformed", { field: parsed.reason });
    return errorResponse("malformed", 400);
  }
  const req = parsed.value;

  // Dev only: the benchmark compares speech models by naming one (docs/VOICE.md "Timing").
  const stt = env.ENVIRONMENT === "dev" ? (request.headers.get("X-Voice-Stt") ?? "turbo") : "turbo";
  const started = Date.now();
  let heard: string;
  try {
    heard = (
      await withTimeout(
        transcribe(env.AI, stt, req.audio, req.language, [...req.dictionary, ...req.lists]),
        WHISPER_TIMEOUT_MS,
      )
    ).trim();
  } catch (error) {
    log("warn", "voice.transcribe.failed", {
      ms: Date.now() - started,
      reason: error instanceof Error ? error.message : "unknown",
    });
    return errorResponse("internal", 503);
  }
  const transcribeMs = Date.now() - started;

  let modelMs = 0;
  let tokens = "-";
  const reply = (actions: VoiceAction[], path: string) => {
    log("info", "voice.command", {
      language: req.language,
      path,
      actions: actions.length,
      audioKb: Math.round((req.audio.length * 3) / 4 / 1024),
      transcribeMs,
      modelMs,
      totalMs: Date.now() - started,
    });
    // Stage timings for the phone's timing screen (docs/VOICE.md "Timing").
    // Durations and the data centre only, never the text (D4).
    const timing = serverTiming({
      auth: authMs,
      body: bodyMs,
      whisper: transcribeMs,
      model: modelMs,
      total: Date.now() - entered,
    });
    const colo = (request.cf as { colo?: string } | undefined)?.colo ?? "?";
    return Response.json(
      { heard, actions },
      {
        headers: {
          "Server-Timing": `${timing}, path;desc="${path}", colo;desc="${colo}", tokens;desc="${tokens}", stt;desc="${stt}"`,
        },
      },
    );
  };

  if (heard === "") return reply([], "empty");

  const matched = instantMatch([heard], req.dictionary);
  if (matched !== null) return reply([{ type: "add", text: matched }], "matched");
  const corrected = applyCorrections([{ type: "add", text: heard }], req.corrections)[0];
  if (corrected !== undefined && corrected.text !== heard) return reply([corrected], "corrected");

  let raw = "";
  const modelStarted = Date.now();
  try {
    const result = (await withTimeout(
      env.AI.run(COMMAND_MODEL, {
        messages: buildCommandPrompt(req, heard),
        temperature: 0,
        // One short line per item; the cap stops a rambling answer eating the timeout.
        max_tokens: COMMAND_MAX_TOKENS,
      }),
      COMMAND_TIMEOUT_MS,
    )) as {
      response?: unknown;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    // In and out, for the timing screen: output tokens are what the model spends time on.
    tokens = `${result.usage?.prompt_tokens ?? "?"} in / ${result.usage?.completion_tokens ?? "?"} out`;
    raw =
      typeof result.response === "string" ? result.response : JSON.stringify(result.response ?? "");
  } catch (error) {
    log("warn", "voice.command.failed", {
      ms: Date.now() - started,
      reason: error instanceof Error ? error.message : "unknown",
    });
  }
  modelMs = Date.now() - modelStarted;
  const actions = applyCorrections(parseCommand(raw, req, heard), req.corrections);
  if (actions.length > 0) return reply(actions, "model");
  // The model failed or gave nothing traceable: the transcript itself is still
  // better than losing what was said.
  return reply(fallbackActions(heard), "fallback");
}

/**
 * `GET`/`POST /voice/corrections` (ADR 0016, PROTOCOL.md "Voice corrections").
 * One library shared by every account, built from corrections made on purpose
 * with "Correct dictation": per mishearing, the most submitted correction wins,
 * the latest on a tie.
 * Logs never carry the text (D4).
 */
async function handleVoiceCorrections(request: Request, env: Env, now: number): Promise<Response> {
  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  if (request.method === "GET") {
    const corrections = await usersRoom(env).getVoiceCorrections();
    return Response.json({ corrections });
  }
  if (request.method === "POST") {
    const body = await readJson(request);
    if (body === null) return errorResponse("malformed", 400);
    const parsed = validateVoiceCorrectionRecord(body);
    if (!parsed.ok) return errorResponse("malformed", 400);
    await usersRoom(env).addVoiceCorrection(
      parsed.value,
      normaliseVoiceText(parsed.value.heard),
      normaliseVoiceText(parsed.value.saved),
      now,
    );
    log("info", "voice.correction.saved", { language: parsed.value.language });
    return new Response(null, { status: 204 });
  }
  return errorResponse("malformed", 405);
}

async function handleMemberships(request: Request, env: Env): Promise<Response> {
  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const memberships = await usersRoom(env).listMemberships(auth.value.userId);
  return Response.json({ memberships });
}

/**
 * Moves one list in the caller's own ordering (PROTOCOL.md "Ordering the
 * lists"). It touches the caller's membership row and nothing on the list, so
 * it never reaches a `ListRoom` and the other member never hears about it.
 */
async function handleSetListPosition(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateSetListPositionRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).setListPosition(
    auth.value.userId,
    parsed.value.listId,
    parsed.value.position,
    auth.value.deviceId,
  );
  // 403 for a list the caller is not on, never 404 (L3).
  if (!result.ok) return errorResponse(result.code, 403);

  return Response.json(result.value);
}

/**
 * Sets which changes on one list the caller wants a notification for
 * (PROTOCOL.md "Notifications for a list", ADR 0012). Like the list order it
 * touches only the caller's own membership row and never reaches a `ListRoom`.
 */
async function handleSetListNotify(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateSetListNotifyRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).setListNotify(
    auth.value.userId,
    parsed.value.listId,
    parsed.value.events,
    auth.value.deviceId,
  );
  // 403 for a list the caller is not on, never 404 (L3).
  if (!result.ok) return errorResponse(result.code, 403);

  return Response.json(result.value);
}

/**
 * `GET`/`PATCH /auth/sync-settings` (ADR 0010, PROTOCOL.md "Background sync
 * setting"). One route for both methods, like the split `MEMBER_ROUTE`
 * handlers below use — the path names the resource, the method names the
 * verb.
 */
async function handleSyncSettings(request: Request, env: Env): Promise<Response> {
  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  if (request.method === "GET") {
    const result = await usersRoom(env).getSyncSettings(auth.value.userId);
    if (!result.ok) return errorResponse(result.code, 404);
    return Response.json(result.value);
  }

  if (request.method === "PATCH") {
    const body = await readJson(request);
    if (body === null) return errorResponse("malformed", 400);

    const parsed = validateSyncSettingsPatch(body);
    if (!parsed.ok) return errorResponse("malformed", 400);

    const result = await usersRoom(env).setSyncSettings(auth.value.userId, parsed.value);
    if (!result.ok) return errorResponse(result.code, 404);
    return Response.json(result.value);
  }

  return errorResponse("malformed", 405);
}

/**
 * `GET`/`PUT /auth/password` (ADR 0019): whether the caller's account has a
 * password, and setting one from a session.
 *
 * The rule about the current password is decided here, not in `UsersRoom`:
 * an account that has a password must show it before it is replaced, and that
 * is two calls because each is one PBKDF2 derivation and a single invocation
 * has CPU for about one. A wrong current password is a **403**. It is the
 * caller's credentials that are wrong, but a 401 on an authenticated route
 * tells every client its session is over and to sign out.
 */
async function handlePassword(request: Request, env: Env, now: number): Promise<Response> {
  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);
  const userId = auth.value.userId;

  if (request.method === "GET") {
    const status = await usersRoom(env).passwordStatus(userId);
    if (status === null) return errorResponse("not-found", 404);
    return Response.json(status);
  }

  if (request.method !== "PUT") return errorResponse("malformed", 405);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const parsed = validateSetPasswordRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const status = await usersRoom(env).passwordStatus(userId);
  if (status === null) return errorResponse("not-found", 404);

  if (status.hasPassword) {
    if (parsed.value.currentPassword === undefined) {
      return errorResponse("invalid-credentials", 403);
    }
    const checked = await usersRoom(env).checkPassword(userId, parsed.value.currentPassword, now);
    if (!checked.ok) {
      log("info", "worker.password.rejected", { code: checked.code });
      return errorResponse(checked.code, passwordStatusCode(checked.code));
    }
  }

  const result = await usersRoom(env).setPassword(userId, parsed.value.password, now);
  if (!result.ok) return errorResponse(result.code, passwordStatusCode(result.code));
  return new Response(null, { status: 204 });
}

function passwordStatusCode(code: ErrorCode): number {
  if (code === "rate-limited") return 429;
  return code === "not-found" ? 404 : 403;
}

/**
 * `POST /auth/ws-ticket` (ADR 0009). Mints the one-time credential a browser
 * puts on `GET /lists/{listId}/ws?ticket=...`, since it cannot set
 * `Authorization` on that upgrade the way every other route can. No body —
 * the caller's own bearer token, and the device id inside it, are the input.
 */
async function handleMintWsTicket(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const result = await usersRoom(env).mintWsTicket(
    auth.value.userId,
    auth.value.deviceId,
    await bucketKey(request, env),
    now,
  );
  if (!result.ok) return errorResponse(result.code, result.code === "rate-limited" ? 429 : 400);

  return Response.json(result.value);
}

/**
 * `GET /auth/signals` (ADR 0017): the upgrade for the one socket a client
 * holds for its whole account. Authenticated like a list socket's upgrade —
 * bearer, or a browser's `?ticket=` (ADR 0009) — but with no membership check,
 * because it is not for a list and nothing on it is list content.
 *
 * The URL handed to `UsersRoom` is built here from nothing. A caller's own
 * `?userId=` never reaches the object: only a verified token's claims do, or
 * the ticket, which the object redeems itself in the same call.
 */
async function handleSignals(request: Request, env: Env, url: URL, now: number): Promise<Response> {
  if (request.method !== "GET") return errorResponse("malformed", 405);
  if (request.headers.get("Upgrade") !== "websocket") return errorResponse("malformed", 426);

  const target = new URL("https://users-room/signals");
  target.searchParams.set("now", String(now));

  if (bearerToken(request) !== null) {
    const auth = await authenticate(request, env);
    if (!auth.ok) return errorResponse(auth.code, auth.status);
    target.searchParams.set("userId", auth.value.userId);
    target.searchParams.set("deviceId", auth.value.deviceId);
  } else {
    const ticket = url.searchParams.get("ticket");
    if (ticket === null) return errorResponse("unauthorized", 401);
    target.searchParams.set("ticket", ticket);
  }

  return await usersRoom(env).fetch(new Request(target, request));
}

/**
 * Account creation with a password and no inbox (L2, ADR 0020). There is no
 * public registration endpoint — this is guarded by ADMIN_TOKEN and reached by
 * scripts/create-user.ts, and by smoke.sh and push-probe.sh for their
 * throwaway accounts.
 */
async function handleCreateUser(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);
  if (!authorizeAdmin(request, env)) {
    log("warn", "worker.admin.denied", {});
    return errorResponse("unauthorized", 401);
  }

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const create = validateCreateUserRequest(body);
  if (!create.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).createUser(create.value.email, create.value.password, now);
  if (!result.ok) return errorResponse(result.code, result.code === "already-exists" ? 409 : 400);

  return Response.json({ userId: result.value }, { status: 201 });
}

/**
 * `GET /admin/stats` (#84) — total accounts (with each account's id and email,
 * the email's domain obscured — curiosity about who signed up, not a directory), plus
 * lists (open vs archived) and items (open vs done) across every list anyone
 * has a membership on, in total and per account. `UsersRoom`
 * answers what it knows directly; the per-list deleted/task-count numbers
 * live in each list's own `ListRoom`, so this fans out to all of them the
 * same way `eraseAccount` does for account deletion, and sums what comes
 * back. A single list whose `ListRoom` fails to answer is logged and
 * excluded rather than failing the whole page — one bad room should not
 * hide every other number.
 */
async function handleAdminStats(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return errorResponse("malformed", 405);
  if (!authorizeAdmin(request, env)) {
    log("warn", "worker.admin.denied", {});
    return errorResponse("unauthorized", 401);
  }

  const [accounts, listIds, memberships] = await Promise.all([
    usersRoom(env).accounts(),
    usersRoom(env).listIds(),
    usersRoom(env).allMemberships(),
  ]);

  const perList = new Map<string, Awaited<ReturnType<ReturnType<typeof listRoom>["stats"]>>>();
  await Promise.all(
    listIds.map(async (listId) => {
      try {
        perList.set(listId, await listRoom(env, listId).stats());
      } catch (error: unknown) {
        log("error", "worker.admin.stats.list-failed", { listId, error: String(error) });
      }
    }),
  );

  const empty = (): AdminCounts => ({ openLists: 0, archivedLists: 0, openItems: 0, doneItems: 0 });
  const add = (
    counts: AdminCounts,
    stat: { archived: boolean; openTasks: number; doneTasks: number },
  ) => {
    if (stat.archived) counts.archivedLists += 1;
    else counts.openLists += 1;
    counts.openItems += stat.openTasks;
    counts.doneItems += stat.doneTasks;
  };

  // Totals count each list once; a list shared between accounts counts for
  // each of its members in the per-account rows, so those do not sum to them.
  const totals = empty();
  for (const stat of perList.values()) {
    if (!stat.deleted) add(totals, stat);
  }
  const perUser = new Map<string, AdminCounts>();
  for (const { userId, listId } of memberships) {
    const stat = perList.get(listId);
    if (stat === undefined || stat.deleted) continue;
    let counts = perUser.get(userId);
    if (counts === undefined) {
      counts = empty();
      perUser.set(userId, counts);
    }
    add(counts, stat);
  }

  return Response.json({
    users: accounts.length,
    lists: totals.openLists + totals.archivedLists,
    items: totals.openItems + totals.doneItems,
    ...totals,
    accounts: accounts.map(({ userId, email }) => ({
      userId,
      email: obscureEmail(email),
      ...(perUser.get(userId) ?? empty()),
    })),
  });
}

/** Per-account (and overall) list and item counts on `/admin/stats` (#84). */
interface AdminCounts {
  openLists: number;
  archivedLists: number;
  openItems: number;
  doneItems: number;
}

/**
 * `DELETE /admin/users/{userId}` — erases one account from the admin page, the
 * same erasure as `DELETE /account` (ADR 0007). For the test accounts
 * `smoke.sh` and `push-probe.sh` leave behind: their passwords were random and
 * their `@dielys.test` addresses get no mail, so neither of the account's own
 * ways to delete itself can reach them. An id with no account is `204` too —
 * the account is gone either way, which is all the caller asked.
 */
async function handleAdminDeleteUser(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  if (request.method !== "DELETE") return errorResponse("malformed", 405);
  if (!authorizeAdmin(request, env)) {
    log("warn", "worker.admin.denied", {});
    return errorResponse("unauthorized", 401);
  }

  log("info", "worker.admin.account-deleted", { userId });
  await eraseAccount(env, userId);
  return new Response(null, { status: 204 });
}

/**
 * Files this device's push token — FCM's for Android, APNs' for an iPhone
 * (ADR 0023) — so a change made on the other phone can wake this one (M2).
 *
 * The device id is taken from the access token's `deviceId` claim and never
 * from the body. A client that could name its own device id could register a
 * push token against somebody else's phone, which would let it be woken — and
 * eventually replaced — by an account that does not own it.
 */
async function handleRegisterDevice(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateRegisterDeviceRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  await usersRoom(env).registerDevice(auth.value.userId, auth.value.deviceId, parsed.value, now);
  return new Response(null, { status: 204 });
}

/**
 * `DELETE /account` — erases the caller's own account (ADR 0007). The access
 * token names whose; there is no body and nothing to choose.
 */
async function handleDeleteAccount(request: Request, env: Env): Promise<Response> {
  if (request.method !== "DELETE") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  await eraseAccount(env, auth.value.userId);
  return new Response(null, { status: 204 });
}

/**
 * `POST /account/deletion/request` — the web deletion page's first step
 * (ADR 0007). Public: someone without the app has no session to show.
 */
async function handleRequestAccountDeletion(
  request: Request,
  env: Env,
  url: URL,
  now: number,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);
  if (!isUsableEmailConfig(env)) {
    log("error", "worker.account-deletion.unconfigured", {});
    return errorResponse("internal", 503);
  }

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const parsed = validateRequestAccountDeletionRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).requestAccountDeletion(
    parsed.value.email,
    url.origin,
    await bucketKey(request, env),
    now,
  );
  if (!result.ok) {
    log("info", "worker.account-deletion.request.rejected", { code: result.code });
    return errorResponse(result.code, magicRequestStatus(result.code));
  }
  return Response.json(result.value);
}

/**
 * `POST /account/deletion/confirm` — the second step, sent by the button on
 * the page the mailed link opens. The token is the only credential.
 */
async function handleConfirmAccountDeletion(
  request: Request,
  env: Env,
  now: number,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const parsed = validateConfirmAccountDeletionRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const result = await usersRoom(env).confirmAccountDeletion(
    parsed.value.token,
    await bucketKey(request, env),
    now,
  );
  if (!result.ok) {
    log("info", "worker.account-deletion.confirm.rejected", { code: result.code });
    return errorResponse(result.code, result.code === "rate-limited" ? 429 : 401);
  }

  await eraseAccount(env, result.value.userId);
  return new Response(null, { status: 204 });
}

/**
 * The whole of an account deletion (ADR 0007): `UsersRoom` removes the account
 * and decides what happens to each list in one transaction, then the rooms are
 * told. Rooms come second because the transaction is what makes the account
 * gone; a room call that fails after it leaves an unreachable room behind, not
 * a half-deleted account.
 *
 * A failed room call is logged with its list id rather than failing the
 * request: the account is already erased, and a retry would find nothing left
 * to tell it about.
 */
async function eraseAccount(env: Env, userId: string): Promise<void> {
  const erasure = await usersRoom(env).deleteAccount(userId);

  const calls = [
    ...erasure.erasedLists.map((listId) =>
      listRoom(env, listId)
        .erase()
        .catch((error: unknown) => {
          log("error", "worker.account.erase-failed", { listId, error: String(error) });
        }),
    ),
    ...erasure.sharedLists.map((listId) =>
      listRoom(env, listId)
        .disconnectAll()
        .catch((error: unknown) => {
          log("warn", "worker.account.disconnect-failed", { listId, error: String(error) });
        }),
    ),
  ];
  await Promise.all(calls);
}

// --- list membership routes ----------------------------------------------

/**
 * Claims a client-generated list id as owner (F5.1 — the server never mints
 * an id, so ownership is claimed rather than granted at creation).
 */
async function handleClaimList(
  request: Request,
  env: Env,
  listId: string,
  now: number,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const result = await usersRoom(env).claimList(
    auth.value.userId,
    listId,
    now,
    auth.value.deviceId,
  );
  if (!result.ok) return errorResponse(result.code, 403);

  return Response.json({ listId, role: "owner", alreadyMember: result.value.alreadyMember });
}

/** L3: only the owner may invite. Mails the invite itself (ADR 0005's
 * email infra, reused) — the owner's own device never sees the bearer
 * token, only whether the send worked. */
async function handleCreateInvite(
  request: Request,
  env: Env,
  listId: string,
  now: number,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);
  if (!isUsableEmailConfig(env)) {
    log("error", "worker.invite.unconfigured", {});
    return errorResponse("internal", 503);
  }

  const auth = await authorizeListAccess(request, env, listId);
  if (!auth.ok) return errorResponse(auth.code, auth.status);
  if (auth.value.membership.role !== "owner") return errorResponse("forbidden", 403);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);
  const parsed = validateCreateInviteRequest(body);
  if (!parsed.ok || parsed.value.listId !== listId) return errorResponse("malformed", 400);

  const result = await usersRoom(env).sendInviteEmail(
    auth.value.principal.userId,
    listId,
    parsed.value.listTitle,
    parsed.value.email,
    now,
  );
  if (!result.ok) {
    return errorResponse(result.code, result.code === "rate-limited" ? 429 : 503);
  }
  return Response.json({ expiresIn: result.value.expiresIn });
}

/**
 * Who is on this list (#60). Any member may ask — the sheet is how somebody
 * checks that the person they invited is the person who joined, which is not
 * something only the owner has a reason to want.
 *
 * `authorizeListAccess` already answers a non-member with `forbidden` rather
 * than `not-found`, so this cannot be used to ask which list ids exist (L3).
 */
async function handleListMembers(request: Request, env: Env, listId: string): Promise<Response> {
  if (request.method !== "GET") return errorResponse("malformed", 405);

  const auth = await authorizeListAccess(request, env, listId);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const members = await usersRoom(env).listMembers(listId);
  return Response.json({ members });
}

/**
 * Takes one person off a list (#60). The owner may remove anybody else; anybody
 * may remove themselves. `UsersRoom.removeMembership` is where that rule lives
 * — including the refusal to let an owner strand their own list — because this
 * file does routing and auth, not business rules (D1).
 */
async function handleRemoveMember(
  request: Request,
  env: Env,
  listId: string,
  targetUserId: string,
): Promise<Response> {
  if (request.method !== "DELETE") return errorResponse("malformed", 405);

  const auth = await authorizeListAccess(request, env, listId);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const result = await usersRoom(env).removeMembership(
    auth.value.principal.userId,
    listId,
    targetUserId,
    auth.value.principal.deviceId,
  );
  if (!result.ok) return errorResponse(result.code, 403);

  return Response.json(result.value);
}

async function handleAcceptInvite(request: Request, env: Env, now: number): Promise<Response> {
  if (request.method !== "POST") return errorResponse("malformed", 405);

  const auth = await authenticate(request, env);
  if (!auth.ok) return errorResponse(auth.code, auth.status);

  const body = await readJson(request);
  if (body === null) return errorResponse("malformed", 400);

  const parsed = validateAcceptInviteRequest(body);
  if (!parsed.ok) return errorResponse("malformed", 400);

  const invite = await verifyInviteToken(parsed.value.inviteToken, env.JWT_SIGNING_KEY, now);
  if (!invite.ok) {
    // `wrong-type` here means someone presented an access token as an invite —
    // the reason the two claim shapes are distinct (L3).
    log("info", "worker.invite.rejected", { reason: invite.reason });
    return errorResponse(invite.reason === "expired" ? "token-expired" : "unauthorized", 401);
  }

  const result = await usersRoom(env).addMembership(
    auth.value.userId,
    invite.claims.listId,
    "member",
    now,
    invite.claims.email,
    auth.value.deviceId,
  );
  if (!result.ok) return errorResponse(result.code, result.code === "forbidden" ? 403 : 404);

  return Response.json({
    listId: invite.claims.listId,
    role: "member",
    alreadyMember: result.value.alreadyMember,
  });
}

// --- helpers --------------------------------------------------------------

async function tokenPair(
  userId: string,
  deviceId: string,
  refreshToken: string,
  env: Env,
  now: number,
) {
  return {
    accessToken: await signAccessToken({ sub: userId, deviceId }, env.JWT_SIGNING_KEY, now),
    refreshToken,
    // Seconds, not a timestamp: client clocks are not trusted (F5.9).
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    userId,
  };
}

async function readJson(request: Request): Promise<unknown> {
  const parsed = parseJson(await request.text());
  return parsed.ok ? parsed.value : null;
}

/**
 * The DO's internal surface is flat (`/ws`, `/changes`, `/mutate`) and takes
 * `listId` as a query parameter, because a DO cannot recover the name it was
 * addressed by.
 */
/**
 * The request as the room sees it. `role` is the answer `UsersRoom` just gave,
 * handed over so the room can apply the one rule that depends on it — only an
 * owner deletes a list — to writes the Worker never sees, the ones that arrive
 * as frames on an open socket (ADR 0006). The room still never asks who is a
 * member.
 *
 * `set`, not `append`: the client's own query string is copied into `target`,
 * and a `?role=owner` typed onto it must be overwritten, not sat beside.
 */
function doRequest(
  request: Request,
  url: URL,
  listId: string,
  action: string,
  role: MembershipRole,
  userId: string,
  deviceId?: string,
): Request {
  const target = new URL(url);
  target.pathname = `/${action}`;
  target.searchParams.set("listId", listId);
  target.searchParams.set("role", role);
  // Set here, from the authenticated principal, and never read from the
  // client's own query string: `set` replaces anything a caller put there, so
  // a change can only ever be attributed to the account that made it.
  target.searchParams.set("userId", userId);
  if (deviceId !== undefined) target.searchParams.set("deviceId", deviceId);
  return new Request(target, request);
}

function errorResponse(code: ErrorCode, status: number): Response {
  // D4: a stable machine-readable code, no internal detail, no stack.
  return new Response(JSON.stringify({ type: "error", code, idempotencyKey: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
