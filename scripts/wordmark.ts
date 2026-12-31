/**
 * Draws the Ink & Wit wordmark (docs/brand.md, decision 581): "ink & wit" in Spectral ExtraBold,
 * converted to outlines so no font ships for it, with the pink second ink misregistered behind
 * the front ink. It writes
 *
 *   apps/web/src/wordmark-path.ts   the outline as path data, drawn by `Wordmark.tsx`
 *   docs/design/wordmark.svg         black on paper with the pink, for the docs and anywhere else
 *   docs/design/wordmark-plate.svg   white on the plate with the pink
 *   apps/apple/.../Wordmark.imageset  the same without a ground, by day and by night, for the app
 *
 * Run with `pnpm --filter @library/scripts wordmark` after changing it and commit the files;
 * `wordmark.test.ts` fails when the committed path differs from this drawing.
 */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Riso tokens (docs/design/riso-tokens.json, light): ink, pink, paper, plate, on-plate. */
const INK = "#141414";
const PINK = "#ff7fb6";
const PAPER = "#fafafa";
const PLATE = "#2f5ae0";
const ON_PLATE = "#ffffff";

export const TEXT = "ink & wit";
/** Units per em of the drawing; the path is in these units. */
const SIZE = 100;
/** Tight tracking, about -0.02em (docs/brand.md, "Construction"). */
const TRACKING = -0.02;
/** The pink's shift, in the 3 to 2 ratio of `overprint-x` to `overprint-y`: about 6% and 4% of the x-height. */
const SHIFT_X = 3;
const SHIFT_Y = 2;

async function font(): Promise<opentype.Font> {
  const require = createRequire(join(root, "apps/web/package.json"));
  const file = require.resolve("@fontsource/spectral/files/spectral-latin-800-normal.woff");
  const bytes = await readFile(file);
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export interface Drawing {
  path: string;
  width: number;
  height: number;
  shiftX: number;
  shiftY: number;
}

/** The wordmark's outline, with its baseline placed so the box starts at (0, 0). */
export async function drawWordmark(): Promise<Drawing> {
  const f = await font();
  const probe = f.getPath(TEXT, 0, 0, SIZE, { letterSpacing: TRACKING } as opentype.RenderOptions);
  const box = probe.getBoundingBox();
  const path = f.getPath(TEXT, -box.x1, -box.y1, SIZE, {
    letterSpacing: TRACKING,
  } as opentype.RenderOptions);
  return {
    path: path.toPathData(1),
    width: Math.ceil(box.x2 - box.x1),
    height: Math.ceil(box.y2 - box.y1),
    shiftX: SHIFT_X,
    shiftY: SHIFT_Y,
  };
}

export function wordmarkSvg(d: Drawing, front: string, ground?: string): string {
  const pad = ground ? 12 : 0;
  const w = d.width + d.shiftX + pad * 2;
  const h = d.height + d.shiftY + pad * 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Ink &amp; Wit">`,
    ground ? `<rect width="${w}" height="${h}" fill="${ground}"/>` : "",
    `<g transform="translate(${pad} ${pad})">`,
    `<path fill="${PINK}" transform="translate(${d.shiftX} ${d.shiftY})" d="${d.path}"/>`,
    `<path fill="${front}" d="${d.path}"/>`,
    "</g></svg>",
    "",
  ].join("");
}

export function wordmarkModule(d: Drawing): string {
  return [
    "// Written by `pnpm --filter @library/scripts wordmark` (scripts/wordmark.ts). Do not edit.",
    '/** The Ink & Wit wordmark, "ink & wit" in Spectral ExtraBold as outlines (decision 581). */',
    "export const WORDMARK = {",
    `  path: ${JSON.stringify(d.path)},`,
    `  width: ${d.width},`,
    `  height: ${d.height},`,
    `  shiftX: ${d.shiftX},`,
    `  shiftY: ${d.shiftY},`,
    "} as const;",
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const d = await drawWordmark();
  await writeFile(join(root, "apps/web/src/wordmark-path.ts"), wordmarkModule(d));
  await writeFile(join(root, "docs/design/wordmark.svg"), wordmarkSvg(d, INK, PAPER));
  await writeFile(join(root, "docs/design/wordmark-plate.svg"), wordmarkSvg(d, ON_PLATE, PLATE));
  const app = join(root, "apps/apple/InkAndWit/Assets.xcassets/Wordmark.imageset");
  await writeFile(join(app, "wordmark.svg"), wordmarkSvg(d, INK));
  await writeFile(join(app, "wordmark-dark.svg"), wordmarkSvg(d, PAPER));
  console.log(`wordmark ${d.width}x${d.height}, ${d.path.length} characters of path`);
}
