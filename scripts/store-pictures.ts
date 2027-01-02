/**
 * Puts the pictures of the App Store page on the version that is being prepared, through the App
 * Store Connect API (decision 1255). The workflow "App Store pictures" runs it by hand, from main.
 *
 *   node scripts/store-pictures.ts
 *
 * It reads `apps/apple/screenshots/store`, and the key from APP_STORE_KEY, APP_STORE_KEY_ID and
 * APP_STORE_ISSUER_ID. It changes the pictures of a version that can still be edited and nothing
 * else: it submits nothing. Every picture is uploaded and placed before the old ones on the page are
 * taken away. A picture is named by what it holds, so a second run uploads only what changed.
 */
import { createHash, createPrivateKey, sign } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const API = "https://api.appstoreconnect.apple.com";
const BUNDLE = "app.inkandwit";
const PICTURES = fileURLToPath(new URL("../apps/apple/screenshots/store", import.meta.url));

const ORDER = ["reading", "article", "feeds", "bulletin", "page", "card"];

/** The sizes, a folder each, and the order of each on the page (docs/app-store.md). */
export const PAGE = {
  medium: ORDER,
  large: ORDER,
  // There the list stands beside the article, so the first two are one picture.
  ipad: ORDER.slice(1),
};
type Size = keyof typeof PAGE;
export const SIZES = Object.keys(PAGE) as Size[];

/** How many pictures of one size Apple takes. */
const MOST = 10;

/** The states of a version whose page can still be changed. */
const EDITABLE = ["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"];

export interface Key {
  key: string;
  id: string;
  issuer: string;
}

const base64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** A token for one request: Apple takes ES256 and twenty minutes at most. */
export function token({ key, id, issuer }: Key, now = Date.now()): string {
  const issued = Math.floor(now / 1000);
  const words = [
    { alg: "ES256", kid: id, typ: "JWT" },
    { iss: issuer, iat: issued, exp: issued + 300, aud: "appstoreconnect-v1" },
  ].map((part) => base64url(JSON.stringify(part)));
  const signature = sign("sha256", Buffer.from(words.join(".")), {
    key: createPrivateKey(key),
    dsaEncoding: "ieee-p1363",
  });
  return [...words, base64url(signature)].join(".");
}

interface Thing {
  id: string;
  // biome-ignore lint/suspicious/noExplicitAny: each kind of thing has its own, named where it is read.
  attributes: any;
  relationships?: { image?: { data?: { id: string } } };
}

interface Operation {
  method: string;
  url: string;
  length: number;
  offset: number;
  requestHeaders: { name: string; value: string }[];
}

const to = (type: string, id: string) => ({ data: { type, id } });

export interface Options {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  read?: (path: string) => Promise<Buffer>;
  log?: (line: string) => void;
}

