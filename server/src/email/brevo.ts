/**
 * Sends the magic-link email through Brevo's transactional API, over `fetch`.
 * No storage access and no knowledge of tokens or accounts (D1) — it is
 * handed an address and a link and reports whether Brevo accepted the send.
 *
 * Unlike `push/fcm.ts`, a failed send here is not best-effort: a wake push
 * that never arrives is caught up by the next sync, but a magic link that
 * never left this Worker is a login the caller cannot complete. The caller
 * (`UsersRoom.requestMagicLink`) surfaces a failed send as an error rather
 * than swallowing it the way a dead FCM token is swallowed.
 */
import type { MagicLinkPurpose } from "@dielys/protocol";
import { log } from "../lib/log.js";
import { escapeHtml, renderEmailHtml } from "./template.js";

const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";
const BREVO_EVENTS_URL = "https://api.brevo.com/v3/smtp/statistics/events";

/** The `From` identity every magic-link email is sent as. */
export interface EmailSender {
  email: string;
  name: string;
}

/**
 * Reads `EMAIL_FROM` / `EMAIL_FROM_NAME`, or answers null when there is
 * nothing usable there. Null is what makes `/auth/magic/*` fail closed (ADR
 * 0005) — checked by the Worker before this module is ever reached, the same
 * shape as `isUsableSigningKey`.
 */
export function parseEmailSender(
  rawFrom: string | undefined,
  rawName: string | undefined,
): EmailSender | null {
  if (typeof rawFrom !== "string" || rawFrom.trim().length === 0) return null;
  const name =
    typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : "Die Lys";
  return { email: rawFrom.trim(), name };
}

export type SendResult = { sent: true; messageId: string | null } | { sent: false };

/**
 * Sends one sign-in link. Never throws — a network failure and a rejection
 * from Brevo answer the same way, and the caller decides what "not sent"
 * means for the request in front of it.
 *
 * `messageId` is null when Brevo accepts the send but omits it — the send
 * itself still counts as successful; it is only delivery-status polling
 * (`isEmailDelivered`) that loses the ability to ever report "delivered".
 */
export async function sendMagicLinkEmail(
  apiKey: string,
  sender: EmailSender,
  to: string,
  link: string,
  code: string,
  ttlMinutes: number,
  purpose: MagicLinkPurpose = "sign-in",
): Promise<SendResult> {
  const words = purpose === "set-password" ? setPasswordWords : signInWords;
  return send(apiKey, {
    sender: { email: sender.email, name: sender.name },
    to: [{ email: to }],
    ...words(link, code, ttlMinutes),
  });
}

interface EmailWords {
  subject: string;
  textContent: string;
  htmlContent: string;
}

const CODE_STYLE =
  "margin:0;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:26px;font-weight:700;letter-spacing:0.12em;";

function signInWords(link: string, code: string, ttlMinutes: number): EmailWords {
  return {
    subject: "Sign in to Die Lys",
    textContent: `Tap this link on your phone to sign in to Die Lys:\n\n${link}\n\nOr type this code in the app: ${code}\n\nThey expire in ${ttlMinutes} minutes and work once. If you did not request this, ignore this email.`,
    htmlContent: renderEmailHtml({
      heading: "Sign in to Die Lys",
      bodyHtml: `<p style="margin:0 0 8px;">Tap the button below on your phone to sign in.</p><p style="margin:16px 0 4px;">Reading this somewhere else? Type this code in the app:</p><p style="${CODE_STYLE}">${escapeHtml(code)}</p>`,
      buttonText: "Sign in",
      buttonUrl: link,
      footerNote: `The link and code expire in ${ttlMinutes} minutes and work once. If you did not request this, you can ignore this email.`,
    }),
  };
}

/**
 * The same link-and-code email, for somebody choosing a password (ADR 0019):
 * a new account that wants one, or a forgotten one. Worded so that a person
 * who did not ask can see that ignoring it changes nothing — the password
 * they have, if any, stays as it is until the link or code is used.
 */
