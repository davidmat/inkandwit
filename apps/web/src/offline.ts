/**
 * Offline reading, the app's side (epic #131, part 3; decision 525): whether the network is
 * there, the Reading shelf kept ahead of reading, and the offline copies on "This device". The
 * service worker keeps every API read the app makes; this module only makes the reads ahead.
 */
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { config } from "./config";
import { firstPages } from "./first-reads";
import {
  BYTES,
  isUserCache,
  makeRoom,
  NOT_KEPT_MARK,
  PICTURES_AHEAD,
  READING_AHEAD,
  userCaches,
  WANTED_BYTES,
} from "./offline-rules";
import { pdfFilesAt } from "./PdfView";

export { OFFLINE_MESSAGE } from "./offline-rules";

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/** True when a service worker keeps what the app reads (a built app, in a browser that has one). */
const keeping = () =>
  typeof navigator !== "undefined" && !!navigator.serviceWorker?.controller && "caches" in window;

/** What is kept at an address, with the mark left where a file was not. */
const keptAt = (path: string) => caches.match(`${config.apiUrl}${path}`);

/**
 * Whether a read has been kept, or would not be if it were asked again: a file that is too large
 * never is, and one there was no room for is once it fits.
 */
async function settled(path: string, userId: string, reading: ReadonlySet<string>) {
  const kept = await keptAt(path);
  if (!kept) return false;
  if (kept.headers.get(NOT_KEPT_MARK) !== "room") return true;
  const held: { url: string; bytes: number }[] = [];
  const files = await caches.open(userCaches(userId)[1]);
  for (const key of await files.keys())
    held.push({ url: key.url, bytes: Number((await files.match(key))?.headers.get(BYTES) ?? 0) });
  return makeRoom(held, Number(kept.headers.get(WANTED_BYTES) ?? 0), reading) === null;
}

/**
 * PDF.js's worker and its decoders for scanned pages (which the service worker keeps only once
 * used) are kept with the first PDF read ahead, so a PDF opens offline before one was ever opened
 * online. The character maps of Japanese, Chinese and Korean files are not: there are 170 of them,
 * and which one a file names is known only once it is opened.
 */
async function keepPdfReader(): Promise<void> {
  const { default: url } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  const { version } = await import("pdfjs-dist");
  const needs = [
    url,
    ...["jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"].map(
      (name) => `${pdfFilesAt(version)}/wasm/${name}`,
    ),
  ];
  const cache = await caches.open("library-pdf-reader");
  if ((await Promise.all(needs.map((need) => cache.match(need)))).every(Boolean)) return;
  for (const old of await cache.keys()) await cache.delete(old);
  await cache.addAll(needs);
}

const tellWorker = (message: unknown, ports: Transferable[] = []) =>
  navigator.serviceWorker?.controller?.postMessage(message, ports);

/** Tells the service worker who is signed in, so what it keeps is kept under their id. */
function tellSignedIn(id: string): Promise<void> {
  if (!navigator.serviceWorker?.controller) return Promise.resolve();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    tellWorker({ type: "signed-in", id }, [channel.port2]);
    setTimeout(resolve, 2_000);
  });
}

/** The pictures of a text on other sites, in its order, each once. */
export function picturesOf(content: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) for (const part of value) walk(part);
    else if (value && typeof value === "object") {
      const { type, src } = value as { type?: unknown; src?: unknown };
      if (type === "image" && typeof src === "string" && /^https?:/.test(src)) found.add(src);
      for (const part of Object.values(value)) walk(part);
    }
  };
  walk(content);
  return [...found].filter((src) => !src.startsWith(config.apiUrl)).slice(0, PICTURES_AHEAD);
}

/** The member asked their browser to save data. */
const savesData = () =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** The first pages were read in this visit. */
let listed = false;

let running: Promise<number> | null = null;
/** The copies are being removed: reading ahead stops. */
let removing = false;

/**
 * Reads ahead the newest items of the Reading shelf that are not kept yet: each item, its
 * content with its pictures, and its highlights, and for a PDF or an EPUB its file (and a PDF's
 * layout). Then, once in a visit, the first page of every list a tab opens on (#955). The service
 * worker keeps the answers. Answers with how many items it read.
 */
