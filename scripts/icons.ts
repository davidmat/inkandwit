/**
 * Draws the app's mark and writes every icon file made from it (decision 1300):
 *
 *   apps/web/public/      favicon.svg, favicon.ico, apple-touch-icon.png, icon-192.png,
 *                         icon-512.png, icon-maskable-512.png
 *   apps/web/src/mark-path.ts
 *                         the outline, for the membership card
 *   apps/site/public/     favicon.svg, favicon.ico, apple-touch-icon.png
 *   docs/public/          the same three, for the docs site
 *   apps/extension/icons/ 16, 32, 48 and 128 pixel PNGs for the toolbar and the extensions page
 *   apps/apple/InkAndWit/AppIcon.icon
 *                         the iPhone app's, in layers: iOS draws its glass and its dark, clear and
 *                         tinted looks from them (decision 1120)
 *
 * The mark is the wordmark's ampersand in black, over a second one in pink frosted glass, on
 * white. Run with `pnpm --filter @library/scripts icons` after changing it and commit the files;
 * `icons.test.ts` fails when a committed drawing differs from this one.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { MARK } from "./mark.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Riso tokens (docs/design/riso-tokens.json): ink by day and by night, pink, and the hairline. */
const INK = "#141414";
const INK_NIGHT = "#f2f2f2";
const PINK = "#ff7fb6";
const HAIRLINE = "#e2e2e2";
/** The icon's own: its ground by day and by night, and the pink as frosted glass shows it on white. */
const WHITE = "#ffffff";
const NIGHT = "#161616";
const FROST = "#ffb3d3";

/**
 * Where each ampersand stands from the centre, on the 64-unit square. The ink is what the eye takes
 * for the mark, so it stands in the middle from side to side and the pale glass hangs out to the
 * right; centring the two together left the black one visibly to the left (decision 1301).
 */
const INK_AT = { x: 0, y: -1 };
const GLASS_AT = { x: 4.375, y: 2 };

interface Tile {
  /** Rounded corners and a hairline for a tab or an app list; square when the platform masks it. */
  rounded: boolean;
  /** Under about 64 pixels the pink is printed at full strength, or it would be lost. */
  small: boolean;
  /** Scale of the mark about the centre; a maskable icon keeps it inside its safe zone. */
  scale: number;
}

const ampersand = (fill: string, at: { x: number; y: number }) =>
  `<path fill="${fill}" transform="translate(${at.x} ${at.y})" d="${MARK}"/>`;

export function markSvg({ rounded, small, scale }: Tile): string {
  const ground = rounded
    ? `<rect x="0.5" y="0.5" width="63" height="63" rx="13.5" fill="${WHITE}" stroke="${HAIRLINE}"/>`
    : `<rect width="64" height="64" fill="${WHITE}"/>`;
  const place =
    scale === 1 ? "" : ` transform="translate(32 32) scale(${scale}) translate(-32 -32)"`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>Ampersand</title>',
    ground,
    `<g${place}>`,
    ampersand(small ? PINK : FROST, GLASS_AT),
    ampersand(INK, INK_AT),
    "</g></svg>\n",
  ].join("");
}

const SMALL: Tile = { rounded: true, small: true, scale: 1.12 };
const LARGE: Tile = { rounded: true, small: false, scale: 1 };

export const FAVICON = markSvg(SMALL);

/** One layer of the iPhone app's icon, which iOS lights and shades itself: a drawing on nothing. */
export function layerSvg(fill: string, at: { x: number; y: number }): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 64 64"><title>Ampersand</title>',
    ampersand(fill, at),
    "</svg>\n",
  ].join("");
}

/** "#2f5ae0" as Icon Composer writes a colour. */
function srgb(hex: string): string {
  const parts = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  return `srgb:${[...parts, 1].map((part) => part.toFixed(5)).join(",")}`;
}

/** A colour by day and by night, and the grey that the tinted and the clear looks are made from. */
const looks = (day: string, night: string, grey?: string) => [
  { value: { solid: srgb(day) } },
  { appearance: "dark", value: { solid: srgb(night) } },
  ...(grey ? [{ appearance: "tinted", value: { solid: srgb(grey) } }] : []),
];

