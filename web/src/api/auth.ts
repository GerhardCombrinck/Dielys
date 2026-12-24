/**
 * Auth calls: the emailed link and code (ADR 0005/0008), and the password a
 * person may choose as a second way in (ADR 0019).
 */
import type {
  LoginRequest,
  MagicLinkPurpose,
  MagicLinkStatusResponse,
  PasswordStatusResponse,
  RequestMagicLinkRequest,
  RequestMagicLinkResponse,
  SetPasswordRequest,
  SyncSettings,
  SyncSettingsPatch,
  TokenPair,
  VerifyMagicCodeRequest,
  VerifyMagicLinkRequest,
  WsTicketResponse,
} from "@dielys/protocol";
import { apiFetch } from "./client.js";

/**
 * `purpose` is only sent when it is not the default, so a plain sign-in asks
 * exactly what it always has. `set-password` gets the email worded for
 * choosing a password, with a link to `/password` (PasswordLinkPage).
 */
export function requestMagicLink(
  email: string,
  purpose: MagicLinkPurpose = "sign-in",
): Promise<RequestMagicLinkResponse> {
  const body: RequestMagicLinkRequest = purpose === "sign-in" ? { email } : { email, purpose };
  return apiFetch("/auth/magic/request", { body, auth: false });
}

export function magicLinkStatus(requestId: string): Promise<MagicLinkStatusResponse> {
  return apiFetch(`/auth/magic/status?requestId=${encodeURIComponent(requestId)}`, {
    auth: false,
  });
}

/** With `password`, the code also sets it as the account's password in the
 * same step (ADR 0019) — sign-up with a password, and a forgotten one. */
export function verifyMagicCode(
  email: string,
  code: string,
  deviceId: string,
  password?: string,
): Promise<TokenPair> {
  const body: VerifyMagicCodeRequest =
    password === undefined ? { email, code, deviceId } : { email, code, deviceId, password };
  return apiFetch("/auth/magic/verify-code", { body, auth: false });
}

export function verifyMagicLink(
  token: string,
  deviceId: string,
  password?: string,
): Promise<TokenPair> {
  const body: VerifyMagicLinkRequest =
    password === undefined ? { token, deviceId } : { token, deviceId, password };
  return apiFetch("/auth/magic/verify", { body, auth: false });
}

/** `POST /auth/login`. Wrong password, wrong email and no such account all
 * answer `invalid-credentials`, on purpose (L1). */
export function signInWithPassword(
  email: string,
  password: string,
  deviceId: string,
): Promise<TokenPair> {
  const body: LoginRequest = { email, password, deviceId };
  return apiFetch("/auth/login", { body, auth: false });
}

/** `GET /auth/password` — whether the signed-in account has a password. */
export function getPasswordStatus(): Promise<PasswordStatusResponse> {
  return apiFetch("/auth/password");
}

/**
 * `PUT /auth/password`. `currentPassword` is needed once the account has one;
 * a wrong one is a 403 `invalid-credentials`, which `apiFetch` throws like any
 * other error (it only treats a 401 as a session that needs refreshing).
 */
export function setPassword(password: string, currentPassword?: string): Promise<void> {
  const body: SetPasswordRequest =
    currentPassword === undefined ? { password } : { password, currentPassword };
  return apiFetch("/auth/password", { method: "PUT", body });
}

/** ADR 0009 — exchanges the caller's access token for a one-time WebSocket ticket. */
export function mintWsTicket(): Promise<WsTicketResponse> {
  return apiFetch("/auth/ws-ticket", { method: "POST" });
}

/** `DELETE /account` (ADR 0007) — erases the signed-in caller's own account.
 * The access token names whose; there is nothing else to send. */
export function deleteAccount(): Promise<void> {
  return apiFetch("/account", { method: "DELETE" });
}

/**
 * `GET`/`PATCH /auth/sync-settings` (ADR 0010) — the account's background-sync
 * preference. This client never acts on it (there is no background worker to
 * schedule here), only reads and writes it so the phone can.
 */
export function getSyncSettings(): Promise<SyncSettings> {
  return apiFetch("/auth/sync-settings");
}

export function patchSyncSettings(patch: SyncSettingsPatch): Promise<SyncSettings> {
  return apiFetch("/auth/sync-settings", { method: "PATCH", body: patch });
}
