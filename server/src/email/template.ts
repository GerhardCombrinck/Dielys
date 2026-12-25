/**
 * One shared HTML shell for every transactional email this server sends.
 * Inline styles throughout — many mail clients (Gmail chief among them)
 * strip `<style>` blocks or scope them unpredictably, so anything that must
 * render has to sit directly on the element (E1.1's reasoning, applied to
 * HTML mail instead of Compose).
 *
 * The colours are the app's own Navy/Sand/Amber, from
 * `android/.../ui/theme/Theme.kt` and its web port `web/src/theme.css`, so
 * the email is recognisably the same product. Mail clients have no CSS
 * variables and patchy `rgba()`, so each value is written out as a solid
 * hex: where the app uses on-surface at an opacity, the constant below is
 * that opacity already composited over the card it sits on. The palette
 * colours come from `palette.ts`, generated from `design/tokens.json` at the
 * repo root (ADR 0022); the two composited greys in each scheme are worked out
 * by hand and change by hand.
 *
 * Light is the inline styles. Dark is the one `<style>` block, behind
 * `prefers-color-scheme` — a client that strips it shows the light email,
 * which is complete on its own.
 */

import { PALETTE } from "./palette.js";

/** The app's light scheme. */
const LIGHT = {
  /** `background` — Sand. */
  page: PALETTE.sand,
  /** `surface`. */
  card: PALETTE.white,
  /** `onSurface` — NavyDeep. */
  text: PALETTE.navyDeep,
  /** on-surface at 0.6 over the card: the app's hint and footer text. */
  muted: "#6e747e",
  /** `--color-border`, on-surface at 0.12 over the card. */
  border: "#e2e3e5",
  /** `primary` — Navy. */
  brand: PALETTE.navy,
} as const;

/** The app's dark scheme, same roles. */
const DARK = {
  /** `background` — NavyDeep. */
  page: PALETTE.navyDeep,
  /** `surface` — Navy. */
  card: PALETTE.navy,
  /** `onSurface` — Sand. */
  text: PALETTE.sand,
  /** on-surface at 0.6 over the card. */
  muted: "#9ea3ad",
  /** `--color-border`, on-surface at 0.14 over the card. */
  border: "#3a4661",
  /** `primary`, which the dark scheme lightens. */
  brand: PALETTE.sky,
} as const;

/**
 * The button is `secondary` / `onSecondary` — Amber under NavyDeep, the pair
 * the app's Save button uses — and is the same in both schemes, as it is in
 * the app. NavyDeep on Amber is 8.3:1; the white label the app's sign-in
 * button puts on amber is 2.2:1, too faint to carry the one thing this email
 * asks its reader to do.
 */
const BUTTON = PALETTE.amber;
const ON_BUTTON = PALETTE.navyDeep;

const FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";

/** `!important` because each rule has to beat the inline light value it replaces. */
const DARK_STYLES = `:root { color-scheme: light dark; supported-color-schemes: light dark; }
      @media (prefers-color-scheme: dark) {
        .dl-page { background-color: ${DARK.page} !important; }
        .dl-card { background-color: ${DARK.card} !important; border-color: ${DARK.border} !important; }
        .dl-brand { color: ${DARK.brand} !important; }
        .dl-text { color: ${DARK.text} !important; }
        .dl-footer { color: ${DARK.muted} !important; border-top-color: ${DARK.border} !important; }
      }`;

/** Escapes text that lands inside the HTML body — `listTitle` is the only
 * caller-supplied string that reaches this template, and it is display text
 * the owner controls, not markup. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface EmailContent {
  /** Short heading at the top of the card. Not escaped — callers pass a
   * fixed string, never user content. */
  heading: string;
  /** Body paragraphs, already-escaped HTML (use `escapeHtml` on any
   * interpolated value before building this). One `<p>` per paragraph.
   * Leave colour off them: they take the card's text colour, which is what
   * lets the dark scheme recolour them. */
  bodyHtml: string;
  buttonText: string;
  buttonUrl: string;
  /** Small print under the button — why this arrived, what to do if it's
   * unwanted. Already-escaped HTML, same as `bodyHtml`. */
  footerNote: string;
}

export function renderEmailHtml(content: EmailContent): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <title>Die Lys</title>
    <style>
      ${DARK_STYLES}
    </style>
  </head>
  <body class="dl-page" style="margin:0;padding:0;background-color:${LIGHT.page};font-family:${FONT};">
    <table role="presentation" class="dl-page" width="100%" cellpadding="0" cellspacing="0" style="background-color:${LIGHT.page};padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" class="dl-card" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:${LIGHT.card};border:1px solid ${LIGHT.border};border-radius:24px;overflow:hidden;">
            <tr>
              <td style="padding:28px 32px 4px;">
                <span class="dl-brand" style="font-size:15px;font-weight:700;color:${LIGHT.brand};letter-spacing:0.02em;">Die Lys</span>
              </td>
            </tr>
            <tr>
              <td style="padding:12px 32px 0;">
                <h1 class="dl-text" style="margin:0;font-size:20px;font-weight:700;line-height:1.3;letter-spacing:-0.01em;color:${LIGHT.text};">${content.heading}</h1>
              </td>
            </tr>
            <tr>
              <td class="dl-text" style="padding:12px 32px 0;font-size:15px;line-height:1.55;color:${LIGHT.text};">
                ${content.bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:24px 32px 20px;">
                <a href="${content.buttonUrl}" style="display:inline-block;background-color:${BUTTON};color:${ON_BUTTON};text-decoration:none;font-size:15px;font-weight:600;padding:12px 24px;border-radius:999px;">${content.buttonText}</a>
              </td>
            </tr>
            <tr>
              <td class="dl-footer" style="padding:16px 32px 28px;font-size:13px;line-height:1.5;color:${LIGHT.muted};border-top:1px solid ${LIGHT.border};">
                ${content.footerNote}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
