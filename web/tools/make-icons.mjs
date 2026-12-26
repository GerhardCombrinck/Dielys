/**
 * Draws the PNG icons an installed web app needs, and the iPhone app's icon,
 * from the one drawing of the mark in `src/ui/logoMark.ts`, so the D keeps the
 * same share of its box here as everywhere else (`src/ui/logoMark.test.ts`
 * holds the SVG copies to it).
 *
 * Run by hand when the mark changes; the output is committed:
 *
 *   node web/tools/make-icons.mjs
 *
 * No dependencies (N1): the path is flattened and filled here, and the PNG is
 * written with `node:zlib`. Needs a Node that runs TypeScript files directly
 * (22.18 or later), because it imports the drawing itself.
 *
 * Two shapes:
 * - "any": the rounded box on a transparent square, for a desktop shortcut.
 * - full bleed: navy to every edge, for the icons a phone cuts to its own
 *   shape (`apple-touch-icon.png` on an iPhone, `maskable` on Android, and the
 *   iPhone app's own icon in `ios/`, which is also written without an alpha
 *   channel because the App Store refuses an icon that has one).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { MARK_GLYPH, MARK_OUTLINE, MARK_VIEW_BOX } from "../src/ui/logoMark.ts";

const NAVY = [0x1b, 0x2a, 0x4a];
const WHITE = [0xff, 0xff, 0xff];
/** Sub-samples per pixel side. 4 gives 16 levels of edge coverage. */
const SAMPLES = 4;
const CURVE_STEPS = 96;

const [viewX, viewY, viewSize] = MARK_VIEW_BOX.split(" ").map(Number);

/** Flattens the path commands the mark uses (M, C, h, a, z) to polygons, one
 * for each part of the path that starts with an M: the D, then each hole. */
function flatten(path) {
  const polygons = [];
  let points = [];
  let x = 0;
  let y = 0;
  for (const [, command, rest] of path.matchAll(/([MCahz])([^MCahz]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (command === "M") {
      [x, y] = n;
      points = [[x, y]];
      polygons.push(points);
    } else if (command === "h") {
      x += n[0];
      points.push([x, y]);
    } else if (command === "C") {
      for (let i = 0; i + 5 < n.length; i += 6) {
        const [x1, y1, x2, y2, x3, y3] = n.slice(i, i + 6);
        for (let step = 1; step <= CURVE_STEPS; step++) {
          const t = step / CURVE_STEPS;
          const u = 1 - t;
          points.push([
            u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
          ]);
        }
        x = x3;
        y = y3;
      }
    } else if (command === "a") {
      const [rx0, ry0, rotation, large, sweep, dx, dy] = n;
      if (rotation !== 0) throw new Error("a rotated arc is not drawn here");
      const endX = x + dx;
      const endY = y + dy;
      // The SVG rule for an arc given by its end points: radii too small to
      // reach are scaled up until they just do (which the mark's D relies on).
      const halfX = (x - endX) / 2;
      const halfY = (y - endY) / 2;
      const reach = Math.sqrt((halfX * halfX) / (rx0 * rx0) + (halfY * halfY) / (ry0 * ry0));
      const rx = reach > 1 ? rx0 * reach : rx0;
      const ry = reach > 1 ? ry0 * reach : ry0;
      const top = rx * rx * ry * ry - rx * rx * halfY * halfY - ry * ry * halfX * halfX;
      const bottom = rx * rx * halfY * halfY + ry * ry * halfX * halfX;
      const side = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, top / bottom));
      const centreXp = side * ((rx * halfY) / ry);
      const centreYp = side * (-(ry * halfX) / rx);
      const centreX = centreXp + (x + endX) / 2;
      const centreY = centreYp + (y + endY) / 2;
      const from = Math.atan2((halfY - centreYp) / ry, (halfX - centreXp) / rx);
      let turn = Math.atan2((-halfY - centreYp) / ry, (-halfX - centreXp) / rx) - from;
      if (sweep === 1 && turn < 0) turn += 2 * Math.PI;
      if (sweep === 0 && turn > 0) turn -= 2 * Math.PI;
      for (let step = 1; step <= CURVE_STEPS; step++) {
        const angle = from + (turn * step) / CURVE_STEPS;
        points.push([centreX + rx * Math.cos(angle), centreY + ry * Math.sin(angle)]);
      }
      x = endX;
      y = endY;
    }
  }
  return polygons;
}

