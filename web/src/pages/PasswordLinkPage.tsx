/**
 * `/password?token=...` — where the link in a "set your password" email leads
 * (ADR 0019). Unlike `/magic`, the token is not redeemed on arrival: this page
 * asks for the password first, then redeems the token and the password
 * together, which signs this browser in and makes that the account's password.
 *
 * Reached by somebody who asked for the email on another device or closed the
 * tab that was waiting for the code, so nothing here assumes a password was
 * typed before. Not gated on a session, like `/magic`.
 */
import { type FormEvent, useState } from "react";
import { verifyMagicLink } from "../api/auth.js";
import { ApiError } from "../api/client.js";
import { useSession } from "../auth/SessionContext.js";
import { PASSWORD_LENGTH as LENGTH, passwordProblem } from "../domain/password.js";
import { setSignInMethod } from "../domain/uiPrefs.js";
import { useI18n } from "../i18n/I18nContext.js";
import { navigate } from "../router.js";
import { LogoMarkIcon, Spinner } from "../ui/icons.js";
import { PasswordField } from "../ui/PasswordField.js";

export function PasswordLinkPage() {
  const session = useSession();
  const { t } = useI18n();
  // Read once: the token is single-use, and nothing on this page changes it.
  const [token] = useState(() => new URLSearchParams(window.location.search).get("token"));
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The link itself is no good — used, expired, or never had a token. Typing a
  // different password will not help, so the form goes away.
  const [dead, setDead] = useState(token === null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (token === null) return;
    const wrong = passwordProblem(password);
    if (wrong !== null) {
      setProblem(t(wrong === "too-short" ? "password.tooShort" : "password.tooLong", LENGTH));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const pair = await verifyMagicLink(token, session.deviceId, password);
      setSignInMethod("password");
      session.signIn(pair);
      navigate("/");
    } catch (error) {
      if (error instanceof ApiError && isSpent(error.code)) setDead(true);
      else if (error instanceof ApiError && error.code === "rate-limited") {
        setProblem(t("common.errorRateLimited"));
      } else setProblem(t("common.errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <div className="auth-badge">
            <LogoMarkIcon />
          </div>
          <h1>Die Lys</h1>
          <div className="auth-tagline">SIT DIT OP DIE LYS</div>
        </div>

        {dead ? (
          <div className="auth-stage">
            <h2>{t("passwordLink.deadTitle")}</h2>
            <p className="auth-intro">{t("passwordLink.dead")}</p>
            <button className="pill-button full-width" type="button" onClick={() => navigate("/")}>
              {t("magicLink.backToSignIn")}
            </button>
          </div>
        ) : (
          <div className="auth-stage">
            <h2>{t("signin.chooseTitle")}</h2>
            <p className="auth-intro">{t("passwordLink.intro")}</p>
            <form onSubmit={submit}>
              <PasswordField
                value={password}
                onChange={setPassword}
                disabled={busy}
                autoComplete="new-password"
                label={t("password.new")}
                hint={t("password.hint", LENGTH)}
              />
              {problem !== null && (
                <p className="error-text" role="alert">
                  {problem}
                </p>
              )}
              <button
                className="pill-button full-width"
                type="submit"
                style={{ marginTop: "1.25rem" }}
                disabled={busy || password === ""}
              >
                {busy && <Spinner />}
                <span>{busy ? t("signin.signingIn") : t("passwordLink.submit")}</span>
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}

/** The link will never work again, whatever is typed. */
function isSpent(code: string): boolean {
  return code === "invalid-token" || code === "token-expired";
}
