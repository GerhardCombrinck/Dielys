/**
 * Draws the Play Store graphics (docs/play/README.md). Run by hand when the
 * mark, the words or the app's look change; the output is committed:
 *
 *   node docs/play/graphics/make-graphics.mjs
 *     the icon and both feature graphics, from the one drawing of the logo in
 *     `web/src/ui/logoMark.ts`, and the home page's link preview, which is the
 *     English feature graphic again
 *   node docs/play/graphics/make-graphics.mjs <raw-dir> <en|af>
 *     that language's phone screenshots: the captures named in SHOTS, each
 *     framed under a caption
 *
 * A capture is `adb exec-out screencap -p` from a 1080x2400 phone or emulator
 * in dark theme. Its status and navigation bars are cut off. Never use one
 * that shows a real account's email or a real household's lists.
 *
 * No dependencies: each graphic is a small page that an installed Chrome or
 * Edge photographs with its own `--screenshot`. Needs a Node that runs
 * TypeScript files directly (22.18 or later) and Windows' Segoe UI. Set
 * CHROME to a browser's path if it is not in one of the usual places.
 *
 * The icon is navy to every edge because Play rounds the corners itself. The D
 * has the same share of its box as on the website and the iPhone (36 of 54).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MARK_GLYPH, MARK_OUTLINE, MARK_VIEW_BOX } from "../../../web/src/ui/logoMark.ts";

const OUT = dirname(fileURLToPath(import.meta.url));
const NAVY = "#1b2a4a";

/** The height of the status bar and of the gesture bar on a capture. */
const BAR = 63;
const SHOTS = [
  ["01-lists.png", { af: "Al jou lyste op een plek", en: "All your lists in one place" }],
  ["02-shopping.png", { af: "Belangrike items bly bo", en: "Starred items stay on top" }],
  ["03-camping.png", { af: "Sien wat reeds klaar is", en: "See what's already done" }],
  [
    "04-garden.png",
    { af: "Vir die huis, die tuin en die kamp", en: "For home, garden and camping" },
  ],
];

const browser = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find((path) => path && existsSync(path));
if (!browser) throw new Error("no Chrome or Edge found; set CHROME to its path");

const page = (body, css) => `<!doctype html><meta charset="utf-8"><style>
* { margin: 0; box-sizing: border-box }
body { width: 100vw; height: 100vh; overflow: hidden; background: ${NAVY}; font-family: "Segoe UI" }
${css}</style>${body}`;

const icon = page(
  `<svg viewBox="${MARK_VIEW_BOX}"><path fill="#fff" d="${MARK_GLYPH}"/></svg>`,
  "svg { display: block; width: 100%; height: 100% }",
);

const feature = (tagline) =>
  page(
    `<svg class="tile" viewBox="${MARK_VIEW_BOX}"><path class="box" d="${MARK_OUTLINE}"/><path fill="#fff" d="${MARK_GLYPH}"/></svg>
<div class="words"><h1>Die Lys</h1><hr><h2>Sit dit op die lys</h2><p>${tagline}</p></div>`,
    `body { background: linear-gradient(${NAVY} 35%, #101a2d) }
.tile { position: absolute; left: 150px; top: 120px; width: 260px; height: 260px; overflow: visible }
.box { fill: ${NAVY}; stroke: #3a4a6c; stroke-width: 0.6 }
.words { position: absolute; left: 470px; top: 118px; white-space: nowrap }
h1 { font-size: 112px; font-weight: 700; line-height: 134px; color: #fff }
hr { width: 106px; height: 8px; margin: 14px 0 14px 4px; border: 0; border-radius: 4px; background: #e8a33d }
h2 { font-size: 46px; font-weight: 600; line-height: 62px; color: #e8a33d }
p { font-size: 30px; line-height: 44px; color: #c9d1e0 }`,
  );

/** The capture goes in as data: a page opened from a file may not read another. */
const screenshot = (raw, caption) =>
  page(
    `<h1>${caption}</h1><hr><div class="card"><img src="data:image/png;base64,${readFileSync(raw).toString("base64")}"></div>`,
    `body { background: #0e1422; text-align: center }
h1 { margin-top: 112px; font-size: ${caption.length > 30 ? 54 : 62}px; font-weight: 700; line-height: 84px; color: #fff }
hr { width: 100px; height: 8px; margin: 26px auto 0; border: 0; border-radius: 4px; background: #e8a33d }
.card { position: absolute; left: 50%; top: 290px; height: 1570px; aspect-ratio: 1080 / ${2400 - 2 * BAR}; transform: translateX(-50%); overflow: hidden; border-radius: 44px; box-shadow: 0 0 0 3px #33405e }
img { position: absolute; left: 0; top: ${(-BAR / (2400 - 2 * BAR)) * 100}%; width: 100% }`,
  );

const [rawDir, language] = process.argv.slice(2);
if (rawDir && language !== "en" && language !== "af") throw new Error("name a language: en or af");
const graphics = rawDir
  ? SHOTS.map(([raw, captions], i) => [
      `screenshot-${language}-${i + 1}.png`,
      1080,
      1920,
      screenshot(join(rawDir, raw), captions[language]),
    ])
  : [
      ["icon-512.png", 512, 512, icon],
      ["feature-1024x500-af.png", 1024, 500, feature("Gedeelde lyste vir jou huishouding")],
      ["feature-1024x500-en.png", 1024, 500, feature("Shared lists for your household")],
      [
        "../../../server/public-static/img/social.png",
        1024,
        500,
        feature("Shared lists for your household"),
      ],
    ];

const work = mkdtempSync(join(tmpdir(), "dielys-graphics-"));
try {
  for (const [file, width, height, html] of graphics) {
    const source = join(work, "page.html");
    writeFileSync(source, html);
    execFileSync(
      browser,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        `--user-data-dir=${join(work, "profile")}`,
        `--window-size=${width},${height}`,
        `--screenshot=${join(OUT, file)}`,
        pathToFileURL(source).href,
      ],
      { stdio: "ignore" },
    );
    console.log(`wrote ${file} (${width}x${height})`);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
