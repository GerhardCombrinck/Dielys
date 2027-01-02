import { describe, expect, it } from "vitest";
import launcherIcon from "../../../android/app/src/main/res/drawable/ic_launcher_foreground.xml?raw";
import iosLogo from "../../../ios/Dielys/Assets.xcassets/Logo.imageset/logo.svg?raw";
import iosLogoDark from "../../../ios/Dielys/Assets.xcassets/Logo.imageset/logo-dark.svg?raw";
import iosGlyph from "../../../ios/Dielys/Assets.xcassets/LogoGlyph.imageset/glyph.svg?raw";
import deleteConfirmPage from "../../../server/public-static/account/delete/confirm.html?raw";
import deletePage from "../../../server/public-static/account/delete.html?raw";
import staticFavicon from "../../../server/public-static/favicon.svg?raw";
import homePage from "../../../server/public-static/home.html?raw";
import privacyPage from "../../../server/public-static/privacy.html?raw";
import favicon from "../../public/favicon.svg?raw";
import { MARK_GLYPH, MARK_OUTLINE, MARK_VIEW_BOX } from "./logoMark.js";

/**
 * The logo is one drawing (`logoMark.ts`). The React component imports it; the
 * static pages and the favicon are plain files that cannot, so they carry a
 * copy. This is what keeps a copy from being redrawn on its own and ending up
 * with a different outline, or a D that is a different share of its box.
 */
const COPIES: Record<string, string> = {
  "web/public/favicon.svg": favicon,
  "ios/Dielys/Assets.xcassets/Logo.imageset/logo.svg": iosLogo,
  "ios/Dielys/Assets.xcassets/Logo.imageset/logo-dark.svg": iosLogoDark,
  "server/public-static/favicon.svg": staticFavicon,
  "server/public-static/home.html": homePage,
  "server/public-static/privacy.html": privacyPage,
  "server/public-static/account/delete.html": deletePage,
  "server/public-static/account/delete/confirm.html": deleteConfirmPage,
};

describe("the logo's copies", () => {
  for (const [path, file] of Object.entries(COPIES)) {
    it(`${path} is the same drawing`, () => {
      expect(file).toContain(`viewBox="${MARK_VIEW_BOX}"`);
      expect(file).toContain(`d="${MARK_OUTLINE}"`);
      expect(file).toContain(`d="${MARK_GLYPH}"`);
    });
  }

  it("the iPhone's add button has the same D", () => {
    expect(iosGlyph).toContain(`d="${MARK_GLYPH}"`);
  });

  it("the Android launcher icon has the same D", () => {
    expect(launcherIcon).toContain(`android:pathData="${MARK_GLYPH}"`);
  });
});
