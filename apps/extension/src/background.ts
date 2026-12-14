/**
 * The service worker. A click on the toolbar button (or Alt+Shift+S) saves the page: the content
 * script captures the rendered page, the API stores it, and the page shows the confirmation. It
 * also answers the content script's requests for a page's highlights and for changes.
 */

import { ApiError, api, pageImage } from "./api";
import type { Command, PageHighlights, Reply, Request } from "./messages";
import { forgetPages, lookup, remember, sync } from "./page-index";
import { forgetSession } from "./session";

/** How long the confirmation stays when the owner does not touch it. */
const DISMISS_AFTER_MS = 5000;

async function send(tabId: number, command: Command): Promise<unknown> {
  return chrome.tabs.sendMessage(tabId, command);
}

/** Whether a message found no content script in the tab, so the script is not there yet. */
function noReceiver(error: unknown): boolean {
  return /Receiving end does not exist|Could not establish connection/i.test(String(error));
}

/**
 * Sends a command to the tab's content script, injecting it first when the tab has none (the
 * extension reaches a page only when the owner acts, decision 506). Any other failure is not
 * retried, so a command is never delivered twice (#268).
 */
async function sendToPage(tabId: number, command: Command): Promise<unknown> {
  try {
    return await send(tabId, command);
  } catch (error) {
    if (!noReceiver(error)) throw error;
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
    // Asked after the save, so the API can suggest Collections for the new item. A page saved
    // before keeps its Collections: the chips start from them, so a click adds, never replaces.
    const [collections, current] = await Promise.all([
      api
        .collections(saved.id, tab.title ?? "")
        .catch(() => ({ collections: [], suggested: [] as string[] })),
      api.itemCollections(saved.id).catch(() => ({ collectionIds: [] as string[] })),
    ]);
    await remember(url, saved.id);
    await chrome.action.setBadgeText({ tabId, text: "✓" });
    const stored = await chrome.storage.local.get("dismissAfterMs");
    await sendToPage(tabId, {
      type: "saved",
      itemId: saved.id,
      itemType: saved.type,
      collections: collections.collections,
      suggested: collections.suggested,
      collectionIds: current.collectionIds,
      dismissAfterMs:
        typeof stored.dismissAfterMs === "number" ? stored.dismissAfterMs : DISMISS_AFTER_MS,
    }).catch(() => {});
    return saved.id;
  } catch (error) {
    await chrome.action.setBadgeText({ tabId, text: "!" });
    const connect = error instanceof ApiError && error.status === 401;
    await sendToPage(tabId, {
      type: "save-failed",
      reason: connect ? "Connect the extension to Ink & Wit to save." : (error as Error).message,
      ...(connect ? { connect } : {}),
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
 * sign-in work), or by its address when it cannot be read. The extension can read only images on
 * the tab's own site, which `activeTab` grants (decision 506); one from another site goes by its
 * address and the server fetches it without the owner's cookies.
 */
export async function captureImage(tab: chrome.tabs.Tab, src: string): Promise<boolean> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined || !url || !/^https?:/.test(url) || !src) return false;
  const tell = (ok: boolean, message: string, connect = false) =>
    sendToPage(tabId, { type: "captured", ok, message, ...(connect ? { connect } : {}) }).catch(
      () => {},
    );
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
      const connect = error instanceof ApiError && error.status === 401;
      await tell(
        false,
        connect
          ? "Connect the extension to Ink & Wit to capture."
          : `Could not capture: ${(error as Error).message}`,
        connect,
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

/** The extension's own page where the owner connects it to their library (decision 507). */
async function openConnectPage(): Promise<null> {
  await chrome.tabs.create({ url: chrome.runtime.getURL("connect.html") });
  return null;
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
    case "edit-note":
      return api.editNote(request.noteId, request.body);
    case "connect":
      return openConnectPage();
    case "redeem":
      await api.connect(request.code);
      // Another account may have been connected before: its pages are not this one's.
      await forgetPages();
      // The pages saved before, so a saved page is known from the first click.
      sync().catch(() => {});
      return null;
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

const BADGE_COLOR = "#3d6b4f";

chrome.runtime.onInstalled.addListener((details) => {
  // A fresh install has no session yet: show where to connect, once.
  if (details.reason === "install") void openConnectPage();
  void chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  // An update keeps the menu item from before: made again, never twice (#268).
  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus.create({
      id: CAPTURE_MENU,
      title: "Capture image to Ink & Wit",
      contexts: ["image"],
    });
  });
  sync().catch(() => {});
});

// The badge's colour is not kept when the browser restarts.
chrome.runtime.onStartup.addListener(() => {
  void chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
});

/** For tests, which cannot click the toolbar button: the same code path as a click. */
Object.assign(globalThis, { library: { saveTab, sync, captureImage, forgetSession } });
