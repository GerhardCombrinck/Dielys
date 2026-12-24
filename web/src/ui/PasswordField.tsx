/**
 * A password input with a show/hide button (ADR 0019). One component for the
 * three places a password is typed — signing in, choosing one, and Settings —
 * so they agree on the things a password manager looks for: a real
 * `type="password"` field with the right `autocomplete` on it.
 */
import { useState } from "react";
import { useI18n } from "../i18n/I18nContext.js";

export function PasswordField({
  value,
  onChange,
  label,
  autoComplete,
  hint,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Names the field: its placeholder and its accessible name. */
  label: string;
  autoComplete: "current-password" | "new-password";
  /** Small print under the field, e.g. the minimum length. */
  hint?: string | undefined;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);

  return (
    <div className="password-field">
      <div className="password-field-row">
        <input
          className="text-input"
          type={shown ? "text" : "password"}
          autoComplete={autoComplete}
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
        <button
          type="button"
          className="text-button password-field-toggle"
          aria-pressed={shown}
          onClick={() => setShown(!shown)}
        >
          {shown ? t("password.hide") : t("password.show")}
        </button>
      </div>
      {hint !== undefined && <p className="password-field-hint">{hint}</p>}
    </div>
  );
}
