/**
 * Offline reading, the app's side (epic #131, part 3; decision 525): whether the network is
 * there, the Reading shelf kept ahead of reading, and the offline copies on "This device". The
 * service worker keeps every API read the app makes; this module only makes the reads ahead.
 */
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { config } from "./config";
import { isUserCache, READING_AHEAD } from "./offline-rules";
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

const kept = async (path: string) => !!(await caches.match(`${config.apiUrl}${path}`));

let running: Promise<number> | null = null;

/**
 * Reads ahead the newest items of the Reading shelf that are not kept yet: each item, its
 * content and its highlights, and for a PDF or an EPUB its file (and a PDF's layout). The
 * service worker keeps the answers. Answers with how many items it read.
 */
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

/** Tells the service worker who is signed in, so what it keeps is kept under their id. */
function tellSignedIn(id: string): Promise<void> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return Promise.resolve();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    worker.postMessage({ type: "signed-in", id }, [channel.port2]);
    setTimeout(resolve, 2_000);
  });
}

export function keepReadingShelf(api: Api, userId: string): Promise<number> {
  if (!keeping() || !navigator.onLine) return Promise.resolve(0);
  running ??= (async () => {
    await tellSignedIn(userId);
    void navigator.storage?.persist?.().catch(() => false);
    const { items } = await api.listItems({ shelf: "reading", limit: READING_AHEAD });
    let read = 0;
    for (const item of items) {
      if (!navigator.onLine) break;
      // An item counts as kept once each of its reads is, so a file that failed is tried again.
      const needs = [`/items/${item.id}/content`];
      if (item.type === "pdf") needs.push(`/items/${item.id}/layout`, `/items/${item.id}/file`);
      if (item.type === "epub") needs.push(`/items/${item.id}/file`);
      if ((await Promise.all(needs.map(kept))).every(Boolean)) continue;
      const calls: Promise<unknown>[] = [
        api.getItem(item.id),
        api.getContent(item.id),
        api.listHighlights(item.id),
      ];
      if (item.type === "pdf") {
        calls.push(api.layout(item.id), api.file(item.id), keepPdfReader());
      }
      if (item.type === "epub") calls.push(api.file(item.id));
      await Promise.allSettled(calls);
      read++;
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
  for (const key of await caches.keys()) if (isUserCache(key)) await caches.delete(key);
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
