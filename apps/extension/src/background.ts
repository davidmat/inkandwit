/**
 * The service worker. A click on the toolbar button (or Alt+Shift+S) saves the page: the content
 * script captures the rendered page, the API stores it, and the page shows the confirmation. It
 * also answers the content script's requests for a page's highlights and for changes.
 */

import { ApiError, api, pageImage } from "./api";
import { WEB_URL } from "./config";
import type { Command, PageHighlights, Reply, Request } from "./messages";
import { lookup, remember, sync } from "./page-index";

/** How long the confirmation stays when the owner does not touch it. */
const DISMISS_AFTER_MS = 5000;

async function send(tabId: number, command: Command): Promise<unknown> {
  return chrome.tabs.sendMessage(tabId, command);
}

/** Sends a command to the tab's content script, injecting it first in a tab opened before install. */
async function sendToPage(tabId: number, command: Command): Promise<unknown> {
  try {
    return await send(tabId, command);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
    return send(tabId, command);
  }
}

async function capture(tabId: number): Promise<string | undefined> {
  try {
    const reply = (await sendToPage(tabId, { type: "capture" })) as Reply<string> | undefined;
    return reply?.ok ? reply.value : undefined;
  } catch {
    // A page the extension cannot script (the Web Store, a PDF viewer): the server fetches it.
    return undefined;
  }
}

/** Saves a tab: one click, no questions (decision 13). */
export async function saveTab(tab: chrome.tabs.Tab): Promise<string | null> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined || !url || !/^https?:/.test(url)) return null;
  await chrome.action.setBadgeText({ tabId, text: "…" });
  try {
    const html = await capture(tabId);
    const saved = await api.save(url, html);
    // Asked after the save, so the API can suggest Collections for the new item.
    const collections = await api
      .collections(saved.id, tab.title ?? "")
      .catch(() => ({ collections: [], suggested: [] as string[] }));
    await remember(url, saved.id);
    await chrome.action.setBadgeText({ tabId, text: "✓" });
    const stored = await chrome.storage.local.get("dismissAfterMs");
    await sendToPage(tabId, {
      type: "saved",
      itemId: saved.id,
      itemType: saved.type,
      collections: collections.collections,
      suggested: collections.suggested,
      collectionIds: [],
      dismissAfterMs:
        typeof stored.dismissAfterMs === "number" ? stored.dismissAfterMs : DISMISS_AFTER_MS,
    }).catch(() => {});
    return saved.id;
  } catch (error) {
    await chrome.action.setBadgeText({ tabId, text: "!" });
    const signIn = error instanceof ApiError && error.status === 401;
    await sendToPage(tabId, {
      type: "save-failed",
      reason: signIn ? "Sign in to Ink & Wit to save." : (error as Error).message,
      ...(signIn ? { signIn: WEB_URL } : {}),
    }).catch(() => {});
    return null;
  }
}

/** How long a just-saved page may take to be ready for a capture, and how often to look. */
const CAPTURE_WAIT_MS = 60_000;
const CAPTURE_RETRY_MS = 2000;

/**
 * Captures an image on a live page (decision 217): the page is saved first if it is not in the
 * Library yet, and the image is sent as the extension sees it (so images behind the owner's
 * sign-in work), or by its address when it cannot be read. Without every site (decision 505) the
 * extension can read only images on the tab's own site, which `activeTab` grants; one from another
 * site goes by its address and the server fetches it without the owner's cookies.
 */
export async function captureImage(tab: chrome.tabs.Tab, src: string): Promise<boolean> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined || !url || !/^https?:/.test(url) || !src) return false;
  const tell = (ok: boolean, message: string) =>
    sendToPage(tabId, { type: "captured", ok, message }).catch(() => {});
  const itemId = (await lookup(url)) ?? (await saveTab(tab));
  if (!itemId) return false;
  const alt = await sendToPage(tabId, { type: "image-alt", src })
    .then((reply) =>
      (reply as Reply<string> | undefined)?.ok ? (reply as { value: string }).value : "",
    )
    .catch(() => "");
  const image = await pageImage(src);
  const body = { kind: "image" as const, source: src, alt, ...(image ? { image } : {}) };
  const until = Date.now() + CAPTURE_WAIT_MS;
  for (;;) {
    try {
      await api.createCapture(itemId, body as Parameters<typeof api.createCapture>[1]);
      await tell(true, "Image captured to Ink & Wit");
      return true;
    } catch (error) {
      // A page saved a moment ago is still being processed: wait for it.
      if (error instanceof ApiError && error.status === 409 && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_MS));
        continue;
      }
      const signIn = error instanceof ApiError && error.status === 401;
      await tell(
        false,
        signIn
          ? "Sign in to Ink & Wit to capture."
          : `Could not capture: ${(error as Error).message}`,
      );
      return false;
    }
  }
}