/** How much of each pixel the polygons cover, 0 to 1, for a `size` square
 * showing the mark's view box. A point inside an odd number of them is
 * covered, so a polygon inside another is a hole in it. */
function coverage(polygons, size) {
  const scale = size / viewSize;
  const cover = new Float32Array(size * size);
  const rows = size * SAMPLES;
  for (let row = 0; row < rows; row++) {
    const y = viewY + (row + 0.5) / SAMPLES / scale;
    const crossings = [];
    for (const polygon of polygons) {
      for (let i = 0; i < polygon.length; i++) {
        const [ax, ay] = polygon[i];
        const [bx, by] = polygon[(i + 1) % polygon.length];
        if (ay <= y === by <= y) continue;
        crossings.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const first = Math.ceil((crossings[i] - viewX) * scale * SAMPLES - 0.5);
      const last = Math.floor((crossings[i + 1] - viewX) * scale * SAMPLES - 0.5);
      for (let column = Math.max(0, first); column <= Math.min(rows - 1, last); column++) {
        cover[Math.floor(row / SAMPLES) * size + Math.floor(column / SAMPLES)] += 1;
      }
    }
  }
  for (let i = 0; i < cover.length; i++) cover[i] /= SAMPLES * SAMPLES;
  return cover;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** An 8-bit PNG. `rgba` is `size * size * 4` bytes, straight alpha. With
 * `opaque` the alpha is left out of the file altogether (colour type 2). */
function png(size, rgba, opaque = false) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  const bytes = opaque ? 3 : 4;
  const lines = Buffer.alloc((size * bytes + 1) * size);
  for (let row = 0; row < size; row++) {
    // Filter type 0 (none) at the head of each line.
    const line = row * (size * bytes + 1) + 1;
    if (!opaque) {
      rgba.copy(lines, line, row * size * 4, (row + 1) * size * 4);
      continue;
    }
    for (let column = 0; column < size; column++) {
      rgba.copy(lines, line + column * 3, (row * size + column) * 4, (row * size + column) * 4 + 3);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(lines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function draw(size, fullBleed, opaque = false) {
  const glyph = coverage(flatten(MARK_GLYPH), size);
  const box = fullBleed ? null : coverage(flatten(MARK_OUTLINE), size);
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const white = glyph[i];
    for (let c = 0; c < 3; c++) {
      rgba[i * 4 + c] = Math.round(NAVY[c] * (1 - white) + WHITE[c] * white);
    }
    rgba[i * 4 + 3] = Math.round((box === null ? 1 : box[i]) * 255);
  }
  return png(size, rgba, opaque);
}

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(webDir, "public");
mkdirSync(join(publicDir, "icons"), { recursive: true });
for (const [file, size, fullBleed] of [
  ["apple-touch-icon.png", 180, true],
  ["icons/icon-192.png", 192, false],
  ["icons/icon-512.png", 512, false],
  ["icons/maskable-512.png", 512, true],
]) {
  writeFileSync(join(publicDir, file), draw(size, fullBleed));
  console.log(`wrote public/${file} (${size}x${size})`);
}

// The iPhone app's icon: one 1024-pixel square, which Xcode scales to every
// size a phone asks for and iOS cuts to its own shape.
const appIcon = join(webDir, "..", "ios", "Dielys", "Assets.xcassets", "AppIcon.appiconset");
mkdirSync(appIcon, { recursive: true });
writeFileSync(join(appIcon, "icon-1024.png"), draw(1024, true, true));
console.log("wrote ios/Dielys/Assets.xcassets/AppIcon.appiconset/icon-1024.png (1024x1024)");
