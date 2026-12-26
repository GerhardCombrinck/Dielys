import { DurableObject } from "cloudflare:workers";
import {
  type AccountSignal,
  type AuthErrorCode,
  type ErrorCode,
  type ListMember,
  MAX_ACCOUNT_SOCKETS_PER_USER,
  MAX_STORED_VOICE_CORRECTIONS,
  type MagicLinkPurpose,
  type Membership,
  type MembershipRole,
  NOTIFY_EVENTS,
  type NotifyEvent,
  type RegisterDeviceRequest,
  SIGNAL_LIST_CHANGED,
  SIGNAL_MEMBERSHIPS_CHANGED,
  type SyncSettings,
  type SyncSettingsPatch,
  type VoiceCorrectionRecord,
} from "@dielys/protocol";
import { INVITE_TOKEN_TTL_SECONDS, signInviteToken } from "../auth/jwt.js";
import { generateMagicCode, hashMagicCode } from "../auth/magiccode.js";
import {
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  PASSWORD_ITERATIONS,
  type PasswordHash,
  verifyPassword,
} from "../auth/password.js";
import {
  ACCOUNT_DELETION_CONFIRM_PER_CLIENT,
  ACCOUNT_DELETION_REQUEST_PER_CLIENT,
  ACCOUNT_DELETION_REQUEST_PER_EMAIL,
  bucketFor,
  emailKey,
  INVITE_EMAIL_PER_LIST,
  INVITE_EMAIL_PER_RECIPIENT,
  LOGIN_PER_CLIENT,
  LOGIN_WRONG_PER_EMAIL,
  LONGEST_WINDOW_MS,
  MAGIC_CODE_WRONG_PER_EMAIL,
  MAGIC_REQUEST_PER_CLIENT,
  MAGIC_REQUEST_PER_EMAIL,
  MAGIC_STATUS_PER_CLIENT,
  MAGIC_VERIFY_PER_CLIENT,
  PASSWORD_SET_PER_USER,
  type RateLimit,
  REFRESH_PER_CLIENT,
  WS_TICKET_MINT_PER_CLIENT,
} from "../auth/ratelimit.js";
import { normalizeMagicCode } from "../domain/magiccode.js";
import { planWake } from "../domain/wake.js";
import {
  type EmailSender,
  isEmailDelivered,
  sendInviteEmail as mailInvite,
  parseEmailSender,
  sendAccountDeletionEmail,
  sendMagicLinkEmail,
  sendPasswordSetNotice,
} from "../email/brevo.js";
import { log } from "../lib/log.js";
import { type ApnsKey, ApnsSender, type ApnsTarget, parseApnsKey } from "../push/apns.js";
import {
  FcmSender,
  parseServiceAccount,
  type ServiceAccount,
  type WakeTarget,
  wakeData,
} from "../push/fcm.js";
import { applyPendingMigrations, USERS_MIGRATIONS } from "../storage/migrations.js";
import {
  addVoiceCorrectionSubmission,
  countListMembers,
  countUsers,
  type DeviceRow,
  deleteAccountDeletionRequest,
  deleteAccountDeletionRequestsForUser,
  deleteApnsProviderToken,
  deleteDevice,
  deleteDevicesForUser,
  deleteExpiredAccountDeletionRequests,
  deleteExpiredMagicLinks,
  deleteExpiredRefreshTokens,
  deleteExpiredWsTickets,
  deleteListHead,
  deleteMagicLink,
  deleteMagicLinksForEmail,
  deleteMembership,
  deleteMembershipsForUser,
  deleteRefreshTokensForUser,
  deleteStaleRateLimits,
  deleteUser,
  incrementMagicCodeAttempts,
  insertAccountDeletionRequest,
  insertMagicLink,
  insertMembership,
  insertRefreshToken,
  insertUser,
  insertWsTicket,
  type ListDeviceRow,
  markRefreshTokenUsed,
  markWsTicketUsed,
  recordListHead,
  selectAccountDeletionRequest,
  selectAccountsNewestFirst,
  selectAllMemberships,
  selectApnsProviderToken,
  selectDevicesForList,
  selectDistinctListIds,
  selectListMembers,
  selectLongestOtherMember,
  selectMagicLink,
  selectMagicLinkByEmail,
  selectMagicLinkByRequestId,
  selectMembership,
  selectMemberships,
  selectMemberUserIds,
  selectRateLimit,
  selectRefreshToken,
  selectRolesForUser,
  selectSyncSettings,
  selectUserByEmail,
  selectUserById,
  selectVoiceCorrections,
  selectWsTicket,
  setUserPassword,
  updateMembershipNotify,
  updateMembershipPosition,
  updateMembershipRole,
  updateSyncSettings,
  updateUserPassword,
  upsertApnsProviderToken,
  upsertDevice,
  upsertRateLimit,
} from "../storage/users.js";

/** 30 days (L1). */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Long enough to cover mint-then-upgrade, short enough that a ticket sitting
 * in a server or proxy log is useless within a minute (ADR 0009). */
export const WS_TICKET_TTL_MS = 60 * 1000;

/** 15 minutes (ADR 0005). Long enough to switch to a mail app and find the
 * message, short enough that a link sitting unread in an inbox stops being
 * useful quickly. */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;

/** Wrong codes a link survives (ADR 0008). The fifth burns it. */
export const MAX_MAGIC_CODE_ATTEMPTS = 5;

/** A review code shorter than this leaves the review account switched off. */
const MIN_REVIEW_CODE_LENGTH = 12;

/** How long a mailed account deletion link lasts — the same 15 minutes as a
 * magic link, which is what the privacy policy promises for both. */
export const ACCOUNT_DELETION_TTL_MS = MAGIC_LINK_TTL_MS;

/**
 * A ceiling on one fan-out, not a household size. Two people have two phones;
 * a number this far above that means something is wrong — a runaway
 * registration loop, say — and an unbounded loop of outbound `fetch` calls is
 * not the place to find out.
 */
const MAX_WAKE_TARGETS = 32;

/**
 * A window that closed this long ago cannot affect any limit, so its row is
 * dead weight. The longest window in use — a shorter value here would
 * silently reset the day-long limits (wrong codes, invite mail) part-way.
 */
const RATE_LIMIT_RETENTION_MS = LONGEST_WINDOW_MS;

export type UsersResult<T> = { ok: true; value: T } | { ok: false; code: AuthErrorCode };

/**
 * What [UsersRoom.deleteAccount] left for the Worker to do to the rooms
 * (ADR 0007): erase the ones nobody is on now, and reset the sockets on the
 * rest so they re-authorize against the memberships as they stand.
 */
export interface AccountErasure {
  erasedLists: string[];
  sharedLists: string[];
}

export interface Session {
  userId: string;
  refreshToken: string;
}

/** What an account socket carries between frames, so it survives hibernation
 * (ADR 0017). The user id is also the socket's tag, which is how a signal
 * finds it; the device id is how a signal skips the device that already knows. */
interface AccountSocketSession {
  userId: string;
  deviceId: string;
}

/** Nobody already knows — the default for a signal with no author device. */
const NO_DEVICES: ReadonlySet<string> = new Set();

const MEMBERSHIPS_CHANGED: AccountSignal = { type: SIGNAL_MEMBERSHIPS_CHANGED };

/**
 * Singleton Durable Object (idFromName("users-v1")) holding accounts,
 * device-scoped refresh tokens, and list membership. See
 * docs/adr/0002-authentication.md and CODE_STANDARD.md L1-L3, M2.
 *
 * It is a singleton by construction — one fixed name — rather than one per
 * entity, which is why it does not conflict with D3's one-DO-per-list rule.
 *
 * `ListRoom` never checks membership itself; the Worker checks it here before
 * forwarding any request to a `ListRoom`. Authorization lives in one place.
 *
 * The methods below are the DO's RPC surface. Password hashing happens here
 * rather than in the Worker because this object owns the `users` table and
 * `auth/jwt.ts` is barred from storage access (D1); it also puts the one
 * CPU-expensive operation in the object with the larger CPU budget.
 */
/** Distinct corrections kept in the shared library; the winners answered are capped separately. */
const SHARED_CORRECTIONS_KEPT = 5000;