function setPasswordWords(link: string, code: string, ttlMinutes: number): EmailWords {
  return {
    subject: "Set your Die Lys password",
    textContent: `Open this link to choose a password for Die Lys:\n\n${link}\n\nOr type this code on the screen where you asked for it: ${code}\n\nThey expire in ${ttlMinutes} minutes and work once. If you did not ask for this, ignore this email and nothing changes.`,
    htmlContent: renderEmailHtml({
      heading: "Set your password",
      bodyHtml: `<p style="margin:0 0 8px;">Use the button below to choose a password for your Die Lys account.</p><p style="margin:16px 0 4px;">Still have the screen open where you asked for this? Type this code there:</p><p style="${CODE_STYLE}">${escapeHtml(code)}</p>`,
      buttonText: "Choose a password",
      buttonUrl: link,
      footerNote: `The link and code expire in ${ttlMinutes} minutes and work once. If you did not ask for this, ignore this email and nothing changes.`,
    }),
  };
}

/**
 * Tells an account's owner that a password was set or changed from a session
 * that was already signed in (ADR 0019) — the one place a password changes
 * without the inbox being involved, so the inbox is told afterwards. `link`
 * is where to go to replace it.
 */
export async function sendPasswordSetNotice(
  apiKey: string,
  sender: EmailSender,
  to: string,
  link: string,
): Promise<SendResult> {
  return send(apiKey, {
    sender: { email: sender.email, name: sender.name },
    to: [{ email: to }],
    subject: "A password was set on your Die Lys account",
    textContent: `A password was just set or changed on your Die Lys account, from a device that was already signed in.\n\nIf that was you, there is nothing to do.\n\nIf it was not, choose a new password now. Open Die Lys, choose "Use a password" and then "Forgot password", and follow the email it sends you:\n\n${link}`,
    htmlContent: renderEmailHtml({
      heading: "A password was set on your account",
      bodyHtml: `<p style="margin:0 0 8px;">A password was just set or changed on your Die Lys account, from a device that was already signed in.</p><p style="margin:0 0 8px;">If that was you, there is nothing to do.</p><p style="margin:0 0 8px;">If it was not, choose a new password now: open Die Lys, choose <strong>Use a password</strong> and then <strong>Forgot password</strong>.</p>`,
      buttonText: "Open Die Lys",
      buttonUrl: link,
      footerNote:
        "You can always sign in with a link or code sent to this address, whether or not a password is set.",
    }),
  });
}

/** One transactional send. Never throws: every caller decides what a failed
 * send means for the request it is part of. */
async function send(apiKey: string, message: Record<string, unknown>): Promise<SendResult> {
  let response: Response;
  try {
    response = await fetch(BREVO_SEND_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(message),
    });
  } catch (error) {
    log("warn", "brevo.send.failed", { error: String(error) });
    return { sent: false };
  }

  if (!response.ok) {
    // Never log the body: a Brevo error response echoes the recipient (D4).
    log("warn", "brevo.send.rejected", { status: response.status });
    return { sent: false };
  }

  const body = await response
    .json<{ messageId?: string }>()
    .catch(() => ({}) as { messageId?: string });
  return { sent: true, messageId: typeof body.messageId === "string" ? body.messageId : null };
}

/**
 * Sends one list invite, scoped to `to` — the recipient address the invite's
 * JWT claims name as the only account allowed to accept it (L3). Same
 * never-throws / caller-decides-what-failure-means shape as
 * [sendMagicLinkEmail], for the same reason: a lost invite email is not
 * caught up by anything the way a lost push is.
 */
