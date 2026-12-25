/**
 * What to tell this visitor about getting Die Lys onto their phone (ADR 0021).
 * There is an Android app and no iPhone one, so an iPhone or iPad is shown how
 * to put this web client on its Home Screen instead; a copy already opened
 * from a home screen is told nothing.
 */

export type InstallAdvice =
  /** Everything that is not an Apple touch device: the Play Store link. */
  | "play-store"
  /** An iPhone or iPad in a browser: Share, then "Add to Home Screen". */
  | "add-to-home-screen"
  /** Already running from a home screen, on any phone. */
  | "installed";

export interface DeviceFacts {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  /** Opened from a home-screen icon rather than in a browser tab. */
  standalone: boolean;
}

export function installAdvice(device: DeviceFacts): InstallAdvice {
  if (device.standalone) return "installed";
  return isAppleTouchDevice(device) ? "add-to-home-screen" : "play-store";
}

function isAppleTouchDevice(device: DeviceFacts): boolean {
  if (/iPhone|iPad|iPod/.test(device.userAgent)) return true;
  // An iPad asks for desktop sites by default and calls itself a Mac when it
  // does. No Mac has a touch screen, so touch points tell the two apart.
  return device.platform === "MacIntel" && device.maxTouchPoints > 1;
}

/** This browser's facts. Safe where there is no browser (the tests). */
export function readDeviceFacts(): DeviceFacts {
  if (typeof navigator === "undefined" || typeof window === "undefined") {
    return { userAgent: "", platform: "", maxTouchPoints: 0, standalone: false };
  }
  // `navigator.standalone` is Safari's own, older than the media query and
  // still the only one of the two some iOS versions answer.
  const appleStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const displayStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: appleStandalone || displayStandalone,
  };
}
