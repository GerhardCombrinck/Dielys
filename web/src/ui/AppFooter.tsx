/**
 * The footer under every web page, signed in or not: how to get Die Lys onto
 * the phone this is being read on. For most visitors that is the Android app.
 * There is no iPhone app, so an iPhone or iPad is shown how to put this web
 * client on its Home Screen instead (ADR 0021), and a copy already opened
 * from a home screen has no footer at all.
 *
 * "Footer" is where it sits for everyone but a signed-out iPhone, which gets
 * it as the first thing on the page.
 */
import { useState } from "react";
import { useSession } from "../auth/SessionContext.js";
import { type InstallAdvice, installAdvice, readDeviceFacts } from "../domain/installAdvice.js";
import { useI18n } from "../i18n/I18nContext.js";
import { GooglePlayIcon, ShareIcon } from "./icons.js";

/**
 * The public store listing. It pointed at the internal-testing opt-in page
 * until production was approved on 2026-09-25; before then this URL 404'd for
 * anybody who was not already a tester.
 */
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=za.co.dielys";

export function GooglePlayLink({ className }: { className: string }) {
  const { t } = useI18n();
  return (
    <a className={className} href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">
      <GooglePlayIcon />
      <span>{t("play.getApp")}</span>
    </a>
  );
}

/**
 * The three steps, and why to bother, folded to one line until tapped.
 * `first` words that line for someone who has not signed in yet: the time to
 * do this is before signing in, because the Home Screen copy keeps its own
 * storage and a sign-in done in the browser tab does not carry over to it.
 */
function AddToHomeScreen({ first }: { first: boolean }) {
  const { t } = useI18n();
  return (
    <details className="install-hint">
      <summary>
        <ShareIcon />
        <span>{t(first ? "install.titleFirst" : "install.title")}</span>
      </summary>
      <p>{t("install.why")}</p>
      <ol>
        <li>{t("install.stepShare")}</li>
        <li>{t("install.stepAdd")}</li>
        <li>{t("install.stepOpen")}</li>
      </ol>
    </details>
  );
}

/** Read once per mount: neither the device nor how this page was opened
 * changes under it. */
export function useInstallAdvice(): InstallAdvice {
  const [advice] = useState(() => installAdvice(readDeviceFacts()));
  return advice;
}

export function AppFooter() {
  const session = useSession();
  const advice = useInstallAdvice();

  if (advice === "installed") return null;
  if (advice === "play-store") {
    return (
      <footer className="app-footer">
        <GooglePlayLink className="app-footer-link" />
      </footer>
    );
  }
  // Above the sign-in card rather than under it (`lead`, theme.css), where an
  // iPhone would have to scroll past the whole form to find it.
  const first = session.status === "signed-out";
  return (
    <footer className={first ? "app-footer lead" : "app-footer"}>
      <AddToHomeScreen first={first} />
    </footer>
  );
}
