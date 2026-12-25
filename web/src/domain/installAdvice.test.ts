import { describe, expect, it } from "vitest";
import { type DeviceFacts, installAdvice } from "./installAdvice.js";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function device(facts: Partial<DeviceFacts>): DeviceFacts {
  return { userAgent: "", platform: "", maxTouchPoints: 0, standalone: false, ...facts };
}

describe("installAdvice", () => {
  it("shows an iPhone how to add it to the Home Screen, in Safari or Chrome", () => {
    for (const userAgent of [IPHONE_SAFARI, IPHONE_CHROME]) {
      expect(installAdvice(device({ userAgent, platform: "iPhone", maxTouchPoints: 5 }))).toBe(
        "add-to-home-screen",
      );
    }
  });

  it("treats an iPad that calls itself a Mac as an iPad", () => {
    expect(
      installAdvice(device({ userAgent: MAC_SAFARI, platform: "MacIntel", maxTouchPoints: 5 })),
    ).toBe("add-to-home-screen");
  });

  it("does not mistake a real Mac for one", () => {
    expect(
      installAdvice(device({ userAgent: MAC_SAFARI, platform: "MacIntel", maxTouchPoints: 0 })),
    ).toBe("play-store");
  });

  it("points everything else at the Play Store", () => {
    expect(
      installAdvice(
        device({ userAgent: ANDROID_CHROME, platform: "Linux armv81", maxTouchPoints: 5 }),
      ),
    ).toBe("play-store");
    expect(installAdvice(device({ userAgent: WINDOWS_CHROME, platform: "Win32" }))).toBe(
      "play-store",
    );
  });

  it("says nothing to a copy opened from a home screen, on any phone", () => {
    expect(
      installAdvice(
        device({
          userAgent: IPHONE_SAFARI,
          platform: "iPhone",
          maxTouchPoints: 5,
          standalone: true,
        }),
      ),
    ).toBe("installed");
    expect(installAdvice(device({ userAgent: ANDROID_CHROME, standalone: true }))).toBe(
      "installed",
    );
  });
});