const CAPTURE_MENU = "library-capture-image";

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CAPTURE_MENU && tab && info.srcUrl) void captureImage(tab, info.srcUrl);
});

async function pageHighlights(url: string): Promise<PageHighlights | null> {
  const itemId = await lookup(url);
  if (!itemId) return null;
  const { highlights, notes } = await api.highlights(itemId);
  return { itemId, highlights, notes };
}

async function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case "page-highlights":
      return pageHighlights(request.url);
    case "create-highlight":
      return api.createHighlight(request.itemId, request);
    case "create-collection":
      return api.createCollection(request.name);
    case "set-collections":
      return api.setItemCollections(request.itemId, request.collectionIds);
    case "add-note":
      return api.addNote(request.itemId, request.body);
  }
}

chrome.runtime.onMessage.addListener((request: Request, _sender, respond) => {
  handle(request).then(
    (value) => respond({ ok: true, value } satisfies Reply<unknown>),
    (error: unknown) =>
      respond({
        ok: false,
        error: (error as Error).message,
        ...(error instanceof ApiError ? { status: error.status } : {}),
      } satisfies Reply<unknown>),
  );
  return true; // the reply is sent asynchronously
});

chrome.action.onClicked.addListener((tab) => {
  void saveTab(tab);
});

/**
 * Marks saved pages on the toolbar button. Chrome gives a tab's address only for sites the
 * extension may reach, so this works once every site is allowed (decision 505).
 */
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status !== "complete" || !tab.url || !/^https?:/.test(tab.url)) return;
  lookup(tab.url)
    .then((itemId) => chrome.action.setBadgeText({ tabId, text: itemId ? "✓" : "" }))
    .catch(() => {});
});

/**
 * The content script runs on every page only when the owner has allowed every site, from the
 * options page (decision 505). Otherwise it is added to a tab when the owner saves it, captures
 * an image or presses the shortcut, which grant activeTab for that tab.
 */
export const EVERY_SITE = { origins: ["http://*/*", "https://*/*"] };
const LIVE_SCRIPT = "live-page";

let syncing: Promise<unknown> = Promise.resolve();

/**
 * Registers the live-page script while every site is allowed, and removes it otherwise. Calls run
 * one after another: install, start-up and a permission change can arrive together, and two
 * overlapping registrations would both find none and the second would fail.
 */
export function syncLiveScript(): Promise<boolean> {
  const run = syncing.then(syncLiveScriptNow, syncLiveScriptNow);
  syncing = run.catch(() => {});
  return run;
}

async function syncLiveScriptNow(): Promise<boolean> {
  const allowed = await chrome.permissions.contains(EVERY_SITE);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [LIVE_SCRIPT] });
  if (allowed && registered.length === 0) {
    await chrome.scripting.registerContentScripts([
      {
        id: LIVE_SCRIPT,
        matches: EVERY_SITE.origins,
        js: ["content.js"],
        css: ["content.css"],
        runAt: "document_idle",
        persistAcrossSessions: true,
      },
    ]);
  } else if (!allowed && registered.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [LIVE_SCRIPT] });
  }
  return allowed;
}

chrome.permissions.onAdded.addListener(() => void syncLiveScript().catch(() => {}));
chrome.permissions.onRemoved.addListener(() => void syncLiveScript().catch(() => {}));
chrome.runtime.onStartup.addListener(() => void syncLiveScript().catch(() => {}));

chrome.runtime.onInstalled.addListener(() => {
  void syncLiveScript().catch(() => {});
  void chrome.action.setBadgeBackgroundColor({ color: "#3d6b4f" });
  chrome.contextMenus?.create({
    id: CAPTURE_MENU,
    title: "Capture image to Ink & Wit",
    contexts: ["image"],
  });
  sync().catch(() => {});
});

/** For tests, which cannot click the toolbar button: the same code path as a click. */
Object.assign(globalThis, { library: { saveTab, sync, captureImage, syncLiveScript } });