export function keepReadingShelf(api: Api, userId: string): Promise<number> {
  if (!keeping() || !navigator.onLine) return Promise.resolve(0);
  running ??= (async () => {
    await tellSignedIn(userId);
    askToKeepQuietly();
    const { items } = await api.listItems({ shelf: "reading", limit: READING_AHEAD });
    const reading = new Set(items.map((item) => item.id));
    tellWorker({ type: "reading", ids: [...reading] });
    let read = 0;
    for (const item of items) {
      if (removing || !navigator.onLine) break;
      // One that is still being fetched, or could not be, has no text to read (#954). It is read
      // ahead at the first start that finds it ready.
      if (item.status !== "ready") continue;
      // An item counts as kept once each of its reads is, so a file that failed is tried again.
      const needs = [`/items/${item.id}/content`];
      if (item.type === "pdf") needs.push(`/items/${item.id}/layout`, `/items/${item.id}/file`);
      if (item.type === "epub") needs.push(`/items/${item.id}/file`);
      const held = await Promise.all(needs.map((path) => settled(path, userId, reading)));
      if (held.every(Boolean)) continue;
      const calls: Promise<unknown>[] = [
        api.getItem(item.id),
        api.getContent(item.id).then((content) => {
          const urls = savesData() ? [] : picturesOf(content);
          if (urls.length) tellWorker({ type: "pictures", urls });
        }),
        api.listHighlights(item.id),
      ];
      if (item.type === "pdf") {
        calls.push(api.layout(item.id), api.file(item.id), keepPdfReader());
      }
      if (item.type === "epub") calls.push(api.file(item.id));
      await Promise.allSettled(calls);
      read++;
    }
    if (!listed && !removing && navigator.onLine) {
      listed = true;
      for (const page of firstPages(api)) if (!removing) await page().catch(() => {});
    }
    window.dispatchEvent(new CustomEvent("library:kept-ahead", { detail: read }));
    return read;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Reads the Reading shelf ahead once the service worker is in charge, and again online. */
export function useKeepReadingShelf(api: Api, userId: string | null) {
  useEffect(() => {
    if (!userId || typeof navigator === "undefined" || !navigator.serviceWorker) return;
    const run = () => void keepReadingShelf(api, userId).catch(() => {});
    run();
    navigator.serviceWorker.addEventListener("controllerchange", run);
    window.addEventListener("online", run);
    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", run);
      window.removeEventListener("online", run);
    };
  }, [api, userId]);
}

/** Removes every kept answer, file and picture; the app's own files stay. */
export async function removeOfflineCopies(): Promise<void> {
  if (typeof caches === "undefined") return;
  // What is being read ahead would be kept again a moment later.
  removing = true;
  await running?.catch(() => {});
  removing = false;
  for (const key of await caches.keys()) if (isUserCache(key)) await caches.delete(key);
}

/** Firefox asks its user before it keeps a site's storage; the other browsers decide themselves. */
export const asksToKeep = (userAgent: string = navigator.userAgent) => /Firefox\//.test(userAgent);

/**
 * Asks the browser not to remove what the app keeps when space runs out: after a press that says
 * so (#957). Answers whether it will.
 */
export async function askToKeep(): Promise<boolean> {
  return (await navigator.storage?.persist?.().catch(() => false)) ?? false;
}

/** The same at a start, only in a browser that answers without a word to its user. */
function askToKeepQuietly(): void {
  if (!asksToKeep()) void askToKeep();
}

export interface Storage {
  /** Bytes this site keeps on the device, as the browser counts them. */
  used: number | null;
  /** Whether the browser keeps them until the owner removes them. */
  persisted: boolean;
}

export async function storageUse(): Promise<Storage> {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
  return { used: estimate?.usage ?? null, persisted };
}

/** In a Safari tab (not the installed app), what scripts keep goes after seven days unvisited. */
export function inSafariTab(userAgent: string = navigator.userAgent, standalone = false): boolean {
  const safari = /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|CriOS\//.test(userAgent);
  return safari && !standalone;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
