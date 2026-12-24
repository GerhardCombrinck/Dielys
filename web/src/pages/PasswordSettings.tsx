/**
 * The password card in Settings (ADR 0019): set one on an account that signs
 * in by email, or change the one it has. Its own component because it has its
 * own little state machine (closed, open, saving, saved) that nothing else on
 * the Settings page needs to know about.
 *
 * An account that already has a password must type it to change it. Somebody
 * who cannot is pointed at the sign-in screen's "Forgot password", which
 * proves the inbox instead.
 */
import { type FormEvent, useEffect, useState } from "react";
import { getPasswordStatus, setPassword } from "../api/auth.js";
import { ApiError } from "../api/client.js";
import { PASSWORD_LENGTH as LENGTH, passwordProblem } from "../domain/password.js";
import { setSignInMethod } from "../domain/uiPrefs.js";
import { useI18n } from "../i18n/I18nContext.js";
import { Spinner } from "../ui/icons.js";
import { PasswordField } from "../ui/PasswordField.js";

export function PasswordSettings() {
  const { t } = useI18n();
  // Null until the server has said; the card shows no button before then
  // rather than guess which of "set" and "change" it is.
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPasswordStatus()
      .then((status) => {
        if (!cancelled) setHasPassword(status.hasPassword);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function close() {
    setOpen(false);
    setCurrent("");
    setNext("");
    setProblem(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = passwordProblem(next);
    if (wrong !== null) {
      setProblem(t(wrong === "too-short" ? "password.tooShort" : "password.tooLong", LENGTH));
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await setPassword(next, hasPassword ? current : undefined);
      setHasPassword(true);
      // Whoever just set a password here means to use it: offer that way
      // first the next time this browser signs in.
      setSignInMethod("password");
      setSaved(true);
      close();
    } catch (error) {
      setProblem(describe(error, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-card">
      <h2>{t("settings.password")}</h2>
      <p className="settings-card-description">
        {loadFailed
          ? t("settings.passwordLoadError")
          : hasPassword === null
            ? t("common.loading")
            : hasPassword
              ? t("settings.passwordSet")
              : t("settings.passwordNone")}
      </p>

      {saved && !open && (
        <p className="settings-saved" role="status">
          {t("settings.passwordSaved")}
        </p>
      )}

      {hasPassword !== null && !open && (
        <button
          type="button"
          className="pill-button secondary settings-password-open"
          onClick={() => {
            setSaved(false);
            setOpen(true);
          }}
        >
          {hasPassword ? t("settings.changePassword") : t("settings.setPassword")}
        </button>
      )}

      {open && (
        <form className="settings-password-form" onSubmit={submit}>
          {hasPassword && (
            <PasswordField
              value={current}
              onChange={setCurrent}
              disabled={saving}
              autoComplete="current-password"
              label={t("password.current")}
            />
          )}
          <PasswordField
            value={next}
            onChange={setNext}
            disabled={saving}
            autoComplete="new-password"
            label={t("password.new")}
            hint={t("password.hint", LENGTH)}
          />
          {problem !== null && (
            <p className="error-text" role="alert">
              {problem}
            </p>
          )}
          <div className="settings-password-actions">
            <button
              className="pill-button"
              type="submit"
              disabled={saving || next === "" || (hasPassword === true && current === "")}
            >
              {saving && <Spinner />}
              <span>{t("settings.savePassword")}</span>
            </button>
            <button type="button" className="text-button muted" disabled={saving} onClick={close}>
              {t("common.cancel")}
            </button>
          </div>
          {hasPassword && <p className="password-field-hint">{t("settings.passwordForgot")}</p>}
        </form>
      )}
    </section>
  );
}

function describe(error: unknown, t: ReturnType<typeof useI18n>["t"]): string {
  if (error instanceof ApiError) {
    if (error.code === "invalid-credentials") return t("settings.passwordCurrentWrong");
    if (error.code === "rate-limited") return t("common.errorRateLimited");
    if (error.code === "malformed") return t("password.tooShort", LENGTH);
  }
  return t("common.errorGeneric");
}
