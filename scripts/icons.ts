/**
 * Draws the app's mark and writes every icon file made from it (decision 350):
 *
 *   apps/web/public/      favicon.svg, favicon.ico, apple-touch-icon.png, icon-192.png,
 *                         icon-512.png, icon-maskable-512.png
 *   apps/extension/icons/ 16, 32, 48 and 128 pixel PNGs for the toolbar and the extensions page
 *   apps/apple/InkAndWit/AppIcon.icon
 *                         the iPhone app's, in layers: iOS draws its glass and its dark, clear and
 *                         tinted looks from them (decision 1120)
 *
 * The mark is three book spines, the last one leaning, printed in white on the blue `plate` with
 * the pink second ink misregistered behind them. It has no letters, so it does not depend on the
 * app's name. Run with `pnpm --filter @library/scripts icons` after changing it and commit the
 * files; `icons.test.ts` fails when the committed favicon.svg differs from this drawing.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Riso tokens (docs/design/riso-tokens.json): plate (light and dark), pink, on-plate. */
const PLATE = "#2f5ae0";
const PLATE_DARK = "#1a2466";
const PINK = "#ff7fb6";
const ON_PLATE = "#ffffff";

/** The spines on a 64-unit square, centred on (32, 32). */
const SPINES = [
  '<rect x="12" y="17" width="10" height="33" rx="1.5"/>',
  '<rect x="24.5" y="12" width="10" height="38" rx="1.5"/>',
  '<rect x="37" y="18" width="10" height="33" rx="1.5" transform="rotate(-16 42 50)"/>',
].join("");

interface Tile {
  /** Rounded corners for a tab or an app list; square when the platform masks the tile itself. */
  rounded: boolean;
  /** The plate's halftone dots, which only read from about 128 pixels up. */
  halftone: boolean;
  /** Scale of the spines about the centre; a maskable icon keeps them inside its safe zone. */
  scale: number;
}

export function markSvg({ rounded, halftone, scale }: Tile): string {
  const dots = halftone
    ? '<defs><pattern id="dots" width="3" height="3" patternUnits="userSpaceOnUse">' +
      '<circle cx="1.5" cy="1.5" r="0.5" fill="#fff" fill-opacity="0.22"/></pattern></defs>'
    : "";
  const plate = `<rect width="64" height="64"${rounded ? ' rx="14"' : ""} fill="${PLATE}"/>`;
  const dotsLayer = halftone
    ? `<rect width="64" height="64"${rounded ? ' rx="14"' : ""} fill="url(#dots)"/>`
    : "";
  const place =
    scale === 1 ? "" : ` transform="translate(32 31) scale(${scale}) translate(-32 -31)"`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>Three book spines</title>',
    dots,
    plate,
    dotsLayer,
    `<g${place}>`,
    `<g fill="${PINK}" transform="translate(3 3)">${SPINES}</g>`,
    `<g fill="${ON_PLATE}">${SPINES}</g>`,
    "</g>",
    "</svg>\n",
  ].join("");
}

export const FAVICON = markSvg({ rounded: true, halftone: false, scale: 1 });

/**
 * One layer of the iPhone app's icon, which iOS lights and shades itself: a drawing on nothing, with
 * room around it for the corners the system cuts.
 */
export function layerSvg(fill: string, offset: number): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 64 64"><title>Book spines</title>',
    '<g transform="translate(32 31) scale(0.95) translate(-32 -31)">',
    `<g fill="${fill}" transform="translate(${offset} ${offset})">${SPINES}</g>`,
    "</g></svg>\n",
  ].join("");
}

/** "#2f5ae0" as Icon Composer writes a colour. */
function srgb(hex: string): string {
  const parts = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  return `srgb:${[...parts, 1].map((part) => part.toFixed(5)).join(",")}`;
}

/** The files of the iPhone app's layered icon, by their path in `AppIcon.icon`. */
export const APP_ICON: Record<string, string> = {
  "Assets/spines.svg": layerSvg(ON_PLATE, 0),
  "Assets/overprint.svg": layerSvg(PINK, 3),
  "icon.json": `${JSON.stringify(
    {
      "fill-specializations": [
        { value: { solid: srgb(PLATE) } },
        { appearance: "dark", value: { solid: srgb(PLATE_DARK) } },
      ],
      // The first is on top: the spines, and the second ink behind them.
      groups: ["spines", "overprint"].map((name) => ({
        layers: [{ "image-name": `${name}.svg`, name }],
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: false, value: 0.5 },
      })),
      "supported-platforms": { squares: "shared" },
    },
    null,
    2,
  )}\n`,
};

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

  const small: Tile = { rounded: true, halftone: false, scale: 1 };
  const large: Tile = { rounded: true, halftone: true, scale: 1 };
  const web = join(root, "apps/web/public");
  const extension = join(root, "apps/extension/icons");
  await mkdir(web, { recursive: true });
  await mkdir(extension, { recursive: true });

  await writeFile(join(web, "favicon.svg"), FAVICON);
  await writeFile(
    join(web, "favicon.ico"),
    ico([
      { size: 16, png: await png(small, 16) },
      { size: 32, png: await png(small, 32) },
    ]),
  );
  // iOS rounds the corners of a home-screen icon itself, so this one is square.
  await writeFile(
    join(web, "apple-touch-icon.png"),
    await png({ rounded: false, halftone: true, scale: 0.9 }, 180),
  );
  await writeFile(join(web, "icon-192.png"), await png(large, 192));
  await writeFile(join(web, "icon-512.png"), await png(large, 512));
  // Android crops a maskable icon to its own shape; the spines stay inside the inner 80%.
  await writeFile(
    join(web, "icon-maskable-512.png"),
    await png({ rounded: false, halftone: true, scale: 0.72 }, 512),
  );
  for (const size of [16, 32, 48, 128]) {
    await writeFile(join(extension, `${size}.png`), await png(size >= 128 ? large : small, size));
  }
  const app = join(root, "apps/apple/InkAndWit/AppIcon.icon");
  await mkdir(join(app, "Assets"), { recursive: true });
  for (const [path, words] of Object.entries(APP_ICON)) await writeFile(join(app, path), words);
  await browser.close();
  console.log("Wrote the icons to apps/web/public, apps/extension/icons and apps/apple");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