/**
 * The files of the iPhone app's layered icon, by their path in `AppIcon.icon`. Icon Composer
 * ignores a key it does not know without a word, so a changed setting is looked at, not assumed:
 * docs/apple-app.md says how.
 */
export const APP_ICON: Record<string, string> = {
  "Assets/ink.svg": layerSvg(INK, INK_AT),
  "Assets/glass.svg": layerSvg(FROST, GLASS_AT),
  "icon.json": `${JSON.stringify(
    {
      "fill-specializations": looks(WHITE, NIGHT),
      // The first is on top: the ink, solid, and the frosted glass behind it.
      groups: [
        {
          layers: [
            {
              "fill-specializations": looks(INK, INK_NIGHT, "#f2f2f2"),
              glass: true,
              "image-name": "ink.svg",
              name: "ink",
            },
          ],
          "blur-material": 0.3,
          refractivity: { depth: 0.6, enabled: true, strength: 0.6 },
          shadow: { kind: "neutral", opacity: 0.5 },
          specular: true,
          translucency: { enabled: false, value: 0.5 },
        },
        {
          layers: [
            {
              "fill-specializations": looks(FROST, PINK, "#8c8c8c"),
              glass: true,
              "image-name": "glass.svg",
              name: "glass",
            },
          ],
          "blur-material": 0.8,
          refractivity: { depth: 0.7, enabled: true, strength: 0.5 },
          shadow: { kind: "neutral", opacity: 0.6 },
          specular: true,
          translucency: { enabled: true, value: 0.4 },
        },
      ],
      "supported-platforms": { squares: "shared" },
    },
    null,
    2,
  )}\n`,
};

/** The outline as the web app reads it. */
export const MARK_MODULE = `// Written by \`pnpm --filter @library/scripts icons\` (scripts/icons.ts). Do not edit.
/** The app's mark, the wordmark's ampersand, in a square of 64 by 64 (decision 1300). */
export const MARK =
  "${MARK}";
`;

/** An .ico that wraps PNG images, which every browser since Internet Explorer 9 reads. */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

async function main(): Promise<void> {
  const browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const png = async (tile: Tile, size: number, omitBackground = true): Promise<Buffer> => {
    const src = `data:image/svg+xml;base64,${Buffer.from(markSvg(tile)).toString("base64")}`;
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<body style="margin:0"><img src="${src}" width="${size}" height="${size}" style="display:block"></body>`,
    );
    await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    return page.screenshot({ omitBackground });
  };

  const web = join(root, "apps/web/public");
  const site = join(root, "apps/site/public");
  const docs = join(root, "docs/public");
  const extension = join(root, "apps/extension/icons");
  await mkdir(web, { recursive: true });
  await mkdir(extension, { recursive: true });

  await writeFile(join(root, "apps/web/src/mark-path.ts"), MARK_MODULE);
  const favicon = ico([
    { size: 16, png: await png(SMALL, 16) },
    { size: 32, png: await png(SMALL, 32) },
  ]);
  // iOS rounds the corners of a home-screen icon itself, so this one is square.
  const touch = await png({ rounded: false, small: false, scale: 1 }, 180);
  for (const place of [web, site, docs]) {
    await writeFile(join(place, "favicon.svg"), FAVICON);
    await writeFile(join(place, "favicon.ico"), favicon);
    await writeFile(join(place, "apple-touch-icon.png"), touch);
  }
  await writeFile(join(web, "icon-192.png"), await png(LARGE, 192));
  await writeFile(join(web, "icon-512.png"), await png(LARGE, 512));
  // Android crops a maskable icon to its own shape; the mark stays inside the inner 80%.
  await writeFile(
    join(web, "icon-maskable-512.png"),
    await png({ rounded: false, small: false, scale: 0.8 }, 512),
  );
  for (const size of [16, 32, 48, 128]) {
    await writeFile(join(extension, `${size}.png`), await png(size >= 128 ? LARGE : SMALL, size));
  }
  const app = join(root, "apps/apple/InkAndWit/AppIcon.icon");
  await mkdir(join(app, "Assets"), { recursive: true });
  for (const [path, words] of Object.entries(APP_ICON)) await writeFile(join(app, path), words);
  await browser.close();
  console.log("Wrote the icons to apps/web, apps/site, docs, apps/extension/icons and apps/apple");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
