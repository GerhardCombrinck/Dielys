/**
 * Signing in, two ways (ADR 0005/0008/0019), mirroring
 * android/.../ui/auth/AuthScreen.kt's state machine for the first of them:
 *
 * - **By email.** Email entry, then "check your email" with a code field shown
 *   alongside it, not as a separate step. The link itself is a real
 *   https://dielys.com/magic link, so tapping it in a mail client just opens
 *   MagicLinkPage — the code field is for someone who'd rather type six digits
 *   than switch apps/tabs.
 * - **With a password**, for somebody who has chosen one. And *choosing* one —
 *   a new account that wants a password, or a forgotten one — which is the
 *   email flow again with the password carried along: the address is proved
 *   once, and the code that proves it also saves the password.
 *
 * Both ways are always offered. The screen never asks the server which one an
 * address uses, because the answer would say whether the address has an
 * account; it only remembers, in this browser, which one was used last.
 *
 * Visual design: design_handoff_web_auth/Auth.dc.html (2026-09).
 */
import { type FormEvent, useEffect, useState } from "react";
import {
  magicLinkStatus,
  requestMagicLink,
  signInWithPassword,
  verifyMagicCode,
} from "../api/auth.js";
import { ApiError } from "../api/client.js";
import { useSession } from "../auth/SessionContext.js";
import { PASSWORD_LENGTH as LENGTH, passwordProblem } from "../domain/password.js";
import { getSignInMethod, type SignInMethod, setSignInMethod } from "../domain/uiPrefs.js";
import { useI18n } from "../i18n/I18nContext.js";
import { GooglePlayLink, useInstallAdvice } from "../ui/AppFooter.js";
import { LogoMark, Spinner } from "../ui/icons.js";
import { PasswordField } from "../ui/PasswordField.js";

const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_ATTEMPTS = 18; // ~3 minutes, matching the Android client
const RESEND_COOLDOWN_MS = 60_000;

type Stage = "email" | "sent";
/** What the password half of the first screen is for: using one, or choosing
 * one (a first password, or a replacement for a forgotten one). */
type PasswordMode = "use" | "choose";