export class UsersRoom extends DurableObject {
  private readonly sql: SqlStorage;
  /**
   * Instance state, never module-level (D3). Null until the first push, and
   * null forever on a deployment with no FCM credential — where the app still
   * syncs, just no faster than the half-hourly worker (H3.12).
   */
  private sender: FcmSender | null = null;
  private senderResolved = false;
  /** The same for iPhones (ADR 0023): null until the first push, and null
   * forever on a deployment with no `APNS_KEY_JSON`. */
  private appleSender: ApnsSender | null = null;
  private appleSenderResolved = false;
  /** Same lazy-resolve shape as [fcm] — see its comment. Null on a deployment
   * with no EMAIL_FROM configured, which is what makes /auth/magic/* fail
   * closed (ADR 0005): the Worker checks this before ever calling
   * [requestMagicLink]. */
  private emailSender: EmailSender | null = null;
  private emailSenderResolved = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.transactionSync(() => {
        applyPendingMigrations(this.sql, USERS_MIGRATIONS);
      });
    });

    // Liveness for the account sockets without waking this object, exactly as
    // ListRoom does it: the runtime answers the client's ping from the edge.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // --- Account signals (ADR 0017) -------------------------------------------

  /**
   * The one thing this object is reached for over `fetch` rather than RPC: the
   * account socket's upgrade, because a WebSocket has to come back on a
   * Response. Reached only from the Worker's `/auth/signals` route, which
   * builds this URL from scratch — either a `ticket` the browser presented, or
   * the `userId` and `deviceId` of a bearer token it has already verified.
   * Nothing a client put on its own query string arrives here.
   *
   * A ticket is redeemed in this same call rather than in one before it, so
   * opening the socket costs one round trip to this object.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/signals") return jsonError("malformed", 404);
    if (request.headers.get("Upgrade") !== "websocket") return jsonError("malformed", 426);

    // `Number(null)` is 0, which would make every ticket look unexpired.
    const nowParam = url.searchParams.get("now");
    const now = Number(nowParam);
    if (nowParam === null || !Number.isSafeInteger(now)) return jsonError("malformed", 400);

    let session: AccountSocketSession;
    const ticket = url.searchParams.get("ticket");
    if (ticket !== null) {
      const redeemed = await this.redeemWsTicket(ticket, now);
      if (!redeemed.ok) return jsonError("unauthorized", 401);
      session = redeemed.value;
    } else {
      const userId = url.searchParams.get("userId");
      const deviceId = url.searchParams.get("deviceId");
      if (userId === null || deviceId === null) return jsonError("malformed", 400);
      session = { userId, deviceId };
    }

    // An access token outlives its account by up to fifteen minutes (ADR 0007).
    if (selectUserById(this.sql, session.userId) === null) return jsonError("unauthorized", 401);

    if (this.ctx.getWebSockets(session.userId).length >= MAX_ACCOUNT_SOCKETS_PER_USER) {
      log("warn", "usersroom.signals.too-many", { userId: session.userId });
      return jsonError("rate-limited", 429);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    // Hibernation, not addEventListener (D3), tagged so a signal for one
    // account does not have to walk every socket this singleton holds.
    this.ctx.acceptWebSocket(server, [session.userId]);
    server.serializeAttachment(session);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The client sends nothing here but `ping`, which never reaches this
   * method. Anything else is ignored rather than answered: every frame this
   * socket sends is read as a hint to sync, and an error frame would be one. */
  override async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {}

  override async webSocketClose(ws: WebSocket, code: number, _reason: string): Promise<void> {
    // Same reserved-code rule as ListRoom.webSocketClose: 1005 and 1006 are
    // reported by the runtime but may not be sent back.
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch (err) {
      log("debug", "usersroom.signals.close-failed", { error: String(err) });
    }
  }

  /**
   * Sends one signal to every account socket of [userIds], except those of a
   * device in [informed] — the one that made the change, or one that has had
   * it over a list socket already.
   *
   * Who is in [userIds] is the caller's decision and is always read from the
   * membership table at this moment. A signal carries no content (the type in
   * `protocol/src/signal.ts` cannot), so this is a fan-out of hints, not a
   * second place that decides who may read a list (L3).
   */
  private signal(
    userIds: Iterable<string>,
    signal: AccountSignal,
    informed: ReadonlySet<string> = NO_DEVICES,
  ): void {
    const payload = JSON.stringify(signal);
    for (const userId of new Set(userIds)) {
      for (const socket of this.ctx.getWebSockets(userId)) {
        const session = socket.deserializeAttachment() as AccountSocketSession | null;
        if (session !== null && informed.has(session.deviceId)) continue;
        try {
          socket.send(payload);
        } catch (err) {
          // A dead socket must not fail the write being announced; its owner
          // syncs when it reconnects.
          log("warn", "usersroom.signals.send-failed", { error: String(err) });
        }
      }
    }
  }

  /** `memberships-changed` for [userIds], skipping the device that caused it. */
  private membershipsChanged(userIds: Iterable<string>, byDeviceId?: string): void {
    this.signal(
      userIds,
      MEMBERSHIPS_CHANGED,
      byDeviceId === undefined ? NO_DEVICES : new Set([byDeviceId]),
    );
  }

  /**
   * Creates the account and nothing else. Reached only by the `ADMIN_TOKEN`
   * route (L2, ADR 0020) — there is no public registration; a person's account
   * begins in [signInByEmail].
   *
   * Rate limiting is the caller's job, not this method's: the admin route is
   * already behind a secret, and limiting it would mean a held secret could
   * lock itself out.
   */
  async createUser(email: string, password: string, now: number): Promise<UsersResult<string>> {
    const normalized = normalizeEmail(email);
    if (selectUserByEmail(this.sql, normalized) !== null) {
      return { ok: false, code: "already-exists" };
    }

    const hashed = await hashPassword(password);
    const id = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      insertUser(this.sql, {
        id,
        email: normalized,
        password: hashed,
        // A password somebody chose, so Settings says the account has one
        // (ADR 0019) — which matters most to an owner who did not choose it.
        passwordSetAt: new Date(now).toISOString(),
        createdAt: new Date(now).toISOString(),
      });
    });
    // Never log the email — that is user content (D4). The id is enough to
    // correlate with anything else.
    log("info", "usersroom.user.created", { userId: id });
    return { ok: true, value: id };
  }

  async login(
    email: string,
    password: string,
    deviceId: string,
    clientKey: string,
    now: number,
  ): Promise<UsersResult<Session>> {
    // Before the hash, and before the lookup: a limiter that runs afterwards
    // has already spent the CPU it exists to protect.
    if (!this.consume(LOGIN_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const normalized = normalizeEmail(email);

    // The guessing defence (ADR 0019): wrong passwords for this address from
    // anywhere. Checked before the password is, so that past it the right one
    // is refused too and the answer does not single it out. The emailed link
    // and code still work.
    const wrongBucket = await emailKey(normalized, this.env.JWT_SIGNING_KEY);
    if (this.exhausted(LOGIN_WRONG_PER_EMAIL, wrongBucket, now)) {
      log("warn", "usersroom.login.locked", {});
      return { ok: false, code: "rate-limited" };
    }

    const user = selectUserByEmail(this.sql, normalized);

    if (user === null) {
      // Hash anyway. Returning early here would make "no such account" measurably
      // faster than "wrong password", turning the one shared error code into a
      // timing oracle for which emails exist. Counted too, for the same reason:
      // an address that locks after ten tries has an account, unless they all do.
      await hashPassword(password);
      this.consume(LOGIN_WRONG_PER_EMAIL, wrongBucket, now);
      return { ok: false, code: "invalid-credentials" };
    }

    if (!(await verifyPassword(password, user.password))) {
      this.consume(LOGIN_WRONG_PER_EMAIL, wrongBucket, now);
      return { ok: false, code: "invalid-credentials" };
    }

    // Re-hash at the current cost when the stored one is behind. This is what
    // makes PASSWORD_ITERATIONS raisable later without locking anyone out.
    if (user.password.iterations < PASSWORD_ITERATIONS) {
      const upgraded = await hashPassword(password);
      this.ctx.storage.transactionSync(() => updateUserPassword(this.sql, user.id, upgraded));
      log("info", "usersroom.password.rehashed", {
        userId: user.id,
        from: user.password.iterations,
        to: upgraded.iterations,
      });
    }

    return { ok: true, value: await this.issueSession(user.id, deviceId, now) };
  }

  // --- Passwordless magic-link sign-in (ADR 0005) ---------------------------

  /**
   * Mints a token, mails a link carrying it, and stores only the token's
   * hash. Answered the same way whether or not an account exists for this
   * email — unlike registration (ADR 0004), there is nothing to leak:
   * [verifyMagicLink] creates the account on first use, so "link sent" is
   * honest for every address either way.
   *
   * Both limiters are consumed before Brevo is called, as in [login]: the
   * expensive/external step never runs for a request already over budget.
   */
  async requestMagicLink(
    email: string,
    clientKey: string,
    now: number,
    purpose: MagicLinkPurpose = "sign-in",
  ): Promise<UsersResult<{ expiresIn: number; requestId: string }>> {
    const normalized = normalizeEmail(email);

    if (!this.consume(MAGIC_REQUEST_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }
    const emailBucket = await emailKey(normalized, this.env.JWT_SIGNING_KEY);
    if (!this.consume(MAGIC_REQUEST_PER_EMAIL, emailBucket, now)) {
      // Same code as the per-client limit: the caller cannot tell whether it
      // was their own address or this email's own limit that refused them.
      return { ok: false, code: "rate-limited" };
    }

    // The review account is not a real inbox (ADR 0008): mail to it would only
    // bounce. It signs in with REVIEW_CODE, so there is nothing to send — but
    // the answer looks like every other.
    if (this.reviewAccount()?.email === normalized) {
      log("info", "usersroom.magiclink.review-account", {});
      return {
        ok: true,
        value: { expiresIn: MAGIC_LINK_TTL_MS / 1000, requestId: generateRefreshToken() },
      };
    }

    const sender = this.email();
    if (sender === null) {
      log("error", "usersroom.magiclink.unconfigured", {});
      return { ok: false, code: "internal" };
    }

    const token = generateRefreshToken();
    const code = generateMagicCode();
    // Somebody choosing a password is sent to the web client's page for it,
    // not the App Link: the installed app would take the token and sign in,
    // and no password would have been set (ADR 0019). The purpose changes the
    // email and nothing else — it is not stored with the link.
    const link =
      purpose === "set-password"
        ? passwordLinkUrl(this.webBaseUrl(), token)
        : magicLinkUrl(this.env.APP_BASE_URL, token);
    const result = await sendMagicLinkEmail(
      this.env.BREVO_API_KEY,
      sender,
      normalized,
      link,
      code,
      MAGIC_LINK_TTL_MS / 60_000,
      purpose,
    );
    if (!result.sent) return { ok: false, code: "internal" };

    // Its own random value, not derived from the token: leaking it (it goes
    // straight to the client, unlike the token which only ever leaves this
    // Worker inside a mailed link) must not help anyone guess or verify the
    // sign-in token itself (ADR 0005's reasoning for the token, reapplied).
    const requestId = generateRefreshToken();

    // Stored only after the send succeeds: a token nobody's inbox will ever
    // show is not worth spending a write on, and it would just sit there
    // until deleteExpiredMagicLinks caught up with it.
    const tokenHash = await hashRefreshToken(token);
    const codeHash = await hashMagicCode(code, tokenHash, this.env.JWT_SIGNING_KEY);
    this.ctx.storage.transactionSync(() => {
      deleteMagicLinksForEmail(this.sql, normalized);
      insertMagicLink(this.sql, {
        tokenHash,
        email: normalized,
        expiresAt: new Date(now + MAGIC_LINK_TTL_MS).toISOString(),
        createdAt: new Date(now).toISOString(),
        requestId,
        messageId: result.messageId,
        codeHash,
        codeAttempts: 0,
      });
      deleteExpiredMagicLinks(this.sql, new Date(now).toISOString());
    });
    log("info", "usersroom.magiclink.sent", {});
    return { ok: true, value: { expiresIn: MAGIC_LINK_TTL_MS / 1000, requestId } };
  }

  /**
   * Polled by the client every few seconds while it waits (`GET
   * /auth/magic/status`) — never authenticated, since there is no session
   * yet, so `requestId` is the only thing that gates it (D4: no email in
   * either direction). An unknown or superseded request answers "not
   * delivered" rather than an error — the same enumeration reasoning
   * `invalid-token` uses, so a guessed or stale id learns nothing.
   *
   * Rate-limited like every other unauthenticated auth endpoint, but the
   * limit itself is the whole answer on refusal: skip the Brevo call and
   * say "not delivered yet" rather than surface a `rate-limited` the client
   * would have to do something with mid-poll.
   */
  async magicLinkStatus(
    requestId: string,
    clientKey: string,
    now: number,
  ): Promise<{ delivered: boolean }> {
    if (!this.consume(MAGIC_STATUS_PER_CLIENT, clientKey, now)) return { delivered: false };

    const row = selectMagicLinkByRequestId(this.sql, requestId);
    if (row === null || row.messageId === null) return { delivered: false };
    return { delivered: await isEmailDelivered(this.env.BREVO_API_KEY, row.messageId) };
  }

  // --- Invite emails (L3) ----------------------------------------------------

  /**
   * Mints an invite scoped to `recipientEmail` and mails the link directly —
   * the owner's own device never sees the bearer token, only whether the
   * send worked. Nothing is stored: unlike a magic link there is no status
   * to poll later, so a token nobody's inbox ever shows costs this DO
   * nothing to have minted.
   *
   * Both rate limits are consumed before Brevo is called, mirroring
   * [requestMagicLink]: an over-budget caller never costs an external API
   * call.
   */
  async sendInviteEmail(
    inviterId: string,
    listId: string,
    listTitle: string,
    recipientEmail: string,
    now: number,
  ): Promise<UsersResult<{ expiresIn: number }>> {
    const normalized = normalizeEmail(recipientEmail);

    if (!this.consume(INVITE_EMAIL_PER_LIST, listId, now)) {
      return { ok: false, code: "rate-limited" };
    }
    const emailBucket = await emailKey(normalized, this.env.JWT_SIGNING_KEY);
    if (!this.consume(INVITE_EMAIL_PER_RECIPIENT, emailBucket, now)) {
      // Same code as the per-list limit: the caller cannot tell whether it
      // was this list or this recipient's own limit that refused them.
      return { ok: false, code: "rate-limited" };
    }

    const sender = this.email();
    if (sender === null) {
      log("error", "usersroom.invite.unconfigured", {});
      return { ok: false, code: "internal" };
    }

    const token = await signInviteToken(
      { listId, sub: inviterId, email: normalized },
      this.env.JWT_SIGNING_KEY,
      now,
    );
    const link = inviteLinkUrl(this.env.APP_BASE_URL, token);
    const ttlDays = INVITE_TOKEN_TTL_SECONDS / (24 * 60 * 60);
    const result = await mailInvite(
      this.env.BREVO_API_KEY,
      sender,
      normalized,
      link,
      listTitle,
      ttlDays,
    );
    if (!result.sent) return { ok: false, code: "internal" };

    log("info", "usersroom.invite.sent", { listId });
    return { ok: true, value: { expiresIn: INVITE_TOKEN_TTL_SECONDS } };
  }

  /**
   * Verifies a token and signs in, creating the account first if the email it
   * names has never been seen (ADR 0005), in one call. The created account gets a password hash nobody
   * knows (random bytes, never derived from anything) rather than no
   * password at all: the `users` table's password columns are `NOT NULL`,
   * and a hash nobody can reproduce is what makes `/auth/login` correctly
   * refuse it forever, not a schema change away from also making that column
   * nullable.
   *
   * The token is burned on every path through here, matched or not — a
   * link is single-use whether it was tapped correctly, twice, or after it
   * expired.
   */
  async verifyMagicLink(
    token: string,
    deviceId: string,
    clientKey: string,
    now: number,
    password?: string,
  ): Promise<UsersResult<Session>> {
    if (!this.consume(MAGIC_VERIFY_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const tokenHash = await hashRefreshToken(token);
    const row = selectMagicLink(this.sql, tokenHash);
    if (row === null) return { ok: false, code: "invalid-token" };

    this.ctx.storage.transactionSync(() => deleteMagicLink(this.sql, tokenHash));

    if (Date.parse(row.expiresAt) <= now) {
      return { ok: false, code: "token-expired" };
    }

    return this.signInByEmail(row.email, deviceId, now, password);
  }

  /**
   * The typed code from the same email (ADR 0008). Finds the outstanding link
   * for [email] and checks the code against it; a right code spends the row
   * exactly as tapping the link would. A wrong one counts twice: towards
   * burning the link on the fifth, and towards the address's daily allowance
   * of wrong codes, which is what actually bounds a guesser — a new link, with
   * five fresh tries, can be asked for every few minutes.
   *
   * The review account's fixed code is checked first and only for its own
   * address; any other code for that address falls through to the ordinary
   * path, attempts and all.
   */
  async verifyMagicCode(
    email: string,
    code: string,
    deviceId: string,
    clientKey: string,
    now: number,
    password?: string,
  ): Promise<UsersResult<Session>> {
    if (!this.consume(MAGIC_VERIFY_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const normalizedEmail = normalizeEmail(email);
    const typed = normalizeMagicCode(code);

    const review = this.reviewAccount();
    if (review !== null && review.email === normalizedEmail && review.code === typed) {
      log("info", "usersroom.magiccode.review-account", {});
      // Never with a password: the review code is a shared secret in a store
      // console, not proof of an inbox, and must not be a way to set one.
      return this.signInByEmail(normalizedEmail, deviceId, now);
    }

    // Checked before the code is: once the allowance is spent, the right code
    // is refused too, or a guesser would learn which guess was right from the
    // one answer that differed. The link in the email still works.
    const wrongBucket = await emailKey(normalizedEmail, this.env.JWT_SIGNING_KEY);
    if (this.exhausted(MAGIC_CODE_WRONG_PER_EMAIL, wrongBucket, now)) {
      log("warn", "usersroom.magiccode.locked", {});
      return { ok: false, code: "rate-limited" };
    }

    const row = selectMagicLinkByEmail(this.sql, normalizedEmail);
    if (row === null || row.codeHash === null) return { ok: false, code: "invalid-token" };

    if (Date.parse(row.expiresAt) <= now) {
      this.ctx.storage.transactionSync(() => deleteMagicLink(this.sql, row.tokenHash));
      return { ok: false, code: "token-expired" };
    }

    const typedHash = await hashMagicCode(typed, row.tokenHash, this.env.JWT_SIGNING_KEY);
    if (typedHash !== row.codeHash) {
      const burned = this.ctx.storage.transactionSync(() => {
        const attempts = incrementMagicCodeAttempts(this.sql, row.tokenHash);
        if (attempts < MAX_MAGIC_CODE_ATTEMPTS) return false;
        deleteMagicLink(this.sql, row.tokenHash);
        return true;
      });
      this.consume(MAGIC_CODE_WRONG_PER_EMAIL, wrongBucket, now);
      log("info", "usersroom.magiccode.wrong", { burned });
      return { ok: false, code: "invalid-token" };
    }

    this.ctx.storage.transactionSync(() => deleteMagicLink(this.sql, row.tokenHash));
    return this.signInByEmail(row.email, deviceId, now, password);
  }

  /**
   * Signs in as the account for an address whose inbox has just been proved,
   * creating it the first time — shared by the link, the code, and the review
   * account.
   *
   * With [password], that becomes the account's password in the same step
   * (ADR 0019): a new account is created with it, an existing one has its
   * password replaced. This is the only way a password is ever attached to an
   * address without a session for it, and it is reached only past the proof
   * above. One derivation either way — a new account is not first given the
   * random hash and then a real one.
   */
  private async signInByEmail(
    email: string,
    deviceId: string,
    now: number,
    password?: string,
  ): Promise<UsersResult<Session>> {
    const chosen = password === undefined ? null : await hashPassword(password);

    let user = selectUserByEmail(this.sql, email);
    if (user === null) {
      const created = await this.createProvenUser(email, now, chosen);
      if (!created.ok) return created;
      user = selectUserByEmail(this.sql, email);
    } else if (chosen !== null) {
      const userId = user.id;
      this.ctx.storage.transactionSync(() =>
        setUserPassword(this.sql, userId, chosen, new Date(now).toISOString()),
      );
      log("info", "usersroom.password.set", { userId, via: "email" });
    }
    // Unreachable except by a storage bug: just written or just read above.
    if (user === null) return { ok: false, code: "not-found" };

    return { ok: true, value: await this.issueSession(user.id, deviceId, now) };
  }

  /** The Play review account, when both secrets are set and the code is long
   * enough to be worth trusting (ADR 0008); null otherwise. Read per call —
   * two string reads are not worth caching and would outlive a rotated secret. */
  private reviewAccount(): { email: string; code: string } | null {
    const email = this.env.REVIEW_EMAIL;
    const code = this.env.REVIEW_CODE;
    if (typeof email !== "string" || typeof code !== "string") return null;
    const normalizedCode = normalizeMagicCode(code);
    if (email.trim().length === 0 || normalizedCode.length < MIN_REVIEW_CODE_LENGTH) return null;
    return { email: normalizeEmail(email), code: normalizedCode };
  }

  /** An account for an address that has just proved its inbox. Without a
   * chosen password it gets a random one — see the note on [verifyMagicLink]
   * for why that is random rather than absent. Not rate-limited itself: the
   * verify that led here already consumed the caller's budget. */
  private async createProvenUser(
    email: string,
    now: number,
    chosen: PasswordHash | null,
  ): Promise<UsersResult<string>> {
    if (selectUserByEmail(this.sql, email) !== null) {
      return { ok: false, code: "already-exists" };
    }
    const password = chosen ?? (await hashPassword(generateRefreshToken()));
    const id = crypto.randomUUID();
    const createdAt = new Date(now).toISOString();
    this.ctx.storage.transactionSync(() => {
      insertUser(this.sql, {
        id,
        email,
        password,
        passwordSetAt: chosen === null ? null : createdAt,
        createdAt,
      });
    });
    log("info", "usersroom.user.created", {
      userId: id,
      via: chosen === null ? "magic-link" : "magic-link-with-password",
    });
    return { ok: true, value: id };
  }

  // --- Passwords from a session (ADR 0019) ----------------------------------

  /** Whether this account has a password somebody chose. Null for an id with
   * no account — a session that outlived its account's deletion. */
  async passwordStatus(userId: string): Promise<{ hasPassword: boolean } | null> {
    const user = selectUserById(this.sql, userId);
    return user === null ? null : { hasPassword: user.passwordSetAt !== null };
  }

  /**
   * Whether [password] is this account's current one. Its own call, apart from
   * [setPassword], because each is one PBKDF2 derivation and a single
   * invocation has CPU for about one (see PASSWORD_ITERATIONS).
   *
   * Wrong ones count towards the same per-address allowance as wrong logins,
   * and past it the right one is refused too: a stolen session must not be a
   * way around the limit on guessing the password.
   */
  async checkPassword(userId: string, password: string, now: number): Promise<UsersResult<null>> {
    const user = selectUserById(this.sql, userId);
    if (user === null) return { ok: false, code: "not-found" };

    const wrongBucket = await emailKey(user.email, this.env.JWT_SIGNING_KEY);
    if (this.exhausted(LOGIN_WRONG_PER_EMAIL, wrongBucket, now)) {
      return { ok: false, code: "rate-limited" };
    }
    if (!(await verifyPassword(password, user.password))) {
      this.consume(LOGIN_WRONG_PER_EMAIL, wrongBucket, now);
      return { ok: false, code: "invalid-credentials" };
    }
    return { ok: true, value: null };
  }

  /**
   * Sets this account's password. Whether the caller had to show the current
   * one first is the Worker's decision (`handlePassword`), made from
   * [passwordStatus] and [checkPassword]; this method trusts its caller the
   * way every other one here does (L3).
   *
   * The account's address is then told, best-effort: this is the one way a
   * password changes without the inbox being involved, so somebody who took a
   * session cannot quietly turn it into a password. A failed send does not
   * undo the change — the person who asked is looking at a "saved" they are
   * owed.
   */
  async setPassword(userId: string, password: string, now: number): Promise<UsersResult<null>> {
    const user = selectUserById(this.sql, userId);
    if (user === null) return { ok: false, code: "not-found" };
    if (!this.consume(PASSWORD_SET_PER_USER, userId, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const hashed = await hashPassword(password);
    this.ctx.storage.transactionSync(() =>
      setUserPassword(this.sql, userId, hashed, new Date(now).toISOString()),
    );
    log("info", "usersroom.password.set", { userId, via: "session" });

    const sender = this.email();
    if (sender !== null && typeof this.env.BREVO_API_KEY === "string") {
      const notice = await sendPasswordSetNotice(
        this.env.BREVO_API_KEY,
        sender,
        user.email,
        this.webBaseUrl(),
      );
      if (!notice.sent) log("warn", "usersroom.password.notice-failed", { userId });
    }
    return { ok: true, value: null };
  }

  /** Where the web client lives (ADR 0018), for a link that must open there
   * rather than in the app. A deployment with one host for both has only
   * `APP_BASE_URL`. */
  private webBaseUrl(): string {
    const web = this.env.WEB_BASE_URL;
    return typeof web === "string" && web.length > 0 ? web : this.env.APP_BASE_URL;
  }

  /**
   * Rotation (L1): the presented token is spent and a new one returned. The
   * spent row is kept, not deleted — that is what makes a replay detectable
   * rather than indistinguishable from a token that never existed.
   *
   * A spent token whose replacement has never been used is not a replay
   * (ADR 0013). Its client asked, the server answered, and the answer never
   * arrived — a dropped connection, an app closed or backgrounded mid-request.
   * That client is answered again: a new token, and the unreceived one retired.
   * Only once the chain has moved on past a token does presenting it again mean
   * somebody else has it.
   *
   * The new token is hashed before the lookup so that everything from the read
   * to the write runs without yielding: two presentations of one token can then
   * never both see it unspent.
   */
  async rotateRefreshToken(
    refreshToken: string,
    deviceId: string,
    clientKey: string,
    now: number,
  ): Promise<UsersResult<Session>> {
    if (!this.consume(REFRESH_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const tokenHash = await hashRefreshToken(refreshToken);
    const token = generateRefreshToken();
    const newHash = await hashRefreshToken(token);

    const row = selectRefreshToken(this.sql, tokenHash);

    if (row === null) return { ok: false, code: "invalid-credentials" };

    // The replacement this token was exchanged for, if nobody has used it yet.
    const unreceived =
      row.usedAt !== null && row.replacedBy !== null && row.deviceId === deviceId
        ? selectRefreshToken(this.sql, row.replacedBy)
        : null;
    const lostAnswer =
      unreceived !== null && unreceived.usedAt === null && Date.parse(unreceived.expiresAt) > now;

    if (row.usedAt !== null && !lostAnswer) {
      // Someone is presenting a token that was already exchanged, and what it
      // was exchanged for has been used since (or there is no record of it, or
      // it is another device asking). Either it was stolen, or a legitimate
      // client replayed one — both mean the token is loose, so every session
      // for this user goes (L1).
      const revoked = this.ctx.storage.transactionSync(() =>
        deleteRefreshTokensForUser(this.sql, row.userId),
      );
      log("warn", "usersroom.refresh.reuse-detected", { userId: row.userId, revoked });
      return { ok: false, code: "token-reused" };
    }

    if (Date.parse(row.expiresAt) <= now) {
      return { ok: false, code: "token-expired" };
    }

    if (row.deviceId !== deviceId) {
      // Device-scoped (L1). Not treated as a reuse signal: a client bug that
      // sent the wrong device id should not log the household out.
      log("warn", "usersroom.refresh.device-mismatch", { userId: row.userId });
      return { ok: false, code: "invalid-credentials" };
    }

    const nowIso = new Date(now).toISOString();

    this.ctx.storage.transactionSync(() => {
      markRefreshTokenUsed(this.sql, tokenHash, nowIso, newHash);
      // Retired, not deleted, and pointed at the new token too: if the first
      // answer did arrive after all, its holder is answered the same way.
      if (lostAnswer) markRefreshTokenUsed(this.sql, unreceived.tokenHash, nowIso, newHash);
      insertRefreshToken(this.sql, {
        tokenHash: newHash,
        userId: row.userId,
        deviceId,
        issuedAt: nowIso,
        expiresAt: new Date(now + REFRESH_TOKEN_TTL_MS).toISOString(),
        usedAt: null,
      });
      deleteExpiredRefreshTokens(this.sql, nowIso);
    });

    if (lostAnswer) log("info", "usersroom.refresh.lost-answer-reissued", { userId: row.userId });
    return { ok: true, value: { userId: row.userId, refreshToken: token } };
  }

  /**
   * A short-lived, single-use credential a browser can put in the WebSocket
   * upgrade's query string, since it cannot set `Authorization` on that
   * request the way OkHttp can (ADR 0009). Bound to the device that asked for
   * it, the same as a refresh token — [redeemWsTicket] hands that binding
   * back rather than trusting whatever `?deviceId=` a socket connects with.
   */
  async mintWsTicket(
    userId: string,
    deviceId: string,
    clientKey: string,
    now: number,
  ): Promise<UsersResult<{ ticket: string; expiresIn: number }>> {
    if (!this.consume(WS_TICKET_MINT_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const ticket = generateRefreshToken(); // 256 random bits — the name is generic in practice
    const ticketHash = await hashRefreshToken(ticket);
    const nowIso = new Date(now).toISOString();

    this.ctx.storage.transactionSync(() => {
      insertWsTicket(this.sql, {
        ticketHash,
        userId,
        deviceId,
        issuedAt: nowIso,
        expiresAt: new Date(now + WS_TICKET_TTL_MS).toISOString(),
        usedAt: null,
      });
      deleteExpiredWsTickets(this.sql, nowIso);
    });

    return { ok: true, value: { ticket, expiresIn: WS_TICKET_TTL_MS / 1000 } };
  }

  /**
   * Redeems a ticket exactly once (ADR 0009). Unlike a refresh token there is
   * no reuse-detection fallout: a ws ticket's only job is to cross the wire
   * once, in a URL, so a second presentation is just refused, not treated as
   * a signal to revoke anything. Not rate-limited itself — [mintWsTicket]
   * already gates how many of these can exist, and the value being presented
   * is 256 random bits, not a guess.
   */
  async redeemWsTicket(
    ticket: string,
    now: number,
  ): Promise<UsersResult<{ userId: string; deviceId: string }>> {
    const ticketHash = await hashRefreshToken(ticket);
    const row = selectWsTicket(this.sql, ticketHash);

    if (row === null || row.usedAt !== null) {
      return { ok: false, code: "invalid-token" };
    }
    if (Date.parse(row.expiresAt) <= now) {
      return { ok: false, code: "token-expired" };
    }

    this.ctx.storage.transactionSync(() => {
      markWsTicketUsed(this.sql, ticketHash, new Date(now).toISOString());
    });

    return { ok: true, value: { userId: row.userId, deviceId: row.deviceId } };
  }

  /**
   * Erases an account (ADR 0007). One transaction: owned lists that others are
   * on pass to their longest-standing member; lists nobody else is on are
   * handed back for the Worker to erase; every row naming the user goes.
   *
   * Not refused for an account that is already gone — that answers as done,
   * so a client that lost the first response can retry. The id comes from a
   * verified access token, so there is nothing to enumerate.
   */
  async deleteAccount(userId: string): Promise<AccountErasure> {
    const erasure: AccountErasure = { erasedLists: [], sharedLists: [] };
    const user = selectUserById(this.sql, userId);
    if (user === null) return erasure;

    let handedOver = 0;
    this.ctx.storage.transactionSync(() => {
      for (const { listId, role } of selectRolesForUser(this.sql, userId)) {
        const successor = selectLongestOtherMember(this.sql, listId, userId);
        if (successor === null) {
          erasure.erasedLists.push(listId);
          deleteListHead(this.sql, listId);
          continue;
        }
        erasure.sharedLists.push(listId);
        if (role === "owner") {
          updateMembershipRole(this.sql, successor, listId, "owner");
          handedOver += 1;
        }
      }

      deleteMembershipsForUser(this.sql, userId);
      deleteRefreshTokensForUser(this.sql, userId);
      deleteDevicesForUser(this.sql, userId);
      deleteMagicLinksForEmail(this.sql, user.email);
      deleteAccountDeletionRequestsForUser(this.sql, userId);
      deleteUser(this.sql, userId);
    });

    // The account's own sockets go with it, and whoever is left on a list it
    // shared is one member fewer — and possibly its owner now (ADR 0017).
    for (const socket of this.ctx.getWebSockets(userId)) {
      try {
        socket.close(1008, "account-deleted");
      } catch (err) {
        log("warn", "usersroom.signals.close-failed", { error: String(err) });
      }
    }
    this.membershipsChanged(
      erasure.sharedLists.flatMap((listId) => selectMemberUserIds(this.sql, listId)),
    );

    log("info", "usersroom.account.deleted", {
      userId,
      erased: erasure.erasedLists.length,
      shared: erasure.sharedLists.length,
      handedOver,
    });
    return erasure;
  }

  /**
   * The web page's first step (ADR 0007, "From the web"): mails a link that
   * confirms deleting the account for [email], when there is one. Answers the
   * same either way, so the page cannot be used to ask whether an address has
   * an account — though the send makes the known-account case slower, a
   * difference registration's own `already-exists` already gives away.
   *
   * [origin] is the site the request came from, so the link returns to the
   * page on that same deployment rather than to prod from dev.
   */
  async requestAccountDeletion(
    email: string,
    origin: string,
    clientKey: string,
    now: number,
  ): Promise<UsersResult<{ expiresIn: number }>> {
    const normalized = normalizeEmail(email);
    const answer = { ok: true as const, value: { expiresIn: ACCOUNT_DELETION_TTL_MS / 1000 } };

    if (!this.consume(ACCOUNT_DELETION_REQUEST_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }
    const emailBucket = await emailKey(normalized, this.env.JWT_SIGNING_KEY);
    if (!this.consume(ACCOUNT_DELETION_REQUEST_PER_EMAIL, emailBucket, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const user = selectUserByEmail(this.sql, normalized);
    if (user === null) return answer;

    const sender = this.email();
    if (sender === null) {
      log("error", "usersroom.account-deletion.unconfigured", {});
      return { ok: false, code: "internal" };
    }

    const token = generateRefreshToken();
    const link = new URL("/account/delete/confirm", origin);
    link.searchParams.set("token", token);
    const result = await sendAccountDeletionEmail(
      this.env.BREVO_API_KEY,
      sender,
      normalized,
      link.toString(),
      ACCOUNT_DELETION_TTL_MS / 60_000,
    );
    if (!result.sent) return { ok: false, code: "internal" };

    const tokenHash = await hashRefreshToken(token);
    const nowIso = new Date(now).toISOString();
    this.ctx.storage.transactionSync(() => {
      deleteAccountDeletionRequestsForUser(this.sql, user.id);
      insertAccountDeletionRequest(this.sql, {
        tokenHash,
        userId: user.id,
        expiresAt: new Date(now + ACCOUNT_DELETION_TTL_MS).toISOString(),
        createdAt: nowIso,
      });
      deleteExpiredAccountDeletionRequests(this.sql, nowIso);
    });
    log("info", "usersroom.account-deletion.requested", { userId: user.id });
    return answer;
  }

  /**
   * The web page's second step: spends the token and names the account it was
   * minted for, which the Worker then erases exactly as `DELETE /account` does.
   * Burned on every path, like a magic link, so a link works once whether it
   * was right, late, or replayed.
   */
  async confirmAccountDeletion(
    token: string,
    clientKey: string,
    now: number,
  ): Promise<UsersResult<{ userId: string }>> {
    if (!this.consume(ACCOUNT_DELETION_CONFIRM_PER_CLIENT, clientKey, now)) {
      return { ok: false, code: "rate-limited" };
    }

    const tokenHash = await hashRefreshToken(token);
    const row = selectAccountDeletionRequest(this.sql, tokenHash);
    if (row === null) return { ok: false, code: "invalid-token" };

    this.ctx.storage.transactionSync(() => deleteAccountDeletionRequest(this.sql, tokenHash));
    if (Date.parse(row.expiresAt) <= now) return { ok: false, code: "token-expired" };

    return { ok: true, value: { userId: row.userId } };
  }

  async checkMembership(userId: string, listId: string): Promise<Membership | null> {
    return selectMembership(this.sql, userId, listId);
  }

  async listMemberships(userId: string): Promise<Membership[]> {
    return selectMemberships(this.sql, userId);
  }

  /** Who is on one list (#60). The route has already established that the
   *  caller is one of them, so there is no check to repeat here. */
  async listMembers(listId: string): Promise<ListMember[]> {
    return selectListMembers(this.sql, listId);
  }

  /**
   * Takes [targetUserId] off [listId] (#60).
   *
   * Two callers may (L3): the owner removing somebody else, or anybody
   * removing themselves. An owner removing *themselves* is refused — a list
   * with no owner is one nobody can ever share again, and deleting the list is
   * the thing they actually mean.
   *
   * `forbidden` for a membership that is not there, not `not-found`: the same
   * rule [setListPosition] follows, so this cannot be used to ask who is on a
   * list.
   */
  async removeMembership(
    callerUserId: string,
    listId: string,
    targetUserId: string,
    byDeviceId?: string,
  ): Promise<UsersResult<{ listId: string; userId: string }>> {
    const caller = selectMembership(this.sql, callerUserId, listId);
    if (caller === null) return { ok: false, code: "forbidden" };

    const removingSelf = callerUserId === targetUserId;
    if (!removingSelf && caller.role !== "owner") {
      log("info", "usersroom.membership.remove-denied", { listId });
      return { ok: false, code: "forbidden" };
    }
    if (removingSelf && caller.role === "owner") {
      log("info", "usersroom.membership.owner-cannot-leave", { listId });
      return { ok: false, code: "forbidden" };
    }

    let removed = false;
    this.ctx.storage.transactionSync(() => {
      removed = deleteMembership(this.sql, targetUserId, listId);
    });
    if (!removed) return { ok: false, code: "forbidden" };

    // The one who left loses the list; everybody still on it is one fewer.
    this.membershipsChanged([targetUserId, ...selectMemberUserIds(this.sql, listId)], byDeviceId);
    log("info", "usersroom.membership.removed", { listId, removingSelf });
    return { ok: true, value: { listId, userId: targetUserId } };
  }

  /**
   * Moves one list in this user's own ordering (PROTOCOL.md "Ordering the
   * lists"). Nobody else on the list sees it: the key lives on the membership,
   * not on the list.
   *
   * Last-write-wins on one column the caller alone owns, so a replayed request
   * is the same state and no idempotency key is needed. Refused with
   * `forbidden` rather than `not-found` when the caller is not a member (L3).
   */
  async setListPosition(
    userId: string,
    listId: string,
    position: string,
    byDeviceId?: string,
  ): Promise<UsersResult<{ listId: string; position: string }>> {
    let moved = false;
    this.ctx.storage.transactionSync(() => {
      moved = updateMembershipPosition(this.sql, userId, listId, position);
    });
    if (!moved) {
      log("warn", "usersroom.position.not-a-member", { userId, listId });
      return { ok: false, code: "forbidden" };
    }
    this.membershipsChanged([userId], byDeviceId);
    return { ok: true, value: { listId, position } };
  }

  /**
   * Replaces this user's notification choice for one list (ADR 0012,
   * PROTOCOL.md "Notifications for a list"). The same shape as
   * [setListPosition], for the same reasons: one value the caller alone owns,
   * last write wins, `forbidden` for a list they are not on (L3).
   */
  async setListNotify(
    userId: string,
    listId: string,
    events: NotifyEvent[],
    byDeviceId?: string,
  ): Promise<UsersResult<{ listId: string; events: NotifyEvent[] }>> {
    let changed = false;
    this.ctx.storage.transactionSync(() => {
      changed = updateMembershipNotify(this.sql, userId, listId, events);
    });
    if (!changed) {
      log("warn", "usersroom.notify.not-a-member", { userId, listId });
      return { ok: false, code: "forbidden" };
    }
    this.membershipsChanged([userId], byDeviceId);
    // Answered in the protocol's order, the same way `/auth/memberships` reads
    // it back, so a client comparing the two never sees a spurious difference.
    return { ok: true, value: { listId, events: NOTIFY_EVENTS.filter((e) => events.includes(e)) } };
  }

  /** The shared voice library: the winning correction per mishearing (ADR 0016). */
  async getVoiceCorrections(): Promise<VoiceCorrectionRecord[]> {
    return selectVoiceCorrections(this.sql, MAX_STORED_VOICE_CORRECTIONS).map((row) => ({
      heard: row.heard,
      saved: row.saved,
      language: row.language === "af" ? "af" : "en",
    }));
  }

  /** Counts one submission of a correction towards the shared library. Anonymous: no user id is kept. */
  async addVoiceCorrection(
    record: VoiceCorrectionRecord,
    heardKey: string,
    savedKey: string,
    now: number,
  ): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      addVoiceCorrectionSubmission(
        this.sql,
        { heardKey, savedKey, heard: record.heard, saved: record.saved, language: record.language },
        now,
        SHARED_CORRECTIONS_KEPT,
      );
    });
  }

  /** The caller's background-sync setting (ADR 0010, PROTOCOL.md
   *  "Background sync setting"). `not-found` for a userId that does not
   *  exist — the access token was valid, so this would mean the account was
   *  deleted mid-session, not a caller error. */
  async getSyncSettings(userId: string): Promise<UsersResult<SyncSettings>> {
    const settings = selectSyncSettings(this.sql, userId);
    if (settings === null) return { ok: false, code: "not-found" };
    return { ok: true, value: settings };
  }

  /**
   * Applies whichever fields `patch` carries onto the caller's current
   * setting and writes the result back whole — last-write-wins on a value
   * only this user ever writes, the same reasoning [setListPosition] gives
   * for skipping an idempotency key (F5.2 does not apply).
   */
  async setSyncSettings(
    userId: string,
    patch: SyncSettingsPatch,
  ): Promise<UsersResult<SyncSettings>> {
    const current = selectSyncSettings(this.sql, userId);
    if (current === null) return { ok: false, code: "not-found" };

    const next: SyncSettings = {
      enabled: patch.enabled ?? current.enabled,
      intervalMinutes: patch.intervalMinutes ?? current.intervalMinutes,
    };
    this.ctx.storage.transactionSync(() => {
      updateSyncSettings(this.sql, userId, next);
    });
    return { ok: true, value: next };
  }

  /**
   * Idempotent by design (L3): accepting an invite twice is a no-op rather
   * than an error, matching the spirit of F5.2.
   *
   * `expectedEmail`, when given, is the invite's own bound recipient (its
   * JWT `email` claim) — this is what makes holding the token insufficient
   * to join: the accepting account's own email must match it too. `forbidden`
   * is the same code an owner-only route already answers with, so a caller
   * cannot use this response to distinguish "wrong account" from any other
   * kind of "you may not do this."
   */
  async addMembership(
    userId: string,
    listId: string,
    role: MembershipRole,
    now: number,
    expectedEmail?: string,
    byDeviceId?: string,
  ): Promise<UsersResult<{ alreadyMember: boolean }>> {
    const user = selectUserById(this.sql, userId);
    if (user === null) return { ok: false, code: "not-found" };
    if (expectedEmail !== undefined && normalizeEmail(user.email) !== expectedEmail) {
      log("info", "usersroom.membership.wrong-recipient", { listId });
      return { ok: false, code: "forbidden" };
    }

    const existing = selectMembership(this.sql, userId, listId);
    if (existing !== null) return { ok: true, value: { alreadyMember: true } };

    // An invite outlives the list it names: its owner may have deleted their
    // account since, leaving nobody on it and its room erased (ADR 0007).
    // Joining would make this caller a member of nothing, with no owner.
    if (countListMembers(this.sql, listId) === 0) {
      log("info", "usersroom.membership.list-gone", { listId });
      return { ok: false, code: "forbidden" };
    }

    this.ctx.storage.transactionSync(() => {
      insertMembership(this.sql, userId, listId, role, new Date(now).toISOString());
    });
    // The joiner gains a list; everybody already on it gains a member.
    this.membershipsChanged(selectMemberUserIds(this.sql, listId), byDeviceId);
    log("info", "usersroom.membership.added", { userId, listId, role });
    return { ok: true, value: { alreadyMember: false } };
  }

  /**
   * Claims an unowned list id as owner.
   *
   * List ids are client-generated (F5.1), so the server never mints one and
   * cannot hand out ownership at creation time. Instead the first caller to
   * claim an id that nobody holds becomes its owner; a claim on an id someone
   * else already holds is refused. Re-claiming a list you are already on is a
   * no-op, so an outbox retry of the same create is harmless.
   *
   * A UUIDv7 is not guessable in practice, so this is not a land-grab risk;
   * the check exists so that a collision or a malicious guess fails loudly
   * rather than silently joining someone else's shopping list.
   */
  async claimList(
    userId: string,
    listId: string,
    now: number,
    byDeviceId?: string,
  ): Promise<UsersResult<{ alreadyMember: boolean }>> {
    const existing = selectMembership(this.sql, userId, listId);
    if (existing !== null) return { ok: true, value: { alreadyMember: true } };

    if (countListMembers(this.sql, listId) > 0) {
      log("warn", "usersroom.claim.already-owned", { userId, listId });
      return { ok: false, code: "forbidden" };
    }

    this.ctx.storage.transactionSync(() => {
      insertMembership(this.sql, userId, listId, "owner", new Date(now).toISOString());
    });
    // This account's other devices have a list they have never heard of.
    this.membershipsChanged([userId], byDeviceId);
    log("info", "usersroom.list.claimed", { userId, listId });
    return { ok: true, value: { alreadyMember: false } };
  }

  // --- Push (M2) ----------------------------------------------------------

  /**
   * Files this device's FCM token (M2). Called on every sync where the token
   * the client holds is not the one the server was last told, so it covers
   * both `onNewToken` and a first install.
   *
   * The device id comes from the caller's access token, never from a request
   * body — see the route in index.ts. Signing in as somebody else on the same
   * phone re-points the row rather than adding a second one, which is what
   * stops a handed-on phone being woken for its previous owner.
   */
  async registerDevice(
    userId: string,
    deviceId: string,
    registration: RegisterDeviceRequest,
    now: number,
  ): Promise<void> {
    // Which service the token is from is decided by which field carried it
    // (ADR 0023). Validation has already refused a body with both.
    const device: DeviceRow =
      "apnsToken" in registration
        ? {
            deviceId,
            userId,
            token: registration.apnsToken,
            service: "apns",
            apnsEnvironment: registration.apnsEnvironment,
          }
        : { deviceId, userId, token: registration.fcmToken, service: "fcm", apnsEnvironment: null };
    this.ctx.storage.transactionSync(() => {
      upsertDevice(this.sql, device, new Date(now).toISOString());
    });
    // The token is the address of somebody's phone. Log that one exists, never
    // what it is (D4).
    log("info", "usersroom.device.registered", { userId, deviceId, service: device.service });
  }

  /** Every registered device on this list. Not an authorization check — see
   * `selectDevicesForList`. Exposed so the fan-out can be tested without a
   * network. */
  async devicesForList(listId: string): Promise<ListDeviceRow[]> {
    return selectDevicesForList(this.sql, listId);
  }

  /**
   * Hears about one accepted change: records the list's new head, then wakes
   * the member devices that did not already get it over a socket (M2).
   *
   * `ListRoom` calls this after it has committed, passing the device ids it
   * knows are connected plus the one that made the write. Membership lives
   * here, so the fan-out lives here too — and the object that owns the device
   * rows is also the one that can drop a dead token without a second hop.
   *
   * The head comes first and does not depend on push being configured: it is
   * what lets `/auth/memberships` tell a phone which lists to skip, and a
   * deployment with no FCM credential still has phones polling it.
   *
   * Fire-and-forget by design: this returns as soon as the send is scheduled.
   * A push is a hint, and a caller that waited for Google before answering the
   * client would have made a write slower in order to make it no more correct.
   * The same is true of the head, which is why clients treat it as a lower
   * bound.
   *
   * `authorUserId` decides priority, never who is woken (ADR 0012): a device
   * whose account wants notifications for this list, and did not make the
   * write, goes `high`, because it is about to show something; every other
   * device goes `normal`. Android demotes an app whose high-priority pushes
   * end in no notification, so spending `high` on a silent sync would slowly
   * cost the pushes that do matter.
   */
  async listChanged(
    listId: string,
    seq: number,
    connected: string[],
    authorUserId: string | null = null,
  ): Promise<void> {
    recordListHead(this.sql, listId, seq);

    // After the head, so a client that answers a signal by asking for its
    // memberships already sees it. Before the push, and not dependent on it:
    // a deployment with no FCM credential still has browsers (ADR 0017).
    const already = new Set(connected);
    if (this.ctx.getWebSockets().length > 0) {
      this.signal(
        selectMemberUserIds(this.sql, listId),
        { type: SIGNAL_LIST_CHANGED, listId, seq },
        already,
      );
    }

    const google = this.fcm();
    const apple = this.apns();
    if (google === null && apple === null) return;

    // A device whose push service this deployment has no credential for cannot
    // be woken, and must not use up a place under the cap.
    const reachable = selectDevicesForList(this.sql, listId).filter((device) =>
      device.service === "apns" ? apple !== null : google !== null,
    );
    const planned = planWake(reachable, already, authorUserId, MAX_WAKE_TARGETS);

    // Logged on both sides of the decision, because a successful send says
    // nothing on its own: without this, "no wake in the log" cannot be told
    // apart from "every member device was already connected", and the two have
    // opposite meanings when a phone did not hear about a change.
    if (planned.length === 0) {
      log("info", "usersroom.wake.skipped", { listId, seq, connected: already.size });
      return;
    }

    const androids: WakeTarget[] = [];
    const iphones: ApnsTarget[] = [];
    for (const target of planned) {
      if (target.service === "apns") {
        iphones.push({
          deviceId: target.deviceId,
          token: target.token,
          environment: target.apnsEnvironment ?? "production",
        });
      } else {
        androids.push({
          deviceId: target.deviceId,
          fcmToken: target.token,
          priority: target.priority,
        });
      }
    }

    log("info", "usersroom.wake.sent", {
      listId,
      seq,
      count: planned.length,
      high: planned.filter((target) => target.priority === "high").length,
      apns: iphones.length,
    });

    const payload = wakeData(listId, seq);
    const now = Date.now();
    const sends: Promise<string[]>[] = [];
    if (google !== null) sends.push(google.wake(androids, payload, now));
    if (apple !== null) sends.push(apple.wake(iphones, payload, now));

    this.ctx.waitUntil(
      Promise.all(sends).then((results) => {
        // An uninstalled app keeps its row otherwise, and every later write
        // pays a round trip to be told the same thing again.
        const gone = results.flat();
        if (gone.length === 0) return;
        this.ctx.storage.transactionSync(() => {
          for (const deviceId of gone) deleteDevice(this.sql, deviceId);
        });
        log("info", "usersroom.device.dropped", { count: gone.length });
      }),
    );
  }

  /** Built once per instance, including the decision that there is nothing to
   * build. Parsing a service account costs nothing, but doing it per push
   * would hide how often it fails. */
  private fcm(): FcmSender | null {
    if (!this.senderResolved) {
      this.senderResolved = true;
      const account: ServiceAccount | null = parseServiceAccount(this.env.FCM_SERVICE_ACCOUNT_JSON);
      if (account === null) {
        log("info", "usersroom.push.disabled", {});
      } else {
        this.sender = new FcmSender(account);
      }
    }
    return this.sender;
  }

  /**
   * The sender for iPhones, built once per instance like [fcm] (ADR 0023).
   *
   * The token it signs in to Apple with is kept in this object's storage, not
   * in the sender: this object is evicted between writes, and Apple refuses a
   * sender that turns up with a new token every few minutes.
   */
  private apns(): ApnsSender | null {
    if (!this.appleSenderResolved) {
      this.appleSenderResolved = true;
      const key: ApnsKey | null = parseApnsKey(this.env.APNS_KEY_JSON);
      if (key === null) {
        log("info", "usersroom.push.apns-disabled", {});
      } else {
        this.appleSender = new ApnsSender(key, {
          load: () => selectApnsProviderToken(this.sql),
          save: (entry) => upsertApnsProviderToken(this.sql, entry),
          clear: () => deleteApnsProviderToken(this.sql),
        });
      }
    }
    return this.appleSender;
  }

  /** Built once per instance, mirroring [fcm]. Unlike FCM, an unconfigured
   * sender is logged as an error, not an info: FCM absent just means slower
   * sync, EMAIL_FROM absent means every /auth/magic/request fails. */
  private email(): EmailSender | null {
    if (!this.emailSenderResolved) {
      this.emailSenderResolved = true;
      this.emailSender = parseEmailSender(this.env.EMAIL_FROM, this.env.EMAIL_FROM_NAME);
    }
    return this.emailSender;
  }

  /** Whether any account exists at all — used by the admin route to refuse
   * bootstrapping a second time without an explicit token. */
  async userCount(): Promise<number> {
    return countUsers(this.sql);
  }

  /** Every list id any membership here points at (#84) — the admin stats
   *  route fans out to each one over RPC for its own item count, the same
   *  way [deleteAccount]'s result hands the Worker a list of ids to act on
   *  rather than this room reaching into ListRoom itself. */
  async listIds(): Promise<string[]> {
    return selectDistinctListIds(this.sql);
  }

  /** Every (account, list) membership (#84) — the admin stats route joins
   *  these against each list's own counts to total them per account. */
  async allMemberships(): Promise<{ userId: string; listId: string }[]> {
    return selectAllMemberships(this.sql);
  }

  /** Every account's id and email, newest first (#84) — raw; the Worker
   *  obscures the domain before it ever reaches a response body. */
  async accounts(): Promise<{ userId: string; email: string }[]> {
    return selectAccountsNewestFirst(this.sql);
  }

  /**
   * Fixed window: the first attempt opens one, and everything inside it counts
   * against the same allowance until it closes. Returns whether this attempt is
   * within the limit.
   *
   * An attempt over the limit still increments, so hammering keeps the window
   * shut rather than rolling it — which is the point of refusing.
   */
  /** Whether [limit] is already used up for [key], without counting this ask
   * against it — for limits that count only failures, which are consumed after
   * the outcome is known. Dev is never limited, as in [consume]. */
  private exhausted(limit: RateLimit, key: string, now: number): boolean {
    if (this.env.ENVIRONMENT === "dev") return false;
    const current = selectRateLimit(this.sql, bucketFor(limit, key));
    if (current === null || now - current.windowStartedAt >= limit.windowMs) return false;
    return current.count >= limit.limit;
  }

  private consume(limit: RateLimit, clientKey: string, now: number): boolean {
    // Dev deployment only (env.ENVIRONMENT, wrangler.jsonc) — prod stays limited.
    if (this.env.ENVIRONMENT === "dev") return true;

    const bucket = bucketFor(limit, clientKey);
    return this.ctx.storage.transactionSync(() => {
      deleteStaleRateLimits(this.sql, now - RATE_LIMIT_RETENTION_MS);

      const current = selectRateLimit(this.sql, bucket);
      const open = current !== null && now - current.windowStartedAt < limit.windowMs;
      const next = open
        ? { count: current.count + 1, windowStartedAt: current.windowStartedAt }
        : { count: 1, windowStartedAt: now };

      upsertRateLimit(this.sql, bucket, next);
      return next.count <= limit.limit;
    });
  }

  private async issueSession(userId: string, deviceId: string, now: number): Promise<Session> {
    const token = generateRefreshToken();
    const tokenHash = await hashRefreshToken(token);
    const nowIso = new Date(now).toISOString();

    this.ctx.storage.transactionSync(() => {
      insertRefreshToken(this.sql, {
        tokenHash,
        userId,
        deviceId,
        issuedAt: nowIso,
        expiresAt: new Date(now + REFRESH_TOKEN_TTL_MS).toISOString(),
        usedAt: null,
      });
      deleteExpiredRefreshTokens(this.sql, nowIso);
    });

    return { userId, refreshToken: token };
  }
}

/** The same body the Worker's `errorResponse` sends: a stable code, nothing
 * internal (D4). */
function jsonError(code: ErrorCode, status: number): Response {
  return new Response(JSON.stringify({ type: "error", code, idempotencyKey: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Case-insensitive, trimmed. Two accounts differing only in the case of their
 * email would be two accounts to their owners' surprise, and the UNIQUE index
 * would not stop it.
 */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The link an OTP email used to carry a code; this carries a token instead,
 * under the HTTPS App Link domain the Android manifest verifies against
 * (ADR 0005) — `https://dielys.com/magic?token=…`, opened by the app itself
 * rather than a browser once `assetlinks.json` is in place.
 */
function magicLinkUrl(baseUrl: string, token: string): string {
  const url = new URL("/magic", baseUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

/**
 * The link in a `set-password` email (ADR 0019): the web client's page that
 * asks for the new password and redeems the token with it. Deliberately not
 * under `/magic`, which the Android app claims as an App Link.
 */
function passwordLinkUrl(baseUrl: string, token: string): string {
  const url = new URL("/password", baseUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

/**
 * Same App Link shape as [magicLinkUrl], for an invite instead of a sign-in.
 * The query param is `t`, not `token` — matching `InviteLink.PREFIX` on the
 * Android side, which is what actually has to parse this back out.
 */
function inviteLinkUrl(baseUrl: string, token: string): string {
  const url = new URL("/invite", baseUrl);
  url.searchParams.set("t", token);
  return url.toString();
}