export async function putPictures(key: Key, options: Options = {}): Promise<void> {
  const ask = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const read = options.read ?? ((path) => readFile(path));
  const log = options.log ?? console.log;

  async function call<T>(method: string, path: string, data?: unknown): Promise<T> {
    const response = await ask(path.startsWith(API) ? path : `${API}/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token(key)}`, "Content-Type": "application/json" },
      ...(data ? { body: JSON.stringify({ data }) } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      const what = path.replace(/\?.*/, "").replace(/\/[^/]*\d[^/]*/g, "/…");
      throw new Error(`Apple refused ${method} ${what}: ${response.status} ${text.slice(0, 600)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
  const one = async (path: string) => (await call<{ data: Thing }>("GET", path)).data;
  async function all(path: string): Promise<Thing[]> {
    const found: Thing[] = [];
    let next: string | undefined = path;
    while (next) {
      const page: { data: Thing[]; links?: { next?: string } } = await call("GET", next);
      found.push(...page.data);
      next = page.links?.next;
    }
    return found;
  }
  const make = async (type: string, attributes: unknown, relationships: unknown) =>
    (await call<{ data: Thing }>("POST", type, { type, attributes, relationships })).data;

  const app = (await all(`apps?filter[bundleId]=${BUNDLE}`)).find(
    ({ attributes }) => attributes.bundleId === BUNDLE,
  );
  if (!app) throw new Error(`App Store Connect has no app ${BUNDLE}`);
  const version = (await all(`apps/${app.id}/appStoreVersions`)).find(
    ({ attributes }) =>
      attributes.platform === "IOS" &&
      EDITABLE.includes(attributes.appVersionState ?? attributes.appStoreState),
  );
  if (!version) throw new Error("No version of the app can be edited now: make one first");
  const [words, ...more] = await all(`appStoreVersions/${version.id}/appStoreVersionLocalizations`);
  // One set of pictures, with English words: which language it is for is asked when there are two.
  if (!words || more.length) throw new Error("The version's page is not in exactly one language");

  const [catalogue] = await all("appAssetLibraryRefData?filter[placementTypes]=APP_SCREENSHOT");
  const slots: { placementGroupId: string; specs: string[] }[] =
    catalogue?.attributes.placementTypes?.find(
      (type: { placementType?: string; specMappings?: unknown }) =>
        type.placementType === undefined || type.placementType === "APP_SCREENSHOT",
    )?.specMappings ?? [];

  const library = await one(`apps/${app.id}/assetLibrary`);
  const kept = await all(`appAssetLibraries/${library.id}/images?limit=200`);

  /** The picture in Apple's library, uploaded when it is not there, and processed. */
  async function upload(size: Size, name: string): Promise<Thing> {
    const bytes = await read(join(PICTURES, size, `${name}.jpg`));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
    const referenceName = `${size} ${name} ${hash}`;
    let image = kept.find(
      ({ attributes }) =>
        attributes.referenceName === referenceName &&
        !["AWAITING_UPLOAD", "FAILED", "REJECTED", "ARCHIVED"].includes(attributes.state),
    );
    if (!image) {
      image = await make(
        "appAssetLibraryImages",
        {
          fileName: `${size}-${name}.jpg`,
          fileSize: bytes.length,
          category: "APP_SCREENSHOTS_AND_PREVIEWS",
          referenceName,
        },
        { assetLibrary: to("appAssetLibraries", library.id) },
      );
      for (const part of image.attributes.uploadOperations as Operation[]) {
        const sent = await ask(part.url, {
          method: part.method,
          headers: Object.fromEntries(part.requestHeaders.map(({ name, value }) => [name, value])),
          body: new Uint8Array(bytes.subarray(part.offset, part.offset + part.length)),
        });
        // The address is a way in of its own, so it is not named.
        if (!sent.ok) throw new Error(`Apple did not take ${size} ${name}: ${sent.status}`);
      }
      await call("PATCH", `appAssetLibraryImages/${image.id}`, {
        type: "appAssetLibraryImages",
        id: image.id,
        attributes: { uploaded: true },
      });
      log(`Uploaded ${size} ${name}`);
    }
    for (let tries = 0; !image.attributes.specId; tries++) {
      if (image.attributes.state === "FAILED")
        throw new Error(
          `Apple could not use ${size} ${name}: ${JSON.stringify(image.attributes.stateDetails)}`,
        );
      if (tries === 60)
        throw new Error(`Apple is still at work on ${size} ${name}: run this again`);
      if (tries) await sleep(5000);
      image = await one(`appAssetLibraryImages/${image.id}`);
    }
    return image;
  }

  /** The place on the page for pictures of this size, which Apple's own catalogue names. */
  function slotOf(size: Size, spec: string): string {
    const device = size === "ipad" ? "IPAD_" : "IPHONE_";
    const fits = slots
      .filter(
        ({ placementGroupId, specs }) =>
          placementGroupId.startsWith(device) && specs.includes(spec),
      )
      .map(({ placementGroupId }) => placementGroupId);
    const named = fits.filter((id) => id.endsWith(`_${size.toUpperCase()}_PROFILE`));
    const [slot, ...others] = fits.length > 1 ? named : fits;
    if (!slot || others.length)
      throw new Error(`No one place for the ${size} pictures, but ${fits.join(", ") || "none"}`);
    return slot;
  }

  const ready: { slot: string; size: Size; images: Thing[] }[] = [];
  for (const size of SIZES) {
    const images: Thing[] = [];
    for (const name of PAGE[size]) images.push(await upload(size, name));
    const found = new Set(images.map(({ attributes }) => slotOf(size, attributes.specId)));
    const [slot, ...others] = found;
    if (!slot || others.length) throw new Error(`The ${size} pictures are not all of one size`);
    ready.push({ slot, size, images });
  }

  for (const { slot, size, images } of ready) {
    // Only what is read here tells the order: a place has no number of its own.
    const placed = await all(
      `appStoreVersionLocalizations/${words.id}/placements?filter[placementType]=APP_SCREENSHOT&filter[placementGroup]=${slot}&sort=placementGroupPosition&include=image&limit=50`,
    );
    const pictureOf = (place: Thing) => place.relationships?.image?.data?.id;
    const wanted = images.map(({ id }) => id);
    const what = `Version ${version.attributes.versionString}: the ${size} pictures`;
    if (placed.map(pictureOf).join() === wanted.join()) {
      log(`${what} are on the page already (${slot}).`);
      continue;
    }
    const remove = ({ id }: Thing) => call("DELETE", `appAssetLibraryPlacements/${id}`);
    const old = placed.filter((place) => !wanted.includes(pictureOf(place) ?? ""));
    // The old ones go last, so a run that stops halfway leaves pictures on the page. Only those
    // that leave no room for the new go first.
    for (const place of old.splice(Math.max(0, MOST - images.length))) await remove(place);
    const page = to("appStoreVersionLocalizations", words.id);
    const places: Thing[] = [];
    for (const image of images)
      places.push(
        placed.find((place) => pictureOf(place) === image.id) ??
          (await make(
            "appAssetLibraryPlacements",
            { placementType: "APP_SCREENSHOT", placementGroup: slot },
            { image: to("appAssetLibraryImages", image.id), appStoreVersionLocalization: page },
          )),
      );
    await make(
      "appAssetLibraryPlacementOrderingRequests",
      { placementGroup: slot },
      {
        orderedPlacements: {
          data: [...places, ...old].map(({ id }) => ({ type: "appAssetLibraryPlacements", id })),
        },
        appStoreVersionLocalization: page,
      },
    );
    for (const place of old) await remove(place);
    log(`${what} are on the page now (${slot}).`);
  }
  log("Nothing was submitted.");
}

/** The command line; `env` and `options` are parameters for the tests. */
export async function main(
  env: Record<string, string | undefined> = process.env,
  options: Options = {},
): Promise<void> {
  const { APP_STORE_KEY: key, APP_STORE_KEY_ID: id, APP_STORE_ISSUER_ID: issuer } = env;
  if (!key || !id || !issuer)
    throw new Error("Add Apple's key first (docs/operations.md, TestFlight)");
  const lines: string[] = [];
  const log = (line: string) => {
    lines.push(line);
    (options.log ?? console.log)(line);
  };
  await putPictures({ key, id, issuer }, { ...options, log });
  if (env.GITHUB_STEP_SUMMARY)
    await appendFile(env.GITHUB_STEP_SUMMARY, lines.map((line) => `- ${line}\n`).join(""));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const said = (error as Error).message;
    console.log(`::error title=The pictures are not on the page::${said.replaceAll("\n", " ")}`);
    process.exit(1);
  });
}
