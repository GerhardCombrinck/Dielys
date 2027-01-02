/**
 * Frames the App Store pictures (docs/appstore/README.md):
 *
 *   node docs/appstore/make-pictures.mjs <raw-dir>
 *
 * A capture is 1170x2532, an iPhone 17e on Run Cloud showing made-up lists:
 * `-demo lists -store YES` (1.png), `-demo list` (2.png), the same with
 * `-openDone '(groceries)'` (3.png) and with `-dark YES` (4.png). Its status
 * bar is covered, not cut off: the buttons need the space. The picture is
 * 1206x2622, the size Apple asks for.
 *
 * Needs Chrome or Edge (set CHROME to its path if it is somewhere unusual) and
 * Windows' Segoe UI, like docs/play/graphics/make-graphics.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OUT = dirname(fileURLToPath(import.meta.url));
/** How far down the status bar reaches on a capture. */
const BAR = 98;
/** The app's own background, to cover it with. */
const LIGHT = "#f6f4ef";
const DARK = "#0e1728";
const CAPTIONS = [
  "All your lists in one place",
  "Starred items stay on top",
  "See what’s already done",
  "Easy on the eyes at night",
];

const browser = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find((path) => path && existsSync(path));
if (!browser) throw new Error("no Chrome or Edge found; set CHROME to its path");
const rawDir = process.argv[2];
if (!rawDir) throw new Error("name the directory with 1.png to 4.png");

/** The capture goes in as data: a page opened from a file may not read another. */
const page = (capture, caption, ground) => `<!doctype html><meta charset="utf-8"><style>
* { margin: 0; box-sizing: border-box }
body { width: 100vw; height: 100vh; overflow: hidden; background: #0e1422; text-align: center; font-family: "Segoe UI" }
h1 { margin-top: 155px; font-size: 77px; font-weight: 700; line-height: 102px; color: #fff }
hr { width: 119px; height: 9px; margin: 33px auto 0; border: 0; border-radius: 5px; background: #e8a33d }
.card { position: absolute; left: 50%; top: 393px; height: 2112px; aspect-ratio: 1170 / 2532; transform: translateX(-50%); overflow: hidden; border-radius: 70px; box-shadow: 0 0 0 4px #33405e }
img { display: block; width: 100% }
.bar { position: absolute; left: 0; top: 0; width: 100%; height: ${(BAR / 2532) * 100}%; background: ${ground} }
</style><h1>${caption}</h1><hr><div class="card"><img src="data:image/png;base64,${capture}"><div class="bar"></div></div>`;

const work = mkdtempSync(join(tmpdir(), "dielys-pictures-"));
try {
  for (const [i, caption] of CAPTIONS.entries()) {
    const source = join(work, "page.html");
    const capture = readFileSync(join(rawDir, `${i + 1}.png`)).toString("base64");
    writeFileSync(source, page(capture, caption, i === 3 ? DARK : LIGHT));
    execFileSync(
      browser,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        `--user-data-dir=${join(work, "profile")}`,
        "--window-size=1206,2622",
        `--screenshot=${join(OUT, `picture-${i + 1}.png`)}`,
        pathToFileURL(source).href,
      ],
      { stdio: "ignore" },
    );
    console.log(`wrote picture-${i + 1}.png`);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