export function SignInPage() {
  const session = useSession();
  const advice = useInstallAdvice();
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("email");
  const [method, setMethod] = useState<SignInMethod>(getSignInMethod);
  const [passwordMode, setPasswordMode] = useState<PasswordMode>("use");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // The password a "check your email" screen is waiting to save, or null when
  // that screen is an ordinary sign-in. Held in memory only, and only until
  // the code comes back.
  const [pendingPassword, setPendingPassword] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [busyEmail, setBusyEmail] = useState(false);
  const [busyCode, setBusyCode] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Ticks the clock once a second while a cooldown or poll window is live —
  // cheap, and simpler than a bespoke timer per piece of derived state.
  useEffect(() => {
    if (stage !== "sent") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [stage]);

  useEffect(() => {
    if (stage !== "sent" || requestId === null || delivered) return;
    let attempts = 0;
    let cancelled = false;
    const id = window.setInterval(async () => {
      attempts += 1;
      if (attempts > MAX_POLL_ATTEMPTS) {
        window.clearInterval(id);
        return;
      }
      const result = await magicLinkStatus(requestId).catch(() => null);
      if (cancelled || result === null) return;
      if (result.delivered) {
        setDelivered(true);
        window.clearInterval(id);
      }
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [stage, requestId, delivered]);

  /** Asks for the email. With `choosing`, it is the one worded for setting a
   * password, and the code that comes back will save `choosing` with it. */
  async function send(email_: string, choosing: string | null) {
    setBusyEmail(true);
    setProblem(null);
    try {
      const response = await requestMagicLink(
        email_,
        choosing === null ? "sign-in" : "set-password",
      );
      // Before the link even arrives: the server never hands the email back
      // (session.rememberEmail), so this is the only chance to have it on
      // hand for Settings later, and `/magic` may open in a new tab.
      session.rememberEmail(email_);
      setPendingPassword(choosing);
      setRequestId(response.requestId);
      setDelivered(false);
      setSentAt(Date.now());
      setCode("");
      setStage("sent");
    } catch (error) {
      setProblem(describe(error, t));
    } finally {
      setBusyEmail(false);
    }
  }

  async function submitFirst(event: FormEvent) {
    event.preventDefault();
    const address = email.trim();
    if (address.length === 0) return;

    if (method === "email") {
      await send(address, null);
      return;
    }

    if (passwordMode === "choose") {
      // Said here, before an email goes out for a password the server would
      // refuse when its code came back.
      const wrong = passwordProblem(password);
      if (wrong !== null) {
        setProblem(t(wrong === "too-short" ? "password.tooShort" : "password.tooLong", LENGTH));
        return;
      }
      await send(address, password);
      return;
    }

    if (password.length === 0) return;
    setBusyEmail(true);
    setProblem(null);
    try {
      const pair = await signInWithPassword(address, password, session.deviceId);
      session.rememberEmail(address);
      setSignInMethod("password");
      session.signIn(pair);
    } catch (error) {
      setProblem(describe(error, t));
    } finally {
      setBusyEmail(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return;
    setBusyCode(true);
    setProblem(null);
    try {
      const pair = await verifyMagicCode(
        email.trim(),
        code,
        session.deviceId,
        pendingPassword ?? undefined,
      );
      setSignInMethod(pendingPassword === null ? "email" : "password");
      session.signIn(pair);
    } catch (error) {
      setProblem(describe(error, t));
    } finally {
      setBusyCode(false);
    }
  }

  function chooseMethod(next: SignInMethod) {
    setMethod(next);
    setPasswordMode("use");
    setProblem(null);
  }

  function choosePasswordMode(next: PasswordMode) {
    // What was typed stays: somebody who tried a password that is not set yet
    // should not have to type it again to choose it.
    setPasswordMode(next);
    setProblem(null);
  }

  const cooldownRemaining = sentAt === null ? 0 : Math.max(0, RESEND_COOLDOWN_MS - (now - sentAt));
  const choosing = method === "password" && passwordMode === "choose";
  const firstDisabled =
    busyEmail || email.trim() === "" || (method === "password" && password === "");

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <LogoMark size={64} />
          <h1>Die Lys</h1>
          <div className="auth-tagline">SIT DIT OP DIE LYS</div>
        </div>

        {stage === "email" && (
          <div className="auth-stage">
            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be a flex row in every browser, and this is two toggle buttons, not form fields. */}
            <div
              className="settings-segmented auth-method"
              role="group"
              aria-label={t("signin.methodLabel")}
            >
              <button
                type="button"
                aria-pressed={method === "email"}
                className={method === "email" ? "segmented-option selected" : "segmented-option"}
                onClick={() => chooseMethod("email")}
              >
                {t("signin.methodEmail")}
              </button>
              <button
                type="button"
                aria-pressed={method === "password"}
                className={method === "password" ? "segmented-option selected" : "segmented-option"}
                onClick={() => chooseMethod("password")}
              >
                {t("signin.methodPassword")}
              </button>
            </div>

            {choosing && <h2>{t("signin.chooseTitle")}</h2>}
            <p className="auth-intro">
              {method === "email"
                ? t("signin.intro")
                : choosing
                  ? t("signin.chooseIntro")
                  : t("signin.passwordIntro")}
            </p>

            <form onSubmit={submitFirst}>
              <input
                className="text-input"
                type="email"
                name="email"
                inputMode="email"
                autoComplete="username"
                aria-label={t("settings.email")}
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busyEmail}
              />
              {method === "password" && (
                <PasswordField
                  value={password}
                  onChange={setPassword}
                  disabled={busyEmail}
                  autoComplete={choosing ? "new-password" : "current-password"}
                  label={choosing ? t("password.new") : t("password.label")}
                  hint={choosing ? t("password.hint", LENGTH) : undefined}
                />
              )}
              {problem !== null && (
                <p className="error-text" role="alert">
                  {problem}
                </p>
              )}
              <button
                className="pill-button full-width"
                type="submit"
                style={{ marginTop: "1.25rem" }}
                disabled={firstDisabled}
              >
                {busyEmail && <Spinner />}
                <span>
                  {method === "email"
                    ? busyEmail
                      ? t("signin.sending")
                      : t("signin.emailMeALink")
                    : choosing
                      ? busyEmail
                        ? t("signin.sending")
                        : t("signin.chooseSubmit")
                      : busyEmail
                        ? t("signin.signingIn")
                        : t("signin.signIn")}
                </span>
              </button>
            </form>

            {method === "password" && (
              <div className="auth-links">
                {choosing ? (
                  <button
                    type="button"
                    className="text-button muted"
                    onClick={() => choosePasswordMode("use")}
                  >
                    {t("signin.haveAPassword")}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="text-button link"
                      onClick={() => choosePasswordMode("choose")}
                    >
                      {t("signin.forgotPassword")}
                    </button>
                    <button
                      type="button"
                      className="text-button link"
                      onClick={() => choosePasswordMode("choose")}
                    >
                      {t("signin.createPassword")}
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Not on an iPhone, which has no use for it, nor in a copy already
                on a home screen: the footer under this card speaks to those. */}
            {advice === "play-store" && (
              <>
                <div className="auth-divider" />
                <GooglePlayLink className="pill-button secondary full-width play-button" />
              </>
            )}
          </div>
        )}

        {stage === "sent" && (
          <div className="auth-stage">
            <h2>{t("signin.checkEmailTitle")}</h2>
            <p className="auth-intro">
              {pendingPassword !== null
                ? t("signin.sentForPassword", { email })
                : delivered
                  ? t("signin.delivered", { email })
                  : t("signin.sent", { email })}
            </p>

            {delivered && (
              <div className="auth-delivered">
                <span className="check">✔</span>
                <span>📧</span>
              </div>
            )}

            <div className="auth-divider" />

            <p className="auth-code-hint">
              {pendingPassword !== null ? t("signin.codeHintForPassword") : t("signin.codeHint")}
            </p>
            <form onSubmit={submitCode}>
              <input
                className="text-input code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label={t("signin.codePlaceholder")}
                placeholder={t("signin.codePlaceholder")}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                disabled={busyCode}
              />
              {problem !== null && (
                <p className="error-text" role="alert">
                  {problem}
                </p>
              )}
              <button
                className="pill-button secondary full-width"
                type="submit"
                style={{ marginTop: "0.75rem" }}
                disabled={busyCode || code.length !== 6}
              >
                {busyCode && <Spinner />}
                <span>
                  {busyCode
                    ? t("signin.signingIn")
                    : pendingPassword !== null
                      ? t("signin.savePasswordWithCode")
                      : t("signin.signInWithCode")}
                </span>
              </button>
            </form>

            <div className="auth-links">
              {!delivered && (
                <button
                  type="button"
                  className="text-button link"
                  disabled={busyEmail || cooldownRemaining > 0}
                  style={cooldownRemaining > 0 ? { opacity: 0.5 } : undefined}
                  onClick={() => send(email.trim(), pendingPassword)}
                >
                  {cooldownRemaining > 0
                    ? t("signin.resendIn", { s: Math.ceil(cooldownRemaining / 1000) })
                    : t("signin.resendLink")}
                </button>
              )}
              <button
                type="button"
                className="text-button muted"
                onClick={() => {
                  setStage("email");
                  setCode("");
                  setPendingPassword(null);
                  setProblem(null);
                }}
              >
                {t("signin.useDifferentEmail")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function describe(error: unknown, t: ReturnType<typeof useI18n>["t"]): string {
  if (error instanceof ApiError) {
    if (error.code === "rate-limited") return t("common.errorRateLimited");
    if (error.code === "invalid-token") return t("signin.errorCodeInvalid");
    if (error.code === "token-expired") return t("signin.errorCodeExpired");
    if (error.code === "invalid-credentials") return t("signin.errorPassword");
  }
  return t("common.errorGeneric");
}