export async function sendInviteEmail(
  apiKey: string,
  sender: EmailSender,
  to: string,
  link: string,
  listTitle: string,
  ttlDays: number,
): Promise<SendResult> {
  const safeTitle = escapeHtml(listTitle);
  let response: Response;
  try {
    response = await fetch(BREVO_SEND_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: sender.email, name: sender.name },
        to: [{ email: to }],
        subject: `You've been invited to "${listTitle}" on Die Lys`,
        textContent: `You've been invited to join "${listTitle}" on Die Lys:\n\n${link}\n\nIt expires in ${ttlDays} days and only ${to} can accept it. If you did not expect this, ignore this email.`,
        htmlContent: renderEmailHtml({
          heading: "You've been invited to a list",
          bodyHtml: `<p style="margin:0 0 8px;">You've been invited to join <strong>${safeTitle}</strong> on Die Lys.</p>`,
          buttonText: "Join the list",
          buttonUrl: link,
          footerNote: `This invite expires in ${ttlDays} days and only ${escapeHtml(to)} can accept it. If you did not expect this, you can ignore this email.`,
        }),
      }),
    });
  } catch (error) {
    log("warn", "brevo.send.failed", { error: String(error) });
    return { sent: false };
  }

  if (!response.ok) {
    // Never log the body: a Brevo error response echoes the recipient (D4).
    log("warn", "brevo.send.rejected", { status: response.status });
    return { sent: false };
  }

  const body = await response
    .json<{ messageId?: string }>()
    .catch(() => ({}) as { messageId?: string });
  return { sent: true, messageId: typeof body.messageId === "string" ? body.messageId : null };
}

/**
 * Sends the "confirm deleting your account" link (ADR 0007). Same
 * never-throws shape as [sendMagicLinkEmail]. Worded so that someone who did
 * not ask can see at once that ignoring it is safe: nothing happens unless the
 * link is opened *and* the button on that page is pressed.
 */
export async function sendAccountDeletionEmail(
  apiKey: string,
  sender: EmailSender,
  to: string,
  link: string,
  ttlMinutes: number,
): Promise<SendResult> {
  let response: Response;
  try {
    response = await fetch(BREVO_SEND_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: sender.email, name: sender.name },
        to: [{ email: to }],
        subject: "Confirm deleting your Die Lys account",
        textContent: `Someone asked to delete the Die Lys account for this address. To go ahead, open this link and confirm:\n\n${link}\n\nIt expires in ${ttlMinutes} minutes and works once. If you did not ask for this, ignore this email and your account stays as it is.`,
        htmlContent: renderEmailHtml({
          heading: "Delete your Die Lys account?",
          bodyHtml: `<p style="margin:0 0 8px;">Someone asked to delete the Die Lys account for this address. Open the link below and confirm on that page to go ahead.</p><p style="margin:0 0 8px;">Your account and any list only you are on will be erased. Lists you share stay with the others.</p>`,
          buttonText: "Review and confirm",
          buttonUrl: link,
          footerNote: `This link expires in ${ttlMinutes} minutes and works once. If you did not ask for this, ignore this email and your account stays as it is.`,
        }),
      }),
    });
  } catch (error) {
    log("warn", "brevo.send.failed", { error: String(error) });
    return { sent: false };
  }

  if (!response.ok) {
    // Never log the body: a Brevo error response echoes the recipient (D4).
    log("warn", "brevo.send.rejected", { status: response.status });
    return { sent: false };
  }

  const body = await response
    .json<{ messageId?: string }>()
    .catch(() => ({}) as { messageId?: string });
  return { sent: true, messageId: typeof body.messageId === "string" ? body.messageId : null };
}

/**
 * Whether Brevo has recorded a `delivered` event for this message yet.
 * Answers `false` on any failure to reach Brevo or parse its response —
 * this only ever gates an optimistic "delivered" label the caller polls
 * for, so the safe direction on doubt is to keep saying "not yet" rather
 * than to guess.
 */
export async function isEmailDelivered(apiKey: string, messageId: string): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(
      `${BREVO_EVENTS_URL}?messageId=${encodeURIComponent(messageId)}&event=delivered`,
      { headers: { "api-key": apiKey, accept: "application/json" } },
    );
  } catch (error) {
    log("warn", "brevo.events.failed", { error: String(error) });
    return false;
  }

  if (!response.ok) {
    log("warn", "brevo.events.rejected", { status: response.status });
    return false;
  }

  const body = await response.json<{ events?: unknown[] }>().catch(() => ({ events: [] }));
  return Array.isArray(body.events) && body.events.length > 0;
}
