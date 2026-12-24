/**
 * What is wrong with a password somebody is choosing, before it is sent
 * (ADR 0019). The server holds the same floor (`validate.ts`); this is so a
 * person who has typed nine characters is told before an email goes out for
 * a password that would be refused when its code came back.
 *
 * Length only, like the server. Counted in UTF-16 units, as `String.length`
 * is on both sides, so the two never disagree about an emoji.
 */
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@dielys/protocol";

export type PasswordProblem = "too-short" | "too-long";

export function passwordProblem(password: string): PasswordProblem | null {
  if (password.length < MIN_PASSWORD_LENGTH) return "too-short";
  if (password.length > MAX_PASSWORD_LENGTH) return "too-long";
  return null;
}

/** For the messages that name the minimum: `t("password.hint", PASSWORD_LENGTH)`. */
export const PASSWORD_LENGTH = { n: MIN_PASSWORD_LENGTH } as const;
